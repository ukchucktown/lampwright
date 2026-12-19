import { createHash } from "node:crypto";
import type { UpdateTarget } from "../update/types.js";
import type { AvailabilityTarget } from "../availability/types.js";
import type { RemovalTarget, RemovalAction } from "./types.js";

export function stableId(prefix: string, ...parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(Buffer.byteLength(part, "utf8")));
    hash.update(":");
    hash.update(part);
  }
  return `${prefix}-${hash.digest("hex").slice(0, 24)}`;
}

export function targetKey(
  target: UpdateTarget | AvailabilityTarget | RemovalTarget,
): string {
  if (target.kind === "installation")
    return `installation:${target.installationId}`;
  if (target.kind === "logical-skill")
    return `logical-skill:${target.logicalSkillId}`;
  if (target.kind === "source-group") return `source-group:${target.groupId}`;
  if (target.kind === "marketplace")
    return `marketplace:${target.marketplaceId}`;
  return `${target.kind}:${target.pluginBoundaryId}`;
}

export function actionTargets(action: RemovalAction): readonly RemovalTarget[] {
  return action.kind === "record-cleanup"
    ? action.affectedTargets
    : [action.target];
}
