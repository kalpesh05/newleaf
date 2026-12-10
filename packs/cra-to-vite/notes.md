# Create React App to Vite Migration Notes

Create React App (`react-scripts`) was officially sunset in February 2025. Migrating to Vite provides fast HMR, modern ESM bundling, and maintained React 18/19 support.

## Automated Steps

1. Rewrites `process.env.REACT_APP_*` references to `import.meta.env.VITE_*`.
2. Scaffolds `vite.config.ts` (or `vite.config.mjs` for JS projects) with `@vitejs/plugin-react`.
3. Generates root `index.html` from `public/index.html` with `%PUBLIC_URL%` cleaned up and the module entry `<script>` injected.

## Manual Follow-up

- Update `package.json` scripts: `"dev": "vite"`, `"build": "vite build"`, `"preview": "vite preview"`.
- Rename `REACT_APP_*` keys in `.env*` files to `VITE_*`.
- Rename `.js` files containing JSX to `.jsx` if Vite reports JSX syntax errors.
