# json-schema-aot

Compile Draft 2020-12 JSON Schema into standalone JavaScript validators,
TypeScript declarations, and portable JSON files at build time. The generated
validators implement [Standard Schema v1](https://standardschema.dev/) and run
without runtime package dependencies.

**Rolldown and tsdown:** The [`json-schema-aot/rolldown` plugin](docs/bundlers.md)
generates artifacts before bundling and regenerates them when schema inputs
change in watch mode. Use [named entries](docs/bundlers.md#choose-artifact-basenames-with-a-named-entry-map)
to choose artifact basenames in the plugin.

## Quick start

Generation requires Node.js 24 or later. Install the library as a development
dependency:

```sh
npm install -D json-schema-aot
```

Create `scripts/generate-schemas.mjs`:

```js
import { generateArtifacts } from 'json-schema-aot';

await generateArtifacts(
  {
    Configuration: {
      type: 'object',
      properties: { email: { type: 'string', format: 'email' } },
      required: ['email'],
      additionalProperties: false,
    },
  },
  {
    outputDirectory: new URL('../generated/', import.meta.url),
  },
);
```

Run `node scripts/generate-schemas.mjs` before building code that imports the
generated files. For example, create `check-config.mjs` in the project root:

```js
import { validator } from './generated/Configuration.mjs';

const result = validator['~standard'].validate({ email: 'team@example.com' });
if (result.issues) console.error(result.issues);
else console.log(result.value.email);
```

`node check-config.mjs` prints `team@example.com`. Validation returns the original
value on success and issues with messages and decoded paths on failure, such as
`['email']` for a missing email. It never coerces types, applies defaults, or strips
properties.

In `src/contact-email.mts`, `isValid` narrows `unknown` to the generated type:

```ts
import { isValid } from '../generated/Configuration.mjs';

export function contactEmail(input: unknown): string | undefined {
  return isValid(input) ? input.email : undefined;
}
```

## Generated files

| File | What it exports or contains |
| --- | --- |
| `Configuration.mjs` | `validator` for Standard Schema and `isValid` for type guards |
| `Configuration.d.mts` | The `Configuration` data type and declarations for the runtime exports |
| `Configuration.json` | Portable Draft 2020-12 schema for discovery and tooling |

## Generator options

| Option | Usage |
| --- | --- |
| `outputDirectory` | Required path or file URL for a dedicated output directory. Use one writer per output. |
| `fileNames` | Override the shared basename of the three files, for example `{ Configuration: 'config' }`. The exported type remains `Configuration`. |
| `validateDefaults` | Set to `true` to check authored defaults at build time. |

For example, this direct call checks the authored default and generates
`retry-count.mjs`, `retry-count.d.mts`, and `retry-count.json`:

```js
await generateArtifacts(
  { RetryCount: { type: 'integer', minimum: 0, default: 3 } },
  {
    outputDirectory: './generated',
    fileNames: { RetryCount: 'retry-count' },
    validateDefaults: true,
  },
);
```

Use PascalCase schema names and synchronous schemas. Strict keywords, standard
Ajv formats, boolean schemas, and TypeBox definitions are supported. Generation
skips symbol metadata and rejects non-JSON values under string keys or unresolved
references. Use local fragments such as `#/$defs/Email` for `$ref`. References
to another exported schema, a file, or a URL are unsupported. Generated types
describe structure; use the validator to check formats and other constraints.

`validateDefaults` checks defaults declared on the root schema and on subschemas
reached through `properties` and `items`. The check uses the original schema
context, including constraints from local `$ref`s.

Generation stages new files in a private directory beside the output, then
replaces the entire output directory. Keep authored files elsewhere. If
installation fails, it restores the previous output or retains a recovery backup
if restoration fails.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development, tests, and releases.
Licensed under [Apache-2.0](LICENSE).
