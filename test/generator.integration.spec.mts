import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { generateArtifacts } from '../src/index.mjs';
import type { GenerateOptions } from '../src/index.mjs';
import { DirectoryRecoveryError } from '../src/replace-directory.mjs';

const execute = promisify(execFile);
// TypeScript 7's package exports do not include `bin/tsc`.
const typescriptPackage = fileURLToPath(import.meta.resolve('typescript/package.json'));
const typescriptCompiler = path.join(path.dirname(typescriptPackage), 'bin/tsc');

async function fixture(
  run: (
    root: string,
    options: GenerateOptions & { outputDirectory: string; temporaryDirectory: string },
  ) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-'));
  const options = { outputDirectory: path.join(root, 'generated'), temporaryDirectory: path.join(root, 'temporary') };
  try {
    await run(root, options);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('portable AOT artifacts', () => {
  it('generates into a new directory without an explicit temporary directory', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'nested/generated');
      await generateArtifacts({ Configuration: { type: 'string' } }, { outputDirectory: pathToFileURL(output) });
      const result = await readFile(path.join(output, 'json-schemas/Configuration.json'), 'utf8');
      expect(JSON.parse(result).type).toBe('string');
    });
  });

  it('preserves opaque JSON keys and does not freeze authored inputs', async () => {
    await fixture(async (_root, options) => {
      const schema = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}');
      await generateArtifacts({ OpaqueSchema: schema }, options);
      const values = await import(pathToFileURL(path.join(options.outputDirectory, 'schema-values.mjs')).href);
      expect(Object.hasOwn(values.OpaqueSchema.properties, '__proto__')).toBe(true);
      expect(values.OpaqueSchema).toEqual(schema);
      expect(Object.isFrozen(values.OpaqueSchema.properties.__proto__)).toBe(true);
      expect(Object.isFrozen(schema.properties)).toBe(false);
    });
  });

  it('runs without installed dependencies or runtime code generation and preserves per-call issues', async () => {
    await fixture(async (root, options) => {
      await generateArtifacts(
        {
          Configuration: {
            type: 'object',
            title: 'A display title, not the exported type name',
            properties: {
              'a/b~c': { type: 'string', minLength: 2, description: 'A documented field.' },
              count: { type: 'integer', default: 1 },
            },
            required: ['a/b~c'],
            additionalProperties: false,
          },
        },
        options,
      );
      const { validator, fields } = await import(
        pathToFileURL(path.join(options.outputDirectory, 'Configuration.mjs')).href
      );
      expect(fields).toEqual(['a/b~c', 'count']);
      const input = { 'a/b~c': 'ok' };
      expect(validator['~standard'].validate(input).value).toBe(input);
      expect(input).toEqual({ 'a/b~c': 'ok' });
      const first = validator['~standard'].validate({});
      expect(first.issues[0].path).toEqual(['a/b~c']);
      const snapshot = structuredClone(first);
      expect(validator['~standard'].validate({ 'a/b~c': 2 }).issues).toBeDefined();
      expect(first).toEqual(snapshot);
      expect(validator['~standard'].validate({ 'a/b~c': 'ok', count: '1' }).issues).toBeDefined();
      expect(await readFile(path.join(options.outputDirectory, 'Configuration.d.mts'), 'utf8')).toContain(
        'A documented field.',
      );
      await writeFile(
        path.join(root, 'consumer.mjs'),
        `
        import { validator } from './generated/Configuration.mjs';
        import { Configuration } from './generated/schema-values.mjs';
        if (!Object.isFrozen(Configuration.properties)) throw new Error('Schema is mutable');
        if (validator['~standard'].validate({ 'a/b~c': 'ok' }).issues) throw new Error('Validation failed');
      `,
      );
      await execute(process.execPath, ['--disallow-code-generation-from-strings', 'consumer.mjs'], { cwd: root });
      const standardTypes = fileURLToPath(new URL('index.d.ts', import.meta.resolve('@standard-schema/spec')));
      await writeFile(
        path.join(root, 'consumer.mts'),
        `
        import type { StandardSchemaV1 } from '${standardTypes}';
        import { validator } from './generated/Configuration.mjs';
        import type { Configuration } from './generated/Configuration.mjs';
        const standard: StandardSchemaV1<Configuration, Configuration> = validator;
        void standard;
        const result = validator['~standard'].validate({});
        if (!result.issues) {
          const value: Configuration = result.value;
          const text: string = value['a/b~c'];
          void text;
        }
      `,
      );
      await execute(
        process.execPath,
        [
          typescriptCompiler,
          '--noEmit',
          '--strict',
          '--module',
          'nodenext',
          '--target',
          'es2022',
          '--skipLibCheck',
          'consumer.mts',
        ],
        { cwd: root },
      );
      expect(await readdir(options.temporaryDirectory)).toEqual([]);
    });
  });

  it('supports custom filenames, boolean schemas, local references, and formatted strings', async () => {
    await fixture(async (_root, options) => {
      await generateArtifacts(
        {
          Configuration: {
            type: 'object',
            $defs: { email: { type: 'string', format: 'email' } },
            properties: { email: { $ref: '#/$defs/email' } },
          },
          Anything: true,
          Nothing: false,
        },
        { ...options, fileNames: { Configuration: 'data-in' }, jsonDirectory: '.' },
      );
      const { validator } = await import(pathToFileURL(path.join(options.outputDirectory, 'data-in.mjs')).href);
      expect(validator['~standard'].validate({ email: 'invalid' }).issues).toBeDefined();
      expect(validator['~standard'].validate({ email: 'user@example.com' }).issues).toBeUndefined();
      const portable = await readFile(path.join(options.outputDirectory, 'Nothing.json'), 'utf8');
      expect(JSON.parse(portable)).toBe(false);
      const anything = await import(pathToFileURL(path.join(options.outputDirectory, 'Anything.mjs')).href);
      const nothing = await import(pathToFileURL(path.join(options.outputDirectory, 'Nothing.mjs')).href);
      expect(anything.validator['~standard'].validate(1)).toEqual({ value: 1 });
      expect(nothing.validator['~standard'].validate(1).issues).toBeDefined();
    });
  });

  it('rejects duplicate artifact file names without replacing working artifacts', async () => {
    // The first schema is bundled before the second name is checked, so this needs the integration tier.
    await fixture(async (_root, options) => {
      await generateArtifacts({ Working: { type: 'string' } }, options);
      const before = await readFile(path.join(options.outputDirectory, 'Working.mjs'), 'utf8');
      await expect(
        generateArtifacts(
          { First: { type: 'string' }, Second: { type: 'string' } },
          { ...options, fileNames: { First: 'shared', Second: 'shared' } },
        ),
      ).rejects.toThrow('Duplicate artifact file name');
      expect(await readFile(path.join(options.outputDirectory, 'Working.mjs'), 'utf8')).toBe(before);
      expect(await readdir(options.temporaryDirectory)).toEqual([]);
    });
  });
});

