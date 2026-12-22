import { resolveRevisions } from "./catalog/revisions.js";
import {
  executeCatalogImport,
  type CatalogExecution,
} from "./catalog/execute.js";
import { temporarySkillsPackage } from "./inventory/catalog-destination.js";
import {
  createCatalogPreview,
  type CatalogPreviewDependencies,
} from "./catalog/preview.js";
import { catalogRequests, readCatalogSource } from "./catalog/import.js";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { CliResult } from "./cli.js";
import { ModelValidationError } from "./model/validation.js";

function error(message: string, exitCode = 2): CliResult {
  return {
    exitCode,
    output: {
      kind: "error",
      schemaVersion: 1,
      code: exitCode === 2 ? "invalid-usage" : "operational-error",
      message,
    },
  };
}
function parse(argv: readonly string[]) {
  const { tokens, values, positionals } = parseArgs({
    args: argv.slice(1),
    tokens: true,
    allowPositionals: true,
    options: {
      all: { type: "boolean" },
      select: { type: "string", multiple: true },
      target: { type: "string", multiple: true },
      scope: { type: "string" },
      workspace: { type: "string" },
      yes: { type: "boolean" },
      resolve: { type: "boolean" },
      replace: { type: "boolean" },
      approve: { type: "string", multiple: true },
      "trust-package": { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const names = tokens.flatMap((t) =>
    t.kind === "option" && !["target", "select", "approve"].includes(t.name)
      ? [t.name]
      : [],
  );
  const { all, scope = "both", workspace, select = [], target = [] } = values;
  const file = positionals[0];
  if (
    names.length !== new Set(names).size ||
    (values.resolve && (values.yes || values["dry-run"])) ||
    (values.replace && !!all) ||
    positionals.length !== 1 ||
    !file?.trim() ||
    (values["dry-run"] &&
      (values.yes || values.approve || values["trust-package"])) ||
    (values["trust-package"] !== undefined &&
      values["trust-package"] !== temporarySkillsPackage) ||
    Boolean(all) === Boolean(select.length) ||
    !["user", "both", "project"].includes(scope) ||
    (workspace !== undefined && !workspace.trim()) ||
    [...select, ...target].some((s) => !s.trim())
  )
    return null;
  return {
    file,
    all,
    select,
    target,
    scope,
    workspace,
    dry: values["dry-run"],
    resolve: values.resolve,
    replace: values.replace,
    confirmed: values.yes === true,
    approvals: values.approve ?? [],
    packageTrust: values["trust-package"],
  };
}

export async function importCommand(
  argv: readonly string[],
  deps: CatalogPreviewDependencies & { execution?: CatalogExecution },
): Promise<CliResult> {
  let options;
  const usage =
    "Use import <file> with --all or repeated --select. Omit --yes to preview. Project assignments require --workspace.";
  try {
    options = parse(argv);
  } catch {
    return error(usage);
  }
  if (!options) return error(usage);
  const { file, all, select, target, scope, workspace } = options;
  let source;
  try {
    source = await readCatalogSource(file);
  } catch (e) {
    return error(
      e instanceof ModelValidationError
        ? e.message
        : "Could not read a safe UTF-8 Catalog file.",
    );
  }
  const { catalog } = source;
  const requests = catalogRequests(catalog);
  const ids = new Set(requests.map((r) => r.itemId));
  if (select.some((id) => !ids.has(id)))
    return error("A selected item ID does not occur in the Catalog.");
  const selected = requests.filter(
    (a) =>
      (all || select.includes(a.itemId)) &&
      (!target.length || target.includes(a.target)) &&
      (scope === "both" || a.scope === scope),
  );
  if (options.replace && selected.length !== 1)
    return error("Replacement requires one selected assignment.");
  if (!workspace && selected.some((a) => a.scope === "project"))
    return error(usage);
  const environment = {
    ...deps.environment,
    workspaceDirectory: workspace
      ? resolve(workspace)
      : deps.environment.workspaceDirectory,
  };
  try {
    const { plan } = await createCatalogPreview(catalog, {
      ...deps,
      environment,
    }).preview(selected, options.replace);
    if (options.resolve && deps.execution) {
      const revisions = await resolveRevisions(
        catalog,
        plan,
        options.approvals,
        deps.execution,
      );
      return {
        exitCode:
          !selected.length ||
          revisions.some((d) => d.reason) ||
          plan.results.some(
            (r) => r.status === "blocked" || r.status === "skipped",
          )
            ? 3
            : 0,
        output: { ...plan, revisions },
      };
    }
    if (options.confirmed && deps.execution) {
      const report = await executeCatalogImport(
        file,
        selected,
        plan,
        options,
        { ...deps, environment },
        deps.execution,
        source,
      );
      return {
        exitCode: report.results.some(
          (r) => r.status === "failed" || r.status === "unresolved",
        )
          ? 1
          : !selected.length || !report.verified
            ? 3
            : 0,
        output: report,
      };
    }
    const incomplete =
      (!options.dry && plan.actions.length > 0) ||
      !plan.results.length ||
      plan.results.some(
        (r) => r.status === "skipped" || r.status === "blocked",
      );
    return { exitCode: incomplete ? 3 : 0, output: plan };
  } catch {
    return error("Could not inspect the Catalog destination.", 1);
  }
}
