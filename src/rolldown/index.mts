import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import type { Plugin } from 'rolldown';

import { assertSafeDirectories, createStagingDirectory, isInsideDirectory } from '../directories.mjs';
import type { GenerateOptions } from '../index.mjs';
import { DirectoryRecoveryError } from '../replace-directory.mjs';

import { authoringInputs } from './authoring-inputs.mjs';
import { generateInWorker } from './generate.mjs';
import { artifactManifest, areArtifactsCurrent, digest } from './inputs.mjs';
import { authoringNodeOptions } from './node-options.mjs';
import { publishArtifacts } from './publish.mjs';
import { resolutionInputs } from './resolution.mjs';
import type { SchemaEntry } from './worker-protocol.mjs';

type ModulePath = string | URL;
type NamedEntry = ModulePath | { input: ModulePath; exportName: string };
type EntryMap = Readonly<Record<string, NamedEntry>>;

/**
 * Schema authoring inputs and generation policies for the Rolldown adapter.
 */
export interface JsonSchemaAotOptions extends Pick<GenerateOptions, 'outputDirectory' | 'validateDefaults'> {
  entry: ModulePath | readonly ModulePath[] | EntryMap;
  /**
   * Select a schema record from each module in a single path or array of paths.
   */
  exportName?: string;
  tsconfig?: string;
  watchFiles?: (string | URL)[];
  signal?: AbortSignal;
}

function filename(value: string | URL): string {
  return path.resolve(value instanceof URL ? fileURLToPath(value) : value);
}

function isModulePath(entry: unknown): entry is ModulePath {
  return typeof entry === 'string' || entry instanceof URL;
}

function isEntryMap(entry: JsonSchemaAotOptions['entry']): entry is EntryMap {
  return !isModulePath(entry) && !Array.isArray(entry);
}

function schemaEntries(entry: JsonSchemaAotOptions['entry'], exportName?: string): SchemaEntry[] {
  if (!isEntryMap(entry)) {
    const files = isModulePath(entry) ? [entry] : entry;
    return Array.from(files, (file) => ({ input: filename(file), exportName }));
  }

  if (exportName !== undefined)
    throw new Error('Top-level exportName applies to a path or array. Use exportName inside a named entry descriptor.');
  return Object.entries(entry).map(([fileName, source]) => {
    if (isModulePath(source)) return { input: filename(source), fileName };
    if (typeof source?.exportName !== 'string' || source.exportName === '')
      throw new Error(`Named entry ${JSON.stringify(fileName)} needs an exportName when specified as a descriptor.`);
    return { input: filename(source.input), exportName: source.exportName, fileName };
  });
}

/**
 * Generate schema artifacts before other build-start hooks and module loading.
 * Use one plugin instance per output directory; do not run independent writers.
 */
export function jsonSchemaAot(options: JsonSchemaAotOptions): Plugin {
  if ('fileNames' in options) throw new Error('Use a named entry map instead of fileNames in jsonSchemaAot().');
  const {
    entry,
    outputDirectory: output,
    exportName,
    tsconfig,
    watchFiles = [],
    signal: externalSignal,
    validateDefaults,
  } = options;
  const entries = schemaEntries(entry, exportName).map((source, index) => ({
    ...source,
    bundleName: `schema-${index}`,
  }));
  if (entries.length === 0) throw new Error('At least one schema entry is required.');
  const bundleInputs = Object.fromEntries(entries.map(({ input, bundleName }) => [bundleName, input]));
  const schemaInputs = Object.values(bundleInputs);
  const outputDirectory = filename(output);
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
        const knownInputs = [...schemaInputs, ...hostEntries, ...extraInputs];
        const attempt = async (): Promise<{ inputs: ReturnType<typeof authoringInputs>; retry: boolean }> => {
          signal.throwIfAborted();
          const nodeOptions = authoringNodeOptions(process.execArgv, process.env.NODE_OPTIONS);
          for (const file of schemaInputs) this.addWatchFile(file);
          for (const file of extraInputs) this.addWatchFile(file);
          const watchInput = (id: string) => this.addWatchFile(id);
          const inputs = authoringInputs(watchInput);
          for (const file of extraInputs) inputs.snapshot(file, await readFile(file));
          const work = await createStagingDirectory(outputDirectory);
          let bundle: Awaited<ReturnType<typeof rolldown>> | undefined;
          let isPreserveWork = false;
          try {
            await assertSafeDirectories(outputDirectory, work, knownInputs);
            const metadata = resolutionInputs(inputs.snapshot, watchInput);
            bundle = await rolldown({
              input: bundleInputs,
              platform: 'node',
              preserveEntrySignatures: 'strict',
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
              dir: work,
              format: 'esm',
              entryFileNames: '[name].mjs',
              chunkFileNames: 'chunk-[name]-[hash].mjs',
              codeSplitting: entries.length > 1,
            });
            const hash = createHash('sha256');
            hash.update(JSON.stringify(nodeOptions.conditions));
            const bundledFiles = [...result.output].sort((left, right) => left.fileName.localeCompare(right.fileName));
            for (const item of bundledFiles)
              hash.update(JSON.stringify([item.fileName, digest(item.type === 'chunk' ? item.code : item.source)]));
            for (const file of extraInputs) hash.update(JSON.stringify([file, inputs.contents.get(file)]));
            const metadataFiles = [...metadata.files].sort((left, right) => left.localeCompare(right));
            for (const file of metadataFiles) hash.update(JSON.stringify([file, inputs.contents.get(file)]));
            if (!(await inputs.areCurrent())) return { inputs, retry: true };
            const authoredInputs = [...knownInputs, ...inputs.paths()];
            await assertSafeDirectories(outputDirectory, work, authoredInputs);
            const next = hash.digest('hex');
            if (next !== fingerprint || !(await areArtifactsCurrent(outputDirectory, manifest))) {
              const prepared = path.join(work, 'prepared');
              await generateInWorker(
                {
                  entries: entries.map(({ bundleName, ...entry }) => ({
                    ...entry,
                    bundle: path.join(work, `${bundleName}.mjs`),
                  })),
                  prepared,
                  validateDefaults,
                },
                signal,
                nodeOptions.execArgv,
              );
              if (!(await inputs.areCurrent())) return { inputs, retry: true };
              const nextManifest = await artifactManifest(prepared);
              // Only the parent promotes live outputs. Cancellation can safely terminate staging workers.
              const publication = await publishArtifacts(
                { prepared, output: outputDirectory, backup: path.join(work, 'previous') },
                authoredInputs,
                { signal, areInputsCurrent: inputs.areCurrent },
              );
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
