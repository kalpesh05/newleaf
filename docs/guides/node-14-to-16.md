# Node 14 to 16

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `node` (`>=14.0.0 <16.0.0` -> `16.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan node@16
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/node` (^16.0.0): Keep Node type definitions aligned with Node 16.

## Known Blockers & Replacements

- **Replace:** `request` -> undici / axios (Deprecated and unmaintained.)

## Breaking Changes

### V8 upgraded to 9.0; native addons may require rebuild (MEDIUM)

Native addons compiled against Node 14 ABI must be rebuilt or upgraded for Node 16.

**Manual steps:**

- Rebuild or upgrade native dependencies (e.g., node-sass, sharp).

Sources: https://nodejs.org/en/blog/release/v16.0.0

## Official Sources

- [Node.js 16 Release Notes](https://nodejs.org/en/blog/release/v16.0.0)
