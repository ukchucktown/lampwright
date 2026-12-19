import { ExecutionModuleError } from "./types.js";
import type { Inventory } from "../model/types.js";

export function reportHeader(
  plan: { id: string; inventoryId: string },
  inventory: Inventory | null,
  startedAt: string,
  completedAt: string,
) {
  return {
    schemaVersion: 1,
    planId: plan.id,
    inventoryId: plan.inventoryId,
    finalInventoryId: inventory?.id ?? null,
    startedAt,
    completedAt,
  };
}

export function skippedActions<ID extends string>(
  actions: readonly { id: ID }[],
  startedAt: string,
  completedAt: () => string,
  reason: string,
) {
  return actions.map((action) => ({
    actionId: action.id,
    startedAt,
    completedAt: completedAt(),
    status: "skipped" as const,
    reason,
  }));
}

export function timestamp(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new ExecutionModuleError(
      "invalid-options",
      "execution clock returned an invalid date",
    );
  }
  return value.toISOString();
}
