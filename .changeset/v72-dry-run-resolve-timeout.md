---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Make `--dry-run-resolve` non-fatal on timeout (300s timeout + warning fallback) so large lockfiles (2000+ packages) still complete `newleaf plan`.
