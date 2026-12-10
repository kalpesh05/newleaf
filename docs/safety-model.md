# Safety Model

NewLeaf is built around **safe upgrading, not fast upgrading**:

1. **Read-Only Scan:** `newleaf scan` never executes project code.
2. **Release-Age Cooldown:** Versions newer than `policy.minReleaseAgeDays` (default `7`) are skipped unless `allowYoungIfSecurityFix` is enabled and an active advisory affects the package.
3. **Known-Bad & Supply-Chain Checks:** Packs can list `knownBadVersions`; `scan` and `plan` check npm provenance, install scripts, and maintainer changes.
4. **Isolated Branches & Checkpoints:** `newleaf apply` refuses dirty working trees, creates `newleaf/<step-id>-<slug>`, commits after each action, and supports `newleaf rollback`.
5. **Code-Enforced AI Guardrails:** Any LLM repair patch is rejected if it skips/deletes tests, adds `@ts-ignore`/`@ts-nocheck`/`eslint-disable`/`any`, edits lockfiles or CI/test configs, escapes the project root, or exceeds file/line budgets.
