---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Harden `cra-to-vite` migration pack: convert SVGR `ReactComponent` imports to `?react` with `vite-plugin-svgr`, rewrite `process.env.NODE_ENV` / `PUBLIC_URL` / bracketed `REACT_APP_*` env accesses, migrate `.env*` `REACT_APP_*` keys to `VITE_*`, sync `package.json` `homepage`/`proxy` into `vite.config.*`, remove `react-scripts` and add Vite devDependencies, use ESM-safe `__dirname` in `vite.config.*`, and scaffold `src/vite-env.d.ts` for TypeScript projects.
