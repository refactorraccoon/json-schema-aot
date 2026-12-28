import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { build, fixture, schema } from './fixtures.mjs';

const execute = promisify(execFile);

describe('Schema compilation snapshots', () => {
  it('compiles the snapshotted bytes when a source changes and is restored between reads', async () => {
    await fixture(async (root) => {
      const code = `
        import filesystem from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        import { rolldown } from ${JSON.stringify(import.meta.resolve('rolldown'))};
        import { jsonSchemaAot } from ${JSON.stringify(new URL('../../dist/rolldown/index.mjs', import.meta.url).href)};
        const helper = ${JSON.stringify(path.join(root, 'helper.ts'))};
        const readFile = filesystem.readFile;
        const original = await readFile(helper, 'utf8');
        let reads = 0;
        filesystem.readFile = async (file, ...args) => {
          if (String(file) !== helper) return readFile(file, ...args);
          reads++;
          if (reads === 1) {
            const snapshot = await readFile(file, ...args);
            await filesystem.writeFile(helper, 'export const values = ["transient"];');
            return snapshot;
          }
          await filesystem.writeFile(helper, original);
          return readFile(file, ...args);
        };
        syncBuiltinESMExports();
        try {
          const bundle = await rolldown({
            input: ${JSON.stringify(path.join(root, 'index.ts'))},
            plugins: [jsonSchemaAot({
              entry: ${JSON.stringify(path.join(root, 'authoring/index.ts'))},
              outputDirectory: ${JSON.stringify(path.join(root, 'generated'))},
              temporaryDirectory: ${JSON.stringify(path.join(root, '.build'))},
            })],
          });
          try { await bundle.generate({format: 'esm'}); } finally { await bundle.close(); }
        } finally {
          filesystem.readFile = readFile;
          syncBuiltinESMExports();
        }
      `;
      await execute(process.execPath, ['--input-type=module', '--eval', code], { timeout: 20_000 });
      expect(await readFile(path.join(root, 'helper.ts'), 'utf8')).toContain('first');
      expect(JSON.parse(await schema(root)).enum).toEqual(['first']);
    });
  });

  // One extension per loader family: TypeScript ESM, CommonJS, and JSON.
  it.each(['ts', 'cjs', 'json'] as const)(
    'preserves the %s loader when compiling captured source bytes',
    async (extension) => {
      await fixture(async (root) => {
        const definition = JSON.stringify({ type: 'string', enum: [extension] });
        const source =
          extension === 'json'
            ? definition
            : extension === 'cjs'
              ? `module.exports = ${definition};`
              : `export default ${definition};`;
        await writeFile(path.join(root, `definition.${extension}`), source);
        await writeFile(
          path.join(root, 'authoring/index.ts'),
          `
          import definition from '../definition.${extension}';
          export const Configuration = definition;
        `,
        );
        await build(root);
        expect(JSON.parse(await schema(root)).enum).toEqual([extension]);
      });
    },
  );
});
