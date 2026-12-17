---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix three issues surfaced together by `newleaf verify` on `Stackby_nextjs_v71`:
- Skip JS/TS reserved keywords (e.g. `default` from `import { default as React }`) and `ImportSpecifier.propertyName`/`BindingElement.propertyName` in `declare var` generation.
- Recursively protect CJS modules `require()`d by protected Node `prebuild`/CLI scripts (e.g. `genrateSitemap.js -> ./getCache`).
- Align legacy CRA `.eslintrc.json` (`react-app`, `prettier`) to `next/core-web-vitals`.
