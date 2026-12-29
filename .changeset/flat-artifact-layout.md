---
"json-schema-aot": minor
---

Breaking: remove `jsonDirectory`. Each schema's `.json`, `.mjs`, and `.d.mts`
files now share a basename and directory. Update imports and copy rules that
previously read from the generated `json-schemas/` subdirectory.
