import { mkdir, mkdtemp, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DirectoryPaths } from '../../src/replace-directory.mjs';
import { publishArtifacts } from '../../src/rolldown/publish.mjs';
import type { PublicationOperations } from '../../src/rolldown/publish.mjs';

async function withLayout(
  check: (layout: { root: string; paths: DirectoryPaths; temporary: string; input: string }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-publish-'));
  const temporary = path.join(root, '.build');
  const input = path.join(root, 'authoring/index.ts');
  try {
    await mkdir(path.dirname(input));
    await writeFile(input, 'export {};');
    await check({
      root,
      temporary,
      input,
      paths: {
        prepared: path.join(temporary, 'prepared'),
        output: path.join(root, 'generated'),
        backup: path.join(temporary, 'previous'),
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function recording(createParent: PublicationOperations['createParent'] = async () => {}) {
  const installed: DirectoryPaths[] = [];
  const operations: PublicationOperations = {
    createParent,
    install: async (paths) => {
      installed.push(paths);
    },
  };
  return { installed, operations };
}

describe('artifact publication', () => {
  it('installs current artifacts and retries stale ones without installing', async () => {
    await withLayout(async ({ paths, temporary, input }) => {
      for (const isCurrent of [true, false]) {
        const { installed, operations } = recording();
        const options = { signal: new AbortController().signal, areInputsCurrent: async () => isCurrent };
        await expect(publishArtifacts(paths, temporary, [input], options, operations)).resolves.toBe(
          isCurrent ? 'published' : 'retry',
        );
        expect(installed).toEqual(isCurrent ? [paths] : []);
      }
    });
  });

  it('does not check freshness or install when cancelled after directory validation', async () => {
    await withLayout(async ({ paths, temporary, input }) => {
      const cancellation = new AbortController();
      const { installed, operations } = recording(async () => cancellation.abort());
      let isFreshnessChecked = false;
      await expect(
        publishArtifacts(
          paths,
          temporary,
          [input],
          {
            signal: cancellation.signal,
            areInputsCurrent: async () => {
              isFreshnessChecked = true;
              return true;
            },
          },
          operations,
        ),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(isFreshnessChecked).toBe(false);
      expect(installed).toEqual([]);
    });
  });

  it('does not install when cancelled during the final freshness check', async () => {
    await withLayout(async ({ paths, temporary, input }) => {
      const cancellation = new AbortController();
      const { installed, operations } = recording();
      const areInputsCurrent = async () => {
        cancellation.abort();
        return true;
      };
      await expect(
        publishArtifacts(paths, temporary, [input], { signal: cancellation.signal, areInputsCurrent }, operations),
      ).rejects.toHaveProperty('name', 'AbortError');
      expect(installed).toEqual([]);
    });
  });

  it('rechecks directory ownership after preparing the output parent', async () => {
    await withLayout(async ({ root, paths, temporary, input }) => {
      const alias = path.join(root, 'alias');
      await mkdir(path.join(root, 'safe'));
      await symlink(path.join(root, 'safe'), alias, 'dir');
      // Retarget the output's parent at authored files once it has been prepared.
      const { installed, operations } = recording(async () => {
        await unlink(alias);
        await symlink(path.dirname(input), alias, 'dir');
      });
      const output = path.join(alias, path.basename(input));
      await expect(
        publishArtifacts(
          { ...paths, output },
          temporary,
          [input],
          { signal: new AbortController().signal, areInputsCurrent: async () => true },
          operations,
        ),
      ).rejects.toThrow('authored input');
      expect(await readlink(alias)).toBe(path.dirname(input));
      expect(installed).toEqual([]);
    });
  });
});
