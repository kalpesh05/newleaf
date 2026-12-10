# NestJS 9 to 10

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `@nestjs/core` (`>=9.0.0 <10.0.0` -> `10.x`)
- **Requirements:** node >=16

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan @nestjs/core@10
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `@nestjs/core` -> `^10.0.0`
- `@nestjs/common` -> `^10.0.0`
- `@nestjs/platform-express` -> `^10.0.0`
- Companion `rxjs` (>=7.0.0): NestJS 10 targets RxJS 7+.

## Breaking Changes

### Drops Node 12/14 and separates CacheModule (HIGH)

NestJS 10 requires Node 16+ and moves CacheModule to @nestjs/cache-manager.

**Manual steps:**

- Ensure Node >=16 and migrate CacheModule imports if used.

Sources: https://docs.nestjs.com/migration-guide

## Official Sources

- [NestJS 10 Migration Guide](https://docs.nestjs.com/migration-guide)
