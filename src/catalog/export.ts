import {
  ANTIGRAVITY_PLUGIN_ADAPTER_ID,
  CLAUDE_CODE_PLUGIN_ADAPTER_ID,
  CODEX_PLUGIN_ADAPTER_ID,
  VERCEL_SKILLS_ADAPTER_ID,
} from "../adapter/built-ins.js";
import { isRecord, deepFreeze } from "../model/json.js";
import type {
  Inventory,
  Installation,
  PluginBoundary,
  Scope,
} from "../model/types.js";
import type { DisabledEntry } from "../disabled-storage/types.js";
import type { InventoryScanEnvironment } from "../inventory/types.js";
import {
  declaredVercelAgentPaths,
  vercelCanonicalPath,
  vercelLegacyAgentPaths,
} from "../inventory/vercel-skills-paths.js";
import { pathKey } from "../inventory/evidence.js";
import { compareText } from "../model/order.js";
import { resolveUpdateSelector } from "../planning/selectors.js";
import { catalogItemId, type Catalog, type CatalogItem } from "./document.js";
import { catalogSchema } from "./schema.js";

export type CatalogScope = "user" | "project";
export type CatalogSelection = {
  scope: CatalogScope | "both";
  select: "all" | readonly string[];
};
type Exclusion =
  | "system-skill"
  | "runtime-plugin"
  | "plugin-owned"
  | "unsupported-owner"
  | "unsupported-scope"
  | "unsupported-target"
  | "unknown-source"
  | "ambiguous-source"
  | "missing-artifact"
  | "local-changes";
type Candidate = {
  selector: string;
  scope: CatalogScope | null;
  target: string | null;
} & ({ item: CatalogItem } | { reason: Exclusion });

function scopeOf(scope: Scope | null) {
  return scope?.kind === "user"
    ? "user"
    : scope?.kind === "workspace"
      ? "project"
      : null;
}

function github(value: string | null | undefined) {
  if (!value) return null;
  return (
    /^(?:(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/))?([a-z0-9-]+\/[a-z0-9_][a-z0-9_.-]*?)(?:\.git)?\/?$/i
      .exec(value)?.[1]
      ?.toLowerCase() ?? null
  );
}

export interface SuspendedCatalogEvidence {
  readonly entries: readonly DisabledEntry[];
  readonly environment: InventoryScanEnvironment;
}

// A stale lock alone proves nothing. Match both identity and original locations.
function suspendedTargets(
  row: Installation,
  evidence: SuspendedCatalogEvidence | undefined,
) {
  if (!evidence) return null;
  const matching = evidence.entries.filter((entry) =>
    entry.installationIds.includes(row.id),
  );
  const entry = matching[0];
  const meta = row.metadata["vercel-skills"];
  if (
    !isRecord(meta) ||
    typeof meta.sanitizedName !== "string" ||
    !entry ||
    matching.length !== 1 ||
    entry.ownership.kind !== "manager" ||
    entry.ownership.managerId !== "vercel-skills" ||
    !entry.skillIdentity.strongEvidence.some(
      (id) =>
        id.kind === "source" &&
        id.sourceId === row.source?.id &&
        id.skillPath === meta.skillPath,
    )
  )
    return null;
  const scope = row.scope.kind === "workspace" ? "project" : "global";
  const paths =
    entry.schemaVersion === 2
      ? entry.artifacts.map((a) => a.originalLocation.path)
      : [entry.originalLocation.path];
  const args = [scope, evidence.environment, meta.sanitizedName] as const;
  const canonical = vercelCanonicalPath(...args);
  if (pathKey(row.location.path) !== pathKey(canonical)) return null;
  const destinations = [
    { agentId: "universal", path: canonical },
    ...declaredVercelAgentPaths(...args),
    ...vercelLegacyAgentPaths(...args),
  ];
  const targets = paths.map(
    (path) =>
      destinations.find((d) => pathKey(d.path) === pathKey(path))?.agentId,
  );
  return targets.every((target): target is string => !!target) ? targets : null;
}

