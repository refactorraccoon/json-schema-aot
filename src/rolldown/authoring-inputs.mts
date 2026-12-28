import { readlink, realpath } from 'node:fs/promises';
import path from 'node:path';

import { areInputsCurrent, digest } from './inputs.mjs';

/**
 * Keep lexical resolver paths alongside canonical module IDs. Content alone cannot
 * detect a symlink retargeted to identical source with different relative imports.
 */
export function authoringInputs(watchFile: (file: string) => void) {
  const contents = new Map<string, string>();
  const identities = new Map<string, string>();
  const ancestorChecks = new Map<string, Promise<void>>();
  let isChanged = false;

  function snapshot(file: string, bytes: Uint8Array): void {
    const hash = digest(bytes);
    const previous = contents.get(file);
    if (previous !== undefined && previous !== hash) isChanged = true;
    else contents.set(file, hash);
  }

  function identity(file: string, canonical: string): void {
    watchFile(file);
    const previous = identities.get(file);
    if (previous !== undefined && previous !== canonical) isChanged = true;
    else identities.set(file, canonical);
  }

  function watchAncestors(directory: string): Promise<void> {
    const previous = ancestorChecks.get(directory);
    if (previous) return previous;
    const checking = (async () => {
      try {
        await readlink(directory);
        identity(directory, await realpath(directory));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EINVAL')) throw error;
      }
      const parent = path.dirname(directory);
      if (parent !== directory) await watchAncestors(parent);
    })();
    // Share in-flight checks as well as completed ones across concurrent resolves.
    ancestorChecks.set(directory, checking);
    return checking;
  }

  async function resolveFile(file: string): Promise<string> {
    const lexical = path.resolve(file);
    const canonical = await realpath(lexical);
    identity(lexical, canonical);
    watchFile(canonical);
    // Watch directory aliases too: replacing one must invalidate its descendants.
    await watchAncestors(path.dirname(lexical));
    return canonical;
  }

  async function areCurrent(): Promise<boolean> {
    // A later resolution pass must rediscover aliases, including newly created ones.
    ancestorChecks.clear();
    if (isChanged || !(await areInputsCurrent(contents))) return false;
    try {
      for (const [file, canonical] of identities) {
        if ((await realpath(file)) !== canonical) return false;
      }
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))) return false;
      throw error;
    }
  }

  return {
    contents,
    identities,
    snapshot,
    resolveFile,
    areCurrent,
    paths: () => [...contents.keys(), ...identities.keys()],
  };
}
