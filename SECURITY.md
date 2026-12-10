# Security Policy

## Reporting a Vulnerability

Please do not open public issues for security vulnerabilities. Report them privately to the repository maintainers with reproduction steps and impact details.

## Design Guarantees

- `scan` does not execute project code.
- Default release-age cooldown is 7 days unless a security fix requires an exception.
- Every shell command executed by NewLeaf is logged via `runCommand`.
- LLM usage is opt-in and secrets are redacted before leaving the machine.
