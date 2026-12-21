import { offlineInventoryRunner } from "./inventory/catalog-destination.js";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  catalogRequests,
  previewCatalogImport,
  readCatalogFile,
} from "./catalog/import.js";
import type { CliResult } from "./cli.js";
import type {
  InventoryCommandRunner,
  InventoryScanEnvironment,
} from "./inventory/types.js";
import type { Inventory } from "./model/types.js";
import type { DisabledEntry } from "./disabled-storage/types.js";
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
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const names = tokens.flatMap((t) =>
    t.kind === "option" && !["target", "select"].includes(t.name)
      ? [t.name]
      : [],
  );
  const { all, scope = "both", workspace, select = [], target = [] } = values;
  const file = positionals[0];
  if (
    names.length !== new Set(names).size ||
    positionals.length !== 1 ||
    !file?.trim() ||
    !values["dry-run"] ||
    Boolean(all) === Boolean(select.length) ||
    !["user", "both", "project"].includes(scope) ||
    (workspace !== undefined && !workspace.trim()) ||
    [...select, ...target].some((s) => !s.trim())
  )
    return null;
  return { file, all, select, target, scope, workspace };
}

export async function importCommand(
  argv: readonly string[],
  deps: {
    environment: InventoryScanEnvironment;
    runner: InventoryCommandRunner;
    executablePresent: (name: string) => Promise<boolean>;
    scan: (
      workspace: string,
      runner: InventoryCommandRunner,
    ) => Promise<Inventory>;
    listDisabled: () => Promise<readonly DisabledEntry[]>;
  },
): Promise<CliResult> {
  let options;
  const usage =
    "Use import <file> --dry-run with --all or repeated --select values. Project assignments require --workspace.";
  try {
    options = parse(argv);
  } catch {
    return error(usage);
  }
  if (!options) return error(usage);
  const { file, all, select, target, scope, workspace } = options;
  let catalog;
  try {
    catalog = await readCatalogFile(file);
  } catch (e) {
    return error(
      e instanceof ModelValidationError
        ? e.message
        : "Could not read a safe UTF-8 Catalog file.",
    );
  }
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
  if (!workspace && selected.some((a) => a.scope === "project"))
    return error(usage);
  const environment = {
    ...deps.environment,
    workspaceDirectory: workspace
      ? resolve(workspace)
      : deps.environment.workspaceDirectory,
  };
  try {
    const runner = offlineInventoryRunner(deps.runner);
    const inventory = await deps.scan(environment.workspaceDirectory, runner);
    const plan = await previewCatalogImport(catalog, selected, {
      environment,
      inventory,
      runner,
      entries: await deps.listDisabled(),
      executablePresent: deps.executablePresent,
    });
    const incomplete =
      !plan.results.length ||
      plan.results.some(
        (r) => r.status === "skipped" || r.status === "blocked",
      );
    return { exitCode: incomplete ? 3 : 0, output: plan };
  } catch {
    return error("Could not inspect the Catalog destination.", 1);
  }
}
