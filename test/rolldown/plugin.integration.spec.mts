import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { describe, expect, it } from 'vitest';

import { build, fixture, plugin, schema, startWatch } from './fixtures.mjs';

describe('Rolldown schema generation', () => {
  it('generates on a clean build before later build-start hooks and module resolution', async () => {
    await fixture(async (root) => {
      let isObserved = false;
      const bundle = await rolldown({
        input: path.join(root, 'index.ts'),
        plugins: [
          plugin(root),
          {
            name: 'consumer',
            async buildStart() {
              expect(await schema(root)).toContain('first');
              isObserved = true;
            },
          },
        ],
      });
      try {
        const result = await bundle.generate({ format: 'esm' });
        expect(result.output[0]?.type === 'chunk' && result.output[0].code).toContain('first');
        expect(isObserved).toBe(true);
      } finally {
        await bundle.close();
      }
    });
  });

  it('reloads transitive inputs and recovers after failure', async () => {
    await fixture(async (root) => {
      const entry = path.join(root, 'authoring/index.ts');
      const retries = path.join(root, 'authoring/retries.ts');
      await writeFile(retries, 'export const RetryCount = { type: "integer", const: 3 };');
      const { watcher, next } = startWatch(root, plugin(root, { entry: [pathToFileURL(entry), retries] }));
      try {
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        const retryJson = path.join(root, 'generated/RetryCount.json');
        expect(JSON.parse(await readFile(retryJson, 'utf8')).const).toBe(3);
        await writeFile(retries, 'export const RetryCount = { type: "integer", const: 4 };');
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(JSON.parse(await readFile(retryJson, 'utf8')).const).toBe(4);

        const helper = path.join(root, 'helper.ts');
        await writeFile(`${helper}.tmp`, 'export const values = ["second"];\n');
        await rename(`${helper}.tmp`, helper);
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('second');
        expect(await readFile(path.join(root, 'generated/Configuration.d.mts'), 'utf8')).toContain('second');
        expect(await readFile(path.join(root, 'dist/index.mjs'), 'utf8')).toContain('second');

        const before = await schema(root);
        await writeFile(helper, 'export const values = [');
        await expect(next()).resolves.toHaveProperty('code', 'ERROR');
        expect(await schema(root)).toBe(before);
        await writeFile(helper, 'export const values = ["recovered"];\n');
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('recovered');
        expect(await readFile(path.join(root, 'dist/index.mjs'), 'utf8')).toContain('recovered');

        await writeFile(
          entry,
          `
          import { values } from '../missing.ts';
          export const Configuration = { type: 'string', enum: values };
        `,
        );
        await expect(next()).resolves.toHaveProperty('code', 'ERROR');
        await writeFile(path.join(root, 'missing.ts'), 'export const values = ["created"];');
        await writeFile(entry, `${await readFile(entry, 'utf8')}\n`);
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
        expect(await schema(root)).toContain('created');
      } finally {
        await watcher.close();
      }
    });
  });

  it('generates from a selected schema record export', async () => {
    await fixture(async (root) => {
      const entry = path.join(root, 'authoring/index.ts');
      await writeFile(entry, 'export default { Configuration: { type: "boolean" } };');
      await build(root, plugin(root, { entry: pathToFileURL(entry), exportName: 'default' }));
      expect(await schema(root)).toContain('boolean');
    });
  });

  it('collects the selected schema record from each entry module', async () => {
    await fixture(async (root) => {
      const entry = path.join(root, 'authoring/index.ts');
      const retries = path.join(root, 'authoring/retries.ts');
      await writeFile(entry, 'export const schemas = { Configuration: { type: "boolean" } };');
      await writeFile(retries, 'export const schemas = { RetryCount: { type: "integer" } };');
      await build(root, plugin(root, { entry: [entry, retries], exportName: 'schemas' }));
      expect(JSON.parse(await schema(root)).type).toBe('boolean');
      expect(JSON.parse(await readFile(path.join(root, 'generated/RetryCount.json'), 'utf8')).type).toBe('integer');
    });
  });

  it('uses named entry basenames and keeps the selected export names in declarations', async () => {
    await fixture(async (root) => {
      const input = path.join(root, 'authoring/index.ts');
      const retry = path.join(root, 'authoring/retry.ts');
      await writeFile(
        input,
        `
        export const Configuration = { type: 'integer' };
        export const Result = { type: 'boolean' };
        export const helper = 'not a schema';
        `,
      );
      await writeFile(retry, 'export const RetryPolicy = { type: "number" };');
      await writeFile(path.join(root, 'index.ts'), 'export { validator } from "./generated/data-in.mjs";');
      await build(
        root,
        plugin(root, {
          entry: {
            'data-in': { input, exportName: 'Configuration' },
            'data-out': { input, exportName: 'Result' },
            'retry-policy': pathToFileURL(retry),
          },
        }),
      );

      const generated = path.join(root, 'generated');
      expect((await readdir(generated)).sort()).toEqual(
        ['data-in', 'data-out', 'retry-policy'].flatMap((name) => [`${name}.d.mts`, `${name}.json`, `${name}.mjs`]),
      );
      expect(await readFile(path.join(generated, 'data-in.d.mts'), 'utf8')).toContain('export type Configuration');
      expect(await readFile(path.join(generated, 'data-out.d.mts'), 'utf8')).toContain('export type Result');
      expect(await readFile(path.join(generated, 'retry-policy.d.mts'), 'utf8')).toContain('export type RetryPolicy');
    });
  });

  it('rejects duplicate collected names without replacing existing artifacts', async () => {
    await fixture(async (root) => {
      await build(root);
      const before = await schema(root);
      const entry = path.join(root, 'authoring/index.ts');
      const duplicate = path.join(root, 'authoring/duplicate.ts');
      await writeFile(duplicate, 'export const Configuration = { type: "boolean" };');
      await expect(build(root, plugin(root, { entry: [entry, duplicate] }))).rejects.toThrow(
        'Duplicate artifact file name: Configuration',
      );
      expect(await schema(root)).toBe(before);
    });
  });

  it('requires an explicit selection for named entries with multiple exports', async () => {
    await fixture(async (root) => {
      const input = path.join(root, 'authoring/index.ts');
      await writeFile(input, 'export const First = true; export const Second = false;');
      await expect(build(root, plugin(root, { entry: { config: input } }))).rejects.toThrow(
        'needs exactly one named export',
      );
      await expect(
        build(root, plugin(root, { entry: { config: { input, exportName: 'Missing' } } })),
      ).rejects.toThrow('Schema export "Missing" was not found');
    });
  });

  it('avoids rewriting unchanged schemas and regenerates for additional watched inputs', async () => {
    await fixture(async (root) => {
      const extra = path.join(root, 'extra.txt');
      await writeFile(extra, 'first');
      const adapter = plugin(root, { watchFiles: [extra] });
      // Publication replaces the whole directory, so a rewritten artifact is a new inode.
      const identity = async () => (await stat(path.join(root, 'generated/Configuration.mjs'))).ino;
      await build(root, adapter);
      const before = await identity();
      await build(root, adapter);
      expect(await identity()).toBe(before);
      await writeFile(extra, 'second');
      await build(root, adapter);
      expect(await identity()).not.toBe(before);
    });
  });

  it('serializes generation when builds share a plugin instance', async () => {
    await fixture(async (root) => {
      const lock = JSON.stringify(path.join(root, 'generation-lock'));
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { mkdir, rm } from 'node:fs/promises';
        await mkdir(${lock});
        await new Promise(resolve => setTimeout(resolve, 100));
        await rm(${lock}, { recursive: true });
        export const Configuration = { type: 'string' };
      `,
      );
      const adapter = plugin(root);
      await Promise.all([build(root, adapter), build(root, adapter)]);
      expect(await schema(root)).toContain('string');
    });
  });
});
