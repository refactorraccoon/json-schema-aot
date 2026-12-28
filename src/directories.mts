import { readlink, realpath } from 'node:fs/promises';
import path from 'node:path';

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

async function canonicalPath(file: string): Promise<string> {
  const missing: string[] = [];
  let current = path.resolve(file);
  while (true) {
    try {
      return path.join(await realpath(current), ...missing);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      let link: string | undefined;
      try {
        link = await readlink(current);
      } catch (linkError) {
        if (
          !(linkError instanceof Error && 'code' in linkError && ['ENOENT', 'EINVAL'].includes(String(linkError.code)))
        )
          throw linkError;
      }
      if (link !== undefined) {
        const target = path.resolve(path.dirname(current), link);
        const canonical = await canonicalPath(target);
        return path.join(canonical, ...missing);
      }
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isWithin(directory: string, file: string): boolean {
  return path.relative(directory, file) === '' || isInsideDirectory(directory, file);
}

function assertLayout(output: string, temporary: string, authoredInputs: Iterable<string>): void {
  if (isWithin(output, temporary) || isWithin(temporary, output))
    throw new Error('Schema output and temporary directories must not overlap.');
  for (const input of authoredInputs) {
    if (isWithin(output, input) || isWithin(temporary, input))
      throw new Error(`Schema generation directories must not contain authored input: ${input}`);
  }
}

/**
 * Protect both directory entries and their resolved targets, including authored
 * symlinks pointing outside an output or staging tree. Resolve existing symlink
 * ancestors even when a generation directory does not yet exist.
 */
export async function assertSafeDirectories(
  outputDirectory: string,
  temporaryDirectory: string,
  authoredInputs: Iterable<string>,
): Promise<void> {
  const output = path.resolve(outputDirectory);
  const temporary = path.resolve(temporaryDirectory);
  const inputs = [...authoredInputs].map((input) => path.resolve(input));
  assertLayout(output, temporary, inputs);
  const [canonicalOutput, canonicalTemporary, canonicalInputs] = await Promise.all([
    canonicalPath(output),
    canonicalPath(temporary),
    Promise.all(inputs.map((input) => canonicalPath(input))),
  ]);
  assertLayout(canonicalOutput, canonicalTemporary, canonicalInputs);
}
