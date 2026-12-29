import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertArtifactNames, writeArtifacts } from './artifacts.mjs';
import { assertSafeDirectories, createStagingDirectory } from './directories.mjs';
import { DirectoryRecoveryError, replaceDirectory } from './replace-directory.mjs';

/**
 * Build-time output locations and policies. Only one writer may own an output directory.
 */
export interface GenerateOptions {
  outputDirectory: string | URL;
  fileNames?: Record<string, string>;
  validateDefaults?: boolean;
}

/**
 * Prepare artifacts completely before replacing the working generated directory.
 */
export async function generateArtifacts(
  contracts: Record<string, object | boolean>,
  { outputDirectory, fileNames, validateDefaults }: GenerateOptions,
): Promise<void> {
  const output = path.resolve(outputDirectory instanceof URL ? fileURLToPath(outputDirectory) : outputDirectory);
  const inputs = Object.entries(contracts).map(([name, authored]) => ({
    name,
    fileName: fileNames?.[name] ?? name,
    authored,
  }));
  assertArtifactNames(inputs);
  const work = await createStagingDirectory(output);
  const prepared = path.join(work, 'prepared');
  const backup = path.join(work, 'previous');
  let isPreserveWork = false;
  try {
    await assertSafeDirectories(output, work, []);
    await writeArtifacts(inputs, prepared, validateDefaults);
    await assertSafeDirectories(output, work, []);
    await replaceDirectory({ prepared, output, backup });
  } catch (error) {
    isPreserveWork = error instanceof DirectoryRecoveryError && error.backup === backup;
    throw error;
  } finally {
    if (!isPreserveWork) await rm(work, { recursive: true, force: true });
  }
}
