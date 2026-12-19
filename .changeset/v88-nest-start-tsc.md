---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Update `express-to-nestjs` `nest:start` script to run `tsc && node <outDir>/main.js` (emitting full `emitDecoratorMetadata` so `ValidationPipe` works without `ContextUtils` warnings) and add `nest:dev` (`tsx watch src/nest/main.ts`).
