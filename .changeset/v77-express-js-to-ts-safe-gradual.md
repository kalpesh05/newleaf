---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Improve `express-js-to-ts` migration pack so large Express repositories receive a working, zero-error TypeScript setup (`allowJs: true`, `checkJs: false`, `strict: true`, `moduleDetection: "force"`, `typecheck` and `build` scripts) without regex-corrupting multi-line `module.exports` or non-app directories.
