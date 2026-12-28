import { rename } from 'node:fs/promises';

/**
 * Staged, published, and recovery paths on the same filesystem.
 */
export interface DirectoryPaths {
  prepared: string;
  output: string;
  backup: string;
}

/**
 * A failed rollback must leave the backup intact for manual recovery.
 */
export class DirectoryRecoveryError extends AggregateError {
  readonly backup: string;

  constructor(installationError: unknown, restorationError: unknown, backup: string) {
    super([installationError, restorationError], `Could not restore generated artifacts; backup: ${backup}`);
    this.name = 'DirectoryRecoveryError';
    this.backup = backup;
  }
}

/**
 * Install a prepared directory, restoring the previous directory if installation fails.
 */
export async function replaceDirectory(
  { prepared, output, backup }: DirectoryPaths,
  move: (source: string, destination: string) => Promise<void> = rename,
): Promise<void> {
  let isHadPrevious = false;
  try {
    await move(output, backup);
    isHadPrevious = true;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  try {
    await move(prepared, output);
  } catch (error) {
    if (isHadPrevious) {
      try {
        await move(backup, output);
      } catch (restorationError) {
        throw new DirectoryRecoveryError(error, restorationError, backup);
      }
    }
    throw error;
  }
}
