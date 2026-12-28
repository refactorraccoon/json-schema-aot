# json-schema-aot

Compile JSON Schema into standalone validators, Standard Schema objects, and
TypeScript declarations at build time. TypeBox definitions are supported inputs.

Use `json-schema-aot` as a development dependency on Node.js 24 or later.
To install from a checkout, run `pnpm install` and `pnpm pack` in the checkout,
then add the resulting tarball as a development dependency in your project.

```js
import { generateArtifacts } from 'json-schema-aot';

await generateArtifacts(
  {
    Configuration: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Display name.' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    outputDirectory: new URL('./generated/', import.meta.url),
    temporaryDirectory: new URL('./.build/', import.meta.url),
  },
);
```

The generator does not depend on the TypeScript compiler, so projects keep their
own TypeScript version. Generated runtime files are self-contained: AJV's
standalone runtime helpers are bundled into each validator.

The package's public ESM entry points have no import-time generation or plugin
registration. Its `sideEffects` list preserves the private
`dist/rolldown/schema-worker.mjs` entry, which intentionally generates artifacts
and posts its result when the worker loads. Do not mark the entire package
side-effect-free or remove that worker from published output.

## Generated artifacts

For each named schema:

Schema keys are PascalCase ASCII type names (for example, `Configuration`).
Use `fileNames` for filesystem naming independent of those exported type names.
An authored display `title` does not replace the exported type name.

- `<Name>.mjs`: `validator` implementing synchronous Standard Schema v1;
  `isValid` for structural type guards; low-level `validate` returning
  `{ valid, errors }` for existing structural consumers; and `fields` containing
  declared root property names.
- `<Name>.d.mts`: documented, independent data types and validator declarations.
- `json-schemas/<Name>.json`: portable Draft 2020-12 schema.
- Shared `schema-values.mjs` / `.d.mts`: deeply frozen schema literals and their
  literal declarations.

```js
import { validator } from './generated/Configuration.mjs';

const result = validator['~standard'].validate(input);
if (result.issues) console.error(result.issues);
else console.log(result.value);
```

Standard validation returns the original successful input and fresh message/path
issues on failure. Paths are decoded string segments; missing-property issues
include the missing field. No coercion, defaults, stripping, or transformations
occur. Use the low-level `validate` export when you need the raw AJV errors.

## Options and limits

- `outputDirectory` and `temporaryDirectory`: filesystem paths or file URLs.
  Use sibling locations on the same filesystem and one writer per output.
- `fileNames`: override filenames independently of exported data type names.
- `jsonDirectory`: a single relative directory name, or `.` for flat JSON output.
- `validateDefaults`: check authored defaults without applying them; disabled by
  default. Checks traverse properties/items, not examples or default data.
- `promote`: optional directory-installation function for integration testing.

Draft 2020-12, strict keywords, standard AJV formats, and synchronous schemas are
supported. Unresolved references fail without fetching external schemas.
TypeBox symbol metadata is excluded; nonportable string-keyed values (functions,
undefined, nonfinite numbers, cycles, and host objects) fail rather than silently
changing the schema. Boolean schemas are supported.

Declarations describe structural data only; they cannot prove semantic checks,
formats, or arbitrary refinements. Keep data transformations and domain-specific
validation in your application.

Generation stages all artifacts before promotion, restores prior outputs on
installation failure, and preserves recovery backups if rollback also fails.
Consumers must include schema and generator changes in their build/watch inputs.

## Rolldown and tsdown integration

The optional `json-schema-aot/rolldown` entry point owns bundler watch
integration without coupling the root generation API to a bundler lifecycle:

```ts
import { defineConfig } from 'tsdown';
import { jsonSchemaAot } from 'json-schema-aot/rolldown';

const schemaPlugin = jsonSchemaAot({
  entry: new URL('./src/schemas/index.ts', import.meta.url),
  outputDirectory: new URL('./generated/', import.meta.url),
  temporaryDirectory: new URL('./.build/', import.meta.url),
  validateDefaults: true,
});

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  inputOptions(options) {
    options.plugins = [options.plugins, schemaPlugin];
  },
  copy: [{ from: 'generated/json-schemas/*.json', to: 'dist/json-schemas' }],
});
```

The same plugin works in Rolldown's `plugins` array, including native watch mode.
With tsdown, use `inputOptions` as above: its separate CJS declaration pipeline
does not include ordinary user `plugins`. This registers the same serialized
generator in every pipeline. Tests cover a dual-format (ESM and CJS) watch build,
including executable output, `.d.mts`, `.d.cts`, and copied JSON.
The schema entry exports named schemas, such as `export const Configuration = …`.
For an entry exporting a record instead, set `exportName` to that export's name
(including `'default'`). Non-schema exports must not be included in that record.
All ordinary generation options except the testing-only `promote` are supported.
String paths resolve relative to the process working directory; file URLs avoid
ambiguity when configuring another package.

The adapter bundles the authoring graph separately, registers imported files as
watch inputs, and evaluates generation in a fresh worker. Transitive schema
imports therefore reload without accumulating Node module-cache entries.
Generation runs in an early, sequential `buildStart` hook, before module loading
and later build-start hooks. Input content snapshots are checked again after
generation; edits made while generation is running cause a retry before consumers
load artifacts, including during the initial build before native watch inputs are
active. The source loader hashes and compiles the same captured bytes, preserving
TypeScript, JavaScript/CommonJS, and JSON loading rather than rereading between
snapshotting and compilation. Use one plugin instance per generated directory; unrelated builds must
not write that directory concurrently.

