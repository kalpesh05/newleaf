# Node 20 to 22

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `node` (`>=20.0.0 <22.0.0` -> `22.x`)

## Run with NewLeaf

```bash
npx newleaf scan
npx newleaf plan node@22
npx newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/node` (^22.0.0): Keep Node type definitions aligned with Node 22.

## Breaking Changes

### V8 12.4 and ESM/native addon updates (MEDIUM)

Node 22 updates V8 and removes legacy experimental flags.

**Manual steps:**

- Verify native addons and test suite under Node 22.

Sources: https://nodejs.org/en/blog/release/v22.0.0

## Official Sources

- [Node.js 22 Release Notes](https://nodejs.org/en/blog/release/v22.0.0)
