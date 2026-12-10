# Express to NestJS (Guided Strangler Migration)

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `express` (`>=4.0.0 <6.0.0` -> `nestjs-11`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target express-to-nestjs
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@nestjs/core` (^11.0.0): Core NestJS runtime.
- Companion `@nestjs/common` (^11.0.0): NestJS decorators and HTTP primitives.
- Companion `@nestjs/platform-express` (^11.0.0): Express adapter for incremental strangler migration.
- Companion `reflect-metadata` (^0.2.2): Required by NestJS dependency injection.
- Companion `rxjs` (^7.8.1): Required by NestJS.

## Breaking Changes

### Route-by-route strangler migration from Express routers to NestJS modules (HIGH)

Migrating Express to NestJS should be performed module by module using NestExpressApplication while preserving middleware ordering and HTTP response parity.

**Manual steps:**

- Bootstrap NestJS alongside existing Express routes.
- Convert one Express router at a time into a NestJS @Controller and @Injectable service.
- Verify route parity using the HTTP replay verifier before removing the legacy Express route.

Sources: https://docs.nestjs.com/techniques/performance

## Official Sources

- [NestJS Express Adapter Docs](https://docs.nestjs.com/techniques/performance)
