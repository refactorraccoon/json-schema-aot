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
});

export default defineConfig({
  entry: ['src/index.mts'],
  format: ['esm'],
  dts: true,
  inputOptions(options) {
    options.plugins = [options.plugins, schemas];
  },
  copy: [{ from: 'generated/*.json', to: 'dist/json-schemas' }],
});
```

Run `npx tsdown` for a build or `npx tsdown --watch` for watch mode. Use
`inputOptions` as shown so the plugin also runs in tsdown's separate CJS
declaration pipeline if you add `cjs` to `format`. The `copy` rule ships the
portable schemas alongside the bundle.

## Schema entries

The plugin's `entry` selects the modules that author schemas. The bundler's own
entry still selects the code to publish. A schema module can be a path relative
to the working directory, an absolute path, or a file URL.

### Collect named exports from one or more modules

A single path collects every named schema export. Each export name determines
both the artifact basename and the TypeScript type name.

```ts
jsonSchemaAot({
  entry: './src/schemas.mts',
  outputDirectory: './generated',
});
```

With the `Configuration` example above, this writes `Configuration.mjs`,
`Configuration.d.mts`, and `Configuration.json`. To collect schemas from multiple
modules in one batch, pass an array:

```ts
jsonSchemaAot({
  entry: ['./src/schemas.mts', new URL('./src/retry.mts', import.meta.url)],
  outputDirectory: './generated',
});
```

If `src/retry.mts` exports `RetryPolicy`, the same directory also gets
`RetryPolicy.mjs`, `RetryPolicy.d.mts`, and `RetryPolicy.json`. Collected schema
names must be unique across modules. Each export must be a PascalCase schema
unless you select a record.

### Collect schemas from an exported record

On a single path or an array, top-level `exportName` selects an export that
contains a record of schemas. Its keys determine the basenames and type names.
This also works with records assembled at runtime in the schema module.

```ts
// src/schema-record.mts
export const schemas = {
  Configuration: { type: 'string' },
  RetryPolicy: { type: 'integer', minimum: 0 },
};
```

```ts
jsonSchemaAot({
  entry: './src/schema-record.mts',
  exportName: 'schemas',
  outputDirectory: './generated',
});
```

For a default record export, set `exportName: 'default'`:

```ts
// src/default-schemas.mts
export default {
  Configuration: { type: 'string' },
  RetryPolicy: { type: 'integer', minimum: 0 },
};
```

```ts
jsonSchemaAot({
  entry: './src/default-schemas.mts',
  exportName: 'default',
  outputDirectory: './generated',
});
```

For an array of paths, every module must provide the same selected record export.

### Choose artifact basenames with a named entry map

Each map key names one set of artifacts. A path or file URL as the map
value requires exactly one named export in that module. If a module has several
exports, use `{ input, exportName }` to select a single PascalCase schema export.
The key is the basename, and the selected export name is the TypeScript type name.

```ts
jsonSchemaAot({
  entry: {
    'data-in': { input: './src/config.mts', exportName: 'DataInConfig' },
    'retry-policy': './src/retry.mts',
  },
  outputDirectory: './generated',
});
```

If `src/config.mts` exports `DataInConfig` and other schemas, only `DataInConfig`
is selected there. It gets `data-in.mjs`, `data-in.d.mts`, and `data-in.json`.
The sole named export `RetryPolicy` in `src/retry.mts` gets
`retry-policy.mjs`, `retry-policy.d.mts`, and `retry-policy.json`.
Basenames can contain ASCII letters, digits, underscores, and hyphens.

Use the nested `exportName` when a map entry needs a selector. Top-level
`exportName` is reserved for records on single paths and arrays.

**Migrating from `fileNames`:** Replace the plugin's `fileNames` option with a
named entry map. For example, change `fileNames: { Configuration: 'config' }`
to `entry: { config: './src/schemas.mts' }` if `Configuration` is the module's
only named export. List each schema you want to generate. If a schema is only
available as a key in a record, expose it as a named export for the map to
select. The direct [`generateArtifacts` API](../README.md#generator-options)
still accepts `fileNames`.

## Plugin options

| Option | Usage |
| --- | --- |
| `entry` | Required schema module path or file URL, array of them, or named entry map. See [Schema entries](#schema-entries). |
| `exportName` | For a path or array, select an export containing a schema record. |
| `outputDirectory` | Required path or file URL for the dedicated generated directory. |
| `validateDefaults` | Set to `true` to [check authored defaults](../README.md#generator-options) at build time. |
| `tsconfig` | Path to the TypeScript configuration for bundling schema modules. |
| `watchFiles` | Extra paths or file URLs to watch, such as files read through `fs` or configuration extended by `tsconfig`. |
| `signal` | An `AbortSignal` for interrupting generation from a programmatic build or watcher. |

For example, use a dedicated schema configuration and track inputs that aren't
static imports:

```ts
jsonSchemaAot({
  entry: './src/schemas.mts',
  outputDirectory: new URL('./generated/', import.meta.url),
  validateDefaults: true,
  tsconfig: './tsconfig.schemas.json',
  watchFiles: ['./tsconfig.base.json', new URL('./schema-data.json', import.meta.url)],
});
```

## Watch behavior

Pass `signal` and abort it before closing a programmatic watcher:

```ts
import { watch } from 'rolldown';
import { jsonSchemaAot } from 'json-schema-aot/rolldown';

const controller = new AbortController();
const watcher = watch({
  input: './src/index.mts',
  output: { file: './dist/index.mjs', format: 'esm' },
  plugins: [
    jsonSchemaAot({
      entry: './src/schemas.mts',
      outputDirectory: './generated',
      signal: controller.signal,
    }),
  ],
});

process.once('SIGINT', async () => {
  controller.abort();
  await watcher.close();
});
```

- **Inputs.** The plugin watches static imports, the selected `tsconfig`, and
  existing package manifests used during schema resolution. Use `watchFiles` for
  inputs loaded dynamically. `import.meta.url` in schema code points to the
  temporary bundle. If you create a previously missing import, edit an already
  watched file or restart watch. Custom Node resolution conditions from
  `--conditions`, `-C`, and `NODE_OPTIONS` apply to bundling and evaluation.
- **Output.** The plugin stages files in a private sibling of the output
  directory. Keep authored files outside the output and use one plugin instance
  per output. The plugin checks overlaps through symlinks, retries when inputs
  change during generation, and leaves intact artifacts alone on unchanged
  builds. Failed generation preserves the last generated directory; the host
  still controls its own `dist/` cleanup.
- **Shutdown.** Aborting generation lets the active worker stop before the host
  waits for the build. If directory installation has already started, it
  finishes or rolls back. Create a new plugin instance for a new watcher.
