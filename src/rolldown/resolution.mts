import { readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';

/**
 * Capture package manifests observed during resolution, retaining the first observed
 * contents so changes made during a build invalidate the attempt rather than its baseline.
 * TypeScript configuration is not discovered here: the explicit `tsconfig` option and
 * `watchFiles` are the configuration inputs.
 */
export function resolutionInputs(
  snapshot: (file: string, contents: Uint8Array) => void,
  watchFile: (file: string) => void,
) {
  const metadata = new Set<string>();
  const checked = new Set<string>();

  function capture(file: string, contents: Uint8Array): void {
    const absolute = path.resolve(file);
    watchFile(absolute);
    snapshot(absolute, contents);
    metadata.add(absolute);
  }

  async function captureFile(file: string): Promise<void> {
    if (checked.has(file)) return;
    checked.add(file);
    try {
      capture(file, await readFile(file));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))))
        throw error;
    }
  }

  async function packageContext(directory: string, packageName?: string): Promise<void> {
    let current = directory;
    while (true) {
      await captureFile(path.join(current, 'package.json'));
      if (packageName) await captureFile(path.join(current, 'node_modules', packageName, 'package.json'));
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  async function beforeResolve(source: string, importer: string | undefined): Promise<void> {
    if (isBuiltin(source)) return;
    const directory = importer ? path.dirname(importer) : path.dirname(path.resolve(source));
    const parts = source.split('/');
    const packageName =
      !source.startsWith('.') && !source.startsWith('#') && !path.isAbsolute(source)
        ? source.startsWith('@')
          ? parts.slice(0, 2).join('/')
          : parts[0]
        : undefined;
    await packageContext(directory, packageName);
    if (source.startsWith('.') || path.isAbsolute(source))
      await packageContext(path.resolve(importer ? directory : process.cwd(), source));
  }

  async function resolved(file: string, packageJsonPath?: string): Promise<void> {
    if (packageJsonPath) await captureFile(packageJsonPath);
    await packageContext(path.dirname(file));
  }

  return { beforeResolve, resolved, files: metadata };
}
