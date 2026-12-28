import { symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  aliasTargets,
  blockingEntry,
  build,
  fileSignal,
  fixture,
  plugin,
  release,
  retargetAlias,
  schema,
  startWatch,
} from './fixtures.mjs';

describe('Authoring symlink identities', () => {
  it('keeps relative imports based on canonical modules rather than alias directories', async () => {
    await fixture(async (root) => {
      await aliasTargets(root);
      const alias = path.join(root, 'file-alias.ts');
      await symlink(path.join(root, 'before/index.ts'), alias);
      await writeFile(path.join(root, 'helper.ts'), 'export const definition = {type: "string", enum: ["wrong"]};');
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { definition } from '../file-alias.ts';
        export const Configuration = definition;
      `,
      );
      await build(root);
      expect(JSON.parse(await schema(root)).enum).toEqual(['before']);
    });
  });

  it('evaluates a canonical module only once when imported through multiple aliases', async () => {
    await fixture(async (root) => {
      const shared = path.join(root, 'shared.ts');
      await writeFile(
        shared,
        `
        globalThis.aotCount = (globalThis.aotCount ?? 0) + 1;
        export const count = globalThis.aotCount;
      `,
      );
      for (const name of ['left', 'right']) await symlink(shared, path.join(root, `${name}.ts`));
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { count as left } from '../left.ts';
        import { count as right } from '../right.ts';
        export const Configuration = {type: 'number', const: left + right};
      `,
      );
      await build(root);
      expect(JSON.parse(await schema(root)).const).toBe(2);
    });
  });

  it.each(['file', 'directory'] as const)(
    'rebuilds after a %s alias is retargeted without source edits',
    async (kind) => {
      await fixture(async (root) => {
        const alias = await aliasTargets(root, kind);
        const { watcher, next } = startWatch(root);
        try {
          await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
          expect(JSON.parse(await schema(root)).enum).toEqual(['before']);
          await retargetAlias(root, alias, kind);
          await expect(next()).resolves.toHaveProperty('code', 'BUNDLE_END');
          expect(JSON.parse(await schema(root)).enum).toEqual(['after']);
        } finally {
          await watcher.close();
        }
      });
    },
  );

  it('retries an alias retargeted during generation even when the imported bytes match', async () => {
    await fixture(async (root) => {
      const alias = await aliasTargets(root);
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        blockingEntry(
          root,
          'export const Configuration = definition;',
          "import { definition } from '../alias/index.ts';",
        ),
      );
      const started = fileSignal(root, 'started');
      const cancellation = new AbortController();
      const result = build(root, plugin(root, { signal: cancellation.signal }));
      try {
        await started.ready;
        await retargetAlias(root, alias);
        await release(root);
        await result;
        expect(JSON.parse(await schema(root)).enum).toEqual(['after']);
      } finally {
        started.close();
        cancellation.abort();
        await Promise.allSettled([result]);
      }
    });
  });
});
