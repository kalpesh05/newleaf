---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Upgrade `express-js-to-ts` to perform full TypeScript AST-based `.js` -> `.ts` conversion across Express repositories (typing Express `(req, res, next)` handlers, parameters, class `this` fields, empty arrays/objects, `catch` clauses, and generating `types/express-globals.d.ts` for Express `Request`/`Response` augmentations and legacy JS globals).
