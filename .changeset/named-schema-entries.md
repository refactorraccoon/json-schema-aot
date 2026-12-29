---
"json-schema-aot": minor
---

Accept arrays of schema module paths and named entry maps in the Rolldown
plugin. Map keys choose artifact basenames; an `{ input, exportName }`
descriptor selects a single schema from a module with multiple exports.

Breaking: replace the plugin's `fileNames` option with a named entry map.
Direct `generateArtifacts()` calls still accept `fileNames`.
