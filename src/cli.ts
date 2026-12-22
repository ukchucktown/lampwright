#!/usr/bin/env node
import { pluginSource } from "./execution/catalog-github.js";
import { createCatalogExporter } from "./catalog/save.js";
import {
  describeTarget,
  describeOwner,
  describeSource,
  describeRevision,
  updateCounts,
} from "./display.js";

import { executablePresent } from "./inventory/scanner.js";
import {
  openCatalogSession,
  type CatalogExecution,
} from "./catalog/execute.js";
import {
  resolveSkillRevision,
  windowsManagerCommand,
} from "./execution/catalog-skill.js";
import { importCommand } from "./catalog-import-cli.js";
import { exportCommand } from "./catalog-cli.js";
import { terminalText } from "./terminal-text.js";
import { reviewedCommands } from "./update/marketplace.js";
import { parseUpdatePlan } from "./update/validation.js";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { AdapterTrustRequiredError, loadAdapters } from "./adapter/index.js";
import type { AdapterCatalog, AdapterTrustApproval } from "./adapter/types.js";
import {
  createFileAvailabilityExecutionAuditWriter,
  createExecutionModule,
  createFileExecutionAuditWriter,
  createFilePackageTrustStore,
  createFileUpdateExecutionAuditWriter,
  systemExecutionProcessRunner,
} from "./execution/index.js";
import type {
  AvailabilityIntent,
  AvailabilityPlan,
  AvailabilityReport,
} from "./availability/index.js";
import {
  createDisabledStorageModule,
  type DisabledEntry,
  type EnablePreview,
  type DisabledStorageModule,
} from "./disabled-storage/index.js";
import { addAgentInstallation } from "./planning/add-agent.js";
import {
  createAddAgentModule,
  type AddAgentModule,
} from "./execution/add-agent.js";
import { nodeArtifactFileSystem } from "./filesystem/artifact-filesystem.js";
import { inspectGitProtection } from "./inventory/git-protection.js";
import {
  createInventoryScanner,
  defaultInventoryScanEnvironment,
} from "./inventory/index.js";
import { systemCommandRunner } from "./inventory/process.js";
import { isRecord, stringifyModel } from "./model/json.js";
import type {
  ApprovalRequirement,
  ExecutionReport,
  Inventory,
  RemovalPlan,
} from "./model/types.js";
import { parseExecutionApprovals } from "./model/validation.js";
import type { UpdateIntent, UpdatePlan, UpdateReport } from "./update/index.js";
import {
  availabilityEnableEntries,
  plan,
  planAvailability,
  planUpdate,
  PlanningError,
  resolveAvailabilitySelectors,
  resolveTargetSelectors,
  resolveUpdateSelector,
} from "./planning/index.js";
import { createQuarantineModule } from "./quarantine/index.js";
import type {
  PurgePreview,
  QuarantineEntryId,
  QuarantineModule,
  RestorePreview,
} from "./quarantine/types.js";
import {
  createFileAdapterTrustStore,
  defaultLocalStateRoot,
} from "./state/index.js";
import {
  createNodeTuiTerminal,
  defaultTuiThemeName,
  runTui,
  terminalThemeDefinition,
  type TuiThemeDefinition,
} from "./tui/index.js";
import {
  createThemePreferences,
  lampwrightConfigDirectory,
  type ThemePreferences,
} from "./preferences/index.js";

interface PackageMetadata {
  readonly version: string;
}
export interface CliDependencies {
  readonly addAgent?: Pick<AddAgentModule, "preview" | "execute">;
  readonly scan?: (adapterPaths: readonly string[]) => Promise<Inventory>;
  readonly execute?: (
    plan: RemovalPlan,
    approvals: readonly ApprovalRequirement[],
  ) => Promise<ExecutionReport>;
  readonly quarantine?: QuarantineModule;
  readonly listDisabled?: () => Promise<readonly DisabledEntry[]>;
  readonly planAvailability?: (
    inventory: Inventory,
    disabledEntries: readonly DisabledEntry[],
    intent: AvailabilityIntent,
    enablePreviews?: readonly EnablePreview[],
  ) => AvailabilityPlan;
  readonly executeAvailability?: (
    plan: AvailabilityPlan,
    approvals: readonly ApprovalRequirement[],
  ) => Promise<AvailabilityReport>;
  readonly planUpdate?: (
    inventory: Inventory,
    intent: UpdateIntent,
  ) => UpdatePlan;
  readonly executeUpdate?: (
    plan: UpdatePlan,
    approvals: readonly ApprovalRequirement[],
  ) => Promise<UpdateReport>;
}
export interface CliResult {
  readonly diagnostics?: string;
  readonly exitCode: number;
  readonly output: unknown;
}

function readPackageMetadata(): PackageMetadata {
  const value: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    typeof value.version !== "string"
  )
    throw new Error("package.json does not contain a valid version");
  return value as PackageMetadata;
}

const help = `lampwright ${readPackageMetadata().version}

Discover and safely manage AI agent skills.

Usage:
  lampwright [--theme <name>]
  lampwright scan [--json] [--adapter <path>]
  lampwright import <file>
  lampwright import <file> (--all | --select <item-id>...) [--dry-run | --resolve | --yes] [--replace] [--approve <id>...] [--trust-package <tuple>] [--scope user|project|both] [--target <agent>...] [--workspace <directory>] [--json]
  lampwright export (--all | --select <selector>...) --out <file|-> [--scope user|project|both] [--workspace <directory>] [--dry-run] [--yes] [--approve <id>] [--json]
  lampwright disable <selector...> [--dry-run] [--yes] [--force] [--json] [--adapter <path>]
  lampwright enable <selector...> [--dry-run] [--yes] [--json] [--adapter <path>]
  lampwright add-agent <selector> <agent-id> [--dry-run] [--yes] [--json] [--adapter <path>]
  lampwright update <selector> [--dry-run] [--yes] [--json] [--adapter <path>]
  lampwright remove <selector...> [--all] [--include-plugins] [--dry-run] [--yes] [--force] [--brute-force] [--json] [--adapter <path>]
  lampwright restore <entry-id> [--dry-run] [--yes] [--json]
  lampwright purge <entry-id...> [--dry-run] [--yes] [--json]

Selectors:
  Availability: installation:<installation-id>  logical-skill:<logical-skill-id>
                group:<group-id>  plugin:<plugin-boundary-id>
  Add agent:    one installation selector or a logical-skill selector with one Installation
  Update:       one installation, logical-skill, group, plugin, marketplace:<id>, or marketplace-plugin:<plugin-boundary-id> selector
  Enable only:  disabled-entry:<entry-id>
  Removal also: source:<source-id>  plugin:<plugin-boundary-id>

Exit codes: 0 succeeded; 1 operational failure; 2 invalid usage; 3 blocked or confirmation required.

Options:
  --json                              Emit deterministic JSON
  --dry-run                           Return a complete plan without mutation
  --yes                               Grant ordinary confirmation
  --force                             Override dependency or ambiguity blocks
  --brute-force                       Select the recoverable fallback plan
  --all                               Select all ordinary Installations
  --include-plugins                   Include Plugins with --all
  --adapter <path>                    Load a local JSONC adapter
  --trust-adapter <id>:<sha256>       Approve exact local adapter content
  --trust-package npx:<pkg>@<version>:<adapter-sha256>
                                      Approve exact ephemeral package use
  --theme <name>                      Open the terminal UI with a theme
  -h, --help                          Show help
  -v, --version                       Show version
`;

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<CliResult> {
  if (argv[0] === "export" || argv[0] === "import") {
    const listDisabled =
      dependencies.listDisabled ??
      (dependencies.scan
        ? async () => []
        : () => createProductionDisabledStorage().list());
    const scan = async (workspace?: string, runner = systemCommandRunner) =>
      (await scanWithContext([], [], dependencies, workspace, runner))
        .inventory;
    const environment = defaultInventoryScanEnvironment();
    if (argv[0] === "import")
      return importCommand(argv, {
        ...(!dependencies.scan
          ? {
              execution: productionCatalogExecution(),
            }
          : {}),
        scan,
        listDisabled,
        environment,
        executablePresent,
        runner: systemCommandRunner,
      });
    return exportCommand(argv, scan, async (workspace) => ({
      environment: {
        ...environment,
        workspaceDirectory: workspace ?? process.cwd(),
      },
      entries: await listDisabled(),
    }));
  }
  let parsed: Parsed;
  try {
    parsed = parseArguments(argv);
  } catch (error: unknown) {
    return failure(
      "invalid-usage",
      error instanceof Error ? error.message : String(error),
      2,
    );
  }
  try {
    if (parsed.command === "help") return { exitCode: 0, output: help };
    if (parsed.command === "version")
      return { exitCode: 0, output: `${readPackageMetadata().version}\n` };
    if (parsed.command === "scan")
      return result(
        (
          await scanWithContext(
            parsed.adapters,
            parsed.adapterTrusts,
            dependencies,
          )
        ).inventory,
        0,
      );
    if (parsed.command === "remove") return await remove(parsed, dependencies);
    if (parsed.command === "add-agent")
      return await addAgent(parsed, dependencies);
    if (parsed.command === "update") return await update(parsed, dependencies);
    if (parsed.command === "disable" || parsed.command === "enable")
      return await availability(parsed, dependencies);
    if (parsed.command === "restore" || parsed.command === "purge")
      return await quarantineCommand(parsed, dependencies);
    return failure("invalid-usage", "unknown command", 2);
  } catch (error: unknown) {
    if (error instanceof AdapterTrustRequiredError)
      return result(
        {
          schemaVersion: 1,
          kind: "trust-required",
          requirements: error.requirements,
        },
        3,
      );
    if (error instanceof PlanningError) {
      const invalidUsage =
        error.code === "invalid-intent" || error.code === "overlapping-targets";
      return failure(
        invalidUsage ? "invalid-usage" : "target-not-found",
        error.message,
        invalidUsage ? 2 : 3,
      );
    }
    return failure(
      "operational-error",
      error instanceof Error ? error.message : String(error),
      1,
    );
  }
}

