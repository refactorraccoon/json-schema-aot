---
"json-schema-aot": minor
---

Breaking: remove `temporaryDirectory` from the generator and Rolldown plugin
options. Generation stages artifacts in a private sibling of the output
directory so installation can rename them on the same filesystem.