Unchanged authoring bundles do not rewrite intact artifacts, avoiding
generated-output watch loops. An in-memory manifest checks generated filenames
and content; missing or modified artifacts are repaired on the next build.
`tsconfig` selects the authoring bundler's TypeScript configuration;
`watchFiles` adds explicit file inputs, including configuration or data read by
authoring code. Changes to these files also invalidate the generation fingerprint.
The selected tsconfig and existing package manifests observed during schema-import
resolution are also watched and snapshotted, so changes to its path mappings and to
package `exports`/`imports` maps regenerate without touching schema source.
TypeScript configuration is not discovered: list any configuration the selected
tsconfig extends in `watchFiles` when watch mode should follow it. One-off builds
always bundle the current configuration, and the generation fingerprint covers the
bundled schema code, so a change that alters resolved schema imports regenerates.
Configuration tracking does not add syntax or resolution features beyond those
supported by Rolldown.
Custom Node conditions from `--conditions`, `-C`, and `NODE_OPTIONS` are applied
to both static authoring resolution and worker evaluation. Rolldown's standard
`node`, `default`, and import/require-specific conditions remain in effect.
Repeated condition flags and Node's double-quoted `NODE_OPTIONS` values are
supported; conditions also participate in the generation fingerprint.
Keep authoring statically bundleable: computed imports and filesystem reads are
not automatically tracked, and paths relative to the bundled module's
`import.meta.url` refer to the temporary bundle, not the authored file.
Bundler configuration and plugin implementation changes remain the host build
tool's reload responsibility. After adding a previously unresolved import or
previously absent resolution-metadata file, edit an already watched input or
restart watch: creating an untracked file alone does not necessarily rebuild.

### Directory ownership

`outputDirectory` and `temporaryDirectory` must be dedicated, disjoint trees:
neither may equal or contain the other. The schema entry, imported authoring
modules, consumer entry points, tracked configuration, and explicit watch inputs
must remain outside both trees. Bundle generated artifacts through an authored
entry point outside these directories.

The adapter rejects overlaps with known inputs before generation and rechecks
before promotion. It checks both normalized directory-entry paths and resolved
symlink targets, including existing ancestors of missing paths, so outward-pointing
symlinks cannot hide an authored entry or a nested staging/output tree.
Transitive imports retain their lexical resolution paths as well as canonical
module identities, including file aliases, directory aliases, and symlinked
packages. Both are checked for ownership; alias paths and their targets are
watched. Retargeting an alias invalidates the input snapshot even when its new
target has identical source bytes. Compilation still uses canonical module IDs,
preserving module deduplication and target-relative dependency resolution.
Shared ancestor discovery is deduplicated within a resolution pass; those results
are not reused across input-freshness checks or generation attempts.
Rejection leaves authored files intact. These guards protect known build
inputs, not unrelated files placed in a designated output directory: successful
generation still replaces that directory in full. Configuration extended by the
selected tsconfig is a known input only when it is listed in `watchFiles`.
Missing output parent directories are created during publication, so nested output
paths work on a clean checkout. Directory ownership is revalidated after creating
the parent. Publication then rechecks input snapshots; stale candidates are
discarded and retried without replacing live artifacts or updating the generation
cache. This also covers edits made during publication preparation, after worker
generation has completed.

Failed generation fails the build, preserves the prior **generated directory**,
and permits recovery on subsequent edits. The plugin does not provide a
transaction around the host's `dist/` cleanup or writes. In particular, tsdown
cleans outputs before `buildStart`; retaining a working published build after
failure requires separate orchestration.

### Cancellation and shutdown

For programmatic builds/watchers, pass an `AbortSignal` and abort it **before**
awaiting the host watcher's shutdown:

```ts
const cancellation = new AbortController();
const schemaPlugin = jsonSchemaAot({
  entry: new URL('./src/schemas/index.ts', import.meta.url),
  outputDirectory: new URL('./generated/', import.meta.url),
  temporaryDirectory: new URL('./.build/', import.meta.url),
  signal: cancellation.signal,
});

// Register schemaPlugin with the host as shown above.
// When stopping:
cancellation.abort();
await watcher.close();
```

Rolldown waits for active builds before invoking `closeWatcher`, so that hook
alone cannot interrupt stuck authoring code. Aborting terminates the active
worker and prevents queued generation from starting; normal watch closure also
disposes the plugin through `closeWatcher`. A disposed plugin instance is not
reusable.

Workers only generate into isolated staging directories. The parent promotes
complete, current artifacts using the existing rollback-safe installation.
Workers explicitly report job success or failure; the parent terminates them and
waits for thread exit before promotion or cleanup. Authoring-module timers and
other background handles therefore cannot keep a completed job alive. Exiting
without a completion result fails the build, even with exit code zero.
Cancellation during staging or publication preparation leaves live artifacts intact
and removes temporary outputs. The parent checks cancellation again after directory
validation and the final input-freshness check, immediately before installation starts.
Newly created, empty output
ancestors may remain after cancellation or failure. A promotion already in progress
completes or rolls back before shutdown;
it is not forcibly interrupted. Failed rollback retains recovery backups.
Worker Node arguments use an allowlist for module resolution, preload/loader,
source-map, warning, and symlink settings. Invocation-only, V8/heap, debugging,
and profiling flags are not forwarded; parent CLI heap settings are not converted
into worker resource limits.
`NODE_OPTIONS` remains inherited by workers; only its custom conditions are
explicitly added to worker arguments, without replaying its preloads or loaders.

## Development

```sh
pnpm install --frozen-lockfile
pnpm test
```

`pnpm test` builds and typechecks the library, then runs unit and integration
tests. Use `pnpm unit` for the unit tests alone. Run `pnpm build` before
`pnpm integration` or `pnpm unit:coverage`; integration tests exercise the
compiled Rolldown plugin and its worker.

`pnpm build` emits JavaScript, declaration files, and source maps to `dist/`.
`pnpm pack` builds and packages those files, including the Rolldown worker.