type Parsed = {
  readonly command:
    | "help"
    | "version"
    | "scan"
    | "disable"
    | "enable"
    | "add-agent"
    | "update"
    | "remove"
    | "restore"
    | "purge";
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly force: boolean;
  readonly bruteForce: boolean;
  readonly all: boolean;
  readonly includePlugins: boolean;
  readonly adapters: readonly string[];
  readonly adapterTrusts: readonly AdapterTrustApproval[];
  readonly packageTrusts: readonly ApprovalRequirement[];
  readonly values: readonly string[];
};

function parseArguments(argv: readonly string[]): Parsed {
  const values: string[] = [],
    adapters: string[] = [],
    adapterTrusts: AdapterTrustApproval[] = [];
  const packageTrusts: ApprovalRequirement[] = [];
  let dryRun = false,
    yes = false,
    force = false,
    bruteForce = false,
    all = false,
    includePlugins = false;
  let command: Parsed["command"] = "help";
  const first = argv[0];
  if (first === "--help" || first === "-h" || first === undefined) {
    if (argv.length > 1)
      throw new Error(`${String(first)} accepts no arguments`);
    return {
      command,
      dryRun,
      yes,
      force,
      bruteForce,
      all,
      includePlugins,
      adapters,
      adapterTrusts,
      packageTrusts,
      values,
    };
  }
  if (first === "--version" || first === "-v") {
    if (argv.length > 1) throw new Error(`${first} accepts no arguments`);
    return {
      command: "version",
      dryRun,
      yes,
      force,
      bruteForce,
      all,
      includePlugins,
      adapters,
      adapterTrusts,
      packageTrusts,
      values,
    };
  }
  if (
    [
      "scan",
      "disable",
      "enable",
      "add-agent",
      "update",
      "remove",
      "restore",
      "purge",
    ].includes(first)
  )
    command = first as Parsed["command"];
  else throw new Error(`unknown command: ${first}`);
  for (let index = 1; index < argv.length; index += 1) {
    const value = argv[index]!;
    if (value === "--json") continue;
    else if (value === "--dry-run") dryRun = true;
    else if (value === "--yes") yes = true;
    else if (value === "--force") force = true;
    else if (value === "--brute-force") bruteForce = true;
    else if (value === "--all") all = true;
    else if (value === "--include-plugins") includePlugins = true;
    else if (value === "--adapter") {
      const path = argv[++index];
      if (path === undefined || path.startsWith("-"))
        throw new Error("--adapter requires a path");
      adapters.push(path);
    } else if (value === "--trust-adapter") {
      adapterTrusts.push(parseAdapterTrust(argv[++index]));
    } else if (value === "--trust-package") {
      packageTrusts.push(parsePackageTrust(argv[++index]));
    } else if (value.startsWith("-"))
      throw new Error(`unknown option: ${value}`);
    else values.push(value);
  }
  if (
    command === "scan" &&
    (values.length > 0 ||
      all ||
      includePlugins ||
      dryRun ||
      yes ||
      force ||
      bruteForce ||
      packageTrusts.length > 0)
  )
    throw new Error("scan accepts only --json, --adapter, and --trust-adapter");
  if (
    (command === "restore" || command === "purge") &&
    (adapters.length > 0 ||
      adapterTrusts.length > 0 ||
      packageTrusts.length > 0 ||
      all ||
      includePlugins ||
      force ||
      bruteForce)
  )
    throw new Error(`${command} does not accept removal options`);
  if (command === "restore" && values.length !== 1)
    throw new Error("restore requires exactly one quarantine entry ID");
  if (command === "purge" && values.length === 0)
    throw new Error("purge requires at least one quarantine entry ID");
  if (command === "remove" && !all && values.length === 0)
    throw new Error("remove requires a selector or --all");
  if (command === "remove" && all && values.length > 0)
    throw new Error("remove cannot combine selectors with --all");
  if (includePlugins && !all)
    throw new Error("--include-plugins requires --all");
  if (bruteForce && command !== "remove")
    throw new Error("--brute-force is only valid for remove");
  if ((command === "disable" || command === "enable") && values.length === 0)
    throw new Error(`${command} requires at least one selector`);
  if (
    (command === "disable" || command === "enable") &&
    (all || includePlugins || bruteForce || packageTrusts.length > 0)
  )
    throw new Error(`${command} does not accept removal-only options`);
  if (command === "enable" && force)
    throw new Error("enable does not accept --force");
  if (
    command === "add-agent" &&
    (values.length !== 2 ||
      all ||
      includePlugins ||
      force ||
      bruteForce ||
      packageTrusts.length > 0)
  )
    throw new Error(
      "add-agent requires one Skill selector and one agent ID. It accepts --dry-run, --yes, --json, --adapter and --trust-adapter.",
    );
  if (command === "update" && values.length !== 1)
    throw new Error("update requires exactly one selector");
  if (command === "update" && (all || includePlugins || force || bruteForce))
    throw new Error(
      "update does not accept --all, --include-plugins, --force, or --brute-force",
    );
  return {
    command,
    dryRun,
    yes,
    force,
    bruteForce,
    all,
    includePlugins,
    adapters,
    adapterTrusts,
    packageTrusts,
    values,
  };
}

function productionCatalogExecution(): CatalogExecution {
  return {
    process:
      process.platform !== "win32"
        ? systemExecutionProcessRunner
        : {
            async run(request) {
              if (!["skills", "npx"].includes(request.command.executable))
                return systemExecutionProcessRunner.run(request);
              return systemExecutionProcessRunner.run({
                ...request,
                command: await windowsManagerCommand(
                  request.command.executable,
                  request.command.arguments,
                ),
              });
            },
          },
    resolve: resolveSkillRevision,
    update: (plan, workspace) =>
      productionExecuteUpdate(
        plan,
        [],
        [],
        [],
        [{ kind: "confirmation" }],
        workspace,
      ),
    pluginSource,
    addAgent: productionAddAgent,
  };
}

function productionAddAgent(
  scanInventory: () => Promise<Inventory>,
): AddAgentModule {
  return createAddAgentModule({
    scan: scanInventory,
    fileSystem: nodeArtifactFileSystem,
    inspectGit: (path, creatingDirectory) =>
      inspectGitProtection(path, false, systemCommandRunner, creatingDirectory),
  });
}

async function addAgent(
  args: Parsed,
  dependencies: CliDependencies,
): Promise<CliResult> {
  const scanInventory = async () =>
    (await scanWithContext(args.adapters, args.adapterTrusts, dependencies))
      .inventory;
  if (dependencies.scan && !dependencies.addAgent)
    throw new Error("Inject addAgent with a custom scan.");
  const module = dependencies.addAgent ?? productionAddAgent(scanInventory);
  const inventory = await scanInventory();
  const target = resolveUpdateSelector(inventory, args.values[0]!);
  if (target.kind === "marketplace" || target.kind === "marketplace-plugin")
    throw new Error("add-agent requires a Skill selector");
  const installation = addAgentInstallation(inventory, target);
  const plan = await module.preview(inventory, installation, args.values[1]!);
  if (args.dryRun || plan.action === "blocked")
    return result(
      { schemaVersion: 1, kind: "add-agent-plan", plan },
      plan.action === "blocked" ? 3 : 0,
    );
  if (!args.yes && plan.action !== "unchanged")
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation: "add-agent",
        plan,
      },
      3,
    );
  const report = await module.execute(
    plan,
    args.yes || plan.action === "unchanged",
  );
  return result(
    { schemaVersion: 1, kind: "add-agent-report", report },
    report.status === "added" || report.status === "unchanged"
      ? 0
      : report.status === "blocked"
        ? 3
        : 1,
  );
}

