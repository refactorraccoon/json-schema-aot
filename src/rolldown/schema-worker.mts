import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

import { assertArtifactNames, writeArtifacts } from '../artifacts.mjs';
import type { ArtifactInput } from '../artifacts.mjs';

import type { GenerationJob, GenerationResult, SchemaEntry } from './worker-protocol.mjs';

function selectSchema(
  { input, exportName }: SchemaEntry,
  fileName: string,
  namespace: Record<string, unknown>,
): ArtifactInput {
  const names = exportName === undefined ? Object.keys(namespace).filter((name) => name !== 'default') : [exportName];
  const [name] = names;
  if (name === undefined || names.length !== 1)
    throw new Error(
      `Named entry ${JSON.stringify(fileName)} needs exactly one named export from ${input}. Set exportName to select one.`,
    );
  if (!Object.hasOwn(namespace, name)) throw new Error(`Schema export ${JSON.stringify(name)} was not found in ${input}.`);
  return { name, fileName, authored: namespace[name] };
}

if (!parentPort) throw new Error('Schema generation must run in a worker.');
let result: GenerationResult;
try {
  const { entries, prepared, validateDefaults } = workerData as GenerationJob;
  const inputs: ArtifactInput[] = [];
  for (const entry of entries) {
    const { input, exportName, fileName, bundle } = entry;
    const namespace = (await import(pathToFileURL(bundle).href)) as Record<string, unknown>;
    if (fileName !== undefined) {
      inputs.push(selectSchema(entry, fileName, namespace));
      continue;
    }

    const schemas: unknown = exportName === undefined ? namespace : namespace[exportName];
    if (schemas === null || typeof schemas !== 'object' || Array.isArray(schemas))
      throw new Error(`The schema entry ${input} must export a record of named schemas.`);
    for (const [name, authored] of Object.entries(schemas)) inputs.push({ name, fileName: name, authored });
  }
  assertArtifactNames(inputs);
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
