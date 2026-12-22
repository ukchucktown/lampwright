import { randomUUID } from "node:crypto";
import { lstat, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  digest,
  pathKey,
  readStableRegularFile,
} from "../inventory/evidence.js";
import { inspectGitProtection } from "../inventory/git-protection.js";
import type { InventoryCommandRunner } from "../inventory/types.js";
import { deepFreeze, stringifyModel } from "../model/json.js";
import { stableId } from "../model/targets.js";
import type { Inventory } from "../model/types.js";
import { serializeCatalog } from "./document.js";
import {
  projectCatalogExport,
  type CatalogSelection,
  type SuspendedCatalogEvidence,
} from "./export.js";

type Output = {
  path: string;
  mode: "create" | "replace" | "stdout" | "blocked";
  evidence: string;
};

export async function inspectOutput(
  destination: string,
  runner: InventoryCommandRunner,
): Promise<Output> {
  if (destination === "-") return { path: "-", mode: "stdout", evidence: "" };
  const path = resolve(destination);
  const blocked: Output = { path, mode: "blocked", evidence: "unsafe-output" };
  try {
    const parent = dirname(path);
    const stats = await lstat(parent);
    if (
      !stats.isDirectory() ||
      pathKey(await realpath(parent)) !== pathKey(parent)
    )
      return blocked;
    if ((await inspectGitProtection(path, false, runner)).kind === "protected")
      return { ...blocked, evidence: "git-protected" };
    const stamp = stableId(
      "parent",
      parent,
      String(stats.dev),
      String(stats.ino),
    );
    const before = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (!before) return { path, mode: "create", evidence: stamp };
    if (before.size > 1024 * 1024) return blocked;
    const file = await readStableRegularFile(path, before);
    if (!file || pathKey(file.canonicalPath) !== pathKey(path)) return blocked;
    return {
      path,
      mode: "replace",
      evidence: stableId(
        "file",
        stamp,
        String(before.dev),
        String(before.ino),
        String(before.ctimeMs),
        digest(file.bytes).digest,
      ),
    };
  } catch {
    return blocked;
  }
}

export async function writeReviewedDocument(
  output: Output,
  yaml: string,
  runner: InventoryCommandRunner,
) {
  if (output.mode !== "replace" && output.mode !== "create")
    return "stale-output";
  const path = output.path;
  const temp = join(dirname(path), "." + randomUUID() + "-" + basename(path));
  let staged = false;
  try {
    if (output.mode === "replace") {
      const staging = await inspectOutput(temp, runner);
      if (staging.mode !== "create") return "unsafe-staging-path";
      await writeFile(temp, yaml, { flag: "wx", mode: 0o600 });
      staged = true;
    }
    const current = await inspectOutput(path, runner);
    if (current.mode !== output.mode || current.evidence !== output.evidence)
      return "stale-output";
    if (staged) {
      await rename(temp, path);
      staged = false;
    } else await writeFile(path, yaml, { flag: "wx", mode: 0o600 });
    const after = await lstat(path);
    const file = await readStableRegularFile(path, after);
    return file && file.bytes.equals(Buffer.from(yaml))
      ? "completed"
      : "unresolved";
  } catch {
    return "failed";
  } finally {
    if (staged) await unlink(temp).catch(() => {});
  }
}
export type CatalogExportRequest = CatalogSelection & { out: string };
export function createCatalogExporter(deps: {
  scan: () => Promise<Inventory>;
  runner: InventoryCommandRunner;
  environment?: SuspendedCatalogEvidence["environment"];
  suspended?: () => Promise<SuspendedCatalogEvidence>;
}) {
  function project(
    inventory: Inventory,
    selection: CatalogSelection,
    suspended?: SuspendedCatalogEvidence,
  ) {
    const { catalog, results } = projectCatalogExport(
      inventory,
      selection,
      suspended,
    );
    return {
      catalog,
      results,
      yaml: catalog ? serializeCatalog(catalog) : null,
    };
  }
  // Display only. A snapshot never produces a plan ID that could authorize a save.
  function review(
    selection: CatalogSelection,
    inventory: Inventory,
    entries: SuspendedCatalogEvidence["entries"] = [],
  ) {
    return project(
      inventory,
      selection,
      deps.environment ? { environment: deps.environment, entries } : undefined,
    );
  }
  async function preview(request: CatalogExportRequest) {
    const inventory = await deps.scan();
    const { catalog, results, yaml } = project(
      inventory,
      request,
      await deps.suspended?.(),
    );
    const output = await inspectOutput(request.out, deps.runner);
    const planId = stableId(
      "catalog-export",
      inventory.id,
      stringifyModel({ request, output, results }, 0),
      yaml ?? "",
    );
    const blocked = !catalog
      ? "empty-selection"
      : output.mode === "blocked"
        ? output.evidence
        : null;
    const approvalId =
      output.mode === "replace" ? stableId("replace", planId) : null;
    const actions = blocked
      ? []
      : [
          {
            operation: output.mode,
            assignments: results
              .filter((r) => r.status === "eligible")
              .map(({ itemId, scope, target }) => ({ itemId, scope, target })),
            prerequisites: [],
            network: false,
            approvals:
              output.mode === "stdout"
                ? []
                : approvalId
                  ? ["confirmation", approvalId]
                  : ["confirmation"],
          },
        ];
    const plan = {
      kind: "catalog-export-plan" as const,
      schemaVersion: 1 as const,
      planId,
      results,
      actions,
      blocked,
    };
    return deepFreeze({ plan, approvalId, yaml, output, catalog, results });
  }
  async function save(
    request: CatalogExportRequest,
    reviewedId: string,
    approvals: readonly string[],
  ) {
    const { plan, approvalId, yaml, output } = await preview(request);
    if (
      !yaml ||
      plan.blocked ||
      reviewedId !== plan.planId ||
      (approvalId && !approvals.includes(approvalId)) ||
      approvals.some((id) => id !== approvalId)
    )
      return { ...plan, blocked: "stale-or-unapproved" };
    const report = (status: "completed" | "failed" | "unresolved") => ({
      ...plan,
      kind: "catalog-export-report" as const,
      results: plan.results.map((r) =>
        r.status === "eligible" ? { ...r, status } : r,
      ),
      verified: status === "completed",
    });
    if (output.mode === "stdout") return { ...report("completed"), yaml };
    const status = await writeReviewedDocument(output, yaml, deps.runner);
    return status === "stale-output" || status === "unsafe-staging-path"
      ? { ...plan, blocked: status }
      : report(status);
  }
  return { review, preview, save };
}

export type CatalogExportPlan = Awaited<
  ReturnType<ReturnType<typeof createCatalogExporter>["preview"]>
>["plan"];
