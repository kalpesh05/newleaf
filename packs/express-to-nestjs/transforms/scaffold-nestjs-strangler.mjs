import { access, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const nestDir = join(projectRoot, "src", "nest");
await mkdir(nestDir, { recursive: true });

const controllerPath = join(nestDir, "health.controller.ts");
if (!(await exists(controllerPath))) {
  await writeFile(
    controllerPath,
    `import { Controller, Get } from "@nestjs/common";

@Controller("health")
export class HealthController {
  @Get()
  check() {
    return { ok: true };
  }
}
`,
    "utf8",
  );
}

const modulePath = join(nestDir, "app.module.ts");
if (!(await exists(modulePath))) {
  await writeFile(
    modulePath,
    `import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";

@Module({
  controllers: [HealthController],
})
export class AppModule {}
`,
    "utf8",
  );
}
