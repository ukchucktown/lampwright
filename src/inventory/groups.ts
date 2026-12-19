import { compareText } from "../model/order.js";
import type {
  Installation,
  InstallationGroup,
  InstallationGroupId,
  InstallationId,
  LogicalSkill,
  Scope,
} from "../model/types.js";

import { stableId } from "./identity.js";

/**
 * Groups Installations that one act of installation put in place together.
 *
 * Only declared evidence forms a Group: an Owner's own record naming both the
 * Manager that installed a Skill and the source it came from, within one Scope.
 * A shared name, a shared directory, or a shared install time is not evidence.
 *
 * Plugin-owned Installations are excluded. Their bundle is already represented
 * by a `PluginBoundary`, and representing it twice would let one selection
 * expand through two different boundaries.
 */
export function buildInstallationGroups(
  installations: readonly Installation[],
): readonly InstallationGroup[] {
  const buckets = new Map<
    string,
    {
      readonly managerId: string;
      readonly sourceId: string;
      readonly scope: Scope;
      readonly installationIds: InstallationId[];
    }
  >();

  for (const installation of installations) {
    if (installation.ownership.kind === "plugin") continue;
    const managerId = installation.manager?.id;
    const sourceId = installation.source?.id;
    if (managerId === undefined || sourceId === undefined) continue;

    const key = [managerId, sourceId, scopeKey(installation.scope)].join("\0");
    const bucket = buckets.get(key) ?? {
      managerId,
      sourceId,
      scope: installation.scope,
      installationIds: [],
    };
    bucket.installationIds.push(installation.id);
    buckets.set(key, bucket);
  }

  return [...buckets.entries()]
    .map(([key, bucket]): InstallationGroup => {
      const installationIds = [...bucket.installationIds].sort(compareText) as [
        InstallationId,
        ...InstallationId[],
      ];
      return {
        id: stableId("installation-group", key) as InstallationGroupId,
        label: bucket.sourceId,
        tier: "declared",
        evidence: {
          tier: "declared",
          kind: "manager-source",
          managerId: bucket.managerId,
          sourceId: bucket.sourceId,
        },
        scope: bucket.scope,
        installationIds,
      };
    })
    .sort((left, right) => compareText(left.id, right.id));
}

/**
 * Records which Group, if any, wholly contains each Logical Skill.
 *
 * A Skill belongs to a Group only when every one of its Installations does.
 * When they disagree the Skill belongs to none and is marked as spanning, so
 * presentation can surface the split instead of filing the Skill under one
 * source it only partly came from.
 */
export function assignGroupsToLogicalSkills(
  logicalSkills: readonly LogicalSkill[],
  groups: readonly InstallationGroup[],
): readonly LogicalSkill[] {
  const groupByInstallation = new Map<InstallationId, InstallationGroupId>();
  for (const group of groups) {
    for (const installationId of group.installationIds) {
      groupByInstallation.set(installationId, group.id);
    }
  }

  return logicalSkills.map((logicalSkill) => {
    const memberGroups = logicalSkill.installationIds.map(
      (installationId) => groupByInstallation.get(installationId) ?? null,
    );
    const first = memberGroups[0] ?? null;
    const uniform = memberGroups.every((value) => value === first);
    return {
      ...logicalSkill,
      groupId: uniform ? first : null,
      spansGroups: !uniform && memberGroups.some((value) => value !== null),
    };
  });
}

function scopeKey(scope: Scope): string {
  if (scope.kind === "user") return "user";
  if (scope.kind === "agent") return `agent:${scope.agentId}`;
  return `workspace:${scope.workspacePath}`;
}
