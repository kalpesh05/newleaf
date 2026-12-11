# React 18 to 19

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-09). Review against official sources before applying.

- **Kind:** version-upgrade
- **Subject:** `react` (`>=18.0.0 <19.0.0` -> `19.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan react@19
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `react` -> `^19.0.0`
- `react-dom` -> `^19.0.0`
- Companion `@types/react` (^19.0.0): React 19 requires updated TypeScript definitions.

## Known Blockers & Replacements

- **Incompatible:** `react-joyride` — react-joyride <3 uses removed ReactDOM.unmountComponentAtNode and unstable_renderSubtreeIntoContainer. (Suggest: react-joyride@^3.2.0)

## Breaking Changes

### Removed ReactDOM.render, propTypes, and string refs (HIGH)

React 19 removes deprecated APIs including ReactDOM.render, propTypes, and legacy context.

**Manual steps:**

- Run official React 19 codemods and replace removed APIs.

Sources: https://react.dev/blog/2024/04/25/react-19-upgrade-guide

## Official Sources

- [React 19 Upgrade Guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)
