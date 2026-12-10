# Next.js 13 to 14

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `next` (`>=13.0.0 <14.0.0` -> `14.x`)
- **Requirements:** node >=18.17.0

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan next@14
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `next` -> `^14.0.0`
- Companion `react` (>=18.2.0): Next.js 14 requires React 18.2+.
- Companion `react-dom` (>=18.2.0): Next.js 14 requires React DOM 18.2+.

## Breaking Changes

### Minimum Node.js version raised to 18.17 (HIGH)

Next.js 14 drops support for Node.js 16.

**Manual steps:**

- Ensure Node.js >=18.17.0.

Sources: https://nextjs.org/docs/app/building-your-application/upgrading/version-14

## Official Sources

- [Next.js 14 Upgrade Guide](https://nextjs.org/docs/app/building-your-application/upgrading/version-14)
