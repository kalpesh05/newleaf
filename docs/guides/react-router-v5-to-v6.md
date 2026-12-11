# React Router v5 to v6

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react-router-dom` (`>=5.0.0 <6.0.0` -> `6.x`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target react-router-v5-to-v6
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- `react-router-dom` -> `^6.28.0`

## Breaking Changes

### <Switch> replaced by <Routes> (HIGH)

React Router v6 replaces <Switch> with <Routes> and <Route component={X}> with <Route element={<X />} />.

**Manual steps:**

- Verify nested route paths and index routes.

Sources: https://reactrouter.com/en/main/upgrading/v5

### useHistory() replaced by useNavigate() (HIGH)

useHistory() is removed in v6; use useNavigate() instead.

**Manual steps:**

- Verify any custom history.listen calls.

Sources: https://reactrouter.com/en/main/upgrading/v5

### <Redirect> replaced by <Navigate replace> (MEDIUM)

<Redirect to="..." /> is replaced by <Navigate to="..." replace />.

Sources: https://reactrouter.com/en/main/upgrading/v5

## Official Sources

- [Upgrading from v5 | React Router](https://reactrouter.com/en/main/upgrading/v5)
