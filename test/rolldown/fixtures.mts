import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { rolldown, watch } from 'rolldown';
import type { RolldownWatcherEvent } from 'rolldown';

import { jsonSchemaAot } from '../../dist/rolldown/index.mjs';
import type { JsonSchemaAotOptions } from '../../dist/rolldown/index.mjs';

export { aliasTargets, blockingEntry, fileSignal, fixture, release, retargetAlias } from './files.mjs';

export function plugin(root: string, options: Partial<JsonSchemaAotOptions> = {}) {
  return jsonSchemaAot({
    entry: path.join(root, 'authoring/index.ts'),
    outputDirectory: path.join(root, 'generated'),
    ...options,
  });
}

export function schema(root: string): Promise<string> {
  return readFile(path.join(root, 'generated/Configuration.json'), 'utf8');
}

export async function stagingDirectories(parent: string): Promise<string[]> {
  return (await readdir(parent)).filter((name) => name.startsWith('.json-schema-aot-'));
}

export async function build(root: string, adapter = plugin(root)) {
  const bundle = await rolldown({ input: path.join(root, 'index.ts'), plugins: [adapter] });
  try {
    return await bundle.generate({ format: 'esm' });
  } finally {
    await bundle.close();
  }
}

export function startWatch(root: string, adapter = plugin(root)) {
  const watcher = watch({
    input: path.join(root, 'index.ts'),
    output: { file: path.join(root, 'dist/index.mjs'), format: 'esm' },
    plugins: [adapter],
  });
  const events: RolldownWatcherEvent[] = [];
  let notify: (() => void) | undefined;
  watcher.on('event', (event) => {
    events.push(event);
    notify?.();
  });
  async function next(): Promise<RolldownWatcherEvent> {
    let completed: RolldownWatcherEvent | undefined;
    while (true) {
      const event = events.shift();
      if (event?.code === 'ERROR') completed = event;
      if (event?.code === 'BUNDLE_END') {
        await event.result.close();
        completed = event;
      }
      if (completed && event?.code === 'END') return completed;
      if (!event) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for a watch build')), 15_000);
          notify = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  }
  return { watcher, next };
}
