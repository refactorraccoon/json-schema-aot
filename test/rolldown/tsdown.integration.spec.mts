import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'tsdown';
import { expect, it } from 'vitest';

import { jsonSchemaAot } from '../../dist/rolldown/index.mjs';

const execute = promisify(execFile);

// The dual-format build covers both the ESM pipeline and tsdown's separate CJS declaration pipeline.
it('regenerates runtime, declarations, and portable assets in dual-format tsdown watch mode', async () => {
  const formats = ['esm', 'cjs'] as const;
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-tsdown-'));
  let bundles: Awaited<ReturnType<typeof build>> = [];
  let completed = 0;
  let notify: (() => void) | undefined;
  const cancellation = new AbortController();
  async function waitForBuild(target: number) {
    while (completed < target) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for tsdown build')), 12_000);
        notify = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
  try {
    const helper = path.join(root, 'helper.ts');
    await writeFile(helper, 'export const values = ["initial"];\n');
    await writeFile(
      path.join(root, 'schemas.ts'),
      `
      import { values } from './helper.ts';
      export const Configuration = { type: 'string', enum: values };
    `,
    );
    await writeFile(
      path.join(root, 'index.ts'),
      `
      export { validator } from './generated/Configuration.mjs';
      export type { Configuration } from './generated/Configuration.mjs';
    `,
    );
    await writeFile(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ESNext', strict: true },
        include: ['*.ts', 'generated/*.d.mts'],
      }),
    );
    const adapter = jsonSchemaAot({
      entry: path.join(root, 'schemas.ts'),
      outputDirectory: path.join(root, 'generated'),
      temporaryDirectory: path.join(root, '.build'),
      signal: cancellation.signal,
    });
    bundles = await build({
      config: false,
      cwd: root,
      entry: ['index.ts'],
      outDir: 'dist',
      format: [...formats],
      dts: { cjsReexport: false },
      watch: true,
      clean: false,
      exports: false,
      report: false,
      logLevel: 'silent',
      inputOptions(options) {
        options.plugins = [options.plugins, adapter];
      },
      copy: [{ from: 'generated/json-schemas/*.json', to: 'dist/json-schemas' }],
      hooks: {
        'build:done': () => {
          completed++;
          notify?.();
        },
      },
    });
    async function checkOutputs(value: string) {
      for (const format of formats) {
        const extension = format === 'esm' ? 'mjs' : 'cjs';
        const declaration = format === 'esm' ? 'mts' : 'cts';
        expect(await readFile(path.join(root, `dist/index.d.${declaration}`), 'utf8')).toContain(value);
        const file = path.join(root, `dist/index.${extension}`);
        const code =
          format === 'esm'
            ? `const {validator} = await import(${JSON.stringify(pathToFileURL(file).href)});`
            : `const runtime = (await import('node:module')).createRequire(import.meta.url)(${JSON.stringify(file)}); const validator = runtime.validator;`;
        await execute(process.execPath, [
          '--disallow-code-generation-from-strings',
          '--input-type=module',
          '--eval',
          `${code} if (validator['~standard'].validate(${JSON.stringify(value)}).issues) process.exit(1);`,
        ]);
      }
      expect(await readFile(path.join(root, 'dist/json-schemas/Configuration.json'), 'utf8')).toContain(value);
    }
    await waitForBuild(formats.length);
    await checkOutputs('initial');
    const after = completed;
    await writeFile(helper, 'export const values = ["updated"];\n');
    await waitForBuild(after + formats.length);
    await checkOutputs('updated');
  } finally {
    cancellation.abort();
    for (const bundle of bundles) await bundle[Symbol.asyncDispose]();
    await rm(root, { recursive: true, force: true });
  }
});
