# json-schema-aot

## Build and verify

- Use Node 26 (`.nvmrc`) and the pnpm pin in `package.json`. Install with `pnpm install --frozen-lockfile`. Node 24 is the generator's consumer minimum.
- `pnpm test` builds, typechecks, then runs unit and integration tests. Run `pnpm build` first when invoking `pnpm typecheck`, `pnpm integration`, or `pnpm unit:coverage` directly: integration specs import the compiled plugin from `dist/`. Despite its name, `unit:coverage` runs both tiers.
- After building, target a watch test with `pnpm integration test/rolldown/plugin.integration.spec.mts -t 'reloads transitive inputs'`. The same file and `-t` filters work with `pnpm unit`. Real builds, workers, and native watchers belong in `*.integration.spec.mts`; the unit timeout is 2 seconds.
- The TypeScript `~7.0.2` range matches the current `rolldown-plugin-dts` peer (`~7.0.0` for TypeScript 7). Check that peer and rerun `test/rolldown/tsdown.integration.spec.mts` when updating the declaration toolchain.

## Generator and plugin contracts

- `src/index.mts` serves direct callers and the schema worker. The generator needs Rolldown for Ajv helper bundling and schema-value declarations. Generated validators must run without installed dependencies or runtime code generation; see `test/generator.integration.spec.mts`.
- Keep generation serialized and the worker confined to staging. The parent in `src/rolldown/publish.mts` rechecks directory ownership, input freshness, and cancellation after preparing the output parent and before installation. A failed rollback must retain the backup.
- Edit `src/` and use emitted `.mjs` specifiers in `.mts` imports. `pnpm pack` rebuilds `dist/`; keep `dist/rolldown/schema-worker.mjs` in the tarball and the manifest's `sideEffects` list.
- Use `inputOptions` for tsdown's separate CJS declaration build. For a programmatic watcher, abort generation before awaiting watcher shutdown. See [the bundler guide](docs/bundlers.md) for the build and watch contract.

## Commits and changesets

- Always use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for commit messages: `<type>[optional scope][!]: <description>`, for example `docs: update the repository guide`.
- Add a [changeset](CONTRIBUTING.md#changesets-and-releases) for user-facing changes. If the checkout only has a remote-tracking `main`, use `pnpm exec changeset status --since=origin/main`.
