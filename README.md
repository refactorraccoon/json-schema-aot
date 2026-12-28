# json-schema-aot

Compile Draft 2020-12 JSON Schema into standalone JavaScript validators,
TypeScript declarations, and portable JSON files at build time. The generated
validators implement [Standard Schema v1](https://standardschema.dev/) and run
without runtime package dependencies.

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
value on success and issues with decoded paths on failure, such as `['email']`
for a missing email. It never coerces types, applies defaults, or strips properties.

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
| `Configuration.mjs` | `validator` for Standard Schema, `isValid` for type guards, `validate` for raw Ajv `{ valid, errors }`, and `fields` for declared root properties |
| `Configuration.d.mts` | The `Configuration` data type and declarations for the runtime exports |
| `json-schemas/Configuration.json` | Portable Draft 2020-12 schema |
| `schema-values.mjs` and `.d.mts` | Deeply frozen named schema values and their literal types |

## Generator options

| Option | Usage |
| --- | --- |
| `outputDirectory` | Required path or file URL for a dedicated output directory. Use one writer per output. |
| `temporaryDirectory` | Optional path or file URL. Omit it to let the generator create a temporary folder under `os.tmpdir()`. An explicit staging directory must be separate from the output and on the same filesystem. |
| `fileNames` | Override basenames, for example `{ Configuration: 'config' }`. The exported type remains `Configuration`. |
| `jsonDirectory` | Defaults to `json-schemas`. Use `'.'` to emit JSON next to the validators. |
| `validateDefaults` | Set to `true` to check authored defaults on schemas reached through `properties` and `items`. Validation never applies defaults. |
| `promote` | Override the final directory installation, primarily for tests. |

Use PascalCase schema names and synchronous schemas. Strict keywords, standard
Ajv formats, boolean schemas, and TypeBox definitions are supported. Generation
skips symbol metadata and rejects non-JSON values under string keys or unresolved
references. Generated types describe structure; use the validator to check
formats and other constraints.

Generation replaces the entire output directory after staging the new files.
Keep authored files elsewhere. When system temp is on a different filesystem,
the default installer restages the completed artifacts beside the output. If
installation fails, it restores the previous output or retains a recovery
backup if restoration fails.
The installer is also available as `replaceDirectory({ prepared, output, backup })`
from `json-schema-aot/replace-directory`.

## Build-tool integration

Use [`json-schema-aot/rolldown`](docs/bundlers.md) to generate artifacts before
bundling and regenerate when schema inputs change in watch mode. The guide has
runnable examples for both Rolldown and tsdown.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development, tests, and releases.
Licensed under [Apache-2.0](LICENSE).
