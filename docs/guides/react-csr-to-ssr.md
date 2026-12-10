# React CSR to SSR

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react` (`>=18.0.0 <20.0.0` -> `react-ssr`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target react-csr-to-ssr
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `react` (>=18.0.0): renderToPipeableStream and hydrateRoot require React 18+.
- Companion `react-dom` (>=18.0.0): Streaming SSR and hydrateRoot live in react-dom@18+.

## Breaking Changes

### Browser globals (window, document, localStorage) fail during SSR (HIGH)

Code executing at module scope or render time must guard against undefined window/document/localStorage on the server.

**Manual steps:**

- Replace createRoot with hydrateRoot in the client entry.
- Add server entry using renderToPipeableStream or renderToString.
- Move window/document/localStorage access into useEffect or typeof window !== 'undefined' guards.

Sources: https://react.dev/reference/react-dom/client/hydrateRoot

## Official Sources

- [React hydrateRoot Reference](https://react.dev/reference/react-dom/client/hydrateRoot)
