import { isDeepStrictEqual } from "node:util";
import type { ExecutionProcessRunner } from "../execution/types.js";
import type { AddAgentModule } from "../execution/add-agent.js";
import {
  installCatalogSkill,
  PartialCatalogWrite,
} from "../execution/catalog-skill.js";
import {
  catalogItemId,
  serializeCatalog,
  parseCatalog,
  type Catalog,
} from "./document.js";
import { catalogAssignments } from "./export.js";
import {
  readCatalogSource,
  catalogAssignmentKey,
  type CatalogImportAssignment,
  type previewCatalogImport,
} from "./import.js";
import {
  createCatalogPreview,
  type CatalogPreviewDependencies,
} from "./preview.js";
import {
  temporarySkillsPackage,
  offlineInventoryRunner,
} from "../inventory/catalog-destination.js";
import { deepFreeze } from "../model/json.js";
import type { Inventory } from "../model/types.js";
import { pathKey } from "../inventory/evidence.js";

type Plan = Awaited<ReturnType<typeof previewCatalogImport>>;
export type CatalogGrants = {
  confirmed: boolean;
  approvals: readonly string[];
  packageTrust?: string | undefined;
};
export interface CatalogExecution {
  process: ExecutionProcessRunner;
  resolve(repository: string): Promise<string>;
  addAgent(scan: () => Promise<Inventory>): AddAgentModule;
}
type Outcome = {
  status: "completed" | "blocked" | "failed" | "unresolved";
  reason: string | null;
  commit?: string;
};

class HoldImport extends Error {
  constructor(
    readonly reason:
      "cancelled" | "catalog-changed" | "destination-changed" | "lookup-failed",
  ) {
    super(reason);
  }
}

