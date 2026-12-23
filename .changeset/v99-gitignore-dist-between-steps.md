---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Ensure `dist/` (or `outDir`) is added to `.gitignore` during `express-js-to-ts` and `express-to-nestjs` transforms so build verification in step 1 does not leave an untracked `dist/` directory that triggers `E_DIRTY_TREE` on step 2.
