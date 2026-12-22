import { catalogCheckoutCommit } from "../inventory/codex-direct.js";
import type { InventoryCommandRunner } from "../inventory/types.js";
import { planUpdate } from "../planning/update.js";
import { isMarketplaceUpgrade } from "../update/marketplace.js";
import type { CatalogPreviewDependencies } from "./preview.js";
import { verifyPluginResources } from "../execution/catalog-marketplace.js";
import { catalogItemId, type Catalog } from "./document.js";
import { catalogAssignments } from "./export.js";
import type {
  previewCatalogImport,
  CatalogImportAssignment,
} from "./import.js";
import type { CatalogExecution } from "./execute.js";
import { isRecord, stringifyModel } from "../model/json.js";
import { stableId } from "../model/targets.js";
import type { Inventory } from "../model/types.js";
import {
  antigravityBindingsPath,
  readBindings,
} from "../inventory/catalog-association.js";
import type { InventoryScanEnvironment } from "../inventory/types.js";

type Plan = Awaited<ReturnType<typeof previewCatalogImport>>;
export type CurrentRevision = CatalogImportAssignment & {
  commit: string | null;
  version: string | null;
};
export type RevisionDecision = {
  itemId: string;
  current: CurrentRevision[];
  observed?: CurrentRevision[];
  proposed: string | null;
  operation: "install" | "upgrade" | "replace" | "hold";
  approvalId: string | null;
  reason: string | null;
};

function commit(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value)
    ? value.toLowerCase()
    : null;
}

/** Only the installed Owner's evidence identifies a copy. A marketplace checkout and Manager package do not. */
export async function installedRevisions(
  inventory: Inventory,
  environment: InventoryScanEnvironment,
  assignments = catalogAssignments(inventory),
  runner?: InventoryCommandRunner,
) {
  const rows: CurrentRevision[] = [];
  const plugins = new Map(inventory.plugins.map((p) => ["plugin:" + p.id, p]));
  const installations = new Map(
    inventory.installations.map((i) => ["installation:" + i.id, i]),
  );
  const bindings = inventory.plugins.some((p) => p.antigravity)
    ? await readBindings(antigravityBindingsPath(environment)).catch(() => null)
    : null;
  for (const row of assignments) {
    if (!("item" in row) || !row.scope || !row.target) continue;
    const plugin = plugins.get(row.selector);
    const op =
      plugin?.update.kind === "managed" ? plugin.update.operation : null;
    const meta = installations.get(row.selector)?.metadata["vercel-skills"];
    const sha = op?.currentRevision.find(
      (r) =>
        r.kind === "owner-value" && r.recordPointer.endsWith("/gitCommitSha"),
    );
    const binding = plugin?.antigravity
      ? bindings?.plugins.find(
          (entry) =>
            entry.name === plugin.pluginId &&
            entry.treeHash === plugin.antigravity?.treeHash,
        )
      : null;
    const root = plugin?.resources.find((r) => r.id === "active-plugin-root")
      ?.location?.path;
    const installed =
      op?.codexClone?.head ??
      (row.target === "codex" && root && runner
        ? await catalogCheckoutCommit(
            root,
            "https://github.com/" + row.item.source.repository + ".git",
            runner,
          ).catch(() => null)
        : null);
    const revision = isRecord(meta)
      ? meta.commit
      : plugin?.antigravity
        ? (plugin.antigravity.checkout?.head ?? binding?.commit)
        : (installed ?? (sha?.kind === "owner-value" ? sha.value : null));
    rows.push({
      itemId: catalogItemId(row.item),
      target: row.target,
      scope: row.scope,
      commit: commit(revision),
      version: plugin?.version ?? null,
    });
  }
  return rows;
}

export function revisionPrefix(operation: "upgrade" | "replace", id: string) {
  return stableId(operation, id) + "-";
}

export async function resolveRevisions(
  catalog: Catalog,
  plan: Plan,
  approvals: readonly string[],
  execution: CatalogExecution,
  onlyMixed = false,
  onlyItem?: string,
) {
  const decisions: RevisionDecision[] = [];
  const items = new Map(
    catalog.items.map((item) => [catalogItemId(item), item]),
  );
  for (const action of plan.actions) {
    const itemId = action.assignments[0]!.itemId;
    if (
      (onlyItem && itemId !== onlyItem) ||
      !action.network ||
      decisions.some((d) => d.itemId === itemId)
    )
      continue;
    const item = items.get(itemId)!;
    const current = plan.current.filter((row) => row.itemId === itemId);
    if (onlyMixed && !current.length) continue;
    const replacement = action.operation === "replace-plugin";
    let reason: string | null = null;
    let proposed: string | null = null;
    const lookup = action.approvals.find((id) => id.startsWith("lookup-"));
    if (!lookup || !approvals.includes(lookup))
      reason = "lookup-approval-required";
    else if (current.some((row) => !row.commit))
      reason = "unverified-existing-revision";
    else {
      const value =
        item.revision && "commit" in item.revision
          ? item.revision.commit
          : await execution.resolve(item.source.repository).catch(() => null);
      proposed = commit(value);
      if (!proposed) reason = "lookup-failed";
    }
    const different = current.some((row) => row.commit !== proposed);
    if (
      !reason &&
      different &&
      (item.revision ||
        item.kind === "skill" ||
        !execution.update ||
        current.some(
          (r) => r.target === "antigravity" && r.commit !== proposed,
        ))
    )
      reason = "unsupported-upgrade";
    if (replacement && different) reason = "unsupported-replacement";
    if (replacement && !execution.update) reason = "unsupported-replacement";
    const operation = reason
      ? "hold"
      : replacement
        ? "replace"
        : different
          ? "upgrade"
          : "install";
    const approvalId =
      operation === "upgrade" || operation === "replace"
        ? revisionPrefix(operation, itemId) +
          stableId(
            "approval",
            plan.planId,
            itemId,
            proposed!,
            stringifyModel(current, 0),
          )
        : null;
    decisions.push({
      itemId,
      current,
      proposed,
      operation,
      approvalId,
      reason,
    });
  }
  return decisions;
}

