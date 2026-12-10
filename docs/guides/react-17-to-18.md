# React 17 to 18

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `react` (`>=17.0.0 <18.0.0` -> `18.x`)
- **Requirements:** node >=14

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan react@18
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `react` -> `^18.0.0`
- `react-dom` -> `^18.0.0`
- Companion `@testing-library/react` (>=13.0.0): Older versions rely on the legacy ReactDOM.render API.
- Companion `@types/react` (^18.0.0): React 18 type definitions remove implicit children from FC.

## Known Blockers & Replacements

- **Incompatible:** `enzyme-adapter-react-17` — No official React 18 Enzyme adapter exists. (Suggest: @testing-library/react)

## Breaking Changes

### ReactDOM.render is replaced by createRoot (HIGH)

React 18 replaces ReactDOM.render and hydrate with createRoot and hydrateRoot.

**Manual steps:**

- Migrate ReactDOM.render(app, el) to createRoot(el).render(app).

Sources: https://react.dev/blog/2022/03/08/react-18-upgrade-guide

## Official Sources

- [How to Upgrade to React 18](https://react.dev/blog/2022/03/08/react-18-upgrade-guide)