export async function executeCatalogImport(
  file: string,
  selected: readonly CatalogImportAssignment[],
  reviewed: Plan,
  grants: CatalogGrants,
  deps: CatalogPreviewDependencies,
  execution: CatalogExecution,
  session?: { catalog: Catalog; digest: string; signal?: AbortSignal },
) {
  const source = await readCatalogSource(file);
  const catalog = session?.catalog ?? source.catalog;
  const original = session?.digest ?? source.digest;
  const browser = createCatalogPreview(catalog, deps);

  const runner = offlineInventoryRunner(deps.runner);
  const outcomes = new Map<string, Outcome>();
  const commits = new Map<string, string>();
  const ids = new Set(
    reviewed.actions.flatMap((a) =>
      a.approvals.filter((v) => v.startsWith("lookup-")),
    ),
  );
  let expected = reviewed.planId;
  const completed = new Set<string>();
  // Only verified changes may disappear from the original review. New
  // readers, package trust, or a different operation require a new plan.
  function pending(plan: Plan) {
    const keep = (a: CatalogImportAssignment) =>
      !completed.has(catalogAssignmentKey(a));
    return {
      results: plan.results.filter(keep),
      actions: plan.actions
        .filter((a) => a.assignments.some(keep))
        .map((a) => ({
          ...a,
          approvals: a.approvals.filter((id) => !id.startsWith("lookup-")),
        })),
    };
  }
  const fresh = async () => {
    if (session?.signal?.aborted) throw new HoldImport("cancelled");
    const current = await readCatalogSource(file).catch(() => null);
    if (current?.digest !== original) throw new HoldImport("catalog-changed");
    const result = await browser.preview(selected);
    if (
      result.plan.planId !== expected ||
      !isDeepStrictEqual(pending(result.plan), pending(reviewed)) ||
      (!completed.size && !isDeepStrictEqual(result.plan, reviewed))
    )
      throw new HoldImport("destination-changed");
    return result.inventory;
  };
  const groups = new Map<string, Plan["actions"][number][]>();
  for (const action of reviewed.actions) {
    const first = action.assignments[0]!;
    const key = first.itemId + first.scope;
    const group = groups.get(key) ?? [];
    group.push(action);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const rows = group.flatMap((a) => a.assignments);
    const action = group[0]!;
    const { scope, itemId } = rows[0]!;
    const item = catalog.items.find((i) => catalogItemId(i) === itemId);
    const set = (outcome: Outcome) => {
      for (const row of rows) outcomes.set(catalogAssignmentKey(row), outcome);
    };
    const block = (reason: string) => set({ status: "blocked", reason });
    if (session?.signal?.aborted) {
      block("cancelled");
      continue;
    }
    if (!grants.confirmed || grants.approvals.some((id) => !ids.has(id))) {
      block("stale-or-unapproved");
      continue;
    }
    if (
      !item ||
      item.kind !== "skill" ||
      item.revision ||
      action.operation === "install-plugin"
    ) {
      block("unsupported-route");
      continue;
    }
    const lookup = action.approvals.find((id) => id.startsWith("lookup-"));
    if (action.network && (!lookup || !grants.approvals.includes(lookup))) {
      block("lookup-approval-required");
      continue;
    }
    if (
      action.prerequisites.some((p) => p.startsWith("package-trust:")) &&
      grants.packageTrust !== temporarySkillsPackage
    ) {
      block("package-trust-required");
      continue;
    }
    let commit: string | undefined;
    let attempted = false;
    let success = false;
    let partial = false;
    try {
      const inventory = await fresh();
      const targets = rows.map((r) => r.target);
      if (action.operation === "reuse-skill") {
        const owner = catalogAssignments(inventory).find(
          (r) =>
            "item" in r &&
            catalogItemId(r.item) === itemId &&
            r.scope === scope,
        );
        const installation = inventory.installations.find(
          (row) => owner?.selector === "installation:" + row.id,
        );
        if (!installation) {
          block("unverified-reuse");
          continue;
        }
        const add = execution.addAgent(() =>
          deps.scan(browser.workspace, runner),
        );
        const plan = await add.previewBatch(inventory, installation, targets);
        if (plan.block) {
          block("unverified-reuse");
          continue;
        }
        await fresh();
        attempted = true;
        const report = await add.executeBatch(plan, true);
        success = report.status === "succeeded";
      } else {
        if (
          inventory.installations.some(
            (i) =>
              i.skill.name === item.name &&
              i.scope.kind !== (scope === "project" ? "workspace" : "user"),
          ) &&
          !commits.has(itemId)
        ) {
          block("version-review-required");
          continue;
        }
        commit =
          commits.get(itemId) ??
          (await execution.resolve(item.source.repository).catch(() => {
            throw new HoldImport("lookup-failed");
          }));
        if (!/^[0-9a-f]{40}$/.test(commit)) {
          block("unverified-revision");
          continue;
        }
        commits.set(itemId, commit);
        await installCatalogSkill(
          { ...deps, runner },
          execution.process,
          item,
          scope === "project",
          targets,
          commit,
          async () => {
            await fresh();
            attempted = true;
          },
          pathKey(file),
          action.prerequisites.some((p) => p.startsWith("package-trust:"))
            ? "npx"
            : "skills",
        );
        success = true;
      }
    } catch (error) {
      partial = error instanceof PartialCatalogWrite;
      if (
        !partial &&
        (session?.signal?.aborted || error instanceof HoldImport || !attempted)
      ) {
        block(
          session?.signal?.aborted
            ? "cancelled"
            : error instanceof HoldImport
              ? error.reason
              : "destination-changed",
        );
        continue;
      }
    }
    try {
      const after = await browser.preview(selected);
      const verified =
        success &&
        rows.every((a) => {
          const key = catalogAssignmentKey(a);
          const before = reviewed.results.find(
            (r) => catalogAssignmentKey(r) === key,
          );
          const actual = after.plan.results.find(
            (r) => catalogAssignmentKey(r) === key,
          );
          return (
            actual?.status === "unchanged" &&
            JSON.stringify(actual.readers) === JSON.stringify(before?.readers)
          );
        });
      if (verified) {
        for (const row of rows) completed.add(catalogAssignmentKey(row));
        expected = after.plan.planId;
      }
      set({
        status: verified
          ? "completed"
          : success || partial
            ? "unresolved"
            : "failed",
        reason: partial
          ? "partial-write"
          : verified
            ? null
            : success
              ? "verification-failed"
              : "install-failed",
        ...(commit ? { commit } : {}),
      });
    } catch {
      set({ status: "unresolved", reason: "verification-failed" });
    }
  }
  const results = reviewed.results.map((r) => ({
    ...r,
    ...outcomes.get(catalogAssignmentKey(r)),
  }));
  return deepFreeze({
    ...reviewed,
    kind: "catalog-import-report" as const,
    results,
    ...(results.some((r) => r.reason === "cancelled")
      ? { cancelled: true }
      : {}),
    verified: results.every(
      (r) => r.status === "unchanged" || r.status === "completed",
    ),
  });
}

export interface CatalogSession extends ReturnType<
  typeof createCatalogPreview
> {
  revise(
    itemId: string,
    targets: Catalog["items"][number]["targets"],
  ): CatalogSession;
  execute(
    selected: readonly CatalogImportAssignment[],
    plan: Plan,
    grants: CatalogGrants,
    signal: AbortSignal,
  ): ReturnType<typeof executeCatalogImport>;
}

/** Only the requested targets change during a session. Never rewrite the input. */
export async function openCatalogSession(
  file: string,
  deps: CatalogPreviewDependencies,
  execution: CatalogExecution,
) {
  const source = await readCatalogSource(file);
  function session(catalog: Catalog): CatalogSession {
    return {
      ...createCatalogPreview(catalog, deps),
      revise(itemId, targets) {
        const items = catalog.items.map((item) => {
          if (catalogItemId(item) !== itemId) return item;
          if (
            item.kind !== "skill" ||
            Object.keys(targets).some(
              (key) => !Object.hasOwn(item.targets, key),
            )
          )
            throw new Error("Unsupported scope");
          return { ...item, targets };
        });
        return session(
          parseCatalog(serializeCatalog({ schemaVersion: 1, items })),
        );
      },
      execute(selected, plan, grants, signal) {
        return executeCatalogImport(
          file,
          selected,
          plan,
          grants,
          deps,
          execution,
          { catalog, digest: source.digest, signal },
        );
      },
    };
  }
  return session(source.catalog);
}
