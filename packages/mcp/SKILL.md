---
name: newleaf-migration
description: Run deterministic JS/TS upgrades and architectural migrations (React SPA to Next.js App Router, CRA to Vite, Express to NestJS) using NewLeaf MCP or CLI, then resolve only the remaining aiHandoff tasks.
---

# NewLeaf Deterministic Migration Workflow

Use NewLeaf to handle the **mechanical 80%** of a migration deterministically (AST transforms, configs, env vars, `"use client"` boundaries, route scaffolding, monolithic file splitting) so you do not burn tokens or risk silent omissions on large repos. Then resolve **only** the remaining 20% reported in `aiHandoff`.

## Workflow

1. **Read-Only Readiness Audit (`analyze`)**
   - Call MCP tool `analyze` with `{ projectRoot }` (or CLI `npx @kalpesh05/newleaf analyze --json`).
   - Review `stack`, `ssrBlockers`, `legacyBlockers`, and `confidence.deterministicCoveragePercent`.

2. **Dependency & Upgrade Plan (`plan`)**
   - Call MCP tool `plan` with `{ projectRoot, targets: ["react-to-nextjs"], writePlan: true }` (or `all: true` for dependency/runtime upgrades).
   - Inspect blockers, warnings, and `dependencyAudit` before mutating anything.

3. **Apply Deterministically in an Isolated Workspace (`apply_all`)**
   - Prefer `outDir` so the original repository stays untouched:
     - Call `apply_all` with `{ projectRoot, outDir: "../<app>-migrated", confirm: true, skipInstall: true }` (add `ts: true` for TypeScript conversion, `safeguard: true` for dev error overlay).
   - Always pass `confirm: true` (or `dryRun: true` to preview without writing).

4. **Resolve the Remaining 20% (`aiHandoff`)**
   - `apply_all` returns `aiHandoff.tasks` (also queryable later via `report` with `{ projectRoot, mode: "ai-handoff" }`).
   - Work through each task in `aiHandoff.tasks` by kind:
     - `unresolved-step-item`: inspect the referenced file/config and apply semantic fixes (e.g., dynamic `require()`, custom Redux middleware, unset `.env.local` keys).
     - `verifier-failure`: fix the reported `file`/`line` build, typecheck, or lint error.
     - `dependency-gated`: review breaking changes for major-gated or peer-conflicted packages.

5. **Final Verification (`verify`)**
   - Install dependencies if `skipInstall: true` was used, then call `verify` with `{ projectRoot: "<workspaceRoot>" }`.
   - Confirm `passed: true` and `aiHandoff.totalTasks === 0` (or explicitly report any remaining skipped/manual items).
