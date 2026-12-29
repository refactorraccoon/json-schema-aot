---
"json-schema-aot": minor
---

Breaking: generated modules no longer export the raw Ajv `validate` function or
expose Ajv errors on `isValid`. Use `validator['~standard'].validate(value)` for
validation messages and decoded paths. `isValid(value)` remains a type guard.
