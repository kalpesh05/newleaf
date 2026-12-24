---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Upgrade `next-14-to-15` async request APIs transform to full TypeScript AST: support `cookies()`, `headers()`, and `draftMode()` (including aliased imports), automatically add `async` to enclosing functions, wrap App Router `params` and `searchParams` types in `Promise<...>`, await destructured `params`/`searchParams` in App Router files, and honor `@migrate-ignore`.
