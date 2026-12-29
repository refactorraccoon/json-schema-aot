import type { GenerateOptions } from '../index.mjs';

export interface GenerationJob extends Pick<GenerateOptions, 'fileNames' | 'validateDefaults'> {
  entry: string;
  exportName?: string;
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
