# React 16 to 17

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `react` (`>=16.0.0 <17.0.0` -> `17.x`)
- **Requirements:** node >=12

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan react@17
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `react-dom` (^17.0.2): react-dom must match react 17.
- Companion `@types/react` (^17.0.0): Align React TypeScript types with React 17.
- Companion `@types/react-dom` (^17.0.0): Align ReactDOM TypeScript types with React 17.

## Breaking Changes

### Event delegation attaches to root container instead of document (MEDIUM)

React 17 attaches event handlers to the root DOM container where React is rendered rather than document, which can affect stopPropagation() with native document listeners.

**Manual steps:**

- Audit any manual document.addEventListener calls that expect React synthetic events to bubble to document.

Sources: https://legacy.reactjs.org/blog/2020/10/20/react-v17.html

### SyntheticEvent pooling removed and useEffect cleanup runs asynchronously (LOW)

e.persist() is now a no-op and useEffect cleanup functions run asynchronously after the screen is painted.

**Manual steps:**

- Verify effect cleanups do not rely on synchronous execution during unmount.

Sources: https://legacy.reactjs.org/blog/2020/10/20/react-v17.html

## Official Sources

- [React v17.0 Upgrade Guide](https://legacy.reactjs.org/blog/2020/10/20/react-v17.html)
