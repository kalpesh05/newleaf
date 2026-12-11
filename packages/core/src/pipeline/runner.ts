import { AstContext, type AstContextOptions } from "./ast-context.js";
import { commitChanges, type DiffWriteResult } from "./diff-writer.js";
import type {
  FileChange,
  PlannedMove,
  TransformDiagnostic,
  TransformPlugin,
} from "./plugin-api.js";

export interface RunPipelineOptions {
  projectRoot: string;
  plugins: TransformPlugin[];
  dryRun?: boolean;
  color?: boolean;
  contextOptions?: AstContextOptions;
}

export interface PipelineResult {
  matchedPlugins: string[];
  notes: string[];
  changes: FileChange[];
  moves: PlannedMove[];
  diagnostics: TransformDiagnostic[];
  writeResult: DiffWriteResult;
}

/**
 * Executes the 3-stage migration pipeline:
 * 1. Scanner / AstContext initialization
 * 2. Transform Plugins (filtered by `detect`)
 * 3. Safe Writer / Unified Diff Preview
 */
export async function runPipeline(options: RunPipelineOptions): Promise<PipelineResult> {
  const ctx = await AstContext.fromProject(options.projectRoot, options.contextOptions);

  const matchedPlugins: string[] = [];
  const notes: string[] = [];

  for (const plugin of options.plugins) {
    const applies = await plugin.detect(ctx);
    if (!applies) continue;

    matchedPlugins.push(plugin.name);
    const result = await plugin.transform(ctx);
    if (result?.notes) {
      notes.push(...result.notes);
    }
  }

  const changes = ctx.getChanges();
  const moves = ctx.getMoves();
  const diagnostics = ctx.getDiagnostics();

  const writeResult = await commitChanges(options.projectRoot, changes, moves, {
    ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    ...(options.color !== undefined ? { color: options.color } : {}),
  });

  return {
    matchedPlugins,
    notes,
    changes,
    moves,
    diagnostics,
    writeResult,
  };
}
