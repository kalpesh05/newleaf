---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Chain Express JS-to-TS conversion before NestJS strangler scaffolding when `--ts` is passed to `plan` or `apply`, and normalize `tsconfig.json` compiler options (`module`, `rootDir`, decorators) across both steps.
