# NestJS 8 to 9

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `@nestjs/core` (`>=8.0.0 <9.0.0` -> `9.x`)
- **Requirements:** node >=16

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan @nestjs/core@9
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@nestjs/common` (^9.0.0): Keep NestJS core packages aligned on v9.
- Companion `@nestjs/platform-express` (^9.0.0): Keep NestJS HTTP adapter aligned on v9.

## Breaking Changes

### Requires Node 16+ and Fastify v4 / Redis v4 updates (MEDIUM)

NestJS 9 drops Node 12/14 support and updates underlying Fastify and microservice transport adapters.

**Manual steps:**

- Ensure Node >= 16 and update @nestjs/platform-fastify / microservice client drivers if used.

Sources: https://docs.nestjs.com/migration-guide

## Official Sources

- [NestJS 9 Migration Guide](https://docs.nestjs.com/migration-guide)
