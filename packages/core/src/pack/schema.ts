import { z } from "zod";
import { SeveritySchema } from "../types.js";

export const PackStatusSchema = z.enum(["draft", "reviewed", "verified"]);
export const PackConfidenceSchema = z.enum(["low", "medium", "high"]);
export const PackKindSchema = z.enum(["version-upgrade", "migration"]);

export const PackSourceSchema = z.object({
  title: z.string().min(1),
  url: z.string().url(),
});

export const PackTransformDefSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["jscodeshift", "ts-morph", "external-cli", "builtin"]),
  path: z.string().min(1).optional(),
  command: z.string().min(1).optional(),
  appliesTo: z.array(z.string().min(1)).optional(),
  risk: SeveritySchema,
});

export const PackPhaseSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  rationale: z.string().min(1).optional(),
  includeDeps: z.boolean().default(false),
  transformIds: z.array(z.string().min(1)).default([]),
});

export type PackPhase = z.infer<typeof PackPhaseSchema>;

export const PackManifestSchema = z
  .object({
    apiVersion: z.number().int(),
    id: z.string().min(1),
    title: z.string().min(1),
    kind: PackKindSchema.default("version-upgrade"),
    subject: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    status: PackStatusSchema,
    confidence: PackConfidenceSchema,
    lastVerified: z.string().min(1),
    maintainers: z.array(z.string().min(1)).min(1),
    sources: z.array(PackSourceSchema).min(1),
    requires: z.record(z.string()).optional(),
    files: z.object({
      breakingChanges: z.string().min(1),
      rules: z.string().min(1),
      notes: z.string().min(1).optional(),
    }),
    transforms: z.array(PackTransformDefSchema).default([]),
    phases: z.array(PackPhaseSchema).optional(),
  })
  .strict();

export type PackManifest = z.infer<typeof PackManifestSchema>;

export const BreakingChangeSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  severity: SeveritySchema,
  category: z.enum([
    "api-removal",
    "behaviour-change",
    "config",
    "peer-dependency",
    "runtime",
    "tooling",
  ]),
  description: z.string().min(1),
  detect: z.array(z.string()).default([]),
  autoFix: z.string().nullable().default(null),
  manualSteps: z.array(z.string()).default([]),
  sources: z.array(z.string().url()).min(1),
});

export type BreakingChange = z.infer<typeof BreakingChangeSchema>;

export const PackRulesSchema = z
  .object({
    dependencyMoves: z
      .array(
        z.object({
          name: z.string().min(1),
          to: z.string().min(1),
          action: z.enum(["add", "update", "remove"]).optional(),
          section: z.enum(["dependencies", "devDependencies"]).optional(),
        }),
      )
      .default([]),
    companions: z
      .array(
        z.object({
          name: z.string().min(1),
          minForTarget: z.string().min(1).optional(),
          to: z.string().min(1).optional(),
          onlyIf: z.enum(["typescript", "javascript"]).optional(),
          section: z.enum(["dependencies", "devDependencies"]).optional(),
          reason: z.string().min(1),
        }),
      )
      .default([]),
    incompatible: z
      .array(
        z.object({
          name: z.string().min(1),
          reason: z.string().min(1),
          suggest: z.array(z.string().min(1)).default([]),
        }),
      )
      .default([]),
    replacements: z
      .array(
        z.object({
          name: z.string().min(1),
          suggest: z.array(z.string().min(1)).min(1),
          reason: z.string().min(1),
        }),
      )
      .default([]),
    knownBadVersions: z
      .array(
        z.object({
          name: z.string().min(1),
          versions: z.array(z.string().min(1)).min(1),
          reason: z.string().min(1),
          source: z.string().url(),
        }),
      )
      .default([]),
    verifyHints: z
      .object({
        commands: z.array(z.string()).default([]),
        extraNotes: z.string().optional(),
      })
      .optional(),
  })
  .strict();

export type PackRules = z.infer<typeof PackRulesSchema>;

export interface LoadedPack {
  dir: string;
  manifest: PackManifest;
  breakingChanges: BreakingChange[];
  rules: PackRules;
}
