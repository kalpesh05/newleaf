# Create React App to Vite

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-10). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `react-scripts` (`>=1.0.0 <6.0.0` -> `vite-6`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target cra-to-vite
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `vite` (^6.0.0): Vite build tool and dev server.
- Companion `@vitejs/plugin-react` (^4.3.0): Official React plugin for Vite.

## Known Blockers & Replacements

- **Replace:** `react-scripts` -> vite / @vitejs/plugin-react (Create React App (react-scripts) is deprecated and replaced by Vite.)

## Breaking Changes

### REACT_APP_* environment variables must use VITE_* and import.meta.env (HIGH)

Vite exposes environment variables on import.meta.env with the VITE_ prefix instead of process.env.REACT_APP_*.

**Manual steps:**

- Rename REACT_APP_* variables in .env files to VITE_* and update TypeScript env.d.ts if needed.

Sources: https://vite.dev/guide/env-and-mode

### index.html moves from public/ to project root with module entry script (HIGH)

Vite serves index.html from the project root and loads the entry file via <script type="module"> instead of HtmlWebpackPlugin.

**Manual steps:**

- Verify index.html at project root references your entry file and remove public/index.html once tested.

Sources: https://vite.dev/guide/

## Official Sources

- [Sunsetting Create React App](https://react.dev/blog/2025/02/14/sunsetting-create-react-app)
- [Vite Getting Started](https://vite.dev/guide/)
