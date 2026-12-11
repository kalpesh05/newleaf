# JavaScript / PropTypes to TypeScript

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react` (`>=16.0.0 <20.0.0` -> `typescript-5`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target proptypes-to-ts
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `typescript` (^5.7.3): TypeScript compiler replaces runtime PropTypes validation.
- Companion `@types/react` (^19.0.0): React TypeScript definitions.

## Known Blockers & Replacements

- **Replace:** `prop-types` -> typescript@^5.7.3 (Runtime prop-types is replaced by compile-time TypeScript interfaces.)

## Breaking Changes

### PropTypes converted to TypeScript interfaces (MEDIUM)

Component.propTypes definitions are converted to TypeScript interfaces and .js/.jsx files are renamed to .ts/.tsx.

**Manual steps:**

- Run tsc --noEmit and refine any inferred unknown types.

Sources: https://react.dev/learn/typescript

## Official Sources

- [TypeScript with React](https://react.dev/learn/typescript)
