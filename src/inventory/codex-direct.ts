import { lstat, readdir, realpath } from "node:fs/promises";
import { dirname, join, basename } from "node:path";
import { isolatedGitRunner, safeMetadata, checkoutIssue } from "./checkout.js";
import { inspectGitProtection } from "./git-protection.js";
import { digest, pathKey } from "./evidence.js";
import type { InventoryCommandRunner } from "./types.js";
import type { CodexClone } from "../model/types.js";

/** A full clone can have upstream tags and branches. Execution proves publication after approval. */
export async function directClone(
  path: string,
  origin: string,
  catalogDigest: string,
  configDigest: string,
  runner: InventoryCommandRunner,
): Promise<CodexClone | string> {
  const dir = join(path, ".git");
  const canonical = await realpath(path);
  const versions = await readdir(dirname(path));
  if (
    versions.length !== 1 ||
    versions[0] !== basename(path) ||
    pathKey(canonical) !== pathKey(path) ||
    !(await lstat(dir)).isDirectory() ||
    !(await safeMetadata(dir, true)) ||
    (await inspectGitProtection(dirname(path), true, runner)).kind !==
      "outside-worktree"
  )
    return "The Codex clone has unexpected metadata, links, versions or a parent worktree";
  const isolated = isolatedGitRunner(runner);
  const git = async (...args: string[]) => {
    const result = await isolated.run({
      executable: "git",
      arguments: ["--no-optional-locks", "-C", path, ...args],
    });
    if (result.exitCode !== 0) throw new Error("Unreadable Codex Git clone");
    return result.stdout.trimEnd();
  };
  const config = (
    await git(
      "config",
      "--file",
      join(dir, "config"),
      "--no-includes",
      "-z",
      "--list",
    )
  )
    .split("\0")
    .filter(Boolean);
  const defaults = [
    "remote.origin.url\n" + origin,
    "remote.origin.fetch\n+refs/heads/*:refs/remotes/origin/*",
    "branch.main.remote\norigin",
    "branch.main.merge\nrefs/heads/main",
  ];
  if (
    !defaults.every((v) => config.includes(v)) ||
    config.filter(
      (v) =>
        !/^core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|fscache)\n/.test(
          v,
        ),
    ).length !== defaults.length
  )
    return "The Codex clone has unexpected Git settings or origin";
  const head = await git("rev-parse", "HEAD");
  const refs = await git("for-each-ref", "--format=%(refname) %(objectname)");
  if (
    !/^[a-f0-9]{40}$/.test(head) ||
    (await git("symbolic-ref", "HEAD")) !== "refs/heads/main" ||
    (await git("symbolic-ref", "refs/remotes/origin/HEAD")) !==
      "refs/remotes/origin/main" ||
    (await git("rev-parse", "refs/remotes/origin/main")) !== head ||
    refs
      .split("\n")
      .some(
        (line) =>
          !/^refs\/(?:heads\/main|remotes\/origin\/.+|tags\/.+) [a-f0-9]{40}$/.test(
            line,
          ),
      )
  )
    return "The Codex clone must track main without local branches or commits";
  const issue = await checkoutIssue(
    path,
    {
      canonical,
      source: origin,
      revision: head,
      sparsePaths: [],
      metadataFile: null,
      verifyPublishedTags: true,
    },
    isolated,
    (reason) => "The Codex clone " + reason,
    runner,
  );
  if (issue) return issue;
  if (await git("fsck", "--no-progress", "--no-reflogs", "--unreachable"))
    return "The Codex clone contains unreachable objects";
  return {
    path,
    origin,
    head,
    refs: digest(Buffer.from(refs)).digest,
    catalogDigest,
    configDigest,
    network: "required",
  };
}

/** A detached Catalog pin is read-only evidence, never a CodexClone for Update. */
export async function catalogCheckoutCommit(
  path: string,
  origin: string,
  runner: InventoryCommandRunner,
) {
  const canonical = await realpath(path);
  const dir = join(path, ".git");
  if (
    pathKey(canonical) !== pathKey(path) ||
    !(await lstat(dir)).isDirectory() ||
    !(await safeMetadata(dir, true)) ||
    (await readdir(dirname(path))).length !== 1
  )
    return null;
  const isolated = isolatedGitRunner(runner);
  const result = await isolated.run({
    executable: "git",
    arguments: ["--no-optional-locks", "-C", path, "rev-parse", "HEAD"],
  });
  const revision = result.stdout.trim();
  if (result.exitCode !== 0 || !/^[a-f0-9]{40}$/.test(revision)) return null;
  const issue = await checkoutIssue(
    path,
    {
      canonical,
      source: origin,
      revision,
      sparsePaths: [],
      metadataFile: null,
      verifyPublishedTags: true,
      detachedCatalog: true,
    },
    isolated,
    (reason) => reason,
    runner,
  );
  return issue ? null : revision;
}
