# NewLeaf (working name)

Safe, verified upgrades and migrations for legacy JavaScript and TypeScript projects.

> **Status:** Milestone M0 scaffold complete. `scan`, `plan`, `apply`, and pack runners are upcoming in M1–M4.

## Packages

- `packages/core` (`@newleaf/core`): Core engine (types, config, logger, command runner, and upcoming scan/plan/apply/verify/repair pipeline).
- `packages/cli` (`newleaf`): Thin CLI over `@newleaf/core`.
- `packages/mcp` (`@newleaf/mcp`): MCP server placeholder (M4).
- `packages/action` (`@newleaf/action`): GitHub Action placeholder (M4).
- `packs/`: Community upgrade & migration packs.
- `fixtures/`: Sample projects for integration testing.

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```
