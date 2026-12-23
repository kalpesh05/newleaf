---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Add a post-scaffold TypeScript pre-emit check in `scaffold-nestjs-strangler.mjs` to mark non-`src/nest/` legacy files that fail under newly added `@types/express@5` / `@types/jest` with `@ts-nocheck` while keeping `src/nest/**/*.ts` strict.
