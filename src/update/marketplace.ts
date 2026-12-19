import {
  ANTIGRAVITY_EXECUTABLE,
  ANTIGRAVITY_PLUGIN_ADAPTER_ID,
  CODEX_EXECUTABLE,
  CODEX_PLUGIN_ADAPTER_ID,
} from "../adapter/built-ins.js";
import { stringifyModel } from "../model/json.js";
import type {
  GitProtection,
  Installation,
  Inventory,
  ManagedUpdateEvidence,
  ManagedUpdateEffect,
  PluginBoundary,
} from "../model/types.js";
import type {
  UpdateTarget,
  UpdatePlan,
  UpdateAction,
  UpdateBlock,
  UpdateWarning,
  UpdateVerificationCheck,
} from "./types.js";

/** Copies share a row only when both the marketplace and its manifest entry match. */
export function sameMarketplacePlugin(
  anchor: PluginBoundary,
  plugin: PluginBoundary,
): boolean {
  return (
    anchor.id === plugin.id ||
    (anchor.marketplace?.pluginKey != null &&
      plugin.marketplace?.id === anchor.marketplace.id &&
      plugin.marketplace.pluginKey === anchor.marketplace.pluginKey)
  );
}

export function installedCopyIds(
  inventory: Inventory,
  anchor: PluginBoundary,
): string[] {
  return inventory.plugins
    .filter((plugin) => sameMarketplacePlugin(anchor, plugin))
    .map((plugin) => plugin.id)
    .sort();
}

/** A named Codex upgrade can refresh copies beyond the explicit selection. */
export interface MarketplaceSelection {
  readonly selected: readonly PluginBoundary[];
  readonly additional: readonly PluginBoundary[];
  readonly affected: readonly PluginBoundary[];
}

export function marketplaceSelection(
  inventory: Inventory,
  target: UpdateTarget,
): MarketplaceSelection | null {
  if (
    target.kind !== "plugin" &&
    target.kind !== "marketplace" &&
    target.kind !== "marketplace-plugin"
  )
    return null;
  const anchor =
    target.kind === "marketplace"
      ? undefined
      : inventory.plugins.find(
          (plugin) => plugin.id === target.pluginBoundaryId,
        );
  const selected = inventory.plugins.filter((plugin) => {
    if (target.kind === "marketplace")
      return plugin.marketplace?.id === target.marketplaceId;
    return (
      anchor !== undefined &&
      (target.kind === "marketplace-plugin"
        ? sameMarketplacePlugin(anchor, plugin)
        : anchor.id === plugin.id)
    );
  });
  const names = new Set(
    selected
      .filter(
        (plugin) =>
          plugin.adapterId === CODEX_PLUGIN_ADAPTER_ID &&
          plugin.marketplace &&
          !plugin.codexLocalMarketplace,
      )
      .map((plugin) => plugin.marketplace!.name),
  );
  if (target.kind === "plugin" && !names.size && !anchor?.codexLocalMarketplace)
    return null;
  const selectedIds = new Set(selected.map((plugin) => plugin.id));
  const additional = inventory.plugins.filter(
    (plugin) =>
      !selectedIds.has(plugin.id) &&
      plugin.adapterId === CODEX_PLUGIN_ADAPTER_ID &&
      plugin.marketplace &&
      names.has(plugin.marketplace.name),
  );
  const affected = [...selected, ...additional].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  return { selected, additional, affected };
}

export function isMarketplaceUpgrade(
  operation: ManagedUpdateEvidence,
): boolean {
  return (
    operation.adapterId === CODEX_PLUGIN_ADAPTER_ID &&
    operation.operationId === "upgrade-marketplace"
  );
}

// Drive letters and separator spellings are interchangeable on Windows, even
// when individual directories on that volume have case-sensitive names.
function checkoutPathKey(path: string): string {
  return process.platform === "win32"
    ? path
        .replaceAll("\\", "/")
        .replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
    : path;
}

