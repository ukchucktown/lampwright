import { isRecord } from "./model/json.js";

export function describeTarget(value: unknown): string {
  if (!isRecord(value)) return "unknown target";
  if (value.kind === "installation")
    return `Installation ${String(value.installationId)}`;
  if (value.kind === "logical-skill")
    return `Logical Skill ${String(value.logicalSkillId)}`;
  if (value.kind === "source-group")
    return `Installation Group ${String(value.groupId)}`;
  if (value.kind === "marketplace")
    return `Marketplace ${String(value.marketplaceId)}`;
  if (value.kind === "plugin" || value.kind === "marketplace-plugin")
    return `Plugin ${String(value.pluginBoundaryId)}`;
  return `unknown target ${String(value.kind)}`;
}

export function describeOwner(value: unknown): string {
  if (!isRecord(value)) return "unresolved";
  if (value.kind === "manager") return `Manager ${String(value.managerId)}`;
  if (value.kind === "plugin") return `Plugin ${String(value.pluginId)}`;
  return String(value.kind);
}

export function describeSource(value: unknown): string {
  if (!isRecord(value)) return "unresolved source";
  return `${String(value.id)}${typeof value.url === "string" ? ` (${value.url})` : ""}`;
}

export function describeRevision(value: Record<string, unknown>): string {
  if (value.kind === "content-hash" && isRecord(value.digest))
    return `content digest ${String(value.digest.digest)} at ${String(value.path)}`;
  return `${String(value.format)} value ${String(value.value)} at ${String(value.path)} ${String(value.recordPointer)}`;
}
export function updateCounts(
  checks: readonly { status?: unknown; changed?: unknown }[],
) {
  let updated = 0,
    unchanged = 0;
  for (const check of checks) {
    if (check.status !== "passed") continue;
    if (check.changed === true) updated++;
    if (check.changed === false) unchanged++;
  }
  return { updated, unchanged };
}
