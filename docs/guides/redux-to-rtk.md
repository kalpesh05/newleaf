# Classic Redux to Redux Toolkit

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `redux` (`>=3.0.0 <5.0.0` -> `rtk-2`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target redux-to-rtk
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `@reduxjs/toolkit` (^2.5.0): Redux Toolkit replaces legacy createStore and switch/case reducers.

## Known Blockers & Replacements

- **Replace:** `redux` -> @reduxjs/toolkit@^2.5.0 (Classic redux createStore is deprecated in favor of @reduxjs/toolkit configureStore and createSlice.)

## Breaking Changes

### createStore() replaced by configureStore() (MEDIUM)

Classic Redux createStore is deprecated in favor of @reduxjs/toolkit configureStore({ reducer }).

**Manual steps:**

- Verify middleware and devtools configuration in configureStore.

Sources: https://redux.js.org/usage/migrating-to-modern-redux

### Switch/case reducers replaced by createSlice() (MEDIUM)

Legacy switch/case reducers and connect() HOCs should migrate to createSlice() and useSelector/useDispatch.

**Manual steps:**

- Replace connect() HOCs with useSelector and useDispatch hooks.

Sources: https://redux.js.org/usage/migrating-to-modern-redux

## Official Sources

- [Migrating to Modern Redux | Redux Toolkit](https://redux.js.org/usage/migrating-to-modern-redux)
