# newleaf-mcp

MCP (Model Context Protocol) server for **NewLeaf** — deterministic JS/TS upgrades and architectural migrations (`react-to-nextjs`, `cra-to-vite`, `express-to-nestjs`, and more) designed for AI coding agents.

Instead of burning tokens having an LLM manually rewrite hundreds of files, let your agent call `newleaf-mcp` to execute the deterministic 80% in seconds (into an isolated `--out-dir` or branch) and return a structured `aiHandoff` task list for the remaining 20%.

## Quick Setup

Add `newleaf-mcp` to your MCP client configuration (Cursor, Claude Code, Antigravity, Codex, etc.):

```json
{
  "mcpServers": {
    "newleaf": {
      "command": "npx",
      "args": ["-y", "newleaf-mcp"]
    }
  }
}
```

Or if running from a local monorepo build:

```json
{
  "mcpServers": {
    "newleaf": {
      "command": "node",
      "args": ["/absolute/path/to/upkill/packages/mcp/dist/index.js"]
    }
  }
}
```

## Exposed Tools

| Tool         | Purpose                                                                      | Key Inputs                                                                           |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `analyze`    | Read-only AST readiness audit (confidence score, SSR & legacy blockers)      | `projectRoot`                                                                        |
| `scan`       | Audits dependencies, Node EOL, OSV advisories, and upgrade paths             | `projectRoot`, `offline?`                                                            |
| `plan`       | Builds an ordered upgrade plan and writes `.newleaf/plan.json`               | `projectRoot`, `targets?`, `all?`, `offline?`, `writePlan?`                          |
| `apply_all`  | Runs all planned steps (supports `outDir` isolation) and returns `aiHandoff` | `projectRoot`, `outDir?`, `confirm?`, `dryRun?`, `skipInstall?`, `safeguard?`, `ts?` |
| `apply_step` | Runs a single planned step on an isolated git branch                         | `projectRoot`, `stepId`, `confirm?`, `dryRun?`, `skipInstall?`                       |
| `verify`     | Runs build, typecheck, lint, and test verifiers and returns `aiHandoff`      | `projectRoot`                                                                        |
| `report`     | Returns `status`, `state`, `scan-md`, `verify-receipt`, or `ai-handoff`      | `projectRoot`, `mode`, `offline?`                                                    |

## Agent Skill

See [SKILL.md](./SKILL.md) for the step-by-step agent workflow (`analyze` → `plan` → `apply_all` → resolve `aiHandoff` → `verify`).

## Security Hardening

- **Workspace Confinement:** Set `NEWLEAF_MCP_ALLOWED_ROOTS=/path/to/workspaces` (comma-separated) in the MCP `env` block to restrict all tool operations (`projectRoot` and `outDir`) to approved directories, blocking path traversal and symlink escapes.
- **Built-in Guardrails:** Rejects filesystem roots (`/`), null-byte/control-character paths, overlapping `outDir` paths, symlinks during `outDir` copy, and malformed `stepId` / `targets` parameters. Mutating tools (`apply_all`, `apply_step`) require `confirm: true`.
