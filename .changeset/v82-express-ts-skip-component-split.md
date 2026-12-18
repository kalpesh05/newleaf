---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Skip `split-long-component` refactor targets for `express-js-to-ts` so Express server files and tests are not split into `.constants.ts`/`.utils.ts` after TypeScript conversion (preventing `TS2632` and `TS2304` errors).
