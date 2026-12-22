import { lstat, readdir } from "node:fs/promises";
import { devNull } from "node:os";
import { join, posix } from "node:path";
import { pathKey, readStableRegularFile } from "./evidence.js";
import type { InventoryCommandRunner } from "./types.js";

/** Shared offline proof. The owner must first establish the checkout's location and provenance. */
export async function checkoutIssue(
  path: string,
  policy: {
    canonical: string;
    source: string;
    revision: string;
    sparsePaths: readonly string[];
    metadataFile: string | null;
    verifyPublishedTags?: boolean;
    /** Read-only Catalog proof. Never grants checkout replacement authority. */
    detachedCatalog?: boolean;
  },
  runner: InventoryCommandRunner,
  block: (reason: string) => string,
  lineEndingRunner: InventoryCommandRunner = runner,
): Promise<string | null> {
  const { canonical, source, revision, sparsePaths, metadataFile } = policy;
  const gitDir = join(path, ".git");
  const conversion: string[] = [];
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
  // Check both files without following includes before inspecting working-tree content.
  const sparse = sparsePaths.length > 0;
  const configEntries = await git(
    "config",
    "--local",
    "--no-includes",
    "-z",
    "--list",
  );
  if (configEntries === null)
    return block("has unreadable local Git configuration");
  for (const record of configEntries.split("\0").filter(Boolean)) {
    if (metadataFile === null && record === "remote.origin.tagopt\n--no-tags")
      continue;
    const key = record.split("\n", 1)[0]!;
    if (
      /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|fscache)|extensions\.(?:worktreeconfig|refstorage|objectformat)|remote\.origin\.(?:url|fetch)|branch\..+\.(?:remote|merge))$/.test(
        key,
      )
    )
      continue;
    if (
      sparse &&
      (sparseConfigRecord(record) ||
        record === "remote.origin.promisor\ntrue" ||
        record === "remote.origin.partialclonefilter\nblob:none")
    )
      continue;
    return block("contains local Git configuration outside the clone defaults");
  }
  const worktreeConfig = join(gitDir, "config.worktree");
  const worktreeFile = await lstat(worktreeConfig).catch(
    (e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : undefined),
  );
  if (worktreeFile !== null) {
    if (!worktreeFile?.isFile() || worktreeFile.nlink !== 1 || !sparse)
      return block("has unverified Git worktree configuration");
    const records = await git(
      "config",
      "--file",
      worktreeConfig,
      "--no-includes",
      "-z",
      "--list",
    );
    if (
      records === null ||
      records
        .split("\0")
        .filter(Boolean)
        .some((record) => !sparseConfigRecord(record))
    )
      return block("has unverified Git worktree configuration");
  }
  const origin = await git(
    "config",
    "--local",
    "--no-includes",
    "-z",
    "--get-all",
    "remote.origin.url",
  );
  if (origin !== source + "\0")
    return block("does not have exactly one matching recorded origin");

  // Use the same line-ending conversion as the clone without loading external
  // filters or other executable settings for the read-only status check.
  const lineEndings = await lineEndingRunner.run({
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
  for (const line of lineEndings.stdout.split(/\r?\n/).filter(Boolean)) {
    const match =
      /^(core\.autocrlf) (true|false|input)$|^(core\.eol) (lf|crlf|native)$/i.exec(
        line,
      );
    if (!match) return block("has unknown Git line-ending settings");
    conversion.push("-c", `${match[1] ?? match[3]}=${match[2] ?? match[4]}`);
  }

  const cone = sparse ? await verifiedSparseCone(gitDir, sparsePaths) : null;
  if (
    sparse &&
    (!cone ||
      (await git("config", "--bool", "--get", "core.sparseCheckout")) !==
        "true" ||
      (await git("config", "--bool", "--get", "core.sparseCheckoutCone")) !==
        "true")
  )
    return block(
      "has sparse-checkout rules that differ from the recorded sparse paths",
    );
  const hooks = await readdir(join(gitDir, "hooks")).catch(
    (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? [] : null),
  );
  if (!hooks || hooks.some((hook) => !hook.endsWith(".sample")))
    return block("contains local Git hooks");
  const [head, worktrees, status, files, refs, localCommits, tags] =
    await Promise.all([
      git("rev-parse", "HEAD"),
      git("worktree", "list", "--porcelain", "-z"),
      git(
        "status",
        "--porcelain=v1",
        "-z",
        "--ignored",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ),
      // Inspect the stored skip-worktree bits. Git normally clears a bit
      // in memory when the corresponding path is present in a sparse tree.
      git("-c", "core.sparseCheckout=false", "ls-files", "-v", "--stage", "-z"),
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
      git("for-each-ref", "--count=1", "--format=%(refname)", "refs/tags"),
    ]);
  if (head !== revision)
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
    (entry) =>
      !metadataFile ||
      (entry !== `?? ${metadataFile}` && entry !== `!! ${metadataFile}`),
  );
  if (localChange)
    return block(`has local changes or unverified files (${localChange})`);
  if (statusEntries.length !== (metadataFile ? 1 : 0))
    return block("has unexpected installation metadata in the Git index");
  if (files === null || !(await verifiedIndex(path, files, cone)))
    return block("has hidden index changes, submodules, or unverified entries");
  // Neither owner records a tag baseline. Enumeration through Git
  // covers loose refs, packed refs and reftables without contacting the remote.
  if (tags === null || (tags !== "" && !policy.verifyPublishedTags))
    return block("has tags whose remote provenance cannot be verified offline");
  const heads = refs?.split("\n").filter(Boolean);
  const branch = worktrees
    .split("\0")
    .find((line) => line.startsWith("branch "))
    ?.slice(7);
  const published =
    policy.detachedCatalog && !branch
      ? await git("rev-parse", "refs/remotes/origin/main")
      : null;
  if (
    !heads ||
    heads.some(
      (line) =>
        line !==
        (published
          ? `refs/heads/main ${published.trim()}`
          : `${branch} ${head}`),
    ) ||
    localCommits !== ""
  )
    return block("contains local references or commits");
  // Git also stores work in progress outside the worktree.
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
  return null;
}

