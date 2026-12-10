# Next.js 14 to 15

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `next` (`>=14.0.0 <15.0.0` -> `15.x`)
- **Requirements:** node >=18.18.0

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan next@15
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `next` -> `^15.0.0`
- Companion `react` (>=19.0.0): Next.js 15 App Router targets React 19.

## Breaking Changes

### Dynamic request APIs (cookies, headers, params) are async (HIGH)

Next.js 15 makes cookies(), headers(), params, and searchParams asynchronous.

**Manual steps:**

- Run @next/codemod next-async-request-api.

Sources: https://nextjs.org/docs/app/building-your-application/upgrading/version-15

## Official Sources

- [Next.js 15 Upgrade Guide](https://nextjs.org/docs/app/building-your-application/upgrading/version-15)
