import { installedRevisions } from "./revisions.js";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  catalogDestinations,
  temporarySkillsPackage,
  type CatalogDestinationOptions,
} from "../inventory/catalog-destination.js";
import {
  digest,
  readStableRegularFile,
  pathKey,
} from "../inventory/evidence.js";
import { deepFreeze, stringifyModel } from "../model/json.js";
import { stableId } from "../model/targets.js";
import type { Inventory } from "../model/types.js";
import {
  catalogItemId,
  parseCatalog,
  serializeCatalog,
  type Catalog,
  type CatalogItem,
} from "./document.js";
import {
  catalogAssignments,
  type CatalogScope,
  type SuspendedCatalogEvidence,
} from "./export.js";

export type CatalogImportAssignment = {
  itemId: string;
  scope: CatalogScope;
  target: string;
};
type Result = CatalogImportAssignment & {
  status: "eligible" | "unchanged" | "blocked" | "skipped";
  reason: string | null;
  readers: readonly string[];
  prerequisites: readonly string[];
};
type Action = {
  operation:
    "install-skill" | "install-plugin" | "reuse-skill" | "replace-plugin";
  assignments: CatalogImportAssignment[];
  prerequisites: readonly string[];
  approvals: readonly string[];
  network: boolean;
};

export async function readCatalogSource(filename: string) {
  const path = resolve(filename);
  const stats = await lstat(path);
  const file =
    stats.size <= 1024 * 1024 ? await readStableRegularFile(path, stats) : null;
  if (!file || pathKey(file.canonicalPath) !== pathKey(path))
    throw new Error("Unsafe Catalog");
  return {
    catalog: parseCatalog(
      new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
    ),
    digest: digest(file.bytes).digest,
  };
}

export async function readCatalogFile(filename: string) {
  return (await readCatalogSource(filename)).catalog;
}

export const catalogAssignmentKey = ({
  itemId,
  scope,
  target,
}: CatalogImportAssignment) => JSON.stringify([itemId, scope, target]);

export function catalogRequests(catalog: Catalog) {
  return catalog.items.flatMap((item) =>
    (["user", "project"] as const).flatMap((scope) =>
      (item.targets[scope] ?? []).map((target) => ({
        itemId: catalogItemId(item),
        scope,
        target,
      })),
    ),
  );
}

type ImportContext = CatalogDestinationOptions & {
  replace?: boolean;
  inventory: Inventory;
  entries: SuspendedCatalogEvidence["entries"];
};

