---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Add Stage 1 deterministic handler porting and automatic legacy Express strangler fallback to `express-to-nestjs`:
- Deterministically port simple inline Express handlers (`res.json(...)`, `res.send(...)`, `res.status(code).json(...)`) into NestJS service `return` / `throw new HttpException(...)` statements.
- Auto-detect non-listening Express router entrypoints (`app.js`, `v1/app.js`, `v2/app.js`, etc.) and mount them safely in `src/nest/main.ts` (`MOUNT_LEGACY_EXPRESS !== "false"`) with `try/catch` fallback.
