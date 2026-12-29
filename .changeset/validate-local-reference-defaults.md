---
"json-schema-aot": patch
---

Check authored defaults against their original schema, so `validateDefaults`
correctly handles constraints reached through local `$ref` references.