export async function refreshCopies(
  decision: RevisionDecision,
  requested: readonly CatalogImportAssignment[],
  deps: CatalogPreviewDependencies,
  execution: CatalogExecution,
  source: Awaited<ReturnType<NonNullable<CatalogExecution["pluginSource"]>>>,
  recheck: (checkpoint?: boolean) => Promise<Inventory>,
) {
  const { proposed, current, operation } = decision;
  const { environment } = deps;
  const workspace = environment.workspaceDirectory;
  const changes = current.filter((copy) =>
    operation === "replace"
      ? requested.some(
          (a) => a.target === copy.target && a.scope === copy.scope,
        )
      : copy.commit !== proposed,
  );

  const ownerPlan = async (copy: CurrentRevision) => {
    const inventory = await deps.scan(workspace, deps.runner);
    const records = await installedRevisions(
      inventory,
      environment,
      undefined,
      deps.runner,
    );
    if (
      !records.some(
        (r) =>
          r.itemId === copy.itemId &&
          r.scope === copy.scope &&
          r.target === copy.target &&
          r.commit === copy.commit,
      )
    )
      return null;
    const owner = catalogAssignments(inventory).find(
      (row) =>
        "item" in row &&
        catalogItemId(row.item) === copy.itemId &&
        row.scope === copy.scope &&
        row.target === copy.target,
    );
    const plugin = inventory.plugins.find(
      (p) => "plugin:" + p.id === owner?.selector,
    );
    if (!plugin || plugin.availability.status !== "enabled") return null;
    const plan = planUpdate(inventory, {
      target: { kind: "plugin", pluginBoundaryId: plugin.id },
      force: false,
    });
    const action = plan.actions[0];
    if (
      plan.blocks.length ||
      plan.actions.length !== 1 ||
      !action ||
      action.selectedPlugin?.id !== plugin.id ||
      isMarketplaceUpgrade(action.operation) ||
      action.approvals.some((a) => a.kind !== "confirmation")
    )
      return null;
    return plan;
  };
  if (!execution.update || !proposed || !changes.length)
    return "unsupported-upgrade";
  for (const copy of changes)
    if (!(await ownerPlan(copy))) return "unsupported-upgrade";
  for (const copy of changes) {
    await recheck();
    const plan = await ownerPlan(copy);
    if (!plan) return "destination-changed";
    await recheck();
    const result = await execution.update(plan, workspace).catch(() => null);
    const refreshed = await recheck(true);
    const records = await installedRevisions(
      refreshed,
      environment,
      undefined,
      deps.runner,
    );
    const matches = records.find(
      (r) =>
        r.itemId === copy.itemId &&
        r.scope === copy.scope &&
        r.target === copy.target,
    );
    if (!result || result.status !== "succeeded") return "upgrade-failed";
    if (matches?.commit !== proposed) return "upgrade-unverified";
    const owner = catalogAssignments(refreshed).find(
      (row) =>
        "item" in row &&
        catalogItemId(row.item) === copy.itemId &&
        row.scope === copy.scope &&
        row.target === copy.target,
    );
    const plugin = refreshed.plugins.find(
      (p) => "plugin:" + p.id === owner?.selector,
    );
    if (
      !plugin ||
      plugin.update.kind !== "managed" ||
      plugin.availability.status !== "enabled"
    )
      return "upgrade-unverified";
    const op = plugin.update.operation;
    const install = op.currentRevision.find(
      (r) =>
        r.kind === "owner-value" && r.recordPointer.endsWith("/installPath"),
    );
    const root =
      op.codexClone?.path ??
      (install?.kind === "owner-value" ? install.value : null);
    if (typeof root !== "string") return "upgrade-unverified";
    try {
      await verifyPluginResources(root, source.resources);
    } catch {
      return "upgrade-unverified";
    }
  }
  return null;
}
