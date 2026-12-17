---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

fix(react-to-nextjs): emit module-local ambient `declare var <id>: any;` for undeclared legacy JS identifiers (e.g. `userCurrency`) during `--ts` conversion
