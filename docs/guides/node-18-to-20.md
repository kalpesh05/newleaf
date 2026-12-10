# Node 18 to 20

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `node` (`>=18.0.0 <20.0.0` -> `20.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan node@20
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/node` (^20.0.0): Keep Node type definitions aligned with Node 20.

## Breaking Changes

### Native addons and URL/TLS stricter defaults (MEDIUM)

Node 20 updates V8 and Ada URL parser; native modules should be rebuilt.

**Manual steps:**

- Rebuild native modules and verify URL parsing behavior.

Sources: https://nodejs.org/en/blog/release/v20.0.0

## Official Sources

- [Node.js 20 Release Notes](https://nodejs.org/en/blog/release/v20.0.0)