function sparseConfigRecord(record: string): boolean {
  return /^(?:core\.sparsecheckout(?:cone)?\ntrue|index\.sparse\n(?:true|false))$/.test(
    record,
  );
}

interface SparseCone {
  readonly recursive: Set<string>;
  readonly parents: Set<string>;
}

// In cone mode Git includes each selected directory recursively, plus the
// files directly inside each ancestor (including the repository root).
async function verifiedSparseCone(
  gitDir: string,
  sparsePaths: readonly string[],
): Promise<SparseCone | null> {
  const recursive = new Set<string>();
  const parents = new Set<string>(["."]);
  for (const raw of sparsePaths) {
    if (
      posix.isAbsolute(raw) ||
      raw.includes("\\") ||
      Array.from(raw).some((c) => c.charCodeAt(0) < 32) ||
      raw.split("/").includes("..")
    )
      return null;
    const dir = posix.normalize(raw).replace(/\/$/, "");
    if (dir !== "." && dir) recursive.add(dir);
  }
  for (const dir of recursive) {
    for (
      let parent = posix.dirname(dir);
      parent !== ".";
      parent = posix.dirname(parent)
    ) {
      if (recursive.has(parent)) {
        recursive.delete(dir);
        break;
      }
    }
  }
  for (const dir of recursive) {
    for (
      let parent = posix.dirname(dir);
      parent !== ".";
      parent = posix.dirname(parent)
    )
      parents.add(parent);
  }
  const patterns = ["/*", "!/*/"];
  // Compare rule order as well as membership: a later exclusion overrides an inclusion.
  const sorted = (paths: Set<string>) =>
    [...paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const escape = (dir: string) => dir.replace(/[?*[]/g, (c) => "\\" + c);
  for (const dir of sorted(parents))
    if (dir !== ".") patterns.push(`/${escape(dir)}/`, `!/${escape(dir)}/*/`);
  for (const dir of sorted(recursive)) patterns.push(`/${escape(dir)}/`);
  const path = join(gitDir, "info", "sparse-checkout");
  const stat = await lstat(path).catch(() => null);
  const file = stat && (await readStableRegularFile(path, stat));
  if (
    !file ||
    file.bytes.toString("utf8").replaceAll("\r\n", "\n") !==
      patterns.join("\n") + "\n"
  )
    return null;
  return { recursive, parents };
}

async function verifiedIndex(
  root: string,
  files: string,
  cone: SparseCone | null,
): Promise<boolean> {
  if (!files) return false;
  for (const item of files.split("\0").filter(Boolean)) {
    // ls-files expands a sparse index unless invoked with --sparse.
    const entry =
      /^([HS]) (?:100644|100755|120000) [0-9a-f]+ 0\t([^\0]+)$/s.exec(item);
    if (!entry) return false;
    const name = entry[2]!;
    if (posix.isAbsolute(name) || name.split("/").includes("..")) return false;
    let parent = posix.dirname(name);
    let included = !cone || cone.parents.has(parent);
    while (cone && !included && parent !== ".") {
      included = cone.recursive.has(parent);
      parent = posix.dirname(parent);
    }
    if (included !== (entry[1] === "H")) return false;
    if (
      !included &&
      !(await lstat(join(root, name))
        .then(() => false)
        .catch((e: NodeJS.ErrnoException) => e.code === "ENOENT"))
    )
      return false;
  }
  return true;
}

export async function safeMetadata(
  root: string,
  direct = false,
  relative = "",
): Promise<boolean> {
  const directory = join(root, relative);
  for (const entry of await readdir(directory)) {
    const key = relative ? relative + "/" + entry : entry;
    const stats = await lstat(join(root, key));
    if (stats.isDirectory()) {
      if (
        !/^(?:branches|objects(?:\/pack|\/info|\/[0-9a-f]{2})?|hooks|info|logs(?:\/refs(?:\/.*)?)?|refs(?:\/.*)?)$/.test(
          key,
        ) ||
        !(await safeMetadata(root, direct, key))
      )
        return false;
    } else if (
      !stats.isFile() ||
      (direct && key === "shallow") ||
      stats.nlink !== 1 ||
      (!(direct && /^refs\/tags\/[\w./-]+$/.test(key)) &&
        !/^(?:HEAD|config|description|packed-refs|shallow|index|info\/exclude|hooks\/[\w-]+\.sample|logs\/HEAD|(?:logs\/)?refs\/(?:heads|remotes\/origin)\/[\w./-]+|objects\/(?:pack\/pack-[0-9a-f]+\.(?:pack|idx|rev)|[0-9a-f]{2}\/[0-9a-f]{38}))$/.test(
          key,
        ))
    )
      return false;
  }
  return true;
}

export function isolatedGitRunner(
  runner: InventoryCommandRunner,
): InventoryCommandRunner {
  return {
    run(command) {
      const environment: Record<string, string> = {
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : devNull,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        ...command.environment,
      };
      for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "PATHEXT"])
        if (process.env[key]) environment[key] = process.env[key];
      return runner.run({ ...command, isolatedEnvironment: true, environment });
    },
  };
}
