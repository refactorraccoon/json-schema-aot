import { readFile, rename, stat, writeFile } from 'node:fs/promises';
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
      const { watcher, next } = startWatch(root);
      try {
        await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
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
          path.join(root, 'authoring/index.ts'),
          `
          import { values } from '../missing.ts';
          export const Configuration = { type: 'string', enum: values };
        `,
        );
        await expect(next()).resolves.toHaveProperty('code', 'ERROR');
        await writeFile(path.join(root, 'missing.ts'), 'export const values = ["created"];');
        const entry = path.join(root, 'authoring/index.ts');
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
