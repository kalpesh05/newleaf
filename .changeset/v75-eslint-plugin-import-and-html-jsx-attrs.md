---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix ESLint `eslint-plugin-import` resolution crash and HTML-to-JSX attribute errors:
- Detect stale `eslint-plugin-import` (<2.31.0) in `planner.ts` and `phase1-foundation.mjs` and target `^2.31.0` alongside `eslint-config-next` (prevents `ERR_PACKAGE_PATH_NOT_EXPORTED` on `eslint/lib/util/glob-util`).
- Normalize lowercase HTML attributes (`class`, `for`, `srcset`, `contenteditable`, `tabindex`, etc.) and valueless `href`/`alt` attributes on intrinsic JSX elements in `phase2-client-and-env.mjs`.
