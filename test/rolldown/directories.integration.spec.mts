import { mkdir, readFile, readdir, readlink, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { rolldown } from 'rolldown';
import { describe, expect, it } from 'vitest';

import { blockingEntry, build, fileSignal, fixture, plugin, release } from './fixtures.mjs';

describe('Schema generation directory ownership', () => {
  it('rejects an output containing the schema entry without changing authored files', async () => {
    await fixture(async (root) => {
      const entry = path.join(root, 'authoring/index.ts');
      const before = await readFile(entry, 'utf8');
      const adapter = plugin(root, { outputDirectory: path.join(root, 'authoring') });
      await expect(build(root, adapter)).rejects.toThrow('authored input');
      expect(await readFile(entry, 'utf8')).toBe(before);
      expect(await readdir(path.join(root, 'authoring'))).toEqual(['index.ts']);
    });
  });

  it('protects imported authoring modules before promotion', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'definitions');
      await mkdir(output);
      const helper = path.join(output, 'helper.ts');
      const source = 'export const definition = { type: "string" };';
      await writeFile(helper, source);
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { definition } from '../definitions/helper.ts';
        export const Configuration = definition;
      `,
      );
      await expect(build(root, plugin(root, { outputDirectory: output }))).rejects.toThrow('authored input');
      expect(await readFile(helper, 'utf8')).toBe(source);
      expect(await readdir(output)).toEqual(['helper.ts']);
    });
  });

  it.each([
    { kind: 'relative', directory: 'generated', specifier: '../generated/helper' },
    { kind: 'directory', directory: 'generated', specifier: '../generated/alias/helper' },
    { kind: 'package', directory: 'node_modules', specifier: 'schema-library' },
  ])('protects transitive $kind aliases inside generation trees', async ({ kind, directory, specifier }) => {
    await fixture(async (root) => {
      const target = path.join(root, 'shared');
      const unsafe = path.join(root, directory);
      await mkdir(target);
      await mkdir(unsafe);
      const source = 'export const definition = { type: "string" };';
      await writeFile(path.join(target, 'helper.ts'), source);
      await writeFile(path.join(target, 'package.json'), '{"name":"schema-library","exports":"./helper.ts"}');
      const link = path.join(
        unsafe,
        kind === 'relative' ? 'helper.ts' : kind === 'package' ? 'schema-library' : 'alias',
      );
      const destination = kind === 'relative' ? path.join(target, 'helper.ts') : target;
      await symlink(destination, link, kind === 'relative' ? 'file' : 'dir');
      await writeFile(path.join(unsafe, 'keep.txt'), 'untouched');
      await writeFile(
        path.join(root, 'authoring/index.ts'),
        `
        import { definition } from ${JSON.stringify(specifier)};
        export const Configuration = definition;
      `,
      );
      // Check both trees using the same layout; neither rejection may remove aliases.
      for (const options of [
        { outputDirectory: unsafe },
        { outputDirectory: path.join(root, 'safe-output'), temporaryDirectory: unsafe },
      ]) {
        await expect(build(root, plugin(root, options))).rejects.toThrow('authored input');
        expect(await readlink(link)).toBe(destination);
        expect(await readFile(path.join(target, 'helper.ts'), 'utf8')).toBe(source);
        expect(await readFile(path.join(unsafe, 'keep.txt'), 'utf8')).toBe('untouched');
        expect(await readdir(unsafe)).toHaveLength(2);
      }
    });
  });

  it('protects a consumer entry reached through a symlink', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'consumer');
      await mkdir(output);
      await rename(path.join(root, 'index.ts'), path.join(output, 'main.ts'));
      await symlink(path.join(output, 'main.ts'), path.join(root, 'index.ts'));
      const before = await readFile(path.join(output, 'main.ts'), 'utf8');
      await expect(build(root, plugin(root, { outputDirectory: output }))).rejects.toThrow('authored input');
      expect(await readFile(path.join(output, 'main.ts'), 'utf8')).toBe(before);
    });
  });

  it('resolves consumer entries against the host build working directory', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'consumer');
      await mkdir(output);
      const entry = path.join(output, 'main.ts');
      const source = 'export const value = 1;';
      await writeFile(entry, source);
      const bundle = await rolldown({
        cwd: root,
        input: 'consumer/main.ts',
        plugins: [plugin(root, { outputDirectory: output })],
      });
      try {
        await expect(bundle.generate({ format: 'esm' })).rejects.toThrow('authored input');
        expect(await readFile(entry, 'utf8')).toBe(source);
      } finally {
        await bundle.close();
      }
    });
  });

  it('protects an authored entry symlink stored inside the output', async () => {
    await fixture(async (root) => {
      const directory = path.join(root, 'authoring');
      const entry = path.join(directory, 'index.ts');
      const shared = path.join(root, 'shared/index.ts');
      await mkdir(path.dirname(shared));
      await rename(entry, shared);
      await symlink(shared, entry);
      const before = await readFile(shared, 'utf8');
      const adapter = plugin(root, { outputDirectory: directory });

      await expect(build(root, adapter)).rejects.toThrow('authored input');

      expect(await readlink(entry)).toBe(shared);
      expect(await readFile(entry, 'utf8')).toBe(before);
      expect(await readFile(shared, 'utf8')).toBe(before);
      expect(await readdir(directory)).toEqual(['index.ts']);
      await expect(readdir(path.join(root, '.build'))).rejects.toHaveProperty('code', 'ENOENT');
    });
  });

  it('rechecks output aliases before promotion', async () => {
    await fixture(async (root) => {
      const output = path.join(root, 'generated');
      const alias = path.join(root, 'output-alias');
      await mkdir(output);
      await writeFile(path.join(output, 'keep.txt'), 'untouched');
      await symlink(output, alias, 'dir');
      const entry = path.join(root, 'authoring/index.ts');
      const source = blockingEntry(root, "export const Configuration = {type: 'string'};");
      await writeFile(entry, source);
      const started = fileSignal(root, 'started');
      const cancellation = new AbortController();
      const result = expect(
        build(
          root,
          plugin(root, {
            outputDirectory: alias,
            signal: cancellation.signal,
          }),
        ),
      ).rejects.toThrow('authored input');
      try {
        await started.ready;
        await unlink(alias);
        await symlink(path.join(root, 'authoring'), alias, 'dir');
        await release(root);
        await result;
        expect(await readFile(entry, 'utf8')).toBe(source);
        expect(await readFile(path.join(output, 'keep.txt'), 'utf8')).toBe('untouched');
      } finally {
        started.close();
        cancellation.abort();
        await result;
      }
    });
  });

  it.each(['watch', 'config'] as const)('protects %s metadata stored under output', async (kind) => {
    await fixture(async (root) => {
      const output = path.join(root, 'metadata');
      await mkdir(output);
      const file = path.join(output, 'settings.json');
      const contents = '{}\n';
      await writeFile(file, contents);
      const options = kind === 'watch' ? { watchFiles: [file] } : { tsconfig: file };
      await expect(build(root, plugin(root, { ...options, outputDirectory: output }))).rejects.toThrow(
        'authored input',
      );
      expect(await readFile(file, 'utf8')).toBe(contents);
    });
  });
});
