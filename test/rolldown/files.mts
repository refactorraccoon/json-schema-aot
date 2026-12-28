import { watch as watchDirectory } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * Filesystem fixtures shared by unit and integration specs. This module must not
 * import a bundler, so unit specs can use it.
 */

export async function fixture(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-plugin-'));
  try {
    await mkdir(path.join(root, 'authoring'));
    await writeFile(path.join(root, 'helper.ts'), 'export const values = ["first"];\n');
    await writeFile(
      path.join(root, 'authoring/index.ts'),
      `
      import { values } from '../helper.ts';
      export const Configuration = { type: 'string', enum: values };
    `,
    );
    await writeFile(
      path.join(root, 'index.ts'),
      `
      export { validator } from './generated/Configuration.mjs';
    `,
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Authoring source that announces it started by writing `started`, then waits for
 * `release` before running `source`. `prelude` runs before the wait.
 */
export function blockingEntry(root: string, source: string, prelude = ''): string {
  return `
    ${prelude}
    {
      const { readFile, writeFile } = await import('node:fs/promises');
      await writeFile(${JSON.stringify(path.join(root, 'started'))}, 'started');
      while (true) {
        try { await readFile(${JSON.stringify(path.join(root, 'release'))}); break; }
        catch { await new Promise(resolve => setTimeout(resolve, 10)); }
      }
    }
    ${source}
  `;
}

/**
 * Let a `blockingEntry` continue.
 */
export function release(root: string): Promise<void> {
  return writeFile(path.join(root, 'release'), 'release');
}

export function fileSignal(root: string, filename: string) {
  let close!: () => void;
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${filename}`)), 15_000);
    const observer = watchDirectory(root, (_event, name) => {
      if (String(name) !== filename) {
        return;
      }

      clearTimeout(timer);
      resolve();
    });
    close = () => {
      clearTimeout(timer);
      observer.close();
    };
  });
  return { ready, close: () => close() };
}

/**
 * Create `before` and `after` modules with identical entry source but different
 * relative dependencies, and an authoring entry importing `before` through an alias.
 */
export async function aliasTargets(root: string, kind: 'file' | 'directory' = 'directory'): Promise<string> {
  for (const name of ['before', 'after']) {
    const directory = path.join(root, name);
    await mkdir(directory);
    await writeFile(path.join(directory, 'index.ts'), 'export { definition } from "./helper.ts";');
    await writeFile(
      path.join(directory, 'helper.ts'),
      `export const definition = {type: "string", enum: ["${name}"]};`,
    );
  }
  const alias = path.join(root, 'alias');
  await symlink(
    path.join(root, kind === 'file' ? 'before/index.ts' : 'before'),
    alias,
    kind === 'file' ? 'file' : 'dir',
  );
  const specifier = kind === 'file' ? '../alias' : '../alias/index.ts';
  await writeFile(
    path.join(root, 'authoring/index.ts'),
    `
    import { definition } from ${JSON.stringify(specifier)};
    export const Configuration = definition;
  `,
  );
  return alias;
}

/**
 * Atomically point an alias created by `aliasTargets` at `after`.
 */
export async function retargetAlias(
  root: string,
  alias: string,
  kind: 'file' | 'directory' = 'directory',
): Promise<void> {
  const replacement = path.join(root, 'replacement');
  await symlink(
    path.join(root, kind === 'file' ? 'after/index.ts' : 'after'),
    replacement,
    kind === 'file' ? 'file' : 'dir',
  );
  await rename(replacement, alias);
}
