---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Fix systemic TS errors revealed by `tsc --noEmit --types node` on `Stackby_nextjs_v73` (`0.0.74`):
- Set `compilerOptions.types: ["node"]` and exclude `src/helpers/renderer.tsx` in `tsconfig.json` (prevents `TS2688` on stray `@types/*`).
- Declare `this.<field>: any;` on migrated class components for dynamic JS instance fields (`this.wrapperRef`, `this.timer`, `this.textArea`, etc.).
- Use `any` for `useRef(null)` and inline JSX event handlers (`onChange`, `onClick`, `onSubmit`), and wrap `ref={(el) => (this.x = el)}` in a void block `{ this.x = el; }` for React 19 compatibility.