/** Only the reviewed native upgrade may change a repository rooted at its exact checkout. */
export function approvedCheckout(
  operation: ManagedUpdateEvidence,
  git: GitProtection,
): boolean {
  const invocation = operation.invocation;
  const direct = operation.codexClone;
  if (direct) {
    const id = operation.externalId;
    return (
      operation.adapterId === CODEX_PLUGIN_ADAPTER_ID &&
      operation.operationId === "refresh-plugin" &&
      operation.owner.kind === "plugin" &&
      operation.owner.pluginId === id &&
      operation.scope.kind === "user" &&
      operation.network.kind === "required" &&
      operation.source.url === direct.origin &&
      operation.ref === "main" &&
      invocation.kind === "direct" &&
      invocation.workingDirectory.kind === "isolated-temporary" &&
      invocation.command.executable === CODEX_EXECUTABLE &&
      JSON.stringify(invocation.command.arguments) ===
        JSON.stringify(["plugin", "add", id, "--json"]) &&
      git.kind === "protected" &&
      checkoutPathKey(git.worktreeRoot) === checkoutPathKey(direct.path) &&
      operation.effects.some(
        (e) =>
          e.kind === "codex-marketplace-checkout" &&
          e.path === direct.path &&
          e.protection.git.kind === "protected" &&
          e.protection.git.worktreeRoot === git.worktreeRoot,
      )
    );
  }
  const checkout = operation.antigravity?.checkout;
  if (checkout) {
    const name = operation.externalId;
    return (
      operation.adapterId === ANTIGRAVITY_PLUGIN_ADAPTER_ID &&
      operation.operationId === "refresh-install" &&
      operation.scope.kind === "user" &&
      operation.owner.kind === "plugin" &&
      operation.owner.pluginId === name &&
      operation.antigravity?.method === "install" &&
      operation.antigravity.subdirectory === null &&
      operation.source.url === checkout.origin &&
      operation.antigravity.acquisition?.executable === "git" &&
      JSON.stringify(operation.antigravity.acquisition.arguments) ===
        JSON.stringify([
          "clone",
          "--single-branch",
          "--no-tags",
          "--no-recurse-submodules",
          "--",
          checkout.origin,
          "./input/" + name,
        ]) &&
      operation.network.kind === "required" &&
      operation.effects.filter((effect) => effect.kind !== "configuration-path")
        .length === 1 &&
      invocation.kind === "direct" &&
      invocation.workingDirectory.kind === "isolated-temporary" &&
      invocation.command.executable === ANTIGRAVITY_EXECUTABLE &&
      JSON.stringify(invocation.command.arguments) ===
        JSON.stringify(["plugin", "install", "./input/" + name]) &&
      git.kind === "protected" &&
      operation.effects.some(
        (effect) =>
          effect.kind === "antigravity-plugin-checkout" &&
          effect.exists &&
          checkoutPathKey(effect.path).endsWith(
            "/.gemini/config/plugins/" + name,
          ) &&
          checkoutPathKey(effect.path) === checkoutPathKey(git.worktreeRoot) &&
          effect.protection.git.kind === "protected" &&
          checkoutPathKey(effect.protection.git.worktreeRoot) ===
            checkoutPathKey(effect.path),
      )
    );
  }

  return (
    invocation.kind === "direct" &&
    invocation.workingDirectory.kind === "isolated-temporary" &&
    invocation.command.executable === CODEX_EXECUTABLE &&
    JSON.stringify(invocation.command.arguments) ===
      JSON.stringify([
        "plugin",
        "marketplace",
        "upgrade",
        operation.externalId,
        "--json",
      ]) &&
    git.kind === "protected" &&
    isMarketplaceUpgrade(operation) &&
    operation.effects.some(
      (effect) =>
        effect.kind === "codex-marketplace-checkout" &&
        checkoutPathKey(effect.path) === checkoutPathKey(git.worktreeRoot) &&
        effect.protection.git.kind === "protected" &&
        checkoutPathKey(effect.protection.git.worktreeRoot) ===
          checkoutPathKey(effect.path),
    )
  );
}

