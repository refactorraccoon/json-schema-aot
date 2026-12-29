import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

import { planArtifacts, writeArtifacts } from '../artifacts.mjs';

import type { GenerationJob, GenerationResult } from './worker-protocol.mjs';

if (!parentPort) throw new Error('Schema generation must run in a worker.');
let result: GenerationResult;
try {
  const { entry, exportName, prepared, fileNames, validateDefaults } = workerData as GenerationJob;
  const namespace = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
  const schemas: unknown = exportName === undefined ? { ...namespace } : namespace[exportName];
  if (schemas === null || typeof schemas !== 'object' || Array.isArray(schemas))
    throw new Error('The schema entry must export a record of named schemas.');
  const inputs = planArtifacts(schemas as Record<string, unknown>, fileNames);
  await writeArtifacts(inputs, prepared, validateDefaults);
  result = { type: 'json-schema-aot:complete', success: true };
} catch (error) {
  result = {
    type: 'json-schema-aot:complete',
    success: false,
    error: error instanceof Error ? error : new Error('Schema generation failed.', { cause: error }),
  };
}
parentPort.postMessage(result);
