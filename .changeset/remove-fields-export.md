---
"json-schema-aot": minor
---

Breaking: generated validator modules no longer export `fields`. Derive the
declared top-level field names from the generated JSON Schema's `properties`
when needed.