describe('creation default validation', () => {
  it('accepts valid defaults and does not interpret default values or examples as schemas', async () => {
    const schema = {
      type: 'object',
      properties: {
        capabilities: { type: 'array', items: { type: 'string' }, default: [] },
        metadata: {
          type: 'object',
          additionalProperties: true,
          default: { type: 'integer', default: 'This is data, not an authored default policy' },
          examples: [{ type: 'integer', default: 'Not interpreted either' }],
        },
      },
    };
    await fixture(async (_root, options) => {
      await generateArtifacts({ ExampleSchema: schema }, { ...options, validateDefaults: true });
      const json = JSON.parse(
        await readFile(path.join(options.outputDirectory, 'json-schemas/ExampleSchema.json'), 'utf8'),
      );
      expect(json).toEqual({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...schema });
    });
  });
});

describe('artifact installation recovery', () => {
  it('keeps the staging directory when rollback fails', async () => {
    await fixture(async (_root, options) => {
      await expect(
        generateArtifacts(
          { Example: { type: 'string' } },
          {
            ...options,
            promote: async (paths) => {
              throw new DirectoryRecoveryError(new Error('Install'), new Error('Restore'), paths.backup);
            },
          },
        ),
      ).rejects.toBeInstanceOf(DirectoryRecoveryError);
      // Rollback itself is covered by replace-directory.spec.mts; generation must not clean up the backup.
      expect(await readdir(options.temporaryDirectory)).toHaveLength(1);
    });
  });
});
