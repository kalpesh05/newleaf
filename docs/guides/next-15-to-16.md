# Next.js 15 to 16

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `next` (`>=15.0.0 <16.0.0` -> `16.x`)
- **Requirements:** node >=20.9.0

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan next@16
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `react` (^19.0.0): Next.js 16 requires React 19.
- Companion `react-dom` (^19.0.0): Next.js 16 requires ReactDOM 19.
- Companion `eslint-config-next` (^16.0.0): Keep Next.js ESLint rules aligned with Next.js 16.

## Breaking Changes

### Turbopack is the default bundler for dev and build (MEDIUM)

Next.js 16 uses Turbopack by default. Custom webpack configs in next.config.* require --webpack or migrating to turbopack options.

**Manual steps:**

- Review custom webpack configuration in next.config.* and migrate to Turbopack rules or pass --webpack.

Sources: https://nextjs.org/docs/app/guides/upgrading/version-16

### Synchronous access to cookies(), headers(), params, and searchParams removed (HIGH)

Next.js 16 removes the temporary synchronous compatibility layer for dynamic request APIs; all calls must be awaited.

**Manual steps:**

- Ensure every call to cookies(), headers(), draftMode(), params, and searchParams is awaited.

Sources: https://nextjs.org/docs/app/guides/upgrading/version-16

## Official Sources

- [Next.js 16 Upgrade Guide](https://nextjs.org/docs/app/guides/upgrading/version-16)
