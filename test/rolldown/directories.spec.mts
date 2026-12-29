import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { assertSafeDirectories, createStagingDirectory } from '../../src/directories.mjs';

async function withRoot(check: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-directories-'));
  try {
    await mkdir(path.join(root, 'authoring'));
    await writeFile(path.join(root, 'authoring/index.ts'), 'export {};');
    await check(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('generation directory ownership', () => {
  it('creates staging beside an output whose parent is missing', async () => {
    await withRoot(async (root) => {
      const output = path.join(root, 'missing/generated');
      const staging = await createStagingDirectory(output);
      expect(await readdir(path.dirname(output))).toEqual([path.basename(staging)]);
      await assertSafeDirectories(output, staging, [path.join(root, 'authoring/index.ts')]);
    });
  });

  it.each([
    { output: 'generated', temporary: 'generated' },
    { output: 'generated', temporary: 'generated/work' },
    { output: 'generated/result', temporary: 'generated' },
  ])('rejects overlapping output and staging trees ($output, $temporary)', async ({ output, temporary }) => {
    await withRoot(async (root) => {
      await expect(assertSafeDirectories(path.join(root, output), path.join(root, temporary), [])).rejects.toThrow(
        'must not overlap',
      );
    });
  });

  it.each(['output', 'staging'] as const)('rejects a %s tree containing an authored input', async (kind) => {
    await withRoot(async (root) => {
      const directory = path.join(root, 'authoring');
      const other = path.join(root, 'other');
      const [output, temporary] = kind === 'output' ? [directory, other] : [other, directory];
      await expect(assertSafeDirectories(output, temporary, [path.join(directory, 'index.ts')])).rejects.toThrow(
        'authored input',
      );
    });
  });

  it('rejects an output alias that resolves to authored files', async () => {
    await withRoot(async (root) => {
      const alias = path.join(root, 'output-alias');
      await symlink(path.join(root, 'authoring'), alias, 'dir');
      await expect(
        assertSafeDirectories(alias, path.join(root, '.build'), [path.join(root, 'authoring/index.ts')]),
      ).rejects.toThrow('authored input');
    });
  });

  it('rejects an authored symlink stored inside the output even when it points outside', async () => {
    await withRoot(async (root) => {
      const shared = path.join(root, 'shared.ts');
      const output = path.join(root, 'generated');
      await writeFile(shared, 'export {};');
      await mkdir(output);
      await symlink(shared, path.join(output, 'index.ts'));
      await expect(
        assertSafeDirectories(output, path.join(root, '.build'), [path.join(output, 'index.ts')]),
      ).rejects.toThrow('authored input');
    });
  });

  it.each([
    { link: 'generated/staging-link', output: 'generated', temporary: 'generated/staging-link' },
    { link: 'staging/output-link', output: 'staging/output-link', temporary: 'staging' },
  ])('rejects lexical overlap through an outward symlink ($link)', async (layout) => {
    await withRoot(async (root) => {
      await mkdir(path.join(root, path.dirname(layout.link)));
      await mkdir(path.join(root, 'external'));
      await symlink(path.join(root, 'external'), path.join(root, layout.link), 'dir');
      await expect(
        assertSafeDirectories(path.join(root, layout.output), path.join(root, layout.temporary), []),
      ).rejects.toThrow('must not overlap');
    });
  });

  it('detects overlapping missing directories through a dangling symlink without creating them', async () => {
    await withRoot(async (root) => {
      await symlink(path.join(root, 'generated'), path.join(root, 'alias'), 'dir');
      await expect(
        assertSafeDirectories(path.join(root, 'alias/result'), path.join(root, 'generated'), []),
      ).rejects.toThrow('must not overlap');
      expect((await readdir(root)).sort()).toEqual(['alias', 'authoring']);
    });
  });
});
