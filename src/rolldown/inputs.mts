import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code));
}

export async function areInputsCurrent(inputs: ReadonlyMap<string, string>): Promise<boolean> {
  try {
    for (const [file, expected] of inputs) {
      if (digest(await readFile(file)) !== expected) return false;
    }
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export async function artifactManifest(directory: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  async function visit(relative: string): Promise<void> {
    const entries = await readdir(path.join(directory, relative), { withFileTypes: true });
    for (const entry of entries) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) {
        const contents = await readFile(path.join(directory, name));
        result.set(name, digest(contents));
      } else result.set(name, 'unsupported-entry');
    }
  }
  await visit('');
  return result;
}

export async function areArtifactsCurrent(
  directory: string,
  expected: ReadonlyMap<string, string> | undefined,
): Promise<boolean> {
  if (!expected) return false;
  try {
    const actual = await artifactManifest(directory);
    return actual.size === expected.size && [...expected].every(([file, hash]) => actual.get(file) === hash);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export function isInsideDirectory(
  directory: string,
  file: string,
  implementation: Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'> = path,
): boolean {
  if (!implementation.isAbsolute(file)) return false;
  const relative = implementation.relative(directory, file);
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${implementation.sep}`) &&
    !implementation.isAbsolute(relative)
  );
}
