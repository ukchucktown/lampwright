import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type { CatalogItem } from "../catalog/document.js";
import { inspectOutput, writeReviewedDocument } from "../catalog/save.js";
import { hasCode } from "../inventory/agent-destination.js";
import {
  marketplaceDocument,
  declaredDependencies,
} from "../inventory/catalog-marketplace.js";
import { pathKey, readStableRegularFile } from "../inventory/evidence.js";
import { inspectGitProtection } from "../inventory/git-protection.js";
import { externalPluginLocator } from "../inventory/plugin-marketplace.js";
import type { InventoryCommandRunner } from "../inventory/types.js";
import { isRecord } from "../model/json.js";

export type CatalogPlugin = Extract<CatalogItem, { kind: "plugin" }>;

export class PluginHold extends Error {}
export function checkPlugin(
  ok: unknown,
  reason = "marketplace-conflict",
): asserts ok {
  if (!ok) throw new PluginHold(reason);
}

export async function ensureDirectory(
  path: string,
  runner: InventoryCommandRunner,
): Promise<void> {
  const stats = await lstat(path).catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return null;
  });
  if (stats) {
    checkPlugin(
      stats.isDirectory() && pathKey(path) === pathKey(await realpath(path)),
      "protected-destination",
    );
    return;
  }
  await ensureDirectory(dirname(path), runner);
  checkPlugin(
    (await inspectGitProtection(path, false, runner, true)).kind !==
      "protected",
    "protected-destination",
  );
  await mkdir(path);
}

// Only add the requested definition. Registration and installation are separate native operations.
export async function ensureMarketplaceEntry(
  item: CatalogPlugin,
  path: string,
  local: boolean,
  commit: string,
  manifestless: boolean,
  main: boolean,
  runner: InventoryCommandRunner,
  agent: "claude-code" | "codex" | "antigravity" = "claude-code",
) {
  const name = item.source.marketplace!;
  const pinned =
    item.revision && "commit" in item.revision ? item.revision.commit : null;
  checkPlugin(!pinned || pinned === commit, "unverified-pin");
  const existing = await marketplaceDocument(path);
  const manifest = existing ?? { name, owner: { name: "Local" }, plugins: [] };
  checkPlugin(
    manifest.name === name &&
      Array.isArray(manifest.plugins) &&
      manifest.plugins.every((p) => isRecord(p) && typeof p.name === "string"),
  );
  const entries = manifest.plugins.filter((p) => p.name === item.name);
  if (entries.length) {
    const entry = entries[0];
    checkPlugin(
      entries.length === 1 &&
        externalPluginLocator(entry.source) ===
          "repo:github:" + item.source.repository,
    );
    checkPlugin(
      !declaredDependencies(entry.dependencies),
      "plugin-dependencies",
    );
    checkPlugin(
      !pinned ||
        (entry.source.sha === pinned && entry.source.ref === undefined),
      "pin-conflict",
    );
    checkPlugin(
      (!entry.source.sha || entry.source.sha === commit) &&
        (!entry.source.ref ||
          (entry.source.ref === "main" && main) ||
          entry.source.ref === commit),
      "version-review-required",
    );
    checkPlugin(
      agent !== "claude-code" || !manifestless || entry.strict === false,
      "unsupported-source",
    );
    return manifest;
  }
  checkPlugin(local, "remote-marketplace");
  const plugin = {
    name: item.name,
    description: item.name,
    ...(manifestless ? { strict: false } : {}),
    source: {
      source: "url",
      ...(pinned ? { sha: pinned } : main ? { ref: "main" } : {}),
      url: "https://github.com/" + item.source.repository + ".git",
    },
  };
  const next = { ...manifest, plugins: [...manifest.plugins, plugin] };
  await ensureDirectory(dirname(path), runner);
  const output = await inspectOutput(path, runner);
  checkPlugin(
    output.mode === (existing ? "replace" : "create") &&
      isDeepStrictEqual(existing, await marketplaceDocument(path)),
    "destination-changed",
  );
  checkPlugin(
    (await writeReviewedDocument(
      output,
      JSON.stringify(next, null, 2) + "\n",
      runner,
    )) === "completed",
    "definition-failed",
  );
  checkPlugin(
    isDeepStrictEqual(next, await marketplaceDocument(path)),
    "destination-changed",
  );
  return next;
}

export async function verifyPluginResources(
  cache: string,
  resources: readonly { path: string; sha: string }[],
) {
  for (const resource of resources) {
    const path = join(cache, resource.path);
    const file = await lstat(path)
      .then((stats) => readStableRegularFile(path, stats))
      .catch(() => null);
    checkPlugin(
      file && pathKey(file.canonicalPath) === pathKey(path),
      "verification-failed",
    );
    const hash = createHash("sha1")
      .update("blob " + file.bytes.length + "\0")
      .update(file.bytes)
      .digest("hex");
    checkPlugin(hash === resource.sha, "verification-failed");
  }
}
