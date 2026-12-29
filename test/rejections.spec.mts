import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { generateArtifacts } from '../src/index.mjs';
import type { GenerateOptions } from '../src/index.mjs';

/*
 * Every case here fails before a validator is bundled, so these stay in the unit
 * tier. Existing output is written directly rather than generated for the same reason.
 */
async function expectRejected(
  schemas: Record<string, object | boolean>,
  options: Partial<GenerateOptions>,
  message?: string | RegExp,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-rejections-'));
  const outputDirectory = path.join(root, 'generated');
  const temporaryDirectory = path.join(root, 'temporary');
  try {
    await mkdir(outputDirectory);
    await writeFile(path.join(outputDirectory, 'previous'), 'working output');
    await expect(generateArtifacts(schemas, { outputDirectory, temporaryDirectory, ...options })).rejects.toThrow(
      message,
    );
    expect(await readdir(outputDirectory)).toEqual(['previous']);
    expect(await readFile(path.join(outputDirectory, 'previous'), 'utf8')).toBe('working output');
    // Option validation may fail before the staging directory exists.
    expect(await readdir(temporaryDirectory).catch(() => [])).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('unsupported schemas', () => {
  it.each([
    { type: 'string', default: undefined },
    { type: 'string', examples: [NaN] },
    { type: 'string', custom: () => true },
    { $async: true, type: 'string' },
    { type: 'string', unknownKeyword: true },
    { $ref: '#/$defs/Missing' },
  ])('rejects %j without replacing working artifacts', async (schema) => {
    await expectRejected({ Broken: schema }, {});
  });
});

describe('schema references', () => {
  it.each(['Other', './other.json', 'https://example.com/other.json'])(
    'rejects a nested $ref to %s without replacing working artifacts',
    async (ref) => {
      await expectRejected(
        { Configuration: { $defs: { Nested: { $ref: ref } } }, Other: { type: 'string' } },
        {},
        'Use a fragment within the same schema',
      );
    },
  );
});

describe('artifact naming', () => {
  it.each(['configuration', 'Data_In', 'Version2beta'])('rejects the non-PascalCase schema name %s', async (name) => {
    await expectRejected({ [name]: { type: 'string' } }, {}, 'PascalCase');
  });

  it.each(['../escape', 'data.in', ''])('rejects the invalid file name %j', async (fileName) => {
    await expectRejected(
      { Configuration: { type: 'string' } },
      { fileNames: { Configuration: fileName } },
      'file name',
    );
  });

  it.each(['nested/schemas', '..', ''])('rejects the JSON directory %j', async (jsonDirectory) => {
    await expectRejected({ Configuration: { type: 'string' } }, { jsonDirectory }, 'JSON directory');
  });
});
