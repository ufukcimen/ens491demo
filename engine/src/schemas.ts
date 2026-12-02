/**
 * Versioned schemas for the three planning documents.
 *
 * The JSON Schema files under `schemas/` are generated from these definitions
 * (`npm run schemas`); the prompts under `prompts/` describe the same shapes.
 */
import { z } from 'zod';
import type { ValidationIssue } from './types.ts';

export const SCHEMA_VERSION = 1 as const;

const nonEmpty = z.string().trim().min(1);

export const RequirementSchema = z.strictObject({
  id: z.string().regex(/^R-\d+$/, 'requirement IDs look like R-1, R-2, ...'),
  text: nonEmpty,
  priority: z.enum(['must', 'should', 'could']),
});

export const RequirementsDocSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  projectSummary: nonEmpty,
  requirements: z.array(RequirementSchema).min(1),
  assumptions: z.array(nonEmpty),
  preferredStack: z.array(nonEmpty).nullable(),
});

export const AcceptanceCriterionSchema = z.strictObject({
  text: nonEmpty,
  verifiedBy: z.enum(['test', 'human']),
});

export const TaskSchema = z.strictObject({
  id: z.string().regex(/^T-\d+$/, 'task IDs look like T-01, T-02, ...'),
  title: nonEmpty,
  description: nonEmpty,
  requirementIds: z.array(z.string()),
  acceptanceCriteria: z.array(AcceptanceCriterionSchema).min(1),
  dependencies: z.array(z.string()),
  filesToCreate: z.array(nonEmpty),
  filesToModify: z.array(nonEmpty),
});

export const TaskPlanSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  verificationCommand: nonEmpty,
  setupCommand: nonEmpty.nullable(),
  /** How to start the finished product locally (it must honour the PORT environment variable); null or absent when there is nothing to start. */
  startCommand: nonEmpty.nullable().optional(),
  tasks: z.array(TaskSchema).min(1),
});

export const SprintSchema = z.strictObject({
  id: z.string().regex(/^S\d+$/, 'sprint IDs look like S1, S2, ...'),
  goal: nonEmpty,
  taskIds: z.array(z.string()).min(1),
  waves: z.array(z.array(z.string()).min(1)).min(1),
});

export const SprintPlanSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  sprints: z.array(SprintSchema).min(1),
});

export type RequirementsDoc = z.infer<typeof RequirementsDocSchema>;
export type RawTask = z.infer<typeof TaskSchema>;
export type RawTaskPlan = z.infer<typeof TaskPlanSchema>;
export type RawSprint = z.infer<typeof SprintSchema>;
export type RawSprintPlan = z.infer<typeof SprintPlanSchema>;

/** Runs a schema and converts failures into the engine's issue format. */
export function parseWithSchema<T>(
  schema: z.ZodType<T>,
  value: unknown,
): { ok: true; value: T } | { ok: false; issues: ValidationIssue[] } {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => {
      const path = issue.path.map(String).join('.');
      return {
        code: 'SCHEMA',
        path,
        message: path ? `${path}: ${issue.message}` : issue.message,
      };
    }),
  };
}