async function update(
  args: Parsed,
  dependencies: CliDependencies,
): Promise<CliResult> {
  const scanned = await scanWithContext(
    args.adapters,
    args.adapterTrusts,
    dependencies,
  );
  const target = resolveUpdateSelector(scanned.inventory, args.values[0]!);
  const planner = dependencies.planUpdate ?? planUpdate;
  const updatePlan = planner(scanned.inventory, { target, force: false });
  const planEnvelope = {
    schemaVersion: 1 as const,
    kind: "update-plan" as const,
    plan: updatePlan,
  };
  if (args.dryRun || updatePlan.blocks.length > 0)
    return result(planEnvelope, updatePlan.blocks.length === 0 ? 0 : 3);
  if (!args.yes)
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation: "update",
        plan: updatePlan,
      },
      3,
    );
  const approvals = updateGrants(updatePlan, scanned.newAdapterTrusts, args);
  if (!hasRequiredUpdateTrust(updatePlan, approvals))
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation: "update",
        plan: updatePlan,
      },
      3,
    );
  if (
    dependencies.executeUpdate === undefined &&
    (dependencies.scan !== undefined || dependencies.planUpdate !== undefined)
  )
    throw new Error(
      "executeUpdate must be injected with Update CLI scan or Planning dependencies",
    );
  const report =
    dependencies.executeUpdate === undefined
      ? await productionExecuteUpdate(
          updatePlan,
          args.adapters,
          args.adapterTrusts,
          scanned.newAdapterTrusts,
          approvals,
        )
      : await dependencies.executeUpdate(updatePlan, approvals);
  return result(
    { schemaVersion: 1, kind: "update-report", report },
    executionExitCode(report),
  );
}

function hasRequiredUpdateTrust(
  updatePlan: UpdatePlan,
  grants: readonly ApprovalRequirement[],
): boolean {
  const required = updatePlan.actions
    .flatMap((action) => action.approvals)
    .filter(
      (approval) =>
        approval.kind === "adapter-trust" || approval.kind === "package-trust",
    );
  return required.every((requirement) =>
    grants.some(
      (grant) => stringifyModel(grant, 0) === stringifyModel(requirement, 0),
    ),
  );
}

function updateGrants(
  updatePlan: UpdatePlan,
  adapterTrusts: readonly AdapterTrustApproval[],
  args: Parsed,
): readonly ApprovalRequirement[] {
  const ordinary = updatePlan.actions
    .flatMap((action) => action.approvals)
    .filter(
      (approval) =>
        approval.kind !== "adapter-trust" && approval.kind !== "package-trust",
    );
  return uniqueApprovals([
    ...ordinary,
    ...adapterTrusts.map((approval): ApprovalRequirement => ({
      kind: "adapter-trust",
      adapterId: approval.adapterId,
      contentHash: approval.contentHash,
    })),
    ...args.packageTrusts,
  ]);
}

async function remove(
  args: Parsed,
  dependencies: CliDependencies,
): Promise<CliResult> {
  const scanned = await scanWithContext(
    args.adapters,
    args.adapterTrusts,
    dependencies,
  );
  const inventory = scanned.inventory;
  const targets = args.all
    ? []
    : resolveTargetSelectors(inventory, args.values);
  const removalPlan = plan(
    inventory,
    args.all
      ? {
          kind: "all",
          includePlugins: args.includePlugins,
          force: args.force,
          mode: args.bruteForce ? "brute-force" : "managed-first",
        }
      : {
          kind: "targets",
          targets,
          force: args.force,
          mode: args.bruteForce ? "brute-force" : "managed-first",
        },
  );
  if (args.dryRun)
    return result(
      { schemaVersion: 1, kind: "removal-plan", plan: removalPlan },
      removalPlan.blocks.length === 0 ? 0 : 3,
    );
  if (removalPlan.blocks.length > 0)
    return result(
      { schemaVersion: 1, kind: "removal-plan", plan: removalPlan },
      3,
    );
  if (!args.yes)
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation: "remove",
        plan: removalPlan,
      },
      3,
    );
  const approvals = [
    ...grantsFor(removalPlan, args),
    ...scanned.newAdapterTrusts.map((approval): ApprovalRequirement => ({
      kind: "adapter-trust",
      adapterId: approval.adapterId,
      contentHash: approval.contentHash,
    })),
    ...args.packageTrusts,
  ];
  const report =
    dependencies.execute === undefined
      ? await productionExecute(
          removalPlan,
          args.adapters,
          args.adapterTrusts,
          scanned.newAdapterTrusts,
          approvals,
        )
      : await dependencies.execute(removalPlan, approvals);
  return result(
    { schemaVersion: 1, kind: "execution-report", report },
    executionExitCode(report),
  );
}

async function availability(
  args: Parsed,
  dependencies: CliDependencies,
): Promise<CliResult> {
  const operation = args.command as "disable" | "enable";
  const scanned = await scanWithContext(
    args.adapters,
    args.adapterTrusts,
    dependencies,
  );
  const disabledStorage = availabilityStorage(dependencies);
  const disabledEntries = await disabledStorage.list();
  const targets = resolveAvailabilitySelectors(
    scanned.inventory,
    disabledEntries,
    operation,
    args.values,
  );
  const planner = dependencies.planAvailability ?? planAvailability;
  const storage = disabledStorage.module;
  const intent = { operation, targets, force: args.force };
  // Only the entries that this Enable restores need a look at their destinations.
  const enablePreviews =
    operation === "enable" && storage !== undefined
      ? await Promise.all(
          availabilityEnableEntries(
            scanned.inventory,
            disabledEntries,
            intent,
          ).map((entry) => storage.previewEnable(entry)),
        )
      : [];
  const availabilityPlan =
    enablePreviews.length > 0
      ? planner(scanned.inventory, disabledEntries, intent, enablePreviews)
      : planner(scanned.inventory, disabledEntries, intent);
  const planEnvelope = {
    schemaVersion: 1 as const,
    kind: "availability-plan" as const,
    plan: availabilityPlan,
  };
  if (args.dryRun || availabilityPlan.blocks.length > 0)
    return result(planEnvelope, availabilityPlan.blocks.length === 0 ? 0 : 3);
  if (!args.yes)
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation,
        plan: availabilityPlan,
      },
      3,
    );
  const approvals = [
    ...availabilityGrants(availabilityPlan),
    ...scanned.newAdapterTrusts.map((approval): ApprovalRequirement => ({
      kind: "adapter-trust",
      adapterId: approval.adapterId,
      contentHash: approval.contentHash,
    })),
  ];
  const report =
    dependencies.executeAvailability === undefined
      ? await productionExecuteAvailability(
          availabilityPlan,
          args.adapters,
          args.adapterTrusts,
          scanned.newAdapterTrusts,
          approvals,
          disabledStorage.module,
        )
      : await dependencies.executeAvailability(availabilityPlan, approvals);
  return result(
    {
      schemaVersion: 1,
      kind: "availability-report",
      operation,
      disabledEntryIds: suspendedEntryIds(availabilityPlan, report),
      report,
    },
    executionExitCode(report),
  );
}

function availabilityGrants(
  availabilityPlan: AvailabilityPlan,
): readonly ApprovalRequirement[] {
  return uniqueApprovals(
    availabilityPlan.actions.flatMap((action) => action.approvals),
  );
}

function uniqueApprovals(
  approvals: readonly ApprovalRequirement[],
): readonly ApprovalRequirement[] {
  return approvals.filter(
    (approval, index, all) =>
      all.findIndex(
        (candidate) =>
          stringifyModel(candidate, 0) === stringifyModel(approval, 0),
      ) === index,
  );
}

function suspendedEntryIds(
  availabilityPlan: AvailabilityPlan,
  report: AvailabilityReport,
): readonly string[] {
  const successful = new Set(
    report.actionResults
      .filter(
        (result) =>
          result.status === "succeeded" || result.status === "unchanged",
      )
      .map((result) => result.actionId),
  );
  return [
    ...new Set(
      availabilityPlan.actions
        .filter(
          (action) =>
            action.kind === "suspended-disable" && successful.has(action.id),
        )
        .flatMap((action) => {
          const result = report.actionResults.find(
            (candidate) => candidate.actionId === action.id,
          );
          return result !== undefined &&
            (result.status === "succeeded" || result.status === "unchanged") &&
            typeof result.details.entryId === "string"
            ? [result.details.entryId]
            : [];
        }),
    ),
  ].sort();
}

function availabilityStorage(dependencies: CliDependencies): {
  readonly list: () => Promise<readonly DisabledEntry[]>;
  readonly module: DisabledStorageModule | undefined;
} {
  if (dependencies.listDisabled !== undefined)
    return { list: dependencies.listDisabled, module: undefined };
  if (
    dependencies.scan !== undefined ||
    dependencies.planAvailability !== undefined ||
    dependencies.executeAvailability !== undefined
  )
    throw new Error(
      "listDisabled must be injected with Availability CLI dependencies",
    );
  const module = createProductionDisabledStorage();
  return { list: () => module.list(), module };
}

