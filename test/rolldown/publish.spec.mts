import { mkdir, mkdtemp, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createStagingDirectory } from '../../src/directories.mjs';
import type { DirectoryPaths } from '../../src/replace-directory.mjs';
import { publishArtifacts } from '../../src/rolldown/publish.mjs';

async function withLayout(
  check: (layout: { root: string; paths: DirectoryPaths; input: string }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-publish-'));
  const output = path.join(root, 'generated');
  const input = path.join(root, 'authoring/index.ts');
  try {
    const staging = await createStagingDirectory(output);
    await mkdir(path.dirname(input));
    await writeFile(input, 'export {};');
    await check({
      root,
      input,
      paths: {
        prepared: path.join(staging, 'prepared'),
        output,
        backup: path.join(staging, 'previous'),
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function recording() {
  const installed: DirectoryPaths[] = [];
  return {
    installed,
    install: async (paths: DirectoryPaths) => {
      installed.push(paths);
    },
  };
}

describe('artifact publication', () => {
  it('installs current artifacts and retries stale ones without installing', async () => {
    await withLayout(async ({ paths, input }) => {
      for (const isCurrent of [true, false]) {
        const { installed, install } = recording();
        const options = { signal: new AbortController().signal, areInputsCurrent: async () => isCurrent };
        await expect(publishArtifacts(paths, [input], options, install)).resolves.toBe(
          isCurrent ? 'published' : 'retry',
        );
        expect(installed).toEqual(isCurrent ? [paths] : []);
      }
    });
  });

  it('does not check freshness or install when already cancelled', async () => {
    await withLayout(async ({ paths, input }) => {
      const cancellation = new AbortController();
      cancellation.abort();
      const { installed, install } = recording();
      let isFreshnessChecked = false;
      await expect(
        publishArtifacts(
          paths,
          [input],
          {
            signal: cancellation.signal,
            areInputsCurrent: async () => {
              isFreshnessChecked = true;
              return true;
            },
          },
          install,
        ),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(isFreshnessChecked).toBe(false);
      expect(installed).toEqual([]);
    });
  });

  it('does not install when cancelled during the final freshness check', async () => {
    await withLayout(async ({ paths, input }) => {
      const cancellation = new AbortController();
      const { installed, install } = recording();
      const areInputsCurrent = async () => {
        cancellation.abort();
        return true;
      };
      await expect(
        publishArtifacts(paths, [input], { signal: cancellation.signal, areInputsCurrent }, install),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(installed).toEqual([]);
    });
  });

  it('does not install when the output parent is retargeted away from staging', async () => {
    await withLayout(async ({ root, paths, input }) => {
      const alias = path.join(root, 'alias');
      const otherParent = path.join(root, 'other');
      await mkdir(otherParent);
      await symlink(root, alias, 'dir');
      const output = path.join(alias, 'generated');
      await unlink(alias);
      await symlink(otherParent, alias, 'dir');
      const { installed, install } = recording();
      await expect(
        publishArtifacts(
          { ...paths, output },
          [input],
          { signal: new AbortController().signal, areInputsCurrent: async () => true },
          install,
        ),
      ).rejects.toThrow('staging directory must be beside the output directory');
      expect(await readlink(alias)).toBe(otherParent);
      expect(installed).toEqual([]);
    });
  });
});
