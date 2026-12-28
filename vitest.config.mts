import { configDefaults, defineConfig } from 'vitest/config';

const integrationSpecs = 'test/**/*.integration.spec.{ts,mts}';
const tier = process.env.TEST_TIER;
if (tier !== undefined && tier !== 'unit' && tier !== 'integration') {
  throw new Error(`Unknown TEST_TIER: ${tier}`);
}

export default defineConfig({
  test: {
    environment: 'node',
    maxWorkers: 2,
    include: [tier === 'integration' ? integrationSpecs : 'test/**/*.spec.{ts,mts}'],
    exclude: [...configDefaults.exclude, ...(tier === 'unit' ? [integrationSpecs] : [])],
    testTimeout: tier === 'unit' ? 2000 : 30_000,
    coverage: {
      include: ['src/**/*.mts', 'dist/**/*.mjs'],
    },
  },
});
