# Enzyme / Jest to Vitest / React Testing Library

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `enzyme` (`>=3.0.0 <4.0.0` -> `vitest-2`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target enzyme-to-vitest
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `vitest` (^2.1.8): Vitest test runner replaces Jest.
- Companion `@testing-library/react` (^16.1.0): React Testing Library replaces Enzyme.

## Known Blockers & Replacements

- **Replace:** `enzyme` -> @testing-library/react@^16.1.0 (Enzyme is incompatible with React 18/19; migrate to React Testing Library.)

## Breaking Changes

### shallow()/mount() replaced by RTL render() (HIGH)

Enzyme shallow() and mount() are replaced by React Testing Library render() and screen/fireEvent.

**Manual steps:**

- Replace Enzyme wrapper assertions (.find, .state, .instance) with RTL queries.

Sources: https://testing-library.com/docs/react-testing-library/migrate-from-enzyme/

### jest.* globals replaced by vi.* (MEDIUM)

Jest mock/spy globals (jest.fn, jest.spyOn, jest.mock) are rewritten to Vitest vi.*.

Sources: https://vitest.dev/guide/migration.html

## Official Sources

- [Migrating from Enzyme to React Testing Library](https://testing-library.com/docs/react-testing-library/migrate-from-enzyme/)
- [Migrating from Jest to Vitest](https://vitest.dev/guide/migration.html)
