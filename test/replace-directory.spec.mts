import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DirectoryRecoveryError, replaceDirectory } from '../src/replace-directory.mjs';
import type { DirectoryPaths } from '../src/replace-directory.mjs';
import { publishFromSystemTemp } from '../src/temporary-directory.mjs';

async function withDirectories(check: (directories: DirectoryPaths) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'json-schema-aot-promotion-'));
  const directories = {
    prepared: path.join(root, 'prepared'),
    output: path.join(root, 'output'),
    backup: path.join(root, 'backup'),
  };
  try {
    await mkdir(directories.prepared);
    await mkdir(directories.output);
    await writeFile(path.join(directories.prepared, 'value'), 'new');
    await writeFile(path.join(directories.output, 'value'), 'old');
    await check(directories);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('directory promotion', () => {
  it('replaces an existing output while retaining the backup until the caller cleans it', async () => {
    await withDirectories(async (directories) => {
      await replaceDirectory(directories);
      expect(await readFile(path.join(directories.output, 'value'), 'utf8')).toBe('new');
      expect(await readFile(path.join(directories.backup, 'value'), 'utf8')).toBe('old');
    });
  });

  it('installs outputs when no previous directory exists', async () => {
    await withDirectories(async (directories) => {
      await rm(directories.output, { recursive: true });
      await replaceDirectory(directories);
      expect(await readFile(path.join(directories.output, 'value'), 'utf8')).toBe('new');
    });
  });

  it('restores the old output if installation fails', async () => {
    await withDirectories(async (directories) => {
      const installationError = new Error('Installation failed');
      const move: typeof rename = async (source, destination) => {
        if (source === directories.prepared) throw installationError;
        await rename(source, destination);
      };
      await expect(replaceDirectory(directories, move)).rejects.toBe(installationError);
      expect(await readFile(path.join(directories.output, 'value'), 'utf8')).toBe('old');
      expect(await readFile(path.join(directories.prepared, 'value'), 'utf8')).toBe('new');
    });
  });

  it('preserves the backup and both causes if rollback also fails', async () => {
    await withDirectories(async (directories) => {
      const installationError = new Error('Installation failed');
      const restorationError = new Error('Restoration failed');
      const move: typeof rename = async (source, destination) => {
        if (source === directories.prepared) throw installationError;
        if (source === directories.backup) throw restorationError;
        await rename(source, destination);
      };
      let failure: unknown;
      try {
        await replaceDirectory(directories, move);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(DirectoryRecoveryError);
      if (!(failure instanceof DirectoryRecoveryError)) throw new Error('Expected recovery failure');
      expect(failure.errors).toEqual([installationError, restorationError]);
      expect(failure.backup).toBe(directories.backup);
      expect(await readFile(path.join(directories.backup, 'value'), 'utf8')).toBe('old');
    });
  });

  it('does not attempt installation if the previous output cannot be backed up', async () => {
    await withDirectories(async (directories) => {
      const permissionError = new Error('Permission denied');
      const move: typeof rename = () => Promise.reject(permissionError);
      await expect(replaceDirectory(directories, move)).rejects.toBe(permissionError);
      expect(await readFile(path.join(directories.output, 'value'), 'utf8')).toBe('old');
      expect(await readFile(path.join(directories.prepared, 'value'), 'utf8')).toBe('new');
    });
  });

  it('restages artifacts beside the output after a cross-device rename failure', async () => {
    await withDirectories(async (directories) => {
      const crossDeviceError = Object.assign(new Error('Cross-device rename'), { code: 'EXDEV' });
      await publishFromSystemTemp(directories, async (candidate) => {
        if (candidate === directories) {
          await replaceDirectory(candidate, () => Promise.reject(crossDeviceError));
          return;
        }
        expect(path.dirname(path.dirname(candidate.prepared))).toBe(await realpath(path.dirname(directories.output)));
        expect(await readFile(path.join(candidate.output, 'value'), 'utf8')).toBe('old');
        await replaceDirectory(candidate);
      });
      expect(await readFile(path.join(directories.output, 'value'), 'utf8')).toBe('new');
      expect((await readdir(path.dirname(directories.output))).sort()).toEqual(['output', 'prepared']);
    });
  });
});
