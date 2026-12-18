---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Reset stale `.newleaf/state.json` when writing a new plan, rewrite `node *.js` scripts to `tsx *.ts` in `express-js-to-ts`, and declare undeclared assigned globals in-file (`var <name>: any;`) to prevent `"use strict"` `ReferenceError` at runtime.
