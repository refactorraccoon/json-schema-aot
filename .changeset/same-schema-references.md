---
"json-schema-aot": minor
---

Breaking: `$ref` can only reference the same authored schema. Use local
fragments such as `#/$defs/Email`. References to other exports, files, and
URLs are rejected during generation.
