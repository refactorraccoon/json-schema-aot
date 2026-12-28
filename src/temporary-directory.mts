import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { assertSafeDirectories } from './directories.mjs';
import { DirectoryRecoveryError } from './replace-directory.mjs';
import type { DirectoryPaths } from './replace-directory.mjs';

export async function createWorkDirectory(temporaryDirectory = tmpdir()): Promise<string> {
  const directory = path.resolve(temporaryDirectory);
  await mkdir(directory, { recursive: true });
  return mkdtemp(path.join(directory, 'json-schema-aot-'));
}

/**
 * Keep generation in system temp. If rename cannot cross to the output
 * filesystem, copy into a private sibling before retrying publication.
 */
export async function publishFromSystemTemp<Result>(
  paths: DirectoryPaths,
  publish: (paths: DirectoryPaths) => Promise<Result>,
): Promise<Result> {
  try {
    return await publish(paths);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error;
  }

  const work = await createWorkDirectory(await realpath(path.dirname(paths.output)));
  const prepared = path.join(work, 'prepared');
  const backup = path.join(work, 'previous');
  let isPreserveWork = false;
  try {
    await assertSafeDirectories(paths.output, work, []);
    await cp(paths.prepared, prepared, { recursive: true });
    return await publish({ prepared, output: paths.output, backup });
  } catch (error) {
    isPreserveWork = error instanceof DirectoryRecoveryError && error.backup === backup;
    throw error;
  } finally {
    if (!isPreserveWork) await rm(work, { recursive: true, force: true });
  }
}
