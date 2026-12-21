import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createCatalogExporter,
  type CatalogExportRequest,
} from "./catalog/index.js";
import type { SuspendedCatalogEvidence } from "./catalog/export.js";
import { systemCommandRunner } from "./inventory/process.js";
import type { Inventory } from "./model/types.js";
import { PlanningError } from "./planning/types.js";
import type { CliResult } from "./cli.js";
import { terminalText } from "./terminal-text.js";

const usage =
  "export requires --all or repeated --select, --out <file|->, and --workspace for project assignments";
function invalid(): CliResult {
  return {
    exitCode: 2,
    output: {
      kind: "error",
      code: "invalid-usage",
      schemaVersion: 1,
      message: usage,
    },
  };
}
function parse(argv: readonly string[]) {
  const { values, tokens } = parseArgs({
    args: argv.slice(1),
    tokens: true,
    options: {
      all: { type: "boolean" },
      select: { type: "string", multiple: true },
      scope: { type: "string" },
      out: { type: "string" },
      workspace: { type: "string" },
      approve: { type: "string", multiple: true },
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const { out, scope = "both", select = [], all, workspace } = values;
  const names = tokens.flatMap((t) =>
    t.kind === "option" && !["select", "approve"].includes(t.name)
      ? [t.name]
      : [],
  );
  if (
    names.length !== new Set(names).size ||
    !out?.trim() ||
    (workspace !== undefined && !workspace.trim()) ||
    Boolean(all) === Boolean(select.length) ||
    (scope !== "user" && scope !== "both" && scope !== "project") ||
    (scope === "project" && !workspace) ||
    (out === "-" && values.json) ||
    (values.yes && values["dry-run"])
  )
    return null;
  const request: CatalogExportRequest = {
    out,
    scope,
    select: all ? "all" : select,
  };
  return {
    request,
    workspace: workspace ? resolve(workspace) : undefined,
    approve: values.approve ?? [],
    dryRun: values["dry-run"],
    yes: values.yes,
  };
}

export async function exportCommand(
  argv: readonly string[],
  scan: (workspace?: string) => Promise<Inventory>,
  suspended: (workspace?: string) => Promise<SuspendedCatalogEvidence>,
): Promise<CliResult> {
  let input;
  try {
    input = parse(argv);
  } catch {
    return invalid();
  }
  if (!input) return invalid();
  const { request, workspace, approve, dryRun, yes } = input;
  const module = createCatalogExporter({
    scan: () => scan(workspace),
    runner: systemCommandRunner,
    suspended: () => suspended(workspace),
  });
  try {
    const { plan, approvalId } = await module.preview(request);
    if (!workspace && plan.results.some((row) => row.scope === "project"))
      return invalid();
    if (
      dryRun ||
      (!yes && request.out !== "-") ||
      plan.blocked ||
      (approvalId && !approve.includes(approvalId))
    ) {
      return { exitCode: plan.blocked || !dryRun ? 3 : 0, output: plan };
    }
    const report = await module.save(request, plan.planId, approve);
    if (report.kind === "catalog-export-plan")
      return { exitCode: 3, output: report };
    if ("yaml" in report)
      return {
        exitCode: 0,
        output: report.yaml,
        diagnostics: report.results
          .filter((r) => r.status === "excluded")
          .map((r) => terminalText(r.itemId) + " excluded: " + r.reason + "\n")
          .join(""),
      };
    return { exitCode: report.verified ? 0 : 1, output: report };
  } catch (error) {
    if (error instanceof PlanningError)
      return error.code === "target-not-found"
        ? {
            exitCode: 3,
            output: {
              kind: "error",
              schemaVersion: 1,
              code: error.code,
              message: "Export selector does not match Inventory",
            },
          }
        : invalid();
    return {
      exitCode: 1,
      output: {
        kind: "error",
        schemaVersion: 1,
        code: "operational-error",
        message: "Could not prepare the Catalog export.",
      },
    };
  }
}
