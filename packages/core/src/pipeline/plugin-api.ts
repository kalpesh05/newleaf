import { z } from "zod";
import type { AstContext } from "./ast-context.js";

export const PlannedMoveSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  reason: z.string().optional(),
});
export type PlannedMove = z.infer<typeof PlannedMoveSchema>;

export const FileChangeSchema = z.object({
  path: z.string().min(1),
  originalContent: z.string(),
  newContent: z.string(),
  created: z.boolean().optional(),
  deleted: z.boolean().optional(),
});
export type FileChange = z.infer<typeof FileChangeSchema>;

export const TransformDiagnosticSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  message: z.string().min(1),
  severity: z.enum(["info", "warning", "error"]),
});
export type TransformDiagnostic = z.infer<typeof TransformDiagnosticSchema>;

export const TransformPluginMetaSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  target: z.string().optional(),
});

export interface TransformPluginResult {
  notes?: string[];
}

export interface TransformPlugin {
  name: string;
  description?: string;
  target?: string;
  detect(ctx: AstContext): Promise<boolean> | boolean;
  transform(
    ctx: AstContext,
  ): Promise<TransformPluginResult | undefined> | TransformPluginResult | undefined;
}

/**
 * Validates plugin metadata and returns a typed TransformPlugin for the 3-stage pipeline.
 */
export function defineTransform(plugin: TransformPlugin): TransformPlugin {
  TransformPluginMetaSchema.parse({
    name: plugin.name,
    description: plugin.description,
    target: plugin.target,
  });
  return plugin;
}
