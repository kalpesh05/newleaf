# AGENTS.md - rules for coding agents working on NewLeaf

1. Read `01-PRD.pdf` .. `04-Build-Plan-and-Agent-Instructions.pdf` before writing code.
2. Work on ONE milestone task at a time. Do not start the next milestone early.
3. TypeScript strict mode. No `any` unless justified in a comment. ESM only.
4. Validate every external input and every persisted file with `zod`.
5. The `core` package must not import from `cli`, `mcp` or `action`.
6. No framework-specific logic in `core`. It belongs in `packs/`.
7. Every command the tool executes goes through one `runCommand` helper that logs it (no direct `child_process` calls elsewhere).
8. Never use the real network in tests. Use recorded fixtures and a fake LLM provider.
9. Every task needs tests. Guardrails and planner need adversarial tests.
10. Add a dependency only when really needed; list it in the PR description with the reason. Prefer small, maintained packages.
11. Small commits, conventional commit messages (`feat:`, `fix:`, `test:`, `docs:`).
12. Do not weaken checks (no skipped tests, no `@ts-ignore`, no lint disabling) to make a build pass. Fix the cause or report it.
13. Update docs and the changeset when behaviour changes.
14. When finished with a task: run build, typecheck, lint and tests, then summarise what was done, what was not done and any open questions.
15. Never choose `"latest"` blindly. Version selection must follow the policy (cooldown, known-bad list, advisories) and record its reason.
