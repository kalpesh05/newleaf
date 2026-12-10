# FAQ

## Does NewLeaf replace Renovate or Dependabot?

No. Renovate and Dependabot handle routine patch/minor version-bump PRs well. NewLeaf complements them for multi-major upgrades, cross-dependency compatibility, and guided migrations.

## What if my project has no tests?

NewLeaf reports the missing `test` script as a warning and lowers confidence. Build, typecheck, lint, and smoke checks still run.

## Does NewLeaf send my code to an LLM?

No, unless you explicitly enable `repair.enabled` and configure an LLM provider. Secrets are redacted before any context is sent.
