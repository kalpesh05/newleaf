# useEffect Fetch to TanStack Query

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react` (`>=17.0.0 <20.0.0` -> `tanstack-query-5`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target fetch-to-tanstack-query
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@tanstack/react-query` (^5.62.0): TanStack Query replaces manual useEffect + fetch + loading/error state.

## Breaking Changes

### Wrap app root in <QueryClientProvider> (MEDIUM)

TanStack Query requires a <QueryClientProvider client={queryClient}> at the application root.

**Manual steps:**

- Wrap your root App component in <QueryClientProvider client={queryClient}>.

Sources: https://tanstack.com/query/latest/docs/framework/react/quick-start

## Official Sources

- [TanStack Query v5 Overview](https://tanstack.com/query/latest/docs/framework/react/overview)
