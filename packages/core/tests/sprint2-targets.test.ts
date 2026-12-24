import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCommand, runPackTest } from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");
const tempDirs: string[] = [];

async function makeTempProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-sprint2-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  return dir;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("Sprint 2 target: --target vite (cra-to-vite AST)", () => {
  it("passes runPackTest with idempotency for cra-to-vite", async () => {
    const res = await runPackTest(join(PACKS_DIR, "cra-to-vite"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("converts require assets to ES imports, renames .js with JSX to .jsx, syncs tsconfig paths, and updates scripts", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "cra-ts-app",
        scripts: { start: "react-scripts start", build: "react-scripts build" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      }),
      "public/index.html": '<html><body><div id="root"></div></body></html>\n',
      "src/index.js": [
        "const logo = require('./logo.svg');",
        "export function App() {",
        "  const api = process.env.REACT_APP_API;",
        "  return <img src={logo} alt={api} />;",
        "}",
      ].join("\n"),
      "src/ignored.js": "// @migrate-ignore\nconst x = process.env.REACT_APP_KEEP;\n",
    });

    const scriptPath = join(PACKS_DIR, "cra-to-vite/transforms/cra-to-vite.mjs");
    const res = await runCommand(process.execPath, [scriptPath, root], {
      cwd: root,
      throwOnNonZero: true,
    });
    expect(res.exitCode).toBe(0);

    // .js with JSX renamed to .jsx
    expect(await exists(join(root, "src/index.js"))).toBe(false);
    const jsx = await readFile(join(root, "src/index.jsx"), "utf8");
    expect(jsx).toContain('import logo from "./logo.svg";');
    expect(jsx).toContain("import.meta.env.VITE_API");

    // @migrate-ignore file untouched
    const ignored = await readFile(join(root, "src/ignored.js"), "utf8");
    expect(ignored).toContain("process.env.REACT_APP_KEEP");

    // vite.config.ts synced with tsconfig.json paths
    const viteConfig = await readFile(join(root, "vite.config.ts"), "utf8");
    expect(viteConfig).toContain('"@": path.resolve(__dirname, "src")');

    // package.json scripts updated
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.dev).toBe("vite");
    expect(pkg.scripts.build).toBe("vite build");

    // index.html moved to root with /src/index.jsx
    const html = await readFile(join(root, "index.html"), "utf8");
    expect(html).toContain('<script type="module" src="/src/index.jsx"></script>');
  });

  it("migrates SVGR ReactComponent imports, NODE_ENV/PUBLIC_URL, .env files, proxy/homepage, and vite-env.d.ts", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "cra-full-app",
        homepage: "https://example.com/portal",
        proxy: "http://localhost:5000",
        dependencies: { react: "^18.3.1", "react-scripts": "5.0.1" },
        scripts: { start: "react-scripts start", build: "react-scripts build" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      }),
      ".env": "REACT_APP_API_URL=https://api.example.com\nPORT=3000\n",
      ".env.local": "# local secret\nREACT_APP_TOKEN=abc\n",
      "public/index.html": '<html><body><div id="root"></div></body></html>\n',
      "src/App.tsx": [
        "import { ReactComponent as BrandLogo } from './logo.svg';",
        "const isProd = process.env.NODE_ENV === 'production';",
        "const mode = process.env.NODE_ENV;",
        "const asset = `${process.env.PUBLIC_URL}/icon.png`;",
        "const key = process.env['REACT_APP_KEY'];",
        "export function App() { return <BrandLogo data-prod={isProd} data-mode={mode} data-asset={asset} data-key={key} />; }",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "cra-to-vite/transforms/cra-to-vite.mjs");
    const res = await runCommand(process.execPath, [scriptPath, root], {
      cwd: root,
      throwOnNonZero: true,
    });
    expect(res.exitCode).toBe(0);

    const appTsx = await readFile(join(root, "src/App.tsx"), "utf8");
    expect(appTsx).toContain('import BrandLogo from "./logo.svg?react";');
    expect(appTsx).toContain("import.meta.env.PROD");
    expect(appTsx).toContain("import.meta.env.MODE");
    expect(appTsx).toContain('""');
    expect(appTsx).toContain("import.meta.env.VITE_KEY");

    const env = await readFile(join(root, ".env"), "utf8");
    expect(env).toContain("VITE_API_URL=https://api.example.com");
    expect(env).toContain("PORT=3000");

    const envLocal = await readFile(join(root, ".env.local"), "utf8");
    expect(envLocal).toContain("VITE_TOKEN=abc");

    const viteConfig = await readFile(join(root, "vite.config.ts"), "utf8");
    expect(viteConfig).toContain("fileURLToPath(import.meta.url)");
    expect(viteConfig).toContain("svgr()");
    expect(viteConfig).toContain('base: "/portal/"');
    expect(viteConfig).toContain('target: "http://localhost:5000"');

    const viteEnv = await readFile(join(root, "src/vite-env.d.ts"), "utf8");
    expect(viteEnv).toContain('/// <reference types="vite/client" />');
    expect(viteEnv).toContain('/// <reference types="vite-plugin-svgr/client" />');

    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.dependencies["react-scripts"]).toBeUndefined();
    expect(pkg.devDependencies.vite).toBeDefined();
    expect(pkg.devDependencies["@vitejs/plugin-react"]).toBeDefined();
    expect(pkg.devDependencies["vite-plugin-svgr"]).toBeDefined();
  });
});

