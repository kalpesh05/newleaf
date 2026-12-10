# Node 16 to 18

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `node` (`>=16.0.0 <18.0.0` -> `18.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan node@18
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/node` (^18.0.0): Keep Node type definitions aligned with Node 18.

## Breaking Changes

### OpenSSL 3 is used; legacy hashes may fail (HIGH)

Older toolchains (such as webpack 4) can fail under OpenSSL 3 unless upgraded or configured with --openssl-legacy-provider.

**Manual steps:**

- Upgrade webpack to 5.x or set NODE_OPTIONS=--openssl-legacy-provider temporarily.

Sources: https://nodejs.org/en/blog/release/v18.0.0

## Official Sources

- [Node.js 18 Release Notes](https://nodejs.org/en/blog/release/v18.0.0)
