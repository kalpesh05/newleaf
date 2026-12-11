# React SPA to Next.js

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react` (`>=17.0.0 <20.0.0` -> `next-15`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target react-to-nextjs
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `react-joyride` -> `^3.2.0`
- Companion `next` (^15.0.0): Next.js framework package.

## Known Blockers & Replacements

- **Replace:** `react-scripts` -> next (Create React App is replaced by Next.js.)

## Breaking Changes

### File-based App Router, 'use client' directives, and NEXT_PUBLIC_ env vars (HIGH)

Converting a React SPA to Next.js replaces client-only routers with Next.js App/Pages Router, requires 'use client' on interactive components, and renames REACT_APP_/VITE_ env vars to NEXT_PUBLIC_.

**Manual steps:**

- Install next and add app/layout.tsx and next.config.ts.
- Add 'use client' to components using hooks or browser APIs.
- Migrate react-router-dom routes to app/ folders and next/link.

Sources: https://nextjs.org/docs/app/building-your-application/upgrading/from-vite

## Official Sources

- [Migrating from Vite / CRA to Next.js](https://nextjs.org/docs/app/building-your-application/upgrading/from-vite)