describe("Sprint 2 target: --target react19 (react-18-to-19 AST)", () => {
  it("passes runPackTest with idempotency for react-18-to-19", async () => {
    const res = await runPackTest(join(PACKS_DIR, "react-18-to-19"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("respects // @migrate-ignore in react19 transform", async () => {
    const original = [
      "// @migrate-ignore",
      'import ReactDOM from "react-dom";',
      'ReactDOM.render(<App />, document.getElementById("root"));',
    ].join("\n");
    const root = await makeTempProject({
      "src/legacy.tsx": original,
    });
    const scriptPath = join(PACKS_DIR, "react-18-to-19/transforms/react19.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });
    expect(await readFile(join(root, "src/legacy.tsx"), "utf8")).toBe(original);
  });
});

describe("Sprint 2 target: --target router-v6 (react-router-v5-to-v6 AST)", () => {
  it("passes runPackTest with idempotency for react-router-v5-to-v6", async () => {
    const res = await runPackTest(join(PACKS_DIR, "react-router-v5-to-v6"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("rewrites history.replace, history.goBack, and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/Nav.tsx": [
        'import { useHistory } from "react-router-dom";',
        "export function Nav() {",
        "  const history = useHistory();",
        "  return () => {",
        "    history.replace('/login');",
        "    history.goBack();",
        "  };",
        "}",
      ].join("\n"),
      "src/ignored.tsx": [
        "// @migrate-ignore",
        'import { Switch, Redirect } from "react-router-dom";',
        "export const X = () => <Switch><Redirect to='/' /></Switch>;",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "react-router-v5-to-v6/transforms/router-v6.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const nav = await readFile(join(root, "src/Nav.tsx"), "utf8");
    expect(nav).toContain('import { useNavigate } from "react-router-dom";');
    expect(nav).toContain("const navigate = useNavigate();");
    expect(nav).toContain("navigate('/login', { replace: true });");
    expect(nav).toContain("navigate(-1);");

    const ignored = await readFile(join(root, "src/ignored.tsx"), "utf8");
    expect(ignored).toContain("<Switch><Redirect to='/' /></Switch>");
  });
});

describe("Sprint 2 target: --target next15 (next-14-to-15 AST)", () => {
  it("passes runPackTest with idempotency for next-14-to-15", async () => {
    const res = await runPackTest(join(PACKS_DIR, "next-14-to-15"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("marks enclosing functions async for cookies/headers/draftMode, wraps params/searchParams in Promise<>, and respects @migrate-ignore", async () => {
    const root = await makeTempProject({
      "app/posts/[id]/page.tsx": [
        'import { cookies, draftMode } from "next/headers";',
        "interface PageProps { params: { id: string }; searchParams: { q?: string } }",
        "export default function PostPage({ params, searchParams }: PageProps) {",
        "  const { id } = params;",
        "  const { q } = searchParams;",
        "  const store = cookies();",
        "  const draft = draftMode();",
        "  return <div>{id}:{q}:{String(Boolean(store && draft))}</div>;",
        "}",
      ].join("\n"),
      "app/ignored/page.tsx": [
        "// @migrate-ignore",
        'import { headers } from "next/headers";',
        "export default function Ignored() { return headers(); }",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "next-14-to-15/transforms/async-request-apis.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const page = await readFile(join(root, "app/posts/[id]/page.tsx"), "utf8");
    expect(page).toContain("params: Promise<{ id: string }>");
    expect(page).toContain("searchParams: Promise<{ q?: string }>");
    expect(page).toContain("export default async function PostPage(");
    expect(page).toContain("const { id } = await params;");
    expect(page).toContain("const { q } = await searchParams;");
    expect(page).toContain("const store = await cookies();");
    expect(page).toContain("const draft = await draftMode();");

    const ignored = await readFile(join(root, "app/ignored/page.tsx"), "utf8");
    expect(ignored).toContain("return headers();");
  });
});
