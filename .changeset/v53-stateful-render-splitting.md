---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Extend deterministic monolithic component splitting to extract read-only `this.props` / `this.state` class `_render*` methods and nested `render*` helpers in functional components into `*.sections.{tsx,jsx}` with AST free-variable analysis and `hasZeroParseDiagnostics` gating.
