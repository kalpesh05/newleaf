---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Implement Phase 1 & Phase 3 of the Express-to-NestJS roadmap:
- Prevent NestJS stub controllers from shadowing mounted legacy Express routers (`v1/app`, `v2/app`) by emitting commented route blueprints until each route is ported.
- Remove the 40-route cap and split large Express route aggregators (`>25` routes) into domain-specific NestJS modules (`v1-tables`, `v1-workspaces`, `v1-stacks`, `v1-auth`, etc.).
- Suppress frontend-only diagnostics (`Window/SDK globals`, `PropTypes`, `CommonJS -> ESM`) on backend plan summaries.
