---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Upgrade `express-to-nestjs` to generate a full idiomatic NestJS architecture:
- `nest-cli.json` (`sourceRoot: "src/nest"`, `entryFile: "main"`).
- `ConfigModule.forRoot({ isGlobal: true })` (`@nestjs/config`) + `ConfigService` injection in services.
- `src/nest/common/` (`AllExceptionsFilter`, `AuthGuard`, `@Public()`, `@CurrentUser()`, `LoggingInterceptor`).
- Per-module DTO classes (`dto/<domain>.dto.ts`) with `class-validator` `@Allow()` so `ValidationPipe({ whitelist: true })` does not strip payloads.
- Clean domain names & prefixes (`auth`, `domains`, `users`, `api-docs`, `v3-app`), module `exports`, and `@nestjs/testing` `*.controller.spec.ts` stubs.
