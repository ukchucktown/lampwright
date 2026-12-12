import { lstat, readdir, realpath } from "node:fs/promises";
import { checkoutIssue } from "./checkout.js";
import { dirname, join, relative, resolve } from "node:path";

import { inspectGitProtection } from "./git-protection.js";
import { pathKey, readStableRegularFile } from "./evidence.js";
import type { InventoryCommandRunner } from "./types.js";

export interface CodexGitMarketplace {
  readonly home: string;
  readonly root: string;
  readonly source: string;
  readonly ref: string | null;
  readonly sparsePaths: readonly string[];
}

const metadataFile = ".codex-marketplace-install.json";

/** Check a Codex-created checkout only inside the canonical, configured Codex home. */
export async function codexCheckoutIssue(
  path: string,
  marketplace: CodexGitMarketplace,
  runner: InventoryCommandRunner,
): Promise<string | null> {
  const block = (reason: string) =>
    `Codex marketplace checkout ${reason}: ${path}`;
  const home = await realpath(marketplace.home).catch(() => null);
  const canonical = await realpath(path).catch(() => null);
  const gitDir = join(path, ".git");
  if (
    canonical === null ||
    home === null ||
    pathKey(canonical) !==
      pathKey(resolve(home, relative(marketplace.home, path))) ||
    !(await lstat(gitDir).catch(() => null))?.isDirectory()
  )
    return block("is missing, linked, or not a standalone clone");
  const parent = await inspectGitProtection(dirname(path), true, runner);
  if (parent.kind !== "outside-worktree")
    return block("is nested in another Git worktree");

  const metadataPath = join(path, metadataFile);
  const stats = await lstat(metadataPath).catch(() => null);
  const file = stats && (await readStableRegularFile(metadataPath, stats));
  if (!file) return block("has no stable Codex installation metadata");
  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(file.bytes.toString("utf8"));
  } catch {
    return block("has unreadable Codex installation metadata");
  }
  if (
    !metadata ||
    metadata.source_type !== "git" ||
    metadata.source !== marketplace.source ||
    metadata.ref_name !== marketplace.ref ||
    JSON.stringify(metadata.sparse_paths) !==
      JSON.stringify(marketplace.sparsePaths) ||
    typeof metadata.revision !== "string" ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(metadata.revision)
  )
    return block("disagrees with its configured source or revision policy");

  return checkoutIssue(
    path,
    {
      canonical,
      source: marketplace.source,
      revision: metadata.revision,
      sparsePaths: marketplace.sparsePaths,
      metadataFile,
    },
    runner,
    block,
  );
}

/** Include nested repositories even if no declared Plugin resource points into them. */
export async function nestedGitCheckouts(root: string): Promise<string[]> {
  const checkouts: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === ".git") checkouts.push(dir);
      else if (entry.isDirectory()) await visit(join(dir, entry.name));
    }
  }
  await visit(root);
  return checkouts.sort();
}
