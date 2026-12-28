import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { fixture } from './fixtures.mjs';

const execute = promisify(execFile);

describe('Authoring Node conditions', () => {
  it('invalidates cached generation when runtime-only conditions change', async () => {
    await fixture(async (root) => {
      const directory = path.join(root, 'node_modules/condition-library');
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, 'package.json'),
        JSON.stringify({
          name: 'condition-library',
          exports: { 'aot-test': './custom.cjs', default: './default.cjs' },
        }),
      );
      for (const value of ['custom', 'default'])
        await writeFile(path.join(directory, `${value}.cjs`), `module.exports = "${value}";`);
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import {createRequire} from 'node:module';
        const runtimeRequire = createRequire(import.meta.url);
        export const Configuration = {type: 'string', const: runtimeRequire('condition-library')};
      `,
      );
      const code = `
        import assert from 'node:assert/strict';
        import {readFile} from 'node:fs/promises';
        import {rolldown} from ${JSON.stringify(import.meta.resolve('rolldown'))};
        import {jsonSchemaAot} from ${JSON.stringify(new URL('../../dist/rolldown/index.mjs', import.meta.url).href)};
        const root = ${JSON.stringify(root)};
        const adapter = jsonSchemaAot({
          entry: root + '/authoring/index.ts',
          outputDirectory: root + '/generated',
          temporaryDirectory: root + '/.build',
        });
        async function build() {
          const bundle = await rolldown({input: root + '/index.ts', plugins: [adapter]});
          try { await bundle.generate({format: 'esm'}); } finally { await bundle.close(); }
          return JSON.parse(await readFile(root + '/generated/json-schemas/Configuration.json', 'utf8')).const;
        }
        assert.equal(await build(), 'default');
        process.env.NODE_OPTIONS = '--conditions=aot-test';
        assert.equal(await build(), 'custom');
      `;
      await execute(process.execPath, ['--input-type=module', '--eval', code], {
        timeout: 20_000,
        env: { ...process.env, NODE_OPTIONS: '' },
      });
    });
  });

  it.each([
    // Flag spellings, repetition, and quoting are covered by node-options.spec.mts.
    { name: 'CLI', arguments: ['--conditions=aot-test'], environment: '' },
    { name: 'environment', arguments: [], environment: '--conditions=aot-test' },
    { name: 'default conditions', arguments: [], environment: '' },
  ])('aligns bundled and worker package exports ($name)', async ({ name, arguments: arguments_, environment }) => {
    await fixture(async (root) => {
      const directory = path.join(root, 'node_modules/condition-library');
      const kindDirectory = path.join(root, 'node_modules/kind-library');
      await mkdir(directory, { recursive: true });
      await mkdir(kindDirectory);
      await writeFile(
        path.join(directory, 'package.json'),
        JSON.stringify({
          name: 'condition-library',
          exports: { 'aot-test': './custom.cjs', default: './default.cjs' },
        }),
      );
      for (const value of ['custom', 'default'])
        await writeFile(path.join(directory, `${value}.cjs`), `module.exports = "${value}";`);
      await writeFile(
        path.join(kindDirectory, 'package.json'),
        JSON.stringify({
          name: 'kind-library',
          exports: { node: { import: './esm.cjs', require: './cjs.cjs' }, default: './wrong.cjs' },
        }),
      );
      for (const value of ['esm', 'cjs', 'wrong'])
        await writeFile(path.join(kindDirectory, `${value}.cjs`), `module.exports = "${value}";`);
      await writeFile(path.join(root, 'consumer.cjs'), 'module.exports = require("kind-library");');
      const entry = path.join(root, 'authoring/index.mjs');
      await writeFile(
        entry,
        `
        import {createRequire} from 'node:module';
        import selected from 'condition-library';
        import esm from 'kind-library';
        import cjs from '../consumer.cjs';
        const runtimeRequire = createRequire(import.meta.url);
        export const Configuration = {
          type: 'object',
          properties: {
            static: {const: selected},
            runtime: {const: runtimeRequire('condition-library')},
            esm: {const: esm},
            cjs: {const: cjs},
          },
        };
      `,
      );
      const code = `
        import assert from 'node:assert/strict';
        import {readFile} from 'node:fs/promises';
        import {rolldown} from ${JSON.stringify(import.meta.resolve('rolldown'))};
        import {jsonSchemaAot} from ${JSON.stringify(new URL('../../dist/rolldown/index.mjs', import.meta.url).href)};
        import {Configuration} from ${JSON.stringify(pathToFileURL(entry).href)};
        const output = ${JSON.stringify(path.join(root, 'generated'))};
        const bundle = await rolldown({
          input: ${JSON.stringify(path.join(root, 'index.ts'))},
          plugins: [jsonSchemaAot({
            entry: ${JSON.stringify(entry)},
            outputDirectory: output,
            temporaryDirectory: ${JSON.stringify(path.join(root, '.build'))},
          })],
        });
        try { await bundle.generate({format: 'esm'}); } finally { await bundle.close(); }
        const generated = JSON.parse(await readFile(output + '/json-schemas/Configuration.json', 'utf8'));
        assert.deepEqual(generated.properties, Configuration.properties);
      `;
      await execute(process.execPath, [...arguments_, '--input-type=module', '--eval', code], {
        timeout: 20_000,
        env: { ...process.env, NODE_OPTIONS: environment },
      });
      const generated = JSON.parse(
        await readFile(path.join(root, 'generated/json-schemas/Configuration.json'), 'utf8'),
      );
      expect(generated.properties).toEqual({
        static: { const: name === 'default conditions' ? 'default' : 'custom' },
        runtime: { const: name === 'default conditions' ? 'default' : 'custom' },
        esm: { const: 'esm' },
        cjs: { const: 'cjs' },
      });
    });
  });
});
