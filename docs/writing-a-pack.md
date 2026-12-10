# Writing an Upgrade Pack

Every framework and runtime rule lives in `packs/<pack-id>/`, never hard-coded in `newleaf-core`.

## Scaffold & Test

```bash
npx @kalpesh05/newleaf pack new my-pack-id
npx @kalpesh05/newleaf pack test my-pack-id
```

## Required Files

- `pack.json`: Manifest (`apiVersion: 1`, `kind`, `subject`, `from`, `to`, `status`, `sources`).
- `breaking-changes.json`: Breaking change entries with official `sources` URLs.
- `rules.json`: `dependencyMoves`, `companions`, `incompatible`, `replacements`, `knownBadVersions`, `verifyHints`.
- `fixtures/before/` and `fixtures/after/`: Expected transform outputs verified for **idempotency**.
