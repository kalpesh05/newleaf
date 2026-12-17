---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix TS parameter type placement with default initializers (`({ a }: Props = {})`), resolve `.js`/`.jsx` refactorTargets to `.ts`/`.tsx` after `--ts` rename, run monolithic splitting on `split-server-client` targets, fix `PropertySignature` name collisions on `interface` extraction, extract pure camelCase `const` configs and arrow utils, and isolate per-route errors in `phase3`.
