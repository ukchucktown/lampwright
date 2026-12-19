import { z } from "zod";
import { timestamp } from "./schemas.js";

export const nonBlank = z.string().refine((value) => value.trim().length > 0);

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const details = z.record(z.string(), scalar);

export const lifecycleTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("installation"), installationId: nonBlank }),
  z.strictObject({
    kind: z.literal("logical-skill"),
    logicalSkillId: nonBlank,
  }),
  z.strictObject({
    kind: z.literal("plugin"),
    pluginBoundaryId: nonBlank,
  }),
  z.strictObject({ kind: z.literal("source-group"), groupId: nonBlank }),
]);

const errorSchema = z.strictObject({
  code: nonBlank,
  message: nonBlank,
  details,
});
export const actionResultBase = {
  actionId: nonBlank,
  startedAt: timestamp,
  completedAt: timestamp,
};
export const unsuccessfulActions = [
  z.strictObject({
    ...actionResultBase,
    status: z.literal("failed"),
    error: errorSchema,
  }),
  z.strictObject({
    ...actionResultBase,
    status: z.literal("blocked"),
    blockedByActionIds: z.array(nonBlank).min(1),
    reason: nonBlank,
  }),
  z.strictObject({
    ...actionResultBase,
    status: z.literal("skipped"),
    reason: nonBlank,
  }),
] as const;
export const unsuccessfulChecks = [
  z.strictObject({
    checkId: nonBlank,
    status: z.literal("failed"),
    error: errorSchema,
  }),
  z.strictObject({
    checkId: nonBlank,
    status: z.literal("skipped"),
    reason: nonBlank,
  }),
] as const;
export const reportFields = {
  schemaVersion: z.literal(1),
  planId: nonBlank,
  inventoryId: nonBlank,
  finalInventoryId: nonBlank.nullable(),
  rescanError: errorSchema.nullable(),
  startedAt: timestamp,
  completedAt: timestamp,
  status: z.enum(["succeeded", "partial", "failed", "blocked"]),
};
