---
"newleaf-mcp": minor
"newleaf-action": minor
---

Expose full AI-era migration and CI gate workflows:

- `newleaf-mcp`: add `analyze`, `apply_all` (with `outDir` isolation and `aiHandoff` task summary), `verify`, and `report` (`verify-receipt`, `ai-handoff`) plus `SKILL.md` and MCP setup docs.
- `newleaf-action`: add `analyze` (with `min-confidence` readiness gate) and `verify` modes for standalone PR checks.
