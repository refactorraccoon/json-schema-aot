import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { generateArtifacts } from '../src/index.mjs';

// Defaults are validated before any validator is bundled, so these stay in the unit tier.
describe('creation default validation', () => {
  it.each([
    { type: 'integer', default: 'not-an-integer' },
    { type: 'array', items: { type: 'string' }, default: [1] },
    {
      type: 'object',
      properties: { count: { type: 'integer', default: 1 } },
      required: ['count'],
      default: {},
    },
    {
      type: 'object',
      properties: { values: { type: 'array', items: { type: 'string' }, default: [1] } },
    },
    {
      type: 'array',
      items: { type: 'object', properties: { count: { type: 'integer', default: 'invalid' } } },
    },
    {
      type: 'object',
      $defs: { Positive: { type: 'integer', minimum: 1 } },
      properties: { 'a/b~c#%': { $ref: '#/$defs/Positive', default: 0 } },
    },
  ])('rejects invalid authored defaults without replacing working artifacts: %j', async (schema) => {
    const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-defaults-'));
    const outputDirectory = path.join(root, 'generated');
    try {
      await mkdir(outputDirectory);
      await writeFile(path.join(outputDirectory, 'previous'), 'working output');
      await expect(
        generateArtifacts({ ExampleSchema: schema }, { outputDirectory, validateDefaults: true }),
      ).rejects.toThrow('Invalid creation default at ExampleSchema');
      expect(await readFile(path.join(outputDirectory, 'previous'), 'utf8')).toBe('working output');
      expect(await readdir(root)).toEqual(['generated']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
