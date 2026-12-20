---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Add NestJS infrastructure modules and dynamic Express route-table extraction to `express-to-nestjs`:
- `@Global()` `DatabaseModule` and `RedisModule` with `OnModuleDestroy` shutdown hooks (`app.enableShutdownHooks()`).
- Typed `registerAs("app", ...)` config loaded via `ConfigModule.forRoot({ isGlobal: true, load: [appConfig] })`.
- Global `APP_GUARD` (`AuthGuard`) with `@Public()` on `/health`, `auth`, and `api-docs`.
- Extract dynamic Express route-table tuples (`["/api/v1/...", controller.domain.action]`) in `v1/app.js` and `v2/app.js`.