async function quarantineCommand(
  args: Parsed,
  dependencies: CliDependencies,
): Promise<CliResult> {
  const quarantine = dependencies.quarantine ?? createQuarantineModule();
  const entries = await quarantine.list();
  const selected = entries.filter((entry) => args.values.includes(entry.id));
  const missingEntryIds = args.values.filter(
    (id) => !selected.some((entry) => entry.id === id),
  );
  const preview =
    missingEntryIds.length > 0
      ? null
      : args.command === "restore"
        ? await quarantine.previewRestore(selected[0]!)
        : await quarantine.previewPurge({
            kind: "entries",
            entryIds: quarantineEntryIds(args.values),
          });
  const quarantinePlan = {
    schemaVersion: 1 as const,
    kind: "quarantine-plan" as const,
    command: args.command,
    entries: selected,
    missingEntryIds,
    preview,
  };
  const previewExitCode = quarantinePlanExitCode(quarantinePlan);
  if (args.dryRun || previewExitCode !== 0)
    return result(quarantinePlan, previewExitCode);
  if (!args.yes)
    return result(
      {
        schemaVersion: 1,
        kind: "confirmation-required",
        operation: args.command,
        plan: quarantinePlan,
      },
      3,
    );
  if (args.command === "restore") {
    const output = await quarantine.restore(selected[0]!);
    return result(
      { schemaVersion: 1, kind: "restore-result", result: output },
      isBlocked(output) ? 3 : 0,
    );
  }
  const output = await quarantine.purge({
    kind: "entries",
    entryIds: quarantineEntryIds(args.values),
  });
  return result(
    { schemaVersion: 1, kind: "purge-result", result: output },
    purgeExitCode(output),
  );
}

function grantsFor(
  removalPlan: RemovalPlan,
  args: Parsed,
): readonly ApprovalRequirement[] {
  return removalPlan.actions
    .flatMap((action) => action.approvals)
    .filter(
      (approval, index, all) =>
        all.findIndex(
          (candidate) =>
            stringifyModel(candidate, 0) === stringifyModel(approval, 0),
        ) === index,
    )
    .filter(
      (approval) =>
        approval.kind !== "adapter-trust" &&
        approval.kind !== "package-trust" &&
        (approval.kind !== "brute-force-confirmation" || args.bruteForce),
    );
}
interface ScanContext {
  readonly inventory: Inventory;
  readonly newAdapterTrusts: readonly AdapterTrustApproval[];
}

async function scanWithContext(
  adapterPaths: readonly string[],
  adapterTrusts: readonly AdapterTrustApproval[],
  dependencies: CliDependencies,
  workspace = process.cwd(),
  commandRunner = systemCommandRunner,
): Promise<ScanContext> {
  if (dependencies.scan !== undefined)
    return {
      inventory: await dependencies.scan(adapterPaths),
      newAdapterTrusts: [],
    };
  const home = homedir();
  const request = {
    localAdapterPaths: adapterPaths,
    pathBases: {
      home,
      workspace,
      config: process.env.XDG_CONFIG_HOME || join(home, ".config"),
      state: process.env.XDG_STATE_HOME || join(home, ".local", "state"),
      cache: process.env.XDG_CACHE_HOME || join(home, ".cache"),
      temporary: tmpdir(),
    },
  };
  const store = createFileAdapterTrustStore(defaultLocalStateRoot());
  let catalog: AdapterCatalog;
  try {
    catalog = await loadAdapters({ ...request, approvals: adapterTrusts });
  } catch (error: unknown) {
    if (!(error instanceof AdapterTrustRequiredError)) throw error;
    const stored = await Promise.all(
      error.requirements.map(async (requirement) => ({
        adapterId: requirement.adapterId,
        contentHash: requirement.contentHash,
        trusted: await store.isTrusted({
          adapterId: requirement.adapterId,
          contentHash: requirement.contentHash,
        }),
      })),
    );
    const approvals = [
      ...adapterTrusts,
      ...stored
        .filter((item) => item.trusted)
        .map(({ adapterId, contentHash }) => ({ adapterId, contentHash })),
    ];
    catalog = await loadAdapters({ ...request, approvals });
  }
  const inventory = await createInventoryScanner({
    now: () => new Date(),
    environment: {
      ...defaultInventoryScanEnvironment(),
      workspaceDirectory: workspace,
    },
    commandRunner,
    adapterCatalog: catalog,
  }).scan({});
  return {
    inventory,
    newAdapterTrusts: adapterTrusts.filter((approval) =>
      catalog.adapters.some(
        (adapter) =>
          adapter.id === approval.adapterId &&
          adapter.source.kind === "local" &&
          adapter.source.contentHash === approval.contentHash &&
          adapter.trust.kind === "approved",
      ),
    ),
  };
}

async function scan(
  adapterPaths: readonly string[],
  adapterTrusts: readonly AdapterTrustApproval[],
): Promise<Inventory> {
  return (await scanWithContext(adapterPaths, adapterTrusts, {})).inventory;
}
async function productionExecute(
  removalPlan: RemovalPlan,
  adapterPaths: readonly string[],
  adapterTrusts: readonly AdapterTrustApproval[],
  newAdapterTrusts: readonly AdapterTrustApproval[],
  approvals: readonly ApprovalRequirement[],
): Promise<ExecutionReport> {
  const stateRoot = defaultLocalStateRoot();
  const adapterTrustStore = createFileAdapterTrustStore(stateRoot);
  for (const approval of newAdapterTrusts)
    await adapterTrustStore.trust(approval);
  const report = await createExecutionModule({
    scan: () => scan(adapterPaths, adapterTrusts),
    replan: plan,
    quarantine: createQuarantineModule(),
    processRunner: systemExecutionProcessRunner,
    inspectGitProtection: (path, artifactType) =>
      inspectGitProtection(
        path,
        artifactType?.kind === "directory",
        systemCommandRunner,
      ),
    auditWriter: createFileExecutionAuditWriter(stateRoot),
    packageTrustStore: createFilePackageTrustStore(stateRoot),
    now: () => new Date(),
    stateRoot,
  }).execute(removalPlan, { grants: approvals });
  return report;
}

function createProductionDisabledStorage(): DisabledStorageModule {
  const stateRoot = defaultLocalStateRoot();
  return createDisabledStorageModule({
    stateRoot,
    now: () => new Date(),
    createId: randomUUID,
    fileSystem: nodeArtifactFileSystem,
    inspectGitProtection: (path, artifactType) =>
      inspectGitProtection(
        path,
        artifactType.kind === "directory",
        systemCommandRunner,
      ),
  });
}

async function productionExecuteAvailability(
  availabilityPlan: AvailabilityPlan,
  adapterPaths: readonly string[],
  adapterTrusts: readonly AdapterTrustApproval[],
  newAdapterTrusts: readonly AdapterTrustApproval[],
  approvals: readonly ApprovalRequirement[],
  providedStorage: DisabledStorageModule | undefined,
): Promise<AvailabilityReport> {
  if (providedStorage === undefined)
    throw new Error(
      "executeAvailability must be injected when listDisabled is injected",
    );
  const stateRoot = defaultLocalStateRoot();
  const adapterTrustStore = createFileAdapterTrustStore(stateRoot);
  for (const approval of newAdapterTrusts)
    await adapterTrustStore.trust(approval);
  return createExecutionModule({
    scan: () => scan(adapterPaths, adapterTrusts),
    replan: plan,
    quarantine: createQuarantineModule(),
    processRunner: systemExecutionProcessRunner,
    inspectGitProtection: (path, artifactType) =>
      inspectGitProtection(
        path,
        artifactType?.kind === "directory",
        systemCommandRunner,
      ),
    auditWriter: createFileExecutionAuditWriter(stateRoot),
    packageTrustStore: createFilePackageTrustStore(stateRoot),
    now: () => new Date(),
    stateRoot,
    disabledStorage: providedStorage,
    replanAvailability: planAvailability,
    availabilityEnableEntries,
    availabilityAuditWriter:
      createFileAvailabilityExecutionAuditWriter(stateRoot),
  }).executeAvailability(availabilityPlan, { grants: approvals });
}

