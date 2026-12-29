---
"json-schema-aot": minor
---

Breaking: stop generating `schema-values.mjs` and `schema-values.d.mts`. Read
the generated JSON files for schema documents. Declarations alongside the
validators still describe the validated data.
