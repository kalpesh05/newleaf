# Express JS to TypeScript (Gradual Migration)

1. Install `typescript`, `@types/express`, and `@types/node`.
2. Add `tsconfig.json` with `allowJs: true` so existing `.js` files continue to build.
3. Convert route modules one folder at a time from `.js` to `.ts`, typing `(req: Request, res: Response, next: NextFunction)`.
