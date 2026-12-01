import { lstat, readdir, realpath } from "node:fs/promises";
import { devNull } from "node:os";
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

  // Use the same line-ending conversion as the clone without loading external
  // filters or other executable settings for the read-only status check.
  const lineEndings = await runner.run({
    executable: "git",
    arguments: [
      "-C",
      path,
      "config",
      "--get-regexp",
      "^core\\.(autocrlf|eol)$",
    ],
  });
  if (lineEndings.exitCode !== 0 && lineEndings.exitCode !== 1)
    return block("has unreadable Git line-ending settings");
  const conversion: string[] = [];
  for (const line of lineEndings.stdout.split(/\r?\n/).filter(Boolean)) {
    const match =
      /^(core\.autocrlf) (true|false|input)$|^(core\.eol) (lf|crlf|native)$/i.exec(
        line,
      );
    if (!match) return block("has unknown Git line-ending settings");
    conversion.push("-c", `${match[1] ?? match[3]}=${match[2] ?? match[4]}`);
  }
  const git = async (...args: string[]) => {
    const result = await runner.run({
      executable: "git",
      arguments: [
        "--no-optional-locks",
        ...conversion,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "-C",
        path,
        ...args,
      ],
      environment: {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : devNull,
        GIT_ATTR_NOSYSTEM: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
    });
    return result.exitCode === 0 ? result.stdout.replace(/\r?\n$/, "") : null;
  };
  const configKeys = await git(
    "config",
    "--local",
    "--no-includes",
    "--name-only",
    "--list",
  );
  if (configKeys === null)
    return block("has unreadable local Git configuration");
  const unexpectedKey = configKeys
    .split(/\r?\n/)
    .find(
      (key) =>
        !/^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|sparsecheckout|sparsecheckoutcone|fscache)|extensions\.(?:worktreeconfig|refstorage|objectformat)|remote\.origin\.(?:url|fetch)|branch\..+\.(?:remote|merge))$/.test(
          key,
        ),
    );
  if (unexpectedKey) {
    const field = unexpectedKey.split(".").at(-1) ?? "unknown";
    return block(
      `contains a local Git configuration field outside the clone defaults (${/^[a-z0-9-]+$/i.test(field) ? field : "unknown"})`,
    );
  }
  const hooks = await readdir(join(gitDir, "hooks")).catch(
    (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? [] : null),
  );
  if (!hooks || hooks.some((hook) => !hook.endsWith(".sample")))
    return block("contains local Git hooks");
  const [head, origin, worktrees, status, files, refs, localCommits] =
    await Promise.all([
      git("rev-parse", "HEAD"),
      git("config", "--local", "--get", "remote.origin.url"),
      git("worktree", "list", "--porcelain", "-z"),
      git(
        "status",
        "--porcelain=v1",
        "-z",
        "--ignored",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ),
      git("ls-files", "-v", "--stage", "-z"),
      git(
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/heads",
        "refs/stash",
        "refs/notes",
        "refs/replace",
      ),
      git(
        "rev-list",
        "--max-count=1",
        "--all",
        "--reflog",
        "--not",
        "--remotes=origin",
        "HEAD",
      ),
    ]);
  if (head !== metadata.revision || origin !== marketplace.source)
    return block("does not match the recorded origin and commit");
  if (
    worktrees === null ||
    worktrees.split("\0").filter((item) => item.startsWith("worktree "))
      .length !== 1 ||
    pathKey(worktrees.split("\0")[0]!.slice("worktree ".length)) !==
      pathKey(canonical)
  )
    return block("has a linked or unexpected Git worktree");
  if (status === null) return block("has an unreadable Git status");
  const statusEntries = status.split("\0").filter(Boolean);
  const localChange = statusEntries.find(
    (entry) => entry !== `?? ${metadataFile}` && entry !== `!! ${metadataFile}`,
  );
  if (localChange)
    return block(`has local changes or unverified files (${localChange})`);
  if (statusEntries.length !== 1)
    return block("has unexpected installation metadata in the Git index");
  if (
    files === null ||
    !files ||
    files
      .split("\0")
      .some(
        (item) =>
          item && !/^H (?:100644|100755|120000) [0-9a-f]+ 0\t/.test(item),
      )
  )
    return block("has hidden index changes, submodules, or unverified entries");
  const heads = refs?.split("\n").filter(Boolean);
  const branch = worktrees
    .split("\0")
    .find((line) => line.startsWith("branch "))
    ?.slice(7);
  if (
    !heads ||
    heads.some((line) => line !== `${branch} ${head}`) ||
    localCommits !== ""
  )
    return block("contains local references or commits");
  // Git stores work in progress and user-created tags outside the worktree.
  // Clone tags arrive packed. A loose tag or operation marker needs review.
  const markers = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "index.lock",
  ];
  const entries = await readdir(gitDir).catch(() => null);
  if (!entries || markers.some((marker) => entries.includes(marker)))
    return block("has a Git operation in progress");
  const tags = await readdir(join(gitDir, "refs", "tags")).catch(
    (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? [] : null),
  );
  if (!tags || tags.length > 0) return block("contains local tag references");
  return null;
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
