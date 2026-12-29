import type { GenerateOptions } from '../index.mjs';

export interface SchemaEntry {
  input: string;
  exportName?: string;
  fileName?: string;
}

export interface BundledSchemaEntry extends SchemaEntry {
  bundle: string;
}

export interface GenerationJob extends Pick<GenerateOptions, 'validateDefaults'> {
  entries: readonly BundledSchemaEntry[];
  prepared: string;
}

export type GenerationResult =
  | { type: 'json-schema-aot:complete'; success: true }
  | { type: 'json-schema-aot:complete'; success: false; error: Error };

export function isGenerationResult(value: unknown): value is GenerationResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'json-schema-aot:complete' &&
    'success' in value &&
    (value.success === true || (value.success === false && 'error' in value && value.error instanceof Error))
  );
}