// Use the Manager's physical assignments, never incidental shared readers.
function skillEvidence(
  row: Installation,
  suspended?: SuspendedCatalogEvidence,
): CatalogItem | Exclusion {
  if (row.pluginBoundaryId || row.ownership.kind === "plugin")
    return "plugin-owned";
  if (
    row.adapterId !== VERCEL_SKILLS_ADAPTER_ID ||
    row.ownership.kind !== "manager" ||
    row.ownership.managerId !== "vercel-skills"
  )
    return "unsupported-owner";
  const meta = row.metadata["vercel-skills"];
  const scope = scopeOf(row.scope);
  if (!scope) return "unsupported-scope";
  if (!isRecord(meta)) return "unknown-source";
  const agents =
    meta.stale && meta.installMode === "stale-lock"
      ? suspendedTargets(row, suspended)
      : row.status === "active" && !meta.stale
        ? meta.agents
        : null;
  if (!agents) return "missing-artifact";
  if (
    row.update.kind === "managed" &&
    row.update.operation.localChanges.kind === "changed"
  )
    return "local-changes";
  if (meta.topologyIssue || row.ownership.confidence !== "declared")
    return "ambiguous-source";
  const repository = github(row.source?.id);
  if (
    !repository ||
    meta.sourceType !== "github" ||
    typeof meta.skillPath !== "string" ||
    !meta.skillPath ||
    meta.skillPath.startsWith("/")
  )
    return "unknown-source";
  if (row.source?.url && github(row.source.url) !== repository)
    return "ambiguous-source";
  if (
    !Array.isArray(agents) ||
    !agents.length ||
    !agents.every((id): id is string => typeof id === "string")
  )
    return "ambiguous-source";
  const directory = meta.skillPath
    .replace(/^(?:SKILL\.md|\.)$/u, "")
    .replace(/\/SKILL\.md$/u, "");
  return {
    kind: "skill",
    name: row.skill.name,
    source: { repository, ...(directory ? { directory } : {}) },
    targets: { [scope]: agents },
  };
}

function pluginEvidence(row: PluginBoundary): CatalogItem | Exclusion {
  if (row.runtimeDefault) return "runtime-plugin";
  const market = row.marketplace;
  const agy = row.adapterId === ANTIGRAVITY_PLUGIN_ADAPTER_ID;
  const target = agy
    ? "antigravity"
    : row.adapterId === CLAUDE_CODE_PLUGIN_ADAPTER_ID
      ? "claude-code"
      : row.adapterId === CODEX_PLUGIN_ADAPTER_ID
        ? "codex"
        : null;
  if (!target) return "unsupported-owner";
  const scope = scopeOf(row.antigravity?.scope ?? market?.scope ?? null);
  if (
    !scope ||
    (scope === "project" && target !== "claude-code") ||
    market?.ownerScope === "managed"
  )
    return "unsupported-scope";
  if (
    row.ownership.confidence !== "declared" ||
    (market && (!market.pluginKey || market.antigravityIssue))
  )
    return "ambiguous-source";
  const op = row.update.kind === "managed" ? row.update.operation : null;
  if (op?.localChanges.kind === "changed") return "local-changes";
  const repository = agy
    ? github(
        row.antigravity?.checkout?.origin ??
          op?.source.id ??
          row.antigravity?.source,
      )
    : market?.repository;
  if (!repository || (!agy && !market) || op?.antigravity?.subdirectory)
    return "unknown-source";
  if (agy && market && market.repository !== repository)
    return "ambiguous-source";
  const name = row.pluginId.split("@")[0]!;
  return {
    kind: "plugin",
    name,
    source: { repository, ...(market ? { marketplace: market.name } : {}) },
    targets: { [scope]: [target] },
  };
}

function candidates(
  selector: string,
  scope: CatalogScope | null,
  evidence: CatalogItem | Exclusion,
): Candidate[] {
  const exclude = (
    reason: Exclusion,
    target: string | null = null,
  ): Candidate => ({ selector, scope, target, reason });
  if (typeof evidence === "string") return [exclude(evidence)];
  if (!scope) return [exclude("unsupported-scope")];
  const targets = new Set(
    evidence.targets[scope]?.map((t) =>
      t === "antigravity-cli" ? "antigravity" : t,
    ),
  );
  return [...targets].map((target) => {
    if (!["antigravity", "claude-code", "codex", "universal"].includes(target))
      return exclude("unsupported-target");
    const item = { ...evidence, targets: { [scope]: [target] } };
    if (!catalogSchema.safeParse({ schemaVersion: 1, items: [item] }).success)
      return exclude("unknown-source", target);
    return { selector, scope, target, item };
  });
}

