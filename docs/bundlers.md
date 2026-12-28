# Rolldown and tsdown

The `jsonSchemaAot` plugin generates artifacts before the bundler loads your
entry point. In watch mode, it follows schema imports and regenerates when they
change.

## Shared example files

Install `json-schema-aot` and your bundler as development dependencies. Export
named schemas from `src/schemas.mts`:

```ts
export const Configuration = {
  type: 'object',
  properties: { email: { type: 'string', format: 'email' } },
  required: ['email'],
  additionalProperties: false,
} as const;
```

Use the generated files from `src/index.mts`:

```ts
export { validator } from '../generated/Configuration.mjs';
export type { Configuration } from '../generated/Configuration.mjs';
```

## Rolldown

Create `rolldown.config.mjs`:

```js
import { defineConfig } from 'rolldown';
import { jsonSchemaAot } from 'json-schema-aot/rolldown';

export default defineConfig({
  input: 'src/index.mts',
  output: { file: 'dist/index.mjs', format: 'esm' },
  plugins: [
    jsonSchemaAot({
      entry: new URL('./src/schemas.mts', import.meta.url),
      outputDirectory: new URL('./generated/', import.meta.url),
      temporaryDirectory: new URL('./.schema-aot/', import.meta.url),
    }),
  ],
});
```

Run `npx rolldown -c` for a build or `npx rolldown -c --watch` for watch mode.

## tsdown

For declarations, use a TypeScript version supported by tsdown and provide a
`tsconfig.json`:

```json
{
  "compilerOptions": { "module": "NodeNext", "strict": true },
  "include": ["src/**/*.mts", "generated/**/*.d.mts"]
}
```

Create `tsdown.config.mts`:

```ts
import { defineConfig } from 'tsdown';
import { jsonSchemaAot } from 'json-schema-aot/rolldown';

const schemas = jsonSchemaAot({
  entry: new URL('./src/schemas.mts', import.meta.url),
  outputDirectory: new URL('./generated/', import.meta.url),
  temporaryDirectory: new URL('./.schema-aot/', import.meta.url),
});

export default defineConfig({
  entry: ['src/index.mts'],
  format: ['esm'],
  dts: true,
  inputOptions(options) {
    options.plugins = [options.plugins, schemas];
  },
  copy: [{ from: 'generated/json-schemas/*.json', to: 'dist/json-schemas' }],
});
```

Run `npx tsdown` for a build or `npx tsdown --watch` for watch mode. Use
`inputOptions` as shown so the plugin also runs in tsdown's separate CJS
declaration pipeline if you add `cjs` to `format`. The `copy` rule ships the
portable schemas alongside the bundle.

## Plugin options and watch behavior

The plugin accepts the [generator options](../README.md#generator-options)
except `promote`, plus:

| Option | Usage |
| --- | --- |
| `entry` | Required schema module path or file URL. By default, each named export is a schema. |
| `exportName` | Select an export containing a schema record. For `export default { Configuration }`, set `exportName: 'default'`. |
| `tsconfig` | Path to the TypeScript configuration for bundling the schema module. |
| `watchFiles` | Extra paths or file URLs to watch, such as files read through `fs` or configuration extended by `tsconfig`. |
| `signal` | An `AbortSignal` for interrupting generation from a programmatic build or watcher. |

- **Inputs.** The plugin watches static imports, the selected `tsconfig`, and
  existing package manifests used during schema resolution. Use `watchFiles` for
  inputs loaded dynamically. `import.meta.url` in schema code points to the
  temporary bundle. If you create a previously missing import, edit an already
  watched file or restart watch. Custom Node resolution conditions from
  `--conditions`, `-C`, and `NODE_OPTIONS` apply to bundling and evaluation.
- **Output.** Keep authored files outside the output and staging directories,
  and use one plugin instance per output. The plugin checks overlaps through
  symlinks, retries when inputs change during generation, and leaves intact
  artifacts alone on unchanged builds. Failed generation preserves the last
  generated directory; the host still controls its own `dist/` cleanup.
- **Shutdown.** When using `AbortController`, pass `signal: controller.signal`
  and call `controller.abort()` before `await watcher.close()`. This lets the
  active worker stop before the host waits for the build. If directory
  installation has already started, it finishes or rolls back. Create a new
  plugin instance for a new watcher.
