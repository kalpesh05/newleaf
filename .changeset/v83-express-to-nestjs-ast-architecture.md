---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Upgrade `express-to-nestjs` and planner for real-world Express backends:
- Gate Next.js `NEXT_PUBLIC_` / auth-guard blockers to Next.js targets only.
- Exclude `tests/` from `[split-controller-service]` targets and `docs/`/`coverage/` from `syntax-preflight`.
- Upgrade `scaffold-nestjs-strangler.mjs` to enable `experimentalDecorators` + `emitDecoratorMetadata` in `tsconfig.json`, scaffold `src/nest/main.ts`, and extract Express routes via TypeScript AST into `@Module`/`@Controller`/`@Injectable` domain modules wired into `AppModule`.
