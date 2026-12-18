---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Ensure `express-js-to-ts` produces a zero-error `tsc --noEmit` output out of the box on large Express repositories: augment `Error` in `types/express-globals.d.ts`, deduplicate `TS1117` duplicate object keys via AST, and scope `// @ts-nocheck` to only legacy files with remaining strict TS errors.
