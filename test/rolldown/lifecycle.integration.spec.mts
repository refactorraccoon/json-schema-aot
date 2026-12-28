import { execFile } from 'node:child_process';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { blockingEntry, build, fileSignal, fixture, plugin, release, schema, startWatch } from './fixtures.mjs';

const execute = promisify(execFile);

function withoutRegionPaths(value: string): string {
  return value.replaceAll(/^\/\/#region .*$/gm, '//#region');
}

describe('Rolldown generation lifecycle', () => {
  it('repairs missing and corrupted artifacts without a schema edit', async () => {
    await fixture(async (root) => {
      const adapter = plugin(root);
      await build(root, adapter);
      // The manifest comparison is the same for every artifact: one of each damage suffices.
      const runtime = path.join(root, 'generated/Configuration.mjs');
      const original = await readFile(runtime, 'utf8');
      await rm(runtime);
      await build(root, adapter);
      expect(withoutRegionPaths(await readFile(runtime, 'utf8'))).toBe(withoutRegionPaths(original));
      const portable = path.join(root, 'generated/json-schemas/Configuration.json');
      const schemaBefore = await readFile(portable, 'utf8');
      await writeFile(portable, 'corrupted');
      await build(root, adapter);
      expect(await readFile(portable, 'utf8')).toBe(schemaBefore);
    });
  });

  it('runs from a Node stdin/eval invocation without inheriting incompatible worker flags', async () => {
    await fixture(async (root) => {
      const code = `
        import { rolldown } from ${JSON.stringify(import.meta.resolve('rolldown'))};
        import { jsonSchemaAot } from ${JSON.stringify(new URL('../../dist/rolldown/index.mjs', import.meta.url).href)};
        const bundle = await rolldown({
          input: ${JSON.stringify(path.join(root, 'index.ts'))},
          plugins: [jsonSchemaAot({
            entry: ${JSON.stringify(path.join(root, 'authoring/index.ts'))},
            outputDirectory: ${JSON.stringify(path.join(root, 'generated'))},
            temporaryDirectory: ${JSON.stringify(path.join(root, '.build'))},
          })],
        });
        try { await bundle.generate({format: 'esm'}); } finally { await bundle.close(); }
      `;
      await writeFile(path.join(root, 'preload.mjs'), 'globalThis.aotPreloaded = true;');
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        export const Configuration = {type: 'string', enum: [
          globalThis.aotPreloaded ? 'preloaded' : 'missing-preload',
          process.execArgv.includes('--conditions=aot-test') ? 'condition' : 'missing-condition',
        ]};
      `,
      );
      await execute(
        process.execPath,
        [
          '--max-old-space-size=256',
          '--conditions=aot-test',
          '--import',
          path.join(root, 'preload.mjs'),
          '--input-type=module',
          '--eval',
          code,
        ],
        { timeout: 20_000 },
      );
      expect(JSON.parse(await schema(root)).enum).toEqual(['preloaded', 'condition']);
    });
  });

  it('completes generation even when authoring modules leave active handles', async () => {
    await fixture(async (root) => {
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        setInterval(() => {}, 1000);
        export const Configuration = {type: 'string'};
      `,
      );
      const cancellation = new AbortController();
      const timer = setTimeout(() => cancellation.abort(), 15_000);
      try {
        await build(root, plugin(root, { signal: cancellation.signal }));
        expect(JSON.parse(await schema(root)).type).toBe('string');
        expect(await readdir(path.join(root, '.build'))).toEqual([]);
      } finally {
        clearTimeout(timer);
        cancellation.abort();
      }
    });
  }, 20_000);

  it('reports failure and stops background handles without replacing working artifacts', async () => {
    await fixture(async (root) => {
      const adapter = plugin(root);
      await build(root, adapter);
      const before = await schema(root);
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        setInterval(() => {}, 1000);
        export const Configuration = {type: 'not-a-type'};
      `,
      );
      await expect(build(root, adapter)).rejects.toThrow();
      expect(await schema(root)).toBe(before);
      expect(await readdir(path.join(root, '.build'))).toEqual([]);
    });
  }, 20_000);

  it('rejects a worker that exits successfully without reporting job completion', async () => {
    await fixture(async (root) => {
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        process.exit(0);
        export const Configuration = {type: 'string'};
      `,
      );
      await expect(build(root)).rejects.toThrow('exited before reporting completion (code 0)');
      expect(await readdir(path.join(root, '.build'))).toEqual([]);
    });
  });

  it.each([
    { phase: 'initial', kind: 'module' },
    { phase: 'initial', kind: 'extra' },
    { phase: 'rebuild', kind: 'module' },
  ] as const)('retries $kind input edits during $phase generation', async ({ phase, kind }) => {
    await fixture(async (root) => {
      const extra = path.join(root, 'extra.txt');
      await writeFile(extra, 'first');
      const entry = path.join(root, 'authoring/index.ts');
      const blocking = blockingEntry(
        root,
        `export const Configuration = {type: 'string', enum: ${kind === 'module' ? 'values' : '[external]'}};`,
        `
          import { readFile } from 'node:fs/promises';
          import { values } from '../helper.ts';
          const external = await readFile(${JSON.stringify(extra)}, 'utf8');
          `,
      );
      if (phase === 'initial') await writeFile(entry, blocking);
      const started = fileSignal(root, 'started');
      const cancellation = new AbortController();
      const { watcher, next } = startWatch(
        root,
        plugin(root, {
          watchFiles: [extra],
          signal: cancellation.signal,
        }),
      );
      try {
        if (phase === 'rebuild') {
          await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
          await writeFile(entry, blocking);
        }
        await started.ready;
        if (kind === 'module') await writeFile(path.join(root, 'helper.ts'), 'export const values = ["latest"];');
        else await writeFile(extra, 'latest');
        await release(root);
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('latest');
        expect(await readFile(path.join(root, 'dist/index.mjs'), 'utf8')).toContain('latest');
      } finally {
        started.close();
        cancellation.abort();
        await watcher.close();
      }
    });
  });

  it('does not start generation with an already aborted signal', async () => {
    await fixture(async (root) => {
      const cancellation = new AbortController();
      cancellation.abort();
      await expect(build(root, plugin(root, { signal: cancellation.signal }))).rejects.toThrow();
      await expect(readdir(path.join(root, '.build'))).rejects.toHaveProperty('code', 'ENOENT');
    });
  });

  it('terminates an active worker on abort before watch closes, preserving live outputs', async () => {
    await fixture(async (root) => {
      const cancellation = new AbortController();
      const adapter = plugin(root, { signal: cancellation.signal });
      await build(root, adapter);
      const before = await schema(root);
      const runtime = await readFile(path.join(root, 'generated/Configuration.mjs'), 'utf8');
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { writeFile } from 'node:fs/promises';
        await writeFile(${JSON.stringify(path.join(root, 'started'))}, 'started');
        await new Promise(resolve => setTimeout(resolve, 60_000));
        export const Configuration = {type: 'boolean'};
      `,
      );
      const started = fileSignal(root, 'started');
      const { watcher } = startWatch(root, adapter);
      try {
        await started.ready;
        const queued = expect(build(root, adapter)).rejects.toThrow();
        cancellation.abort();
        await watcher.close();
        await queued;
        expect(await schema(root)).toBe(before);
        expect(await readFile(path.join(root, 'generated/Configuration.mjs'), 'utf8')).toBe(runtime);
        expect(await readdir(path.join(root, '.build'))).toEqual([]);
      } finally {
        started.close();
        cancellation.abort();
        await watcher.close();
      }
    });
  });
});
