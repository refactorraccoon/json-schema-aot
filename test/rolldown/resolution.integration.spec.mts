import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { blockingEntry, fileSignal, fixture, plugin, release, schema, startWatch } from './fixtures.mjs';

async function aliasFixture(root: string) {
  await writeFile(path.join(root, 'a.ts'), 'export const definition = {type: "string", enum: ["before"]};');
  await writeFile(path.join(root, 'b.ts'), 'export const definition = {type: "string", enum: ["after"]};');
  const directory = path.join(root, 'authoring');
  const base = path.join(directory, 'base.json');
  const config = (name: string) =>
    JSON.stringify({
      compilerOptions: { paths: { 'schema-source': [path.relative(directory, path.join(root, `${name}.ts`))] } },
    });
  await writeFile(base, config('a'));
  const tsconfig = path.join(root, 'authoring/tsconfig.json');
  await writeFile(tsconfig, JSON.stringify({ extends: './base.json' }));
  await writeFile(
    path.join(root, 'authoring/index.ts'),
    `
    import { definition } from 'schema-source';
    export const Configuration = definition;
  `,
  );
  return { base, tsconfig, config };
}

function exportManifest(name: string): string {
  return JSON.stringify({ name: 'schema-library', type: 'module', exports: `./${name}.mjs` });
}

function importManifest(name: string): string {
  return JSON.stringify({ type: 'module', imports: { '#schema': `./${name}.mjs` } });
}

describe('Schema resolution metadata', () => {
  // Extended configurations are not discovered; callers list them in watchFiles.
  it('watches extended tsconfig inputs listed in watchFiles and recovers from invalid configuration', async () => {
    await fixture(async (root) => {
      const { base, tsconfig, config } = await aliasFixture(root);
      const { watcher, next } = startWatch(root, plugin(root, { tsconfig, watchFiles: [base] }));
      try {
        const initial = await next();
        if (initial.code === 'ERROR') throw initial.error;
        expect(initial.code).toBe('BUNDLE_END');
        const before = await schema(root);
        expect(before).toContain('before');
        await writeFile(base, '{');
        await expect(next()).resolves.toHaveProperty('code', 'ERROR');
        expect(await schema(root)).toBe(before);
        await writeFile(base, config('b'));
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('after');
        expect(await readFile(path.join(root, 'dist/index.mjs'), 'utf8')).toContain('after');
      } finally {
        await watcher.close();
      }
    });
  });

  it('retries when resolver metadata changes during initial generation', async () => {
    await fixture(async (root) => {
      const { base, tsconfig, config } = await aliasFixture(root);
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        blockingEntry(root, 'export const Configuration = definition;', "import { definition } from 'schema-source';"),
      );
      const started = fileSignal(root, 'started');
      const cancellation = new AbortController();
      const { watcher, next } = startWatch(
        root,
        plugin(root, { tsconfig, watchFiles: [base], signal: cancellation.signal }),
      );
      try {
        await started.ready;
        await writeFile(base, config('b'));
        await release(root);
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('after');
      } finally {
        started.close();
        cancellation.abort();
        await watcher.close();
      }
    });
  });

  it('watches package exports used to resolve schema dependencies', async () => {
    await fixture(async (root) => {
      const directory = path.join(root, 'node_modules/schema-library');
      await mkdir(directory, { recursive: true });
      const manifest = path.join(directory, 'package.json');
      await writeFile(manifest, exportManifest('before'));
      for (const name of ['before', 'after'])
        await writeFile(
          path.join(directory, `${name}.mjs`),
          `export const Configuration = {type: "string", enum: ["${name}"]};`,
        );
      await writeFile(path.join(root, 'authoring/index.ts'), 'export {Configuration} from "schema-library";');
      const { watcher, next } = startWatch(root);
      try {
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('before');
        await writeFile(manifest, exportManifest('after'));
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('after');
      } finally {
        await watcher.close();
      }
    });
  });

  it('watches package imports maps in the schema package scope', async () => {
    await fixture(async (root) => {
      const directory = path.join(root, 'authoring');
      const manifest = path.join(directory, 'package.json');
      await writeFile(manifest, importManifest('before'));
      for (const name of ['before', 'after'])
        await writeFile(
          path.join(directory, `${name}.mjs`),
          `export const Configuration = {type: "string", enum: ["${name}"]};`,
        );
      await writeFile(path.join(directory, 'index.ts'), 'export {Configuration} from "#schema";');
      const { watcher, next } = startWatch(root);
      try {
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        await writeFile(manifest, importManifest('after'));
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('after');
      } finally {
        await watcher.close();
      }
    });
  });
});
