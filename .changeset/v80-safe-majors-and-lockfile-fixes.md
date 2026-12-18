---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix three real-world planner/lockfile issues uncovered during Stackby_API migration:
- Classify lockfile `dev: true` entries not declared in `package.json` as `transitive` instead of direct `dev` dependencies.
- Gate unbacked `peer-conflict` cross-major upgrades out of `--safe-majors` plans.
- Prevent `@types/<pkg>` from upgrading to a major version higher than `<pkg>` (e.g. `@types/express@5` when `express` is `4.x`).
