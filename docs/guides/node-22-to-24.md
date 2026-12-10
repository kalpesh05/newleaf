# Node 22 to 24

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `node` (`>=22.0.0 <24.0.0` -> `24.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan node@24
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/node` (^24.0.0): Keep Node type definitions aligned with Node 24.

## Breaking Changes

### V8 13.6, npm 11, and global URLPattern (MEDIUM)

Node 24 updates V8 to 13.6, ships npm 11, exposes URLPattern globally, and drops legacy 32-bit/MSVC build targets and deprecated runtime APIs.

**Manual steps:**

- Rebuild native addons under Node 24 and verify package-lock.json compatibility with npm 11.
- Review any deprecated runtime APIs or custom URLPattern polyfills.

Sources: https://nodejs.org/en/blog/release/v24.0.0

## Official Sources

- [Node.js 24 Release Notes](https://nodejs.org/en/blog/release/v24.0.0)