export function catalogAssignments(
  inventory: Inventory,
  suspended?: SuspendedCatalogEvidence,
): readonly Candidate[] {
  const rows: Candidate[] = [];
  for (const i of inventory.installations)
    rows.push(
      ...candidates(
        "installation:" + i.id,
        scopeOf(i.scope),
        skillEvidence(i, suspended),
      ),
    );
  for (const p of inventory.plugins)
    rows.push(
      ...candidates(
        "plugin:" + p.id,
        scopeOf(p.antigravity?.scope ?? p.marketplace?.scope ?? null),
        pluginEvidence(p),
      ),
    );
  for (const finding of inventory.otherFindings)
    if (finding.classification === "system-skill")
      rows.push({
        selector: "finding:" + finding.id,
        scope: scopeOf(finding.scope),
        reason: "system-skill",
        target: null,
      });
  return deepFreeze(rows);
}

function selectedKeys(inventory: Inventory, selectors: readonly string[]) {
  const keys = new Set<string>();
  for (const selector of selectors) {
    const t = resolveUpdateSelector(inventory, selector);
    if (t.kind === "installation" || t.kind === "plugin") keys.add(selector);
    else if (t.kind === "logical-skill" || t.kind === "source-group") {
      const group =
        t.kind === "logical-skill"
          ? inventory.logicalSkills.find((s) => s.id === t.logicalSkillId)
          : inventory.groups.find((g) => g.id === t.groupId);
      for (const id of group!.installationIds) keys.add("installation:" + id);
    } else {
      const market =
        t.kind === "marketplace-plugin"
          ? inventory.plugins.find((p) => p.id === t.pluginBoundaryId)!
              .marketplace
          : null;
      for (const p of inventory.plugins)
        if (
          t.kind === "marketplace"
            ? p.marketplace?.id === t.marketplaceId
            : p.id === t.pluginBoundaryId ||
              (market?.pluginKey &&
                market.id === p.marketplace?.id &&
                market.pluginKey === p.marketplace.pluginKey)
        )
          keys.add("plugin:" + p.id);
    }
  }
  return keys;
}

export type CatalogExportResult = {
  readonly itemId: string;
  readonly scope: CatalogScope | null;
  readonly target: string | null;
  readonly status: "eligible" | "excluded";
  readonly reason?: Exclusion;
};
export function projectCatalogExport(
  inventory: Inventory,
  selection: CatalogSelection,
  suspended?: SuspendedCatalogEvidence,
) {
  const keys =
    selection.select === "all"
      ? null
      : selectedKeys(inventory, selection.select);
  const items = new Map<string, CatalogItem>();
  const results: CatalogExportResult[] = [];
  for (const row of catalogAssignments(inventory, suspended)) {
    const { scope, target } = row;
    if (
      keys
        ? !keys.has(row.selector)
        : "reason" in row && row.reason === "plugin-owned"
    )
      continue;
    if (scope && selection.scope !== "both" && scope !== selection.scope)
      continue;
    if ("reason" in row) {
      results.push({
        itemId: row.selector,
        scope,
        target,
        status: "excluded",
        reason: row.reason,
      });
      continue;
    }
    const itemId = catalogItemId(row.item);
    const item = items.get(itemId) ?? {
      ...row.item,
      targets: {} as CatalogItem["targets"],
    };
    const assigned = (item.targets[scope!] ??= []);
    if (assigned.includes(target!)) continue;
    assigned.push(target!);
    items.set(itemId, item);
    results.push({ itemId, scope, target, status: "eligible" });
  }
  const catalog: Catalog | null = items.size
    ? { schemaVersion: 1, items: [...items.values()] }
    : null;
  results.sort(
    (a, b) =>
      compareText(a.itemId, b.itemId) ||
      compareText(a.scope ?? "", b.scope ?? "") ||
      compareText(a.target ?? "", b.target ?? ""),
  );
  return deepFreeze({ catalog, results });
}
