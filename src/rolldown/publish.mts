import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { replaceDirectory } from '../replace-directory.mjs';
import type { DirectoryPaths } from '../replace-directory.mjs';

import { assertSafeDirectories } from './directories.mjs';

/**
 * Filesystem operations used during publication, replaceable for testing.
 */
export interface PublicationOperations {
  createParent: (directory: string) => Promise<unknown>;
  install: (paths: DirectoryPaths) => Promise<void>;
}

const defaultOperations: PublicationOperations = {
  createParent: (directory) => mkdir(directory, { recursive: true }),
  install: (paths) => replaceDirectory(paths),
};

/**
 * Prepare the output parent without modifying live artifacts, then validate again
 * and check input freshness and cancellation before rollback-safe installation.
 */
export async function publishArtifacts(
  paths: DirectoryPaths,
  temporaryDirectory: string,
  authoredInputs: Iterable<string>,
  { signal, areInputsCurrent }: { signal: AbortSignal; areInputsCurrent: () => Promise<boolean> },
  { createParent, install }: PublicationOperations = defaultOperations,
): Promise<'published' | 'retry'> {
  const inputs = [...authoredInputs];
  signal.throwIfAborted();
  await assertSafeDirectories(paths.output, temporaryDirectory, inputs);
  signal.throwIfAborted();
  await createParent(path.dirname(paths.output));
  await assertSafeDirectories(paths.output, temporaryDirectory, inputs);
  signal.throwIfAborted();
  const isCurrent = await areInputsCurrent();
  signal.throwIfAborted();
  if (!isCurrent) return 'retry';
  // Once installation starts, let it complete or roll back rather than interrupt it.
  await install(paths);
  return 'published';
}