export async function previewCatalogImport(
  catalog: Catalog,
  selected: readonly CatalogImportAssignment[],
  context: ImportContext,
) {
  const yaml = serializeCatalog(catalog);
  const items = new Map(
    catalog.items.map((item) => [catalogItemId(item), item]),
  );
  const choices = new Set(selected.map(catalogAssignmentKey));
  const requests = catalogRequests(catalog).filter((a) =>
    choices.has(catalogAssignmentKey(a)),
  );
  if (requests.length !== choices.size)
    throw new Error("Unknown Catalog assignment");
  const { inventory, environment } = context;
  const existing = catalogAssignments(inventory, context);
  const selectedIds = new Set(requests.map((a) => a.itemId));
  const current = (
    await installedRevisions(inventory, environment, existing, context.runner)
  ).filter((row) => selectedIds.has(row.itemId));
  const local = await catalogDestinations(context);
  const plans: Action[] = [];
  const results: Result[] = [];
  const destinations = new Map<string, Result[]>();
  const active = new Set(
    inventory.installations
      .filter((i) => i.status === "active")
      .map((i) => "installation:" + i.id),
  );
  const reusable = new Set<string>();
  const known = new Map<string, Set<string>>();
  for (const row of existing) {
    if (!("item" in row) || !row.scope || !row.target) continue;
    const key = catalogItemId(row.item) + row.scope;
    if (active.has(row.selector)) reusable.add(key);
    const targets = known.get(key) ?? new Set<string>();
    targets.add(row.target);
    known.set(key, targets);
  }
  const requested = new Map<string, Set<string>>();
  for (const a of requests) {
    const key = a.itemId + a.scope;
    const targets = requested.get(key) ?? new Set<string>();
    targets.add(a.target);
    requested.set(key, targets);
  }
  const owners = new Map<string, Set<string>>();
  const claims = new Map<Result, string>();
  async function compare(
    a: CatalogImportAssignment,
    item: CatalogItem,
  ): Promise<Result> {
    const { itemId, scope, target } = a;
    const project = scope === "project";
    const key = itemId + scope;
    const previous = known.get(key);
    const checked = requested.get(key)!;
    const prerequisites: string[] = [];
    let readers: readonly string[] = [];
    const outcome = (
      status: Result["status"],
      reason: string | null,
    ): Result => ({ ...a, status, reason, readers, prerequisites });
    const skip = (reason: string) => outcome("skipped", reason);
    const block = (reason: string) => outcome("blocked", reason);
    if (project && !local.validWorkspace) return block("invalid-workspace");
    if (!["codex", "claude-code", "antigravity", "universal"].includes(target))
      return skip("unsupported-target");
    const skill =
      item.kind === "skill" ? local.skill(item.name, project, target) : null;
    if (skill) readers = skill.readers;
    else readers = local.pluginReaders(target);
    if (
      previous?.has(target) ||
      (skill &&
        previous?.has("universal") &&
        skill.path === skill.shared &&
        local.agents.has(target))
    ) {
      const copy = current.find(
        (r) =>
          r.itemId === itemId &&
          r.scope === scope &&
          (r.target === target ||
            (skill?.path === skill?.shared && r.target === "universal")),
      );
      if (
        item.revision &&
        ("commit" in item.revision
          ? copy?.commit !== item.revision.commit
          : copy?.version !== item.revision.version)
      )
        return skip("unverified-pin");
      if (context.replace) {
        if (
          item.kind !== "plugin" ||
          item.revision ||
          !copy?.commit ||
          target === "antigravity"
        )
          return skip("unsupported-replacement");
        plans.push({
          operation: "replace-plugin",
          assignments: [a],
          network: true,
          prerequisites: ["resolve-revision", "owner-refresh"],
          approvals: ["confirmation"],
        });
        return outcome("eligible", null);
      }
      return outcome("unchanged", "already-installed");
    }
    if (context.replace) return skip("no-matching-copy");
    if (item.kind === "plugin") {
      if (project && target !== "claude-code") return skip("unsupported-scope");
      if (!item.source.marketplace && target !== "antigravity")
        return skip("unsupported-source");
    }
    if (target !== "universal" && !local.agents.has(target))
      return skip("missing-agent");
    const pin =
      item.revision && "commit" in item.revision ? item.revision.commit : null;
    if (
      item.revision &&
      (!pin ||
        (item.kind === "plugin" &&
          requests.some(
            (a) => a.itemId === itemId && a.target === "antigravity",
          )) ||
        current.some((c) => c.itemId === itemId && c.commit !== pin))
    ) {
      prerequisites.push("verify-revision");
      return skip("unverified-pin");
    }
    let destination: string;
    let claim: string;
    if (skill) {
      destination = skill.path;
      claim = pathKey(skill.shared);
      if (previous && !reusable.has(key)) return block("suspended-source");
      if (
        !checked.has("universal") &&
        readers.some(
          (reader) =>
            !checked.has(reader === "antigravity-cli" ? "antigravity" : reader),
        )
      )
        return skip("extra-readers");
      const conflict = inventory.installations.some(
        (row) =>
          !row.pluginBoundaryId &&
          row.skill.name === item.name &&
          row.scope.kind === (project ? "workspace" : "user") &&
          !previous,
      );
      if (conflict) return block("source-conflict");
      const issue = await local.directory(skill.path);
      if (issue) return block(issue);
      const lockIssue = await local.lockIssue(skill.lock, project);
      if (lockIssue) return block(lockIssue);
      if (!previous) {
        if (!local.skills) return skip("missing-manager");
        if (local.skills === "npx")
          prerequisites.push("package-trust:" + temporarySkillsPackage);
      }
    } else if (item.kind === "plugin") {
      const market = item.source.marketplace;
      if (
        inventory.plugins.some(
          (p) =>
            p.pluginId.split("@")[0] === item.name &&
            p.exposedTo.includes(target) &&
            (p.antigravity?.scope ?? p.marketplace?.scope)?.kind ===
              (project ? "workspace" : "user"),
        )
      )
        return block("source-conflict");
      if (!local.tools.has(target)) return skip("missing-manager");
      if (market) {
        const state = await local.marketplace(
          target,
          market,
          item.name,
          item.source.repository,
          pin,
        );
        if (typeof state === "string") return block(state);
        prerequisites.push(...state);
        if (target === "antigravity")
          prerequisites.push("associate-marketplace");
      }
      prerequisites.push("verify-plugin-dependencies", "activate-plugin");
      const sharedCache =
        target === "claude-code" &&
        known.get(itemId + (project ? "user" : "project"))?.has(target) ===
          true;
      const plugin = await local.plugin(
        item.name,
        market,
        target,
        project,
        sharedCache,
      );
      readers = plugin.readers;
      if (plugin.reason) return block(plugin.reason);
      destination = plugin.path;
      claim = market
        ? JSON.stringify([market, item.name])
        : pathKey(destination);
    } else return skip("unsupported-target");
    if (!skill || !previous)
      prerequisites.push(
        item.revision ? "verify-revision" : "resolve-revision",
      );
    const result = outcome("eligible", null);
    const sources = owners.get(claim) ?? new Set<string>();
    sources.add(itemId);
    owners.set(claim, sources);
    claims.set(result, claim);
    const group = destinations.get(pathKey(destination)) ?? [];
    group.push(result);
    destinations.set(pathKey(destination), group);
    return result;
  }
  for (const a of requests)
    results.push(await compare(a, items.get(a.itemId)!));
  // A selected Plugin has one source even when agents use separate registries.
  const conflicted = new Set(
    results
      .filter(
        (r) =>
          items.get(r.itemId)?.kind === "plugin" &&
          (r.reason === "marketplace-conflict" ||
            r.reason === "source-conflict"),
      )
      .map((r) => r.itemId),
  );
  for (const group of destinations.values()) {
    const first = group[0]!;
    if (
      group.some(
        (r) =>
          r.itemId !== first.itemId ||
          conflicted.has(r.itemId) ||
          (r.scope !== first.scope && items.get(r.itemId)?.kind === "skill") ||
          owners.get(claims.get(r)!)!.size > 1,
      )
    ) {
      for (const r of group) {
        r.status = "blocked";
        r.reason = conflicted.has(r.itemId)
          ? "source-conflict"
          : "destination-conflict";
        r.prerequisites = [];
      }
      continue;
    }
    const reuse =
      items.get(first.itemId)!.kind === "skill" &&
      known.has(first.itemId + first.scope);
    const prerequisites = [...new Set(group.flatMap((r) => r.prerequisites))];
    plans.push({
      operation: reuse
        ? "reuse-skill"
        : items.get(first.itemId)!.kind === "skill"
          ? "install-skill"
          : "install-plugin",
      assignments: group.map(({ itemId, scope, target }) => ({
        itemId,
        scope,
        target,
      })),
      prerequisites,
      approvals: [
        "confirmation",
        ...prerequisites.filter((p) => p.startsWith("package-trust:")),
      ],
      network: !reuse,
    });
  }
  const planId = stableId(
    "catalog-import",
    yaml,
    inventory.id,
    environment.workspaceDirectory,
    stringifyModel(
      [
        results,
        current,
        plans,
        [...destinations.keys()],
        [...local.evidence],
        local.skills,
      ],
      0,
    ),
  );
  for (const action of plans)
    if (action.network)
      action.approvals = [
        ...action.approvals,
        stableId("lookup", planId, action.assignments[0]!.itemId),
        ...(action.operation === "install-plugin"
          ? [stableId("activate", planId, action.assignments[0]!.itemId)]
          : []),
      ];
  return deepFreeze({
    kind: "catalog-import-plan" as const,
    schemaVersion: 1 as const,
    planId,
    results,
    current,
    actions: plans,
  });
}
