# Contributing

## Local development

Use the Node version in `.nvmrc` and the pnpm version in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm test
```

`pnpm test` builds the library, typechecks source and tests, and runs both test
tiers. Use a narrower command when iterating:

| Command | What it runs |
| --- | --- |
| `pnpm unit` | In-process unit tests |
| `pnpm build && pnpm integration` | Real generation and bundler tests; plugin workers run the built library |
| `pnpm build && pnpm unit:coverage` | Both test tiers with coverage |
| `pnpm pack` | Builds an installable tarball for testing in a separate project |

Change the TypeScript sources in `src/`; the build writes `dist/`. Keep behavior
changes covered by a focused test in `test/` and update the corresponding usage
example when the public API changes. In your pull request, describe the user
impact and how you verified it.

## Changesets and releases

For a user-facing change, run `pnpm exec changeset`. Choose a version bump that
matches the impact, write a short note for package users, and commit the
generated file in `.changeset/` with the change.

Maintainers release from `main`:

1. Run `pnpm exec changeset version` on a release branch. Review the updated
   version and `CHANGELOG.md`, then commit and merge the release changes.
2. From the merged release commit, run `pnpm test` and
   `pnpm exec changeset publish` with npm publishing access. Push the release
   tag created by Changesets.