export function effectGitBlock(
  operation: ManagedUpdateEvidence,
  effect: ManagedUpdateEffect,
  git: GitProtection,
): string | null {
  if (effect.kind === "antigravity-plugin-checkout")
    return operation.antigravity?.checkout &&
      git.kind === "protected" &&
      checkoutPathKey(git.worktreeRoot) === checkoutPathKey(effect.path) &&
      approvedCheckout(operation, git)
      ? null
      : "The reviewed Antigravity clone no longer matches the approved Plugin Update";
  if (effect.kind === "codex-marketplace-checkout")
    return git.kind === "protected" &&
      checkoutPathKey(git.worktreeRoot) === checkoutPathKey(effect.path) &&
      approvedCheckout(operation, git)
      ? null
      : "the reviewed Codex checkout no longer matches the native marketplace operation";
  return git.kind === "protected"
    ? "declared Update effect is Git-protected"
    : null;
}

/** Each installed copy gets an independent review. Only the native Codex
 * marketplace command can span multiple reviewed Plugin boundaries. */
export function groupMarketplaceUpdates(
  inventory: Inventory,
  selectionTarget: UpdateTarget,
  members: readonly PluginBoundary[],
  review: (
    target: Extract<UpdateTarget, { kind: "plugin" }>,
    siblings: readonly PluginBoundary[],
  ) => UpdatePlan,
) {
  const blocks: UpdateBlock[] = [];
  const warnings: UpdateWarning[] = [];
  const checks: UpdateVerificationCheck[] = [];
  const operations = new Map<string, UpdateAction>();
  for (const plugin of members) {
    const target = { kind: "plugin" as const, pluginBoundaryId: plugin.id };
    if (
      selectionTarget.kind !== "plugin" &&
      plugin.marketplace?.antigravityIssue
    )
      blocks.push({
        kind: "ambiguous-owner",
        target,
        installationId: null,
        path: null,
        overridable: false,
        reason: plugin.marketplace.antigravityIssue,
      });
    const siblings =
      plugin.update.kind === "managed" &&
      isMarketplaceUpgrade(plugin.update.operation) &&
      plugin.marketplace
        ? members.filter(
            (member) =>
              member.adapterId === plugin.adapterId &&
              member.marketplace?.name === plugin.marketplace?.name,
          )
        : [];
    if (
      siblings.some(
        (member) => member.marketplace?.id !== plugin.marketplace?.id,
      )
    ) {
      blocks.push({
        kind: "ambiguous-owner",
        target,
        installationId: null,
        path: null,
        overridable: false,
        reason: `The Codex marketplace name for ${plugin.pluginId} identifies multiple sources`,
      });
      continue;
    }
    const plan = review(target, siblings);
    const member = plugin.marketplace;
    for (const block of plan.blocks)
      blocks.push({
        ...block,
        reason: `${plugin.pluginId} (${plugin.exposedTo.join(", ")}): ${block.reason}`,
      });
    if (!member && !plan.blocks.length)
      blocks.push({
        kind: "unresolved-update",
        target,
        installationId: null,
        path: null,
        overridable: false,
        reason: `Marketplace source evidence is missing for ${plugin.pluginId}`,
      });
    if (!member || plan.blocks.length) continue;
    const action = plan.actions[0]!;
    const operation = action.operation;
    const key = isMarketplaceUpgrade(operation)
      ? `codex-marketplace:${member.name}`
      : action.id;
    const prior = operations.get(key);
    if (
      prior &&
      (stringifyModel(prior.operation.invocation, 0) !==
        stringifyModel(operation.invocation, 0) ||
        stringifyModel(prior.operation.source, 0) !==
          stringifyModel(operation.source, 0) ||
        prior.operation.ref !== operation.ref ||
        stringifyModel(prior.operation.scope, 0) !==
          stringifyModel(operation.scope, 0))
    ) {
      blocks.push({
        kind: "incomplete-authority",
        target,
        installationId: null,
        path: null,
        overridable: false,
        reason: `The installed Plugins disagree on the source, ref, scope, or command for ${member.name}`,
      });
      continue;
    }
    const actionId = prior?.id ?? action.id;
    operations.set(
      key,
      prior
        ? {
            ...prior,
            affectedInstallationIds: [
              ...prior.affectedInstallationIds,
              ...action.affectedInstallationIds,
            ],
            selectedInstallations: [
              ...prior.selectedInstallations,
              ...action.selectedInstallations,
            ],
            operation: {
              ...prior.operation,
              effects: uniqueEffects([
                ...prior.operation.effects,
                ...operation.effects,
              ]),
            },
          }
        : { ...action, target: selectionTarget },
    );
    checks.push({
      ...plan.verificationChecks[0]!,
      target: selectionTarget,
      actionId,
      pluginMember: {
        agents: plugin.exposedTo,
        ...(member.ownerScope ? { ownerScope: member.ownerScope } : {}),
        installedCopyIds: installedCopyIds(inventory, plugin),
        marketplaceId: member.id,
        pluginKey: member.pluginKey,
        selectedPlugin: action.selectedPlugin!,
        operation,
      },
    });
    for (const warning of plan.warnings)
      warnings.push("actionId" in warning ? { ...warning, actionId } : warning);
  }
  return { actions: [...operations.values()], blocks, warnings, checks };
}

