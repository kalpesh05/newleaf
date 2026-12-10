# Express 4 to 5

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `express` (`>=4.0.0 <5.0.0` -> `5.x`)
- **Requirements:** node >=18

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan express@5
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@types/express` (^5.0.0): Align Express TypeScript definitions with Express 5.

## Breaking Changes

### Path route matching syntax changes (path-to-regexp v8) (HIGH)

Express 5 updates path-to-regexp: wildcard '*' must be named (e.g. '/*splat'), optional '?' syntax is replaced by braces, and sub-expression regexes in route strings are removed.

**Manual steps:**

- Replace bare '*' wildcards in routes with named parameters like '/*splat' or '{/*splat}'.

Sources: https://expressjs.com/en/guide/migrating-5.html

### Removed legacy res/req methods and async error forwarding (MEDIUM)

Express 5 removes app.del(), res.sendfile(), req.param(), and status/body argument swaps; rejected promises in async route handlers are now automatically forwarded to error middleware.

**Manual steps:**

- Replace app.del() with app.delete(), res.sendfile() with res.sendFile(), and req.param() with req.params/req.body/req.query.

Sources: https://expressjs.com/en/guide/migrating-5.html

## Official Sources

- [Migrating to Express 5](https://expressjs.com/en/guide/migrating-5.html)