async function productionExecuteUpdate(
  updatePlan: UpdatePlan,
  adapterPaths: readonly string[],
  adapterTrusts: readonly AdapterTrustApproval[],
  newAdapterTrusts: readonly AdapterTrustApproval[],
  approvals: readonly ApprovalRequirement[],
  workspace = process.cwd(),
): Promise<UpdateReport> {
  const stateRoot = defaultLocalStateRoot();
  const adapterTrustStore = createFileAdapterTrustStore(stateRoot);
  for (const approval of newAdapterTrusts)
    await adapterTrustStore.trust(approval);
  return createExecutionModule({
    scan: async () =>
      (await scanWithContext(adapterPaths, adapterTrusts, {}, workspace))
        .inventory,
    replan: plan,
    replanUpdate: planUpdate,
    quarantine: createQuarantineModule(),
    processRunner: systemExecutionProcessRunner,
    inspectGitProtection: (path, artifactType) =>
      inspectGitProtection(
        path,
        artifactType?.kind === "directory",
        systemCommandRunner,
      ),
    auditWriter: createFileExecutionAuditWriter(stateRoot),
    updateAuditWriter: createFileUpdateExecutionAuditWriter(stateRoot),
    packageTrustStore: createFilePackageTrustStore(stateRoot),
    now: () => new Date(),
    stateRoot,
  }).executeUpdate(updatePlan, { grants: approvals });
}
function parseAdapterTrust(value: string | undefined): AdapterTrustApproval {
  const match = value?.match(/^([^\s]+):([a-f\d]{64})$/);
  if (match === undefined || match === null)
    throw new Error("--trust-adapter requires adapter-id:sha256");
  return { adapterId: match[1]!, contentHash: match[2]! };
}
function parsePackageTrust(value: string | undefined): ApprovalRequirement {
  const hashSeparator = value?.lastIndexOf(":") ?? -1;
  const tuple = value?.slice(0, hashSeparator) ?? "";
  const hash = value?.slice(hashSeparator + 1) ?? "";
  const versionSeparator = tuple.lastIndexOf("@");
  const runnerSeparator = tuple.indexOf(":");
  const runner = tuple.slice(0, runnerSeparator);
  const packageName = tuple.slice(runnerSeparator + 1, versionSeparator);
  const packageVersion = tuple.slice(versionSeparator + 1);
  if (
    runner !== "npx" ||
    versionSeparator <= runnerSeparator + 1 ||
    !/^[a-f\d]{64}$/.test(hash)
  )
    throw invalidPackageTrust();
  try {
    const approval = parseExecutionApprovals({
      grants: [
        {
          kind: "package-trust",
          runner: "npx",
          packageName,
          packageVersion,
          adapterHash: hash,
        },
      ],
    }).grants[0];
    if (approval?.kind === "package-trust") return approval;
  } catch {
    throw invalidPackageTrust();
  }
  throw invalidPackageTrust();
}
function invalidPackageTrust(): Error {
  return new Error(
    "--trust-package requires npx:package@version:adapter-sha256",
  );
}
function quarantineEntryIds(
  values: readonly string[],
): readonly QuarantineEntryId[] {
  return values.map((value) => value as QuarantineEntryId);
}
function quarantinePlanExitCode(plan: {
  readonly missingEntryIds: readonly string[];
  readonly preview: RestorePreview | PurgePreview | null;
}): number {
  if (plan.missingEntryIds.length > 0 || plan.preview === null) return 3;
  if ("status" in plan.preview)
    return plan.preview.status === "blocked" ? 3 : 0;
  return plan.preview.entries.some((entry) => entry.status !== "would-purge")
    ? 3
    : 0;
}
function purgeExitCode(output: unknown): number {
  if (
    typeof output !== "object" ||
    output === null ||
    !("entries" in output) ||
    !Array.isArray(output.entries)
  )
    return 1;
  return output.entries.some(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      "status" in entry &&
      entry.status !== "purged",
  )
    ? 3
    : 0;
}
function executionExitCode(output: unknown): number {
  if (typeof output !== "object" || output === null || !("status" in output)) {
    return 1;
  }
  return output.status === "succeeded"
    ? 0
    : output.status === "blocked"
      ? 3
      : 1;
}
function isBlocked(output: unknown): boolean {
  return (
    typeof output === "object" &&
    output !== null &&
    "status" in output &&
    output.status === "blocked"
  );
}
function result(output: unknown, exitCode: number): CliResult {
  return { output, exitCode };
}
function failure(code: string, message: string, exitCode: number): CliResult {
  return {
    exitCode,
    output: { schemaVersion: 1, kind: "error", code, message },
  };
}

/**
 * The arguments that open the terminal UI: none, or one theme option.
 * Returns null when the arguments name a non-interactive command.
 */
export function parseTuiLaunch(
  argv: readonly string[],
): { readonly theme: string | null } | null {
  if (argv.length === 0) return { theme: null };
  if (argv.length === 2 && argv[0] === "--theme" && argv[1] !== "")
    return { theme: argv[1]! };
  if (argv.length === 1 && argv[0]!.startsWith("--theme=")) {
    const theme = argv[0]!.slice("--theme=".length);
    return theme === "" ? null : { theme };
  }
  return null;
}

/**
 * Selects the start theme from the first source that names one: the option,
 * the environment, the saved selection, then the default. A name from the
 * option must exist. Another source that names no usable theme gives the
 * default and a notice, so a stale preference never stops the terminal UI.
 */
export async function resolveStartTheme(input: {
  readonly option: string | null;
  readonly environmentName: string | undefined;
  readonly preferences: Pick<ThemePreferences, "list" | "selected">;
}): Promise<
  | {
      readonly ok: true;
      readonly theme: TuiThemeDefinition;
      readonly notice: string | null;
    }
  | { readonly ok: false; readonly message: string }
