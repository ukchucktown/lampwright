import type {
  GitProtection,
  Inventory,
  ManagedUpdateEvidence,
  ManagedUpdateEffect,
  PluginBoundary,
} from "../model/types.js";
import type { UpdateTarget } from "./types.js";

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
    if (plugin.id === anchor?.id) return true;
    return (
      target.kind === "marketplace-plugin" &&
      anchor?.marketplace?.pluginKey != null &&
      plugin.marketplace?.id === anchor.marketplace.id &&
      plugin.marketplace.pluginKey === anchor.marketplace.pluginKey
    );
  });
  const names = new Set(
    selected
      .filter(
        (plugin) => plugin.adapterId === "codex.plugins" && plugin.marketplace,
      )
      .map((plugin) => plugin.marketplace!.name),
  );
  return inventory.plugins
    .filter(
      (plugin) =>
        selected.includes(plugin) ||
        (plugin.adapterId === "codex.plugins" &&
          plugin.marketplace &&
          names.has(plugin.marketplace.name)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function isMarketplaceUpgrade(
  operation: ManagedUpdateEvidence,
): boolean {
  return (
    operation.adapterId === "codex.plugins" &&
    operation.operationId === "upgrade-marketplace"
  );
}

/** Only the reviewed native upgrade may change a repository rooted at its exact checkout. */
export function approvedCheckout(
  operation: ManagedUpdateEvidence,
  git: GitProtection,
): boolean {
  const invocation = operation.invocation;
  return (
    invocation.kind === "direct" &&
    invocation.workingDirectory.kind === "isolated-temporary" &&
    invocation.command.executable === "codex" &&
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
        effect.path === git.worktreeRoot &&
        effect.protection.git.kind === "protected" &&
        effect.protection.git.worktreeRoot === effect.path,
    )
  );
}

export function effectGitBlock(
  operation: ManagedUpdateEvidence,
  effect: ManagedUpdateEffect,
  git: GitProtection,
): string | null {
  if (effect.kind === "codex-marketplace-checkout")
    return git.kind === "protected" &&
      git.worktreeRoot === effect.path &&
      approvedCheckout(operation, git)
      ? null
      : "the reviewed Codex checkout no longer matches the native marketplace operation";
  return git.kind === "protected"
    ? "declared Update effect is Git-protected"
    : null;
}
