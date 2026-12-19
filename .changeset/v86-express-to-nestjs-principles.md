---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Align `express-to-nestjs` generated code with NestJS architectural principles:
- Infer `@Controller("prefix")` from Express `app.use("/prefix", router)` mount points.
- Generate `@Param(...)`, `@Body()`, and `@Query()` parameter bindings on controller methods and typed service signatures.
- Register global `ValidationPipe({ whitelist: true, transform: true })` and `AllExceptionsFilter` (`src/nest/filters/all-exceptions.filter.ts`) in `src/nest/main.ts`.
- Use kebab-case module directories (`interface-auth-routes`) and camelCase DI service properties (`interfaceAuthRoutesService`).
