import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import type { Plugin } from 'rolldown';

import { assertSafeDirectories, isInsideDirectory } from '../directories.mjs';
import type { GenerateOptions } from '../index.mjs';
import { DirectoryRecoveryError } from '../replace-directory.mjs';
import type { DirectoryPaths } from '../replace-directory.mjs';
import { createWorkDirectory, publishFromSystemTemp } from '../temporary-directory.mjs';

import { authoringInputs } from './authoring-inputs.mjs';
import { generateInWorker } from './generate.mjs';
import { artifactManifest, areArtifactsCurrent, digest } from './inputs.mjs';
import { authoringNodeOptions } from './node-options.mjs';
import { publishArtifacts } from './publish.mjs';
import { resolutionInputs } from './resolution.mjs';

/**
 * Schema authoring inputs and generation policies for the Rolldown adapter.
 */
export interface JsonSchemaAotOptions extends Omit<GenerateOptions, 'promote'> {
  entry: string | URL;
  exportName?: string;
  tsconfig?: string;
  watchFiles?: (string | URL)[];
  signal?: AbortSignal;
}

function filename(value: string | URL): string {
  return value instanceof URL ? fileURLToPath(value) : path.resolve(value);
}

/**
 * Generate schema artifacts before other build-start hooks and module loading.
 * Use one plugin instance per output directory; do not run independent writers.
 */
