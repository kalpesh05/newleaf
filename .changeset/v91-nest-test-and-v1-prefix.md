---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix `V1AppController` route prefix in `express-to-nestjs` (using `@Controller()` when routes already include `/api/...`), and add `jest`, `ts-jest`, `src/nest/jest.config.cjs`, and `nest:test` so generated `*.controller.spec.ts` unit tests run out of the box.