> {
  const choices = await input.preferences.list();
  const usable = (name: string): TuiThemeDefinition | null =>
    choices.find((choice) => choice.name === name)?.theme ?? null;
  const fallback = usable(defaultTuiThemeName) ?? terminalThemeDefinition;
  if (input.option !== null) {
    const theme = usable(input.option);
    if (theme !== null) return { ok: true, theme, notice: null };
    const problem = choices.find(
      (choice) => choice.name === input.option,
    )?.problem;
    return {
      ok: false,
      message:
        problem === null || problem === undefined
          ? `unknown theme "${input.option}". Available themes: ${choices
              .filter((choice) => choice.theme !== null)
              .map((choice) => choice.name)
              .join(", ")}`
          : `theme "${input.option}" cannot be used: ${problem}`,
    };
  }
  const environmentName =
    input.environmentName === undefined || input.environmentName.trim() === ""
      ? null
      : input.environmentName.trim();
  const requested =
    environmentName === null
      ? { name: await input.preferences.selected(), source: "saved" }
      : { name: environmentName, source: "LAMPWRIGHT_THEME" };
  if (requested.name === null)
    return { ok: true, theme: fallback, notice: null };
  const theme = usable(requested.name);
  return theme !== null
    ? { ok: true, theme, notice: null }
    : {
        ok: true,
        theme: fallback,
        notice: `The ${requested.source} theme "${requested.name}" is not available. Lampwright uses "${fallback.name}".`,
      };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const catalogPath =
    argv[0] === "import" &&
    argv.length === 2 &&
    argv[1]?.trim() &&
    !argv[1].startsWith("-") &&
    process.stdin.isTTY &&
    process.stdout.isTTY
      ? argv[1]
      : undefined;
  const tuiLaunch = catalogPath ? { theme: null } : parseTuiLaunch(argv);
  if (tuiLaunch !== null) {
    const preferences = createThemePreferences({
      configDirectory: lampwrightConfigDirectory({
        homeDirectory: homedir(),
        platform: process.platform,
        environment: process.env,
      }),
    });
    const startTheme = await resolveStartTheme({
      option: tuiLaunch.theme,
      environmentName: process.env.LAMPWRIGHT_THEME,
      preferences,
    });
    if (!startTheme.ok) {
      process.stderr.write(`lampwright: ${startTheme.message}\n`);
      process.exitCode = 2;
      return;
    }
    const quarantine = createQuarantineModule();
    const disabledStorage = createProductionDisabledStorage();
    const scanInventory = async () =>
      (await scanWithContext([], [], {})).inventory;
    let catalog;
    if (catalogPath) {
      try {
        catalog = await openCatalogSession(
          catalogPath,
          {
            environment: defaultInventoryScanEnvironment(),
            executablePresent,
            runner: systemCommandRunner,
            scan: async (workspace, runner) =>
              (await scanWithContext([], [], {}, workspace, runner)).inventory,
            listDisabled: () => disabledStorage.list(),
          },
          productionCatalogExecution(),
        );
      } catch {
        process.stderr.write(
          "lampwright: Could not read a valid Catalog. Check the file and its format.\n",
        );
        process.exitCode = 2;
        return;
      }
    }
    const exportEnvironment = defaultInventoryScanEnvironment();
    const outcome = await runTui(
      {
        themes: {
          current: startTheme.theme,
          notice: startTheme.notice,
          list: () => preferences.list(),
          select: (name) => preferences.select(name),
        },
        ...(catalog ? { catalog } : {}),
        scan: scanInventory,
        exporter: createCatalogExporter({
          scan: scanInventory,
          runner: systemCommandRunner,
          environment: exportEnvironment,
          suspended: async () => ({
            environment: exportEnvironment,
            entries: await disabledStorage.list(),
          }),
        }),
        plan,
        execute: (removalPlan, approvals) =>
          productionExecute(removalPlan, [], [], [], approvals),
        quarantine,
        listDisabled: () => disabledStorage.list(),
        enableEntries: availabilityEnableEntries,
        previewEnable: (entry) => disabledStorage.previewEnable(entry),
        planAvailability,
        executeAvailability: (availabilityPlan, approvals) =>
          productionExecuteAvailability(
            availabilityPlan,
            [],
            [],
            [],
            approvals,
            disabledStorage,
          ),
        addAgent: productionAddAgent(() => scan([], [])),
        planUpdate,
        executeUpdate: (updatePlan, approvals) =>
          productionExecuteUpdate(updatePlan, [], [], [], approvals),
      },
      createNodeTuiTerminal(),
    );
    if (outcome.status === "failed") {
      process.stderr.write(`lampwright: ${outcome.message}\n`);
      process.exitCode = 1;
    } else if (outcome.status === "completed") {
      process.exitCode = executionExitCode(outcome.report);
    } else process.exitCode = 0;
    return;
  }
  const result = await runCli(argv);
  const json = argv.includes("--json");
  const output = formatCliOutput(result.output, json);
  const yamlStream =
    argv[0] === "export" &&
    (argv.includes("--out=-") ||
      argv.some(
        (value, index) => value === "--out" && argv[index + 1] === "-",
      ));
  (!json && yamlStream && typeof result.output !== "string"
    ? process.stderr
    : json || result.exitCode === 0
      ? process.stdout
      : process.stderr
  ).write(output);
  if (result.diagnostics) process.stderr.write(result.diagnostics);
  process.exitCode = result.exitCode;
}
export function formatCliOutput(output: unknown, json: boolean): string {
  if (typeof output === "string") return output;
  return json ? `${stringifyModel(output)}\n` : human(output);
}
function human(output: unknown): string {
  if (typeof output === "string") return output;
  if (!isRecord(output)) return `${String(output)}\n`;
  if (
    output.kind === "catalog-import-plan" ||
    output.kind === "catalog-import-report"
  ) {
    const lines = recordList(output.results).map((row) =>
      [
        row.status,
        row.itemId,
        row.scope,
        row.target,
        row.reason,
        row.commit,
        Array.isArray(row.readers) && row.readers.length
          ? "readers " + row.readers.join(", ")
          : "",
        Array.isArray(row.prerequisites) && row.prerequisites.length
          ? "requires " + row.prerequisites.join(", ")
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    if (Array.isArray(output.current))
      for (const row of recordList(output.current))
        lines.push(
          "Installed " +
            row.itemId +
            " " +
            row.target +
            " " +
            row.scope +
            " " +
            (row.commit ?? "unknown commit"),
        );
    if (Array.isArray(output.revisions))
      for (const row of recordList(output.revisions)) {
        lines.push(
          "Proposed " +
            row.itemId +
            " " +
            (row.proposed ?? "unavailable") +
            " " +
            (row.reason ?? row.operation),
        );
        if (Array.isArray(row.observed))
          for (const copy of recordList(row.observed))
            lines.push(
              "Observed " +
                copy.target +
                " " +
                copy.scope +
                " " +
                (copy.commit ?? "unknown commit"),
            );
        if (row.approvalId)
          lines.push(
            "Allow " + row.operation + ": --approve " + row.approvalId,
          );
      }
    if (!lines.length) lines.push("No assignments selected.");
    if (
      recordList(output.results).some(
        (r) =>
          r.reason === "upgrade-failed" || r.reason === "upgrade-unverified",
      )
    )
      lines.push(
        "An existing copy may have changed. Check observed commits and preview again before retrying missing assignments.",
      );
    if (output.kind === "catalog-import-report")
      return lines.map(terminalText).join("\n") + "\n";
    const disclosed = new Set<string>();
    for (const a of recordList(output.actions))
      for (const grant of a.approvals as string[]) {
        if (disclosed.has(grant)) continue;
        disclosed.add(grant);
        if (grant.startsWith("activate-")) {
          const [, , market, name] = JSON.parse(
            String(recordList(a.assignments)[0]!.itemId),
          ) as string[];
          lines.push(
            "Allow activation of " +
              name +
              "@" +
              market +
              " after dependency checks: --approve " +
              grant,
          );
        }
        if (grant.startsWith("lookup-")) {
          const [kind, repository, directory, name] = JSON.parse(
            String(recordList(a.assignments)[0]!.itemId),
          ) as string[];
          lines.push(
            "Allow GitHub revision lookup for " +
              name +
              " from " +
              repository +
              (directory && kind === "skill" ? "/" + directory : "") +
              ": --approve " +
              grant,
          );
        }
        if (grant.startsWith("package-trust:"))
          lines.push(
            "Allow temporary npm download and cache: --trust-package " +
              grant.slice("package-trust:".length),
          );
      }
    if (recordList(output.actions).some((a) => a.network))
      lines.push("Installation would require network access and approval.");
    if (
      Array.isArray(output.current) &&
      output.current.length &&
      !output.revisions
    )
      lines.push(
        "Use --resolve with lookup approvals to review version changes.",
      );
    lines.push("Preview only. Nothing changed.");
    return lines.map(terminalText).join("\n") + "\n";
  }
  if (
    output.kind === "catalog-export-plan" ||
    output.kind === "catalog-export-report"
  ) {
    const lines = recordList(output.results).map((row) =>
      [row.status, row.itemId, row.scope, row.target, row.reason]
        .filter(Boolean)
        .map(String)
        .join(" "),
    );
    if (output.blocked) lines.push("Blocked: " + String(output.blocked));
    else if (output.kind === "catalog-export-plan") {
      lines.push("Review the export. Use --yes to save.");
      for (const approval of (recordList(output.actions)[0]
        ?.approvals as string[]) ?? [])
        if (approval !== "confirmation")
          lines.push("Replace existing file only with --approve " + approval);
    }
    return lines.map(terminalText).join("\n") + "\n";
  }
  if (isInventory(output)) {
    const details = output.plugins.flatMap((plugin) =>
      plugin.antigravity
        ? [
            terminalText(
              `Antigravity ${plugin.pluginId} · ${plugin.antigravity.scope.kind} · ${plugin.version ?? "unknown version"} · ${plugin.antigravity.source ?? "unknown source"} · ${plugin.availability.status} · ${plugin.antigravity.root} · plugin:${plugin.id}`,
            ) + "\n",
          ]
        : [],
    );
    return `Found ${output.installations.length} Installation(s), ${output.logicalSkills.length} Logical Skill(s), ${output.plugins.length} Plugin(s), and ${output.otherFindings.length} other finding(s).\n${details.join("")}`;
  }
  if (output.kind === "error")
    return `${String(output.code)}: ${String(output.message)}\n`;
  if (output.kind === "trust-required") {
    const requirements = recordList(output.requirements);
    return `Local adapter trust is required:\n${requirements
      .map(
        (requirement) =>
          `- ${String(requirement.adapterId)}:${String(requirement.contentHash)}`,
      )
      .join(
        "\n",
      )}\nReview the adapter, then re-run with --trust-adapter <id>:<sha256>.\n`;
  }
  if (output.kind === "removal-plan") return humanRemovalPlan(output.plan);
  if (output.kind === "availability-plan")
    return humanAvailabilityPlan(output.plan);
  if (output.kind === "add-agent-report" && isRecord(output.report))
    return `${String(output.report.status)}: ${String(output.report.message)}\n`;
  if (
    output.kind === "add-agent-plan" ||
    (output.kind === "confirmation-required" &&
      output.operation === "add-agent")
  ) {
    const plan = output.plan;
    if (!isRecord(plan) || !isRecord(plan.scope)) return "";
    return [
      `Add agent ${String(plan.agent)} to ${String(plan.skill)} (${String(plan.scope.workspacePath ?? plan.scope.kind)})`,
      `Source: ${String(plan.source)}`,
      `Destination: ${String(plan.destination ?? "unavailable")}`,
      `Agents at this destination: ${Array.isArray(plan.agents) ? plan.agents.map(String).join(", ") : ""}`,
      ...(Array.isArray(plan.directories)
        ? plan.directories.map((path) => `Create directory: ${String(path)}`)
        : []),
      `Action: ${String(plan.action)}`,
      ...(plan.reason ? [String(plan.reason)] : []),
      ...(output.kind === "confirmation-required"
        ? ["Re-run with --yes to create the link."]
        : []),
      "",
    ].join("\n");
  }
  if (output.kind === "update-plan") return humanUpdatePlan(output.plan);
  if (output.kind === "confirmation-required")
    return `${humanPlan(output.plan)}Confirmation required for ${String(output.operation)}. ${output.operation === "remove" || output.operation === "update" ? "Supply every approval flag shown above before executing." : "Re-run with --yes after reviewing this plan."}\n`;
  if (output.kind === "execution-report" && isRecord(output.report)) {
    const report = output.report;
    const fallbackCount = Array.isArray(report.fallbackPlans)
      ? report.fallbackPlans.length
      : 0;
    const skipped = Array.isArray(report.actionResults)
      ? report.actionResults.filter(
          (result) => isRecord(result) && result.status === "skipped",
        )
      : [];
    return `Removal ${String(report.status)}.${fallbackCount > 0 ? ` ${fallbackCount} separately confirmed brute-force fallback plan(s) are available.` : ""}${skipped.length > 0 ? " Review the dry-run plan and supply its missing approval flags before retrying." : ""}\n`;
  }
  if (output.kind === "availability-report" && isRecord(output.report)) {
    const entryIds = Array.isArray(output.disabledEntryIds)
      ? output.disabledEntryIds.map(String)
      : [];
    return `Availability ${String(output.operation)} ${String(output.report.status)}.${entryIds.length > 0 ? ` Enable later with ${entryIds.map((id) => `disabled-entry:${id}`).join(", ")}.` : ""}\n`;
  }
  if (output.kind === "update-report" && isRecord(output.report))
    return humanUpdateReport(output.report);
  if (output.kind === "quarantine-plan") return humanQuarantinePlan(output);
  if (output.kind === "restore-result" && isRecord(output.result))
    return output.result.status === "blocked"
      ? `Restore blocked: ${String(output.result.reason)} at ${String(output.result.path)}.\n`
      : `Restored quarantine entry ${String(output.result.entryId)} to ${String(output.result.destination)}.\n`;
  if (output.kind === "purge-result" && isRecord(output.result)) {
    const entries = Array.isArray(output.result.entries)
      ? output.result.entries
      : [];
    const blocked = entries.filter(
      (entry) => isRecord(entry) && entry.status === "blocked",
    );
    const purged = entries.filter(
      (entry) => isRecord(entry) && entry.status === "purged",
    );
    const unchanged = entries.length - purged.length - blocked.length;
    return `Purged ${purged.length} quarantine entry(s)${unchanged > 0 ? `; ${unchanged} already absent` : ""}${blocked.length > 0 ? `; ${blocked.length} blocked by integrity checks` : ""}.\n`;
  }
  return `${stringifyModel(output)}\n`;
}

function humanPlan(plan: unknown): string {
  if (!isRecord(plan)) return "";
  if (plan.kind === "quarantine-plan") return humanQuarantinePlan(plan);
  if (
    isRecord(plan.intent) &&
    (plan.intent.operation === "disable" || plan.intent.operation === "enable")
  )
    return humanAvailabilityPlan(plan);
  if (isRecord(plan.intent) && isRecord(plan.intent.target))
    return humanUpdatePlan(plan);
  return humanRemovalPlan(plan);
}

function humanUpdatePlan(plan: unknown): string {
  if (!isRecord(plan)) return "Update Plan unavailable.\n";
  const target =
    isRecord(plan.intent) && isRecord(plan.intent.target)
      ? describeTarget(plan.intent.target)
      : "unknown target";
  const actions = recordList(plan.actions);
  const blocks = recordList(plan.blocks);
  const warnings = recordList(plan.warnings);
  const checks = recordList(plan.verificationChecks);
  const review = checks.some((check) => check.pluginMember)
    ? reviewedCommands(parseUpdatePlan(plan))
    : null;
  const lines = [
    `Update Plan: ${target}; ${actions.length} Owner action(s), ${blocks.length} block(s), ${warnings.length} warning(s).`,
  ];
  for (const action of actions) {
    const operation = isRecord(action.operation) ? action.operation : {};
    lines.push(`Action ${String(action.id)}:`);
    const copies = review?.commands.get(String(action.id))?.copies ?? [];
    for (const check of copies) {
      const member = check.pluginMember;
      const reviewed = member.operation;
      lines.push(
        `- Plugin: ${check.pluginId} · ${member.agents.join(", ")} · ${describeScope(check.scope, member.ownerScope)}`,
        `  Owner: ${describeOwner(check.owner)}`,
        terminalText(`  Source: ${describeSource(reviewed.source)}`),
        ...reviewedEvidence(
          "  Current local evidence:",
          check.currentRevision,
          describeRevision,
        ),
        ...reviewedEvidence(
          "  Verification after execution:",
          reviewed.verifications,
          describeVerification,
        ),
      );
    }
    if (!copies.length)
      lines.push(`- Owner: ${describeOwner(operation.owner)}`);
    lines.push(
      `- Authority: Adapter ${String(operation.adapterId)}, operation ${String(operation.operationId)}, external selector ${String(operation.externalId)}`,
      `- Owner invocation: ${describeInvocation(operation.invocation)}`,
      `- Source policy: ${describeSource(operation.source)}; ref ${operation.ref === null ? "not pinned" : String(operation.ref)}; ${describeScope(operation.scope)}`,
    );
    if (isRecord(operation.antigravity)) {
      const checkout = operation.antigravity.checkout;
      if (isRecord(checkout))
        lines.push(
          terminalText(
            `- Verified Antigravity clone: ${String(checkout.origin)} · ${String(checkout.branch)} · ${String(checkout.head)}. Replacement requires this commit in the published branch history.`,
          ),
        );
      const acquisition = operation.antigravity.acquisition;
      if (isRecord(acquisition) && Array.isArray(acquisition.arguments))
        lines.push(
          terminalText(
            `- Acquire: ${String(acquisition.executable)} ${acquisition.arguments.join(" ")}`,
          ),
        );
      lines.push(
        "- Stage the selected source and run the Owner command in a private home first. Compare the refreshed Plugin with that result.",
      );
      if (isRecord(operation.localChanges))
        lines.push("- Local changes: " + String(operation.localChanges.kind));
    }
    if (!copies.length)
      lines.push(
        ...reviewedEvidence(
          "- Current local evidence:",
          operation.currentRevision,
          describeRevision,
        ),
      );
    const effects = recordList(operation.effects);
    lines.push("- Affected boundary:");
    lines.push(
      ...(effects.length === 0
        ? ["  - none declared"]
        : effects.map(
            (effect) =>
              `  - ${String(effect.kind)} ${String(effect.path)} (${effect.exists === true ? "present" : "absent"}; ${describeProtection(effect.protection)})`,
          )),
    );
    const network = isRecord(operation.network) ? operation.network : {};
    lines.push(
      network.kind === "required"
        ? `- Network: required; ${String(network.reason)}`
        : "- Network: not required by the reviewed operation",
    );
    const packageDownload = isRecord(operation.packageDownload)
      ? operation.packageDownload
      : {};
    lines.push(
      packageDownload.kind === "possible"
        ? `- Ephemeral package: ${String(packageDownload.packageName)}@${String(packageDownload.packageVersion)} may download or use a cache`
        : "- Ephemeral package: none",
    );
    lines.push(`- Adapter trust: ${describeTrust(operation.trust)}`);
    if (!copies.length)
      lines.push(
        ...reviewedEvidence(
          "- Verification after execution:",
          operation.verifications,
          describeVerification,
        ),
      );
  }
  if (blocks.length > 0) {
    lines.push("Absolute blocks:");
    lines.push(...blocks.map((block) => `- ${describeBlock(block)}`));
  }
  if (warnings.length > 0) {
    lines.push("Warnings:");
    lines.push(
      ...warnings.map((warning) => `- ${describeUpdateWarning(warning)}`),
    );
  }
  lines.push(
    `Verification Plan: ${checks.length} Inventory check(s) must preserve identity, source policy, boundary, and availability.`,
  );
  lines.push(
    "Automatic rollback: unavailable. A failed Update stops for review.",
  );
  const guidance = approvalGuidance(plan).trimEnd();
  if (guidance.length > 0) lines.push(guidance);
  return `${lines.join("\n")}\n`;
}

function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}
function reviewedEvidence(
  heading: string,
  values: unknown,
  describe: (value: Record<string, unknown>) => string,
): string[] {
  const records = recordList(values);
  return [
    heading,
    ...(records.length
      ? records.map((record) => `    - ${describe(record)}`)
      : ["    - none declared"]),
  ];
}

function humanUpdateReport(report: Record<string, unknown>): string {
  const targets = recordList(report.targetResults);
  const checks = recordList(report.verificationResults);
  const lines = [`Update ${String(report.status)}.`];
  for (const target of targets) {
    lines.push(
      `Target ${describeTarget(target.target)}: ${String(target.status)}${typeof target.reason === "string" ? `; ${target.reason}` : ""}.`,
    );
  }
  for (const copy of recordList(report.pluginResults))
    lines.push(
      `${String(copy.pluginId)} · ${Array.isArray(copy.agents) ? copy.agents.join(", ") : ""} · ${describeScope(copy.scope, copy.ownerScope)}: ${String(copy.status)}${copy.reason ? " — " + String(copy.reason) : ""}`,
    );
  const successfulTarget = targets.every(
    (target) => target.status === "updated" || target.status === "unchanged",
  );
  const { updated, unchanged } = updateCounts(checks);
  if (
    targets.length === 1 &&
    successfulTarget &&
    checks.length > 1 &&
    updated + unchanged === checks.length
  )
    lines.push(`${String(updated)} updated, ${String(unchanged)} unchanged.`);
  const passed = checks.filter((check) => check.status === "passed").length;
  lines.push(`Verification: ${passed}/${checks.length} check(s) passed.`);
  if (targets.some((target) => target.status === "unchanged"))
    lines.push(
      "The Owner completed, but the observable local revision evidence did not change.",
    );
  if (report.rescanError !== null && isRecord(report.rescanError))
    lines.push(
      `Final Inventory failed: ${String(report.rescanError.message)}.`,
    );
  return `${lines.join("\n")}\n`;
}

function describeInvocation(value: unknown): string {
  if (!isRecord(value)) return "unresolved";
  const workingDirectory = isRecord(value.workingDirectory)
    ? value.workingDirectory.kind === "exact"
      ? ` from ${String(value.workingDirectory.path)}`
      : " from an isolated temporary directory"
    : "";
  if (value.kind === "direct" && isRecord(value.command))
    return `${String(value.command.executable)} ${Array.isArray(value.command.arguments) ? value.command.arguments.map(String).join(" ") : ""}${workingDirectory}`;
  if (value.kind === "ephemeral-package" && isRecord(value.packageExecution))
    return `${String(value.packageExecution.runner)} ${String(value.packageExecution.packageName)}@${String(value.packageExecution.packageVersion)} ${Array.isArray(value.packageArguments) ? value.packageArguments.map(String).join(" ") : ""}${workingDirectory}`;
  return "unresolved";
}

function describeScope(value: unknown, ownerScope?: unknown): string {
  if (!isRecord(value)) return "Scope unresolved";
  if (value.kind === "workspace")
    return `${typeof ownerScope === "string" ? ownerScope : "workspace"} Scope ${String(value.workspacePath)}`;
  if (value.kind === "agent") return `agent Scope ${String(value.agentId)}`;
  return `${String(ownerScope ?? value.kind)} Scope`;
}

function describeProtection(value: unknown): string {
  if (!isRecord(value)) return "protection unresolved";
  const git = isRecord(value.git) ? String(value.git.kind) : "unresolved Git";
  const system = isRecord(value.system)
    ? String(value.system.kind)
    : "unresolved System";
  const filesystem = isRecord(value.filesystem)
    ? String(value.filesystem.kind)
    : "unresolved filesystem";
  return `Git ${git}, System ${system}, filesystem ${filesystem}`;
}

function describeTrust(value: unknown): string {
  if (!isRecord(value)) return "unresolved";
  return value.kind === "trusted"
    ? "trusted"
    : `blocked for ${String(value.adapterId)}:${String(value.contentHash)}`;
}

function describeVerification(value: Record<string, unknown>): string {
  if (value.kind === "command-succeeds" && isRecord(value.command))
    return `approved command ${String(value.command.executable)} ${Array.isArray(value.command.arguments) ? value.command.arguments.map(String).join(" ") : ""}`;
  const detail =
    typeof value.path === "string"
      ? value.path
      : typeof value.externalId === "string"
        ? value.externalId
        : "reviewed locator";
  return `${String(value.kind)} ${detail}`;
}

function describeUpdateWarning(value: Record<string, unknown>): string {
  if (value.kind === "package-download")
    return `ephemeral package ${String(value.packageName)}@${String(value.packageVersion)} may download or use a cache`;
  if (typeof value.reason === "string")
    return `${String(value.kind)}: ${value.reason}`;
  return String(value.kind);
}

function planSummary(plan: Record<string, unknown>, label: string) {
  const targets = Array.isArray(plan.targets) ? plan.targets.length : 0;
  const actions = Array.isArray(plan.actions) ? plan.actions.length : 0;
  const blocks = recordList(plan.blocks);
  const blockSummary =
    blocks.length === 0
      ? ""
      : `${blocks.map((block) => `- ${describeBlock(block)}`).join("\n")}\nResolve the blocks or use --force only where the plan marks a block overridable.\n`;

  return {
    summary: `${label} plan: ${targets} target(s), ${actions} action(s), ${blocks.length} block(s).\n`,
    blockSummary,
  };
}
function humanAvailabilityPlan(plan: unknown): string {
  if (!isRecord(plan)) return "Availability plan unavailable.\n";
  const operation = isRecord(plan.intent)
    ? String(plan.intent.operation)
    : "change";
  const { summary, blockSummary } = planSummary(
    plan,
    "Availability " + operation,
  );
  const details = recordList(plan.verificationChecks).flatMap((check) => {
    const bundle = check.bundle;
    if (!isRecord(bundle) || !Array.isArray(bundle.resources)) return [];
    return [
      terminalText(
        `Antigravity ${String(bundle.name)} · ${String(bundle.scope)} · ${String(bundle.root)} · plugin:${String(check.pluginBoundaryId)}`,
      ) +
        "\n" +
        terminalText(bundle.resources.join(", ")) +
        "\n",
    ];
  });
  return `${summary}${details.join("")}${blockSummary}${approvalGuidance(plan)}`;
}

function humanRemovalPlan(plan: unknown): string {
  if (!isRecord(plan)) return "Removal plan unavailable.\n";
  const { summary, blockSummary } = planSummary(plan, "Removal");
  const details = recordList(plan.warnings).flatMap((warning) => {
    if (
      warning.kind !== "plugin-impact" ||
      !Array.isArray(warning.affectedResources) ||
      !isRecord(warning.antigravity) ||
      !isRecord(warning.antigravity.scope) ||
      !isRecord(warning.target)
    )
      return [];
    return [
      terminalText(
        `Antigravity ${String(warning.pluginId)} · ${String(warning.antigravity.scope.kind)} · ${String(warning.antigravity.root)} · ${describeTarget(warning.target)}`,
      ) +
        "\n" +
        terminalText(warning.affectedResources.join(", ")) +
        "\n",
    ];
  });
  for (const action of recordList(plan.actions)) {
    if (isRecord(action.codexClone) && Array.isArray(action.effects))
      details.push(
        terminalText(
          describeInvocation(action.invocation) +
            ". Network required to verify published Git data at " +
            String(action.codexClone.origin) +
            ". Codex removes the cache and edits configuration at " +
            action.effects
              .filter(isRecord)
              .map((e) => String(e.path))
              .join(", "),
        ) + "\n",
      );
  }
  return `${summary}${details.join("")}${blockSummary}${approvalGuidance(plan)}`;
}

function approvalGuidance(plan: Record<string, unknown>): string {
  const actions = recordList(plan.actions);
  const approvals = actions.flatMap((action) => recordList(action.approvals));
  const guidance: string[] = [];
  if (
    approvals.some((approval) => approval.kind === "brute-force-confirmation")
  )
    guidance.push(
      "Separate fallback approval: re-run with --brute-force --yes.",
    );
  else if (approvals.some((approval) => approval.kind === "confirmation"))
    guidance.push("Approval: re-run with --yes.");
  for (const approval of approvals.filter(
    (candidate) => candidate.kind === "package-trust",
  )) {
    guidance.push(
      `Package trust: --trust-package ${String(approval.runner)}:${String(approval.packageName)}@${String(approval.packageVersion)}:${String(approval.adapterHash)}`,
    );
  }
  return guidance.length === 0 ? "" : `${[...new Set(guidance)].join("\n")}\n`;
}

function humanQuarantinePlan(plan: Record<string, unknown>): string {
  const missing = Array.isArray(plan.missingEntryIds)
    ? plan.missingEntryIds.map(String)
    : [];
  if (missing.length > 0)
    return `${String(plan.command)} blocked; quarantine entries were not found: ${missing.join(", ")}.\n`;
  const preview = isRecord(plan.preview) ? plan.preview : null;
  if (preview === null) return `${String(plan.command)} preview unavailable.\n`;
  if ("status" in preview)
    return preview.status === "blocked"
      ? `Restore blocked: ${String(preview.reason)} at ${String(preview.path)}.\n`
      : `Restore would place ${String(preview.entryId)} at ${String(preview.destination)}.\n`;
  const entries = Array.isArray(preview.entries) ? preview.entries : [];
  const blocked = entries.filter(
    (entry) => isRecord(entry) && entry.status === "blocked",
  );
  return `Purge plan: ${entries.length} quarantine entry(s), ${blocked.length} block(s).\n`;
}

function describeBlock(block: Record<string, unknown>): string {
  const location = typeof block.path === "string" ? ` at ${block.path}` : "";
  const reason = typeof block.reason === "string" ? `: ${block.reason}` : "";
  const subject =
    typeof block.pluginId === "string" ? ` ${block.pluginId}` : "";
  const override =
    block.overridable === true
      ? " (overridable with --force)"
      : " (not overridable)";
  return `${String(block.kind)}${subject}${location}${reason}${override}`;
}

function isInventory(
  value: Record<string, unknown>,
): value is Inventory & Record<string, unknown> {
  return (
    value.schemaVersion === 1 &&
    typeof value.id === "string" &&
    typeof value.scannedAt === "string" &&
    Array.isArray(value.installations) &&
    Array.isArray(value.otherFindings) &&
    Array.isArray(value.logicalSkills) &&
    Array.isArray(value.plugins)
  );
}

if (isMainModule(import.meta.url, process.argv[1])) void main();

function isMainModule(
  moduleUrl: string,
  entryPath: string | undefined,
): boolean {
  if (entryPath === undefined) return false;
  try {
    return realpathSync(entryPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