export function jsonSchemaAot({
  entry,
  exportName,
  tsconfig,
  watchFiles = [],
  signal: externalSignal,
  ...options
}: JsonSchemaAotOptions): Plugin {
  const input = filename(entry);
  const outputDirectory = filename(options.outputDirectory);
  const configuredTemporary =
    options.temporaryDirectory === undefined ? undefined : filename(options.temporaryDirectory);
  const extraInputs = [...watchFiles.map((file) => filename(file)), ...(tsconfig ? [filename(tsconfig)] : [])];
  let fingerprint: string | undefined;
  let manifest: Map<string, string> | undefined;
  let pending = Promise.resolve();
  const shutdown = new AbortController();
  const signal = externalSignal ? AbortSignal.any([externalSignal, shutdown.signal]) : shutdown.signal;

  return {
    name: 'json-schema-aot',
    buildStart: {
      order: 'pre',
      sequential: true,
      async handler(buildOptions) {
        const hostEntries = Object.values(buildOptions.input)
          .filter((file) => !file.includes('\0'))
          .map((file) => path.resolve(buildOptions.cwd, file));
        const knownInputs = [input, ...hostEntries, ...extraInputs];
        const attempt = async (): Promise<{ inputs: ReturnType<typeof authoringInputs>; retry: boolean }> => {
          signal.throwIfAborted();
          const nodeOptions = authoringNodeOptions(process.execArgv, process.env.NODE_OPTIONS);
          if (configuredTemporary !== undefined)
            await assertSafeDirectories(outputDirectory, configuredTemporary, knownInputs);
          this.addWatchFile(input);
          for (const file of extraInputs) this.addWatchFile(file);
          const watchInput = (id: string) => this.addWatchFile(id);
          const inputs = authoringInputs(watchInput);
          for (const file of extraInputs) inputs.snapshot(file, await readFile(file));
          const work = await createWorkDirectory(configuredTemporary);
          const temporaryDirectory = configuredTemporary ?? work;
          let bundle: Awaited<ReturnType<typeof rolldown>> | undefined;
          let isPreserveWork = false;
          try {
            if (configuredTemporary === undefined)
              await assertSafeDirectories(outputDirectory, temporaryDirectory, knownInputs);
            const metadata = resolutionInputs(inputs.snapshot, watchInput);
            bundle = await rolldown({
              input,
              platform: 'node',
              // Expose aliases for ownership/watch checks, then canonicalize below
              // to retain normal module identity and relative-import semantics.
              resolve: { symlinks: false, conditionNames: nodeOptions.conditions },
              tsconfig,
              onLog(level, log, handler) {
                if (log.code === 'UNRESOLVED_IMPORT') throw new Error(log.message);
                handler(level, log);
              },
              plugins: [
                {
                  name: 'json-schema-aot:inputs',
                  async resolveId(source, importer, resolveOptions) {
                    await metadata.beforeResolve(source, importer);
                    const resolved = await this.resolve(source, importer, { ...resolveOptions, skipSelf: true });
                    if (resolved && !resolved.external && path.isAbsolute(resolved.id)) {
                      const canonical = await inputs.resolveFile(resolved.id);
                      await metadata.resolved(resolved.id, resolved.packageJsonPath);
                      if (canonical !== resolved.id) await metadata.resolved(canonical);
                      return { ...resolved, id: canonical };
                    }
                    return resolved;
                  },
                  load: async (id) => {
                    // Register before parsing so syntax errors remain recoverable in watch mode.
                    if (!path.isAbsolute(id)) {
                      return;
                    }

                    watchInput(id);
                    const source = await readFile(id);
                    inputs.snapshot(id, source);
                    // Compile the bytes that were snapshotted, not a second filesystem read.
                    return { code: source.toString('utf8') };
                  },
                },
              ],
            });
            const result = await bundle.write({
              file: path.join(work, 'schemas.mjs'),
              format: 'esm',
              codeSplitting: false,
            });
            const hash = createHash('sha256');
            hash.update(JSON.stringify(nodeOptions.conditions));
            for (const item of result.output)
              hash.update(JSON.stringify([item.fileName, digest(item.type === 'chunk' ? item.code : item.source)]));
            for (const file of extraInputs) hash.update(JSON.stringify([file, inputs.contents.get(file)]));
            const metadataFiles = [...metadata.files].sort((left, right) => left.localeCompare(right));
            for (const file of metadataFiles) hash.update(JSON.stringify([file, inputs.contents.get(file)]));
            if (!(await inputs.areCurrent())) return { inputs, retry: true };
            await assertSafeDirectories(outputDirectory, temporaryDirectory, [...knownInputs, ...inputs.paths()]);
            const next = hash.digest('hex');
            if (next !== fingerprint || !(await areArtifactsCurrent(outputDirectory, manifest))) {
              const prepared = path.join(work, 'prepared');
              await generateInWorker(
                path.join(work, 'schemas.mjs'),
                exportName,
                {
                  ...options,
                  outputDirectory: prepared,
                  temporaryDirectory: path.join(work, 'temporary'),
                },
                signal,
                nodeOptions.execArgv,
              );
              if (!(await inputs.areCurrent())) return { inputs, retry: true };
              const nextManifest = await artifactManifest(prepared);
              // Only the parent promotes live outputs. Cancellation can safely terminate staging workers.
              const paths = { prepared, output: outputDirectory, backup: path.join(work, 'previous') };
              const publish = (candidate: DirectoryPaths) =>
                publishArtifacts(
                  candidate,
                  configuredTemporary ?? path.dirname(candidate.prepared),
                  [...knownInputs, ...inputs.paths()],
                  { signal, areInputsCurrent: inputs.areCurrent },
                );
              const publication =
                configuredTemporary === undefined ? await publishFromSystemTemp(paths, publish) : await publish(paths);
              if (publication === 'retry') return { inputs, retry: true };
              manifest = nextManifest;
              fingerprint = next;
              return { inputs, retry: false };
            }
            return { inputs, retry: false };
          } catch (error) {
            if (error instanceof DirectoryRecoveryError) {
              isPreserveWork = isInsideDirectory(work, error.backup);
            } else if (!signal.aborted && !(await inputs.areCurrent())) {
              return { inputs, retry: true };
            }
            throw error;
          } finally {
            await bundle?.close();
            if (!isPreserveWork) await rm(work, { recursive: true, force: true });
          }
        };
        const previous = pending;
        let release!: () => void;
        pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          while (true) {
            const result = await attempt();
            // Native watch inputs may not be active during the first build.
            // Verify snapshots before consumers can load artifacts, retrying edits made during generation.
            if (!result.retry && (await result.inputs.areCurrent())) break;
          }
          signal.throwIfAborted();
          // Another output configuration may have promoted artifacts while this build was queued.
          // Each consumer graph must invalidate its own cached modules even on a generation cache hit.
          for (const id of this.getModuleIds()) {
            if (isInsideDirectory(outputDirectory, id)) await this.load({ id, invalidate: true });
          }
        } finally {
          release();
        }
      },
    },
    async closeWatcher() {
      shutdown.abort();
      await pending;
    },
  };
}
