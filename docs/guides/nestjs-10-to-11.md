# NestJS 10 to 11

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `@nestjs/core` (`>=10.0.0 <11.0.0` -> `11.x`)
- **Requirements:** node >=20

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan @nestjs/core@11
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `@nestjs/core` -> `^11.0.0`
- `@nestjs/common` -> `^11.0.0`
- `@nestjs/platform-express` -> `^11.0.0`

## Breaking Changes

### Requires Node 20+ and updates Express/Fastify adapters (HIGH)

NestJS 11 drops Node 16/18 and updates Express 5 path matching behavior.

**Manual steps:**

- Verify route wildcards and Node >=20 before upgrading.

Sources: https://docs.nestjs.com/migration-guide

## Official Sources

- [NestJS 11 Migration Guide](https://docs.nestjs.com/migration-guide)