function uniqueEffects(effects: readonly ManagedUpdateEffect[]) {
  return [
    ...new Map(effects.map((effect) => [stringifyModel(effect, 0), effect])),
  ]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, effect]) => effect);
}

type ReviewedCopy = UpdateVerificationCheck & {
  readonly pluginMember: NonNullable<UpdateVerificationCheck["pluginMember"]>;
};
interface ReviewedCommand {
  readonly action: UpdateAction;
  readonly checks: UpdateVerificationCheck[];
  readonly copies: ReviewedCopy[];
  readonly pluginIds: string[];
}

/** Keep the original verification order while indexing the copies that each command owns. */
export function reviewedCommands(plan: UpdatePlan) {
  const commands = new Map<string, ReviewedCommand>();
  for (const action of plan.actions)
    commands.set(action.id, { action, checks: [], copies: [], pluginIds: [] });
  const copies: ReviewedCopy[] = [];
  for (const check of plan.verificationChecks) {
    const command = commands.get(check.actionId)!;
    command.checks.push(check);
    if (check.pluginBoundaryId !== null)
      command.pluginIds.push(check.pluginBoundaryId);
    if (check.pluginMember) {
      const copy = { ...check, pluginMember: check.pluginMember };
      copies.push(copy);
      command.copies.push(copy);
    }
  }
  return { commands, copies };
}

/** The merged command covers all effects, but a check must compare its own Owner and revision. */
export function actionForCheck(
  command: ReviewedCommand,
  check: UpdateVerificationCheck,
): UpdateAction {
  const member = check.pluginMember;
  return member
    ? {
        ...command.action,
        operation: member.operation,
        selectedPlugin: member.selectedPlugin,
        availabilityExpectation: check.availabilityExpectation,
      }
    : command.action;
}

export function pluginResourceKeys(
  plugin: PluginBoundary,
  installations: readonly Installation[],
): readonly string[] {
  return [
    ...plugin.resources.map((resource) => `${resource.kind}:${resource.id}`),
    ...installations.flatMap((installation) =>
      installation.identity.strongEvidence.flatMap((evidence) =>
        evidence.kind === "plugin" &&
        evidence.pluginId === (plugin.antigravity ? plugin.id : plugin.pluginId)
          ? [`skill:${evidence.skillId}`]
          : [],
      ),
    ),
  ]
    .filter((value, index, values) => values.indexOf(value) === index)
    .sort();
}
