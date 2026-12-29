import path from 'node:path';

import { assertSafeDirectories } from '../directories.mjs';
import { replaceDirectory } from '../replace-directory.mjs';
import type { DirectoryPaths } from '../replace-directory.mjs';

/**
 * Recheck directory ownership, input freshness, and cancellation before rollback-safe installation.
 */
export async function publishArtifacts(
  paths: DirectoryPaths,
  authoredInputs: Iterable<string>,
  { signal, areInputsCurrent }: { signal: AbortSignal; areInputsCurrent: () => Promise<boolean> },
  install = replaceDirectory,
): Promise<'published' | 'retry'> {
  signal.throwIfAborted();
  await assertSafeDirectories(paths.output, path.dirname(paths.prepared), authoredInputs);
  signal.throwIfAborted();
  const isCurrent = await areInputsCurrent();
  signal.throwIfAborted();
  if (!isCurrent) return 'retry';
  // Once installation starts, let it complete or roll back rather than interrupt it.
  await install(paths);
  return 'published';
}
