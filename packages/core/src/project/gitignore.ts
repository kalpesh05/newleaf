import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureNewLeafGitignored(projectRoot: string): Promise<boolean> {
  const hasGit = await exists(join(projectRoot, ".git"));
  if (!hasGit) return false;

  const gitignorePath = join(projectRoot, ".gitignore");
  let content = "";
  if (await exists(gitignorePath)) {
    content = await readFile(gitignorePath, "utf8");
    const lines = content.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(".newleaf") || lines.includes(".newleaf/")) {
      return false;
    }
  }

  const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
  await writeFile(gitignorePath, `${content}${prefix}.newleaf/\n`, "utf8");
  return true;
}
