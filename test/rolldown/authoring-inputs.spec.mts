import { readFile, rename, symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { authoringInputs } from '../../src/rolldown/authoring-inputs.mjs';
import { aliasTargets, fixture, retargetAlias } from './files.mjs';

describe('authoring input identities', () => {
  it('rediscovers a newly created directory alias after a freshness check', async () => {
    await fixture(async (root) => {
      await aliasTargets(root);
      const watched = new Set<string>();
      const inputs = authoringInputs((file) => watched.add(file));
      const directory = path.join(root, 'before');
      const file = path.join(directory, 'index.ts');
      const canonical = await inputs.resolveFile(file);
      inputs.snapshot(canonical, await readFile(canonical));
      expect(await inputs.areCurrent()).toBe(true);
      expect(watched.has(directory)).toBe(false);

      await rename(directory, path.join(root, 'moved'));
      await symlink(path.join(root, 'after'), directory, 'dir');
      expect(await inputs.resolveFile(file)).toBe(path.join(root, 'after/index.ts'));
      expect(watched.has(directory)).toBe(true);
      expect(await inputs.areCurrent()).toBe(false);
    });
  });

  it('tracks lexical paths, canonical contents, and directory aliases independently', async () => {
    await fixture(async (root) => {
      const alias = await aliasTargets(root);
      const watched = new Set<string>();
      const inputs = authoringInputs((file) => watched.add(file));
      const lexical = path.join(alias, 'index.ts');
      const canonical = await inputs.resolveFile(lexical);
      inputs.snapshot(canonical, await readFile(canonical));
      expect(canonical).toBe(path.join(root, 'before/index.ts'));
      expect(inputs.paths()).toEqual(expect.arrayContaining([lexical, canonical, alias]));
      expect(watched.has(alias)).toBe(true);
      expect(watched.has(lexical)).toBe(true);
      expect(watched.has(canonical)).toBe(true);
      expect(await inputs.areCurrent()).toBe(true);
      await retargetAlias(root, alias);
      expect(await inputs.areCurrent()).toBe(false);
    });
  });
});
