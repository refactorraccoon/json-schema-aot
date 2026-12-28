import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

import { generateArtifacts } from '../index.mjs';
import type { GenerateOptions } from '../index.mjs';

import type { GenerationResult } from './worker-protocol.mjs';

if (!parentPort) throw new Error('Schema generation must run in a worker.');
let result: GenerationResult;
try {
  const { entry, exportName, options } = workerData as {
    entry: string;
    exportName?: string;
    options: GenerateOptions;
  };
  const namespace = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
  const schemas: unknown = exportName === undefined ? { ...namespace } : namespace[exportName];
  if (schemas === null || typeof schemas !== 'object' || Array.isArray(schemas))
    throw new Error('The schema entry must export a record of named schemas.');
  await generateArtifacts(schemas as Record<string, boolean | object>, options);
  result = { type: 'json-schema-aot:complete', success: true };
} catch (error) {
  result = {
    type: 'json-schema-aot:complete',
    success: false,
    error: error instanceof Error ? error : new Error('Schema generation failed.', { cause: error }),
  };
}
parentPort.postMessage(result);
