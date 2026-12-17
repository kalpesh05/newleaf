---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Systemic pipeline fixes across planning, package upgrading, cross-file migration, and verification (`0.0.71`):
- Clean `packages/core/packs` on build; support `add`/`update`/`remove` dependency actions; fix post-transform `npm install` ordering and strict `--skip-install` skip receipts.
- Audit transitive/`node_modules` `eslint < 8` and legacy `.eslintrc*`, run bidirectional `ERESOLVE` peer checks, and wire `--dry-run-resolve` on planned dependencies.
- Refresh `ProjectContext` after transforms, key `getRegressions` by resolved command, decouple `tsc --noEmit` + standalone `eslint` before `next build`, iterate deterministic repairs, and add `newleaf verify`.
- Discover non-`src/` roots (`account/`), rewrite stale `.js`/`.jsx` import specifiers across files, ensure CJS→ESM default+named export parity, widen `setState`-only/ambiguous `State` fields, collect `TS2304` into `newleaf-legacy.d.ts`, and gate with an offline `enterprise-cra` `ts.createProgram` E2E test.
