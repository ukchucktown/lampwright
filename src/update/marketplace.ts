import {
  ANTIGRAVITY_EXECUTABLE,
  ANTIGRAVITY_PLUGIN_ADAPTER_ID,
  CODEX_EXECUTABLE,
  CODEX_PLUGIN_ADAPTER_ID,
} from "../adapter/built-ins.js";
import type {
  GitProtection,
  Inventory,
  ManagedUpdateEvidence,
  ManagedUpdateEffect,
  PluginBoundary,
} from "../model/types.js";
import type { UpdateTarget } from "./types.js";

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

/** Returns the affected installed copies, including siblings of a native Codex upgrade. */
export function marketplaceMembers(
  inventory: Inventory,
  target: UpdateTarget,
): readonly PluginBoundary[] {
  if (
    target.kind !== "plugin" &&
    target.kind !== "marketplace" &&
    target.kind !== "marketplace-plugin"
  )
    return [];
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
          plugin.adapterId === CODEX_PLUGIN_ADAPTER_ID && plugin.marketplace,
      )
      .map((plugin) => plugin.marketplace!.name),
  );
  return inventory.plugins
    .filter(
      (plugin) =>
        selected.includes(plugin) ||
        (plugin.adapterId === CODEX_PLUGIN_ADAPTER_ID &&
          plugin.marketplace &&
          names.has(plugin.marketplace.name)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
