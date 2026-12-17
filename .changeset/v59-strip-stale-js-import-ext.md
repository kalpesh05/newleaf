---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

fix(react-to-nextjs): strip stale `.js`/`.jsx`/`.ts`/`.tsx` extensions from generated `app/**/page.tsx` component import paths so `--ts` renamed modules resolve cleanly in `next build`
