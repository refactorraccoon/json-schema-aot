import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { build, fixture, plugin, stagingDirectories } from './fixtures.mjs';

const execute = promisify(execFile);

describe('Parent-owned artifact publication', () => {
  it('creates missing output ancestors on a clean build', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'missing/nested/generated');
      await writeFile(
        path.join(root, 'index.ts'),
        `
        export { validator } from './missing/nested/generated/Configuration.mjs';
      `,
      );
      const result = await build(root, plugin(root, { outputDirectory: output }));
      expect(result.output[0]?.type === 'chunk' && result.output[0].code).toContain('first');
      const schema = await readFile(path.join(output, 'Configuration.json'), 'utf8');
      expect(JSON.parse(schema).enum).toEqual(['first']);
      expect(await stagingDirectories(path.dirname(output))).toEqual([]);
    });
  });

  it('retries a late edit without publishing the stale candidate', async () => {
    await fixture(async (root) => {
      // Builtin instrumentation runs in a child process, isolated from Vitest and concurrent tests.
      const code = `
        import assert from 'node:assert/strict';
        import { existsSync } from 'node:fs';
        import filesystem from 'node:fs/promises';
        import path from 'node:path';
        import { syncBuiltinESMExports } from 'node:module';
        import { rolldown } from ${JSON.stringify(import.meta.resolve('rolldown'))};
        import { jsonSchemaAot } from ${JSON.stringify(new URL('../../dist/rolldown/index.mjs', import.meta.url).href)};
        const root = ${JSON.stringify(root)};
        const entry = root + '/authoring/index.ts';
        const output = root + '/generated';
        const schema = output + '/Configuration.json';
        const source = value => 'export const Configuration = {type: "string", enum: ["' + value + '"]};';
        const adapter = jsonSchemaAot({entry, outputDirectory: output});
        const stagingDirectories = async () =>
          (await filesystem.readdir(path.dirname(output))).filter(name => name.startsWith('.json-schema-aot-'));
        async function build() {
          const bundle = await rolldown({input: root + '/index.ts', plugins: [adapter]});
          try { await bundle.generate({format: 'esm'}); } finally { await bundle.close(); }
        }
        await build();
        await filesystem.writeFile(entry, source('stale'));
        const { realpath, rename } = filesystem;
        let changed = false;
        const published = [];
        // Edit the entry once a complete candidate is staged, while publication validates directories.
        filesystem.realpath = async (file, ...args) => {
          const result = await realpath(file, ...args);
          if (String(file) === output && !changed) {
            const entries = await stagingDirectories();
            if (entries.some(name => existsSync(path.join(path.dirname(output), name, 'prepared/Configuration.mjs')))) {
              changed = true;
              await filesystem.writeFile(entry, source('current'));
            }
          }
          return result;
        };
        filesystem.rename = async (from, to) => {
          if (String(to) === output) {
            published.push(JSON.parse(await filesystem.readFile(path.join(from, 'Configuration.json'), 'utf8')).enum);
          }
          return rename(from, to);
        };
        syncBuiltinESMExports();
        try {
          await build();
          assert.equal(changed, true);
          assert.deepEqual(published, [['current']]);
          assert.deepEqual(JSON.parse(await filesystem.readFile(schema, 'utf8')).enum, ['current']);
          assert.deepEqual(await stagingDirectories(), []);
        } finally {
          Object.assign(filesystem, {realpath, rename});
          syncBuiltinESMExports();
        }
      `;
      await execute(process.execPath, ['--input-type=module', '--eval', code], { timeout: 25_000 });
    });
  });
});
