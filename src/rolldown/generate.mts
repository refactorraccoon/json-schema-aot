import { Worker } from 'node:worker_threads';

import type { GenerateOptions } from '../index.mjs';

import { isGenerationResult } from './worker-protocol.mjs';
import type { GenerationResult } from './worker-protocol.mjs';

/**
 * Evaluate one staged generation job in a fresh worker, waiting for thread exit
 * after completion or cancellation before the parent may publish or clean up.
 */
export function generateInWorker(
  entry: string,
  exportName: string | undefined,
  options: GenerateOptions,
  signal: AbortSignal,
  execArgv: string[],
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    // A new worker releases the entire authoring module cache after every generation.
    const worker = new Worker(new URL('schema-worker.mjs', import.meta.url), {
      workerData: { entry, exportName, options },
      execArgv,
    });
    const cancel = () => {
      void worker.terminate();
    };
    signal.addEventListener('abort', cancel, { once: true });
    let failure: Error | undefined;
    let result: GenerationResult | undefined;
    worker.on('message', (message: unknown) => {
      if (result || !isGenerationResult(message)) return;
      result = message;
      // Completion is explicit: authoring-module timers must not keep a finished job alive.
      cancel();
    });
    worker.once('error', (error: unknown) => {
      failure = error instanceof Error ? error : new Error('Schema generation worker failed.', { cause: error });
      cancel();
    });
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(new DOMException('Schema generation aborted.', 'AbortError'));
      else if (failure) reject(failure);
      else if (!result)
        reject(new Error(`Schema generation worker exited before reporting completion (code ${code}).`));
      else if (result.success) {
        resolve();
      } else {
        reject(result.error);
      }
    });
  });
}
