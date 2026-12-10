# Express JavaScript to TypeScript

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `express` (`>=4.0.0 <6.0.0` -> `4.x-ts`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target express-js-to-ts
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `typescript` (^5.7.0): TypeScript compiler for gradual migration.
- Companion `@types/express` (^4.17.21): Type definitions for Express.
- Companion `@types/node` (^22.0.0): Node.js type definitions.

## Breaking Changes

### Add @types/express and @types/node with allowJs tsconfig (MEDIUM)

Gradual JS-to-TS migration enables allowJs in tsconfig.json and installs @types/express and @types/node before converting route files.

**Manual steps:**

- Add tsconfig.json with allowJs: true and checkJs: false initially.
- Type Express handlers with Request, Response, NextFunction from 'express'.

Sources: https://www.typescriptlang.org/docs/handbook/migrating-from-javascript.html

## Official Sources

- [TypeScript Migrating from JavaScript](https://www.typescriptlang.org/docs/handbook/migrating-from-javascript.html)
