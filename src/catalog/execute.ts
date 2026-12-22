import {
  revisionPrefix,
  installedRevisions,
  resolveRevisions,
  refreshCopies,
  type RevisionDecision,
} from "./revisions.js";
import type { UpdatePlan, UpdateReport } from "../update/types.js";
import { declaredDependencies } from "../inventory/catalog-marketplace.js";
import { installAntigravityPlugin } from "../execution/catalog-antigravity.js";
import { installCodexPlugin } from "../execution/catalog-codex.js";
import { installClaudePlugin } from "../execution/catalog-claude.js";
import { PluginHold } from "../execution/catalog-marketplace.js";
import type { pluginSource } from "../execution/catalog-github.js";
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
  decisions?: readonly RevisionDecision[];
};
export interface CatalogExecution {
  process: ExecutionProcessRunner;
  update?: (plan: UpdatePlan, workspace: string) => Promise<UpdateReport>;
  pluginSource?: typeof pluginSource;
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
  const replace = reviewed.actions.some(
    (a) => a.operation === "replace-plugin",
  );
  const decisions = new Map<string, RevisionDecision>();
  const held = new Map<string, string>();
  const outcomes = new Map<string, Outcome>();
  const commits = new Map<string, string>();
  const pluginSources = new Map<
    string,
    Awaited<ReturnType<typeof pluginSource>>
  >();
  const ids = new Set(
    reviewed.actions.flatMap((a) =>
      a.approvals.filter(
        (v) => v.startsWith("lookup-") || v.startsWith("activate-"),
      ),
    ),
  );
  let expected = reviewed.planId;
  const completed = new Set<string>();
  // Only verified changes may disappear from the original review. New
  // readers, package trust, or a different operation require a new plan.
  const approvedPrerequisites = new Set([
    "create-marketplace",
    "register-marketplace",
    "add-marketplace-entry",
  ]);
  let previous = reviewed;
  function newPrerequisites(plan: Plan) {
    const prior = new Map(
      previous.results.map((row) => [
        catalogAssignmentKey(row),
        row.prerequisites,
      ]),
    );
    return plan.results.some((row) => {
      if (completed.has(catalogAssignmentKey(row))) return false;
      const approved = prior.get(catalogAssignmentKey(row)) ?? [];
      return row.prerequisites.some(
        (p) =>
          approvedPrerequisites.has(p) &&
          !approved.includes(p) &&
          !(
            p !== "create-marketplace" &&
            approved.includes("create-marketplace")
          ),
      );
    });
  }
  function pending(plan: Plan) {
    const keep = (a: CatalogImportAssignment) =>
      !completed.has(catalogAssignmentKey(a));
    const remaining = (values: readonly string[]) =>
      values.filter((p) => !approvedPrerequisites.has(p));
    return {
      results: plan.results
        .filter(keep)
        .map((r) => ({ ...r, prerequisites: remaining(r.prerequisites) })),
      actions: plan.actions.flatMap((a) =>
        a.assignments.filter(keep).map((row) => ({
          row,
          operation: a.operation,
          network: a.network,
          prerequisites: remaining(a.prerequisites),
        })),
      ),
    };
  }
  let advanced = false;
  const fresh = async (checkpoint = false) => {
    if (session?.signal?.aborted) throw new HoldImport("cancelled");
    const current = await readCatalogSource(file).catch(() => null);
    if (current?.digest !== original) throw new HoldImport("catalog-changed");
    const result = await browser.preview(selected, replace);
    if (
      newPrerequisites(result.plan) ||
      (!checkpoint && result.plan.planId !== expected) ||
      !isDeepStrictEqual(pending(result.plan), pending(reviewed)) ||
      (!advanced &&
        !checkpoint &&
        !completed.size &&
        !isDeepStrictEqual(result.plan, reviewed))
    )
      throw new HoldImport("destination-changed");
    if (checkpoint) {
      previous = result.plan;
      expected = result.plan.planId;
      advanced = true;
    }
    return result.inventory;
  };
  const groups = new Map<string, Plan["actions"][number][]>();
  for (const action of reviewed.actions) {
    for (const row of action.assignments) {
      const key =
        action.operation === "install-plugin"
          ? catalogAssignmentKey(row)
          : row.itemId + row.scope;
      const group = groups.get(key) ?? [];
      group.push({ ...action, assignments: [row] });
      groups.set(key, group);
    }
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
    if (
      !grants.confirmed ||
      grants.approvals.some(
        (id) =>
          !ids.has(id) &&
          !id.startsWith("upgrade-") &&
          !id.startsWith("replace-"),
      )
    ) {
      block("stale-or-unapproved");
      continue;
    }
    if (
      !item ||
      (item.revision &&
        !(
          "commit" in item.revision &&
          !(item.kind === "plugin" && rows[0]!.target === "antigravity")
        )) ||
      (item.kind === "plugin" &&
        (!["claude-code", "codex", "antigravity"].includes(rows[0]!.target) ||
          !execution.pluginSource))
    ) {
      block("unsupported-route");
      continue;
    }
    const network = reviewed.actions.find(
      (a) => a.network && a.assignments.some((r) => r.itemId === itemId),
    );
    const priorDecision = grants.decisions?.find((d) => d.itemId === itemId);
    if (
      priorDecision?.reason ||
      (priorDecision?.approvalId &&
        !grants.approvals.includes(priorDecision.approvalId))
    ) {
      decisions.set(itemId, { ...priorDecision });
      block(
        priorDecision.reason ?? priorDecision.operation + "-approval-required",
      );
      continue;
    }
    const activation = action.approvals.find((id) =>
      id.startsWith("activate-"),
    );
    if (
      item.kind === "plugin" &&
      action.operation !== "replace-plugin" &&
      (!activation || !grants.approvals.includes(activation))
    ) {
      block("activation-approval-required");
      continue;
    }
    const lookup = network?.approvals.find((id) => id.startsWith("lookup-"));
    if (network && (!lookup || !grants.approvals.includes(lookup))) {
      block("lookup-approval-required");
      continue;
    }
    if (
      network?.prerequisites.some((p) => p.startsWith("package-trust:")) &&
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
      if (held.has(itemId)) {
        block(held.get(itemId)!);
        continue;
      }
      if (network && !decisions.has(itemId)) {
        const [decision] = await resolveRevisions(
          catalog,
          reviewed,
          grants.approvals,
          execution,
          false,
          itemId,
        );
        if (!decision) {
          block("unverified-revision");
          continue;
        }
        decisions.set(itemId, decision);
        const stale = grants.approvals.some(
          (id) =>
            (id.startsWith(revisionPrefix("upgrade", itemId)) ||
              id.startsWith(revisionPrefix("replace", itemId))) &&
            id !== decision.approvalId,
        );
        const issue =
          stale ||
          (priorDecision && priorDecision.proposed !== decision.proposed)
            ? "revision-changed"
            : (decision.reason ??
              (decision.approvalId &&
              !grants.approvals.includes(decision.approvalId)
                ? decision.operation + "-approval-required"
                : null));
        if (issue || !decision.proposed) {
          held.set(itemId, issue ?? "unverified-revision");
          block(held.get(itemId)!);
          continue;
        }
        commits.set(itemId, decision.proposed);
      }
      if (item.kind === "plugin") {
        commit = commits.get(itemId)!;
        const needsCodex = reviewed.actions.some((a) =>
          a.assignments.some(
            (r) => r.itemId === itemId && r.target === "codex",
          ),
        );
        const source =
          pluginSources.get(itemId) ??
          (await execution.pluginSource!(
            item.source.repository,
            commit,
            needsCodex ? "codex" : "claude-code",
          ).catch(() => {
            throw new HoldImport("lookup-failed");
          }));
        pluginSources.set(itemId, source);
        const decision = decisions.get(itemId)!;
        if (decision.approvalId && !completed.has("revision:" + itemId)) {
          if (
            [source.manifest, source.root, source.codex].some((m) =>
              declaredDependencies(m?.dependencies),
            )
          ) {
            held.set(itemId, "plugin-dependencies");
            block("plugin-dependencies");
            continue;
          }
          held.set(itemId, "upgrade-unverified");
          const issue = await refreshCopies(
            decision,
            rows,
            deps,
            execution,
            source,
            fresh,
          );
          if (issue) {
            held.set(itemId, issue);
            if (issue === "upgrade-failed" || issue === "upgrade-unverified")
              set({ status: "unresolved", reason: issue });
            else block(issue);
            continue;
          }
          held.delete(itemId);
          completed.add("revision:" + itemId);
          if (replace) {
            set({ status: "completed", reason: "owner-refreshed", commit });
            continue;
          }
        }
        attempted = true;
        const install =
          rows[0]!.target === "antigravity"
            ? installAntigravityPlugin
            : rows[0]!.target === "codex"
              ? installCodexPlugin
              : installClaudePlugin;
        success = await install(
          item,
          rows[0]!,
          commit,
          source,
          { ...deps, runner },
          execution.process,
          async (checkpoint) => {
            await fresh(checkpoint);
          },
        );
      } else if (action.operation === "reuse-skill") {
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
        commit = commits.get(itemId)!;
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
      if (error instanceof PluginHold) {
        if (
          error.message === "verification-failed" ||
          error.message === "registration-unverified"
        ) {
          await browser.preview(selected).catch(() => null);
          set({
            status: "unresolved",
            reason: error.message,
            ...(commit ? { commit } : {}),
          });
        } else block(error.message);
        continue;
      }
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
        if (!newPrerequisites(after.plan)) {
          previous = after.plan;
          expected = after.plan.planId;
        }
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
  const observed = decisions.size
    ? await deps
        .scan(browser.workspace, runner)
        .then((inv) =>
          installedRevisions(inv, deps.environment, undefined, runner),
        )
        .catch(() => null)
    : null;
  for (const decision of decisions.values()) {
    if (observed)
      decision.observed = observed.filter(
        (row) => row.itemId === decision.itemId,
      );
  }
  const results = reviewed.results.map((r) => ({
    ...r,
    ...outcomes.get(catalogAssignmentKey(r)),
  }));
  return deepFreeze({
    ...reviewed,
    kind: "catalog-import-report" as const,
    revisions: [...decisions.values()],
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
  resolve(
    plan: Plan,
    approvals: readonly string[],
  ): Promise<RevisionDecision[]>;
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
      resolve: (plan, approvals) =>
        resolveRevisions(catalog, plan, approvals, execution, true),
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
