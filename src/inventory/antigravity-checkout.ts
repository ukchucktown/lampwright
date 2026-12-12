import { lstat, realpath, readdir } from "node:fs/promises";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
import type { AntigravityCheckout } from "../model/types.js";
import { checkoutIssue } from "./checkout.js";
import { pathKey } from "./evidence.js";
import { inspectGitProtection } from "./git-protection.js";
import type { InventoryCommandRunner } from "./types.js";

async function safeMetadata(root: string, relative = ""): Promise<boolean> {
  const directory = join(root, relative);
  for (const entry of await readdir(directory)) {
    const key = relative ? relative + "/" + entry : entry;
    const stats = await lstat(join(root, key));
    if (stats.isDirectory()) {
      if (
        !/^(?:branches|objects(?:\/pack|\/info|\/[0-9a-f]{2})?|hooks|info|logs(?:\/refs(?:\/.*)?)?|refs(?:\/.*)?)$/.test(
          key,
        ) ||
        !(await safeMetadata(root, key))
      )
        return false;
    } else if (
      !stats.isFile() ||
      stats.nlink !== 1 ||
      !/^(?:HEAD|config|description|packed-refs|shallow|index|info\/exclude|hooks\/[\w-]+\.sample|logs\/HEAD|(?:logs\/)?refs\/(?:heads|remotes\/origin)\/[\w./-]+|objects\/(?:pack\/pack-[0-9a-f]+\.(?:pack|idx|rev)|[0-9a-f]{2}\/[0-9a-f]{38}))$/.test(
        key,
      )
    )
      return false;
  }
  return true;
}

/** A clean local clone is evidence only. Execution must also check the published ancestry. */
export async function antigravityCheckout(
  path: string,
  runner: InventoryCommandRunner,
): Promise<AntigravityCheckout | string> {
  const gitDir = join(path, ".git");
  if (
    pathKey(await realpath(path)) !== pathKey(path) ||
    !(await lstat(gitDir)).isDirectory() ||
    !(await safeMetadata(gitDir)) ||
    (await inspectGitProtection(dirname(path), true, runner)).kind !==
      "outside-worktree"
  )
    return "The Antigravity clone has unsafe Git metadata, links, hooks or a parent worktree";
  const isolated: InventoryCommandRunner = {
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
  const git = async (...args: string[]) => {
    const result = await isolated.run({
      executable: "git",
      arguments: ["--no-optional-locks", "-C", path, ...args],
    });
    if (result.exitCode !== 0)
      throw new Error("Could not verify the Antigravity Git checkout");
    return result.stdout.trimEnd();
  };
  const records = (
    await git(
      "config",
      "--file",
      join(gitDir, "config"),
      "--no-includes",
      "-z",
      "--list",
    )
  )
    .split("\0")
    .filter(Boolean);
  const origin = records
    .find((item) => item.startsWith("remote.origin.url\n"))
    ?.split("\n")[1];
  if (
    !origin ||
    !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.git$/.test(
      origin,
    )
  )
    return "The Antigravity clone needs one credential-free HTTPS GitHub origin";
  const branch = records
    .find((item) => item.startsWith("remote.origin.fetch\n"))
    ?.match(
      /^remote\.origin\.fetch\n\+refs\/heads\/([\w./-]+):refs\/remotes\/origin\/\1$/,
    )?.[1];
  if (
    !branch ||
    !records.includes("branch." + branch + ".remote\norigin") ||
    !records.includes("branch." + branch + ".merge\nrefs/heads/" + branch) ||
    records.some(
      (item) =>
        item !== "remote.origin.tagopt\n--no-tags" &&
        !/^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|fscache)|remote\.origin\.(?:url|fetch)|branch\..+\.(?:remote|merge))\n/.test(
          item,
        ),
    ) ||
    records.filter(
      (item) => item.startsWith("branch.") || item.startsWith("remote."),
    ).length !== (records.includes("remote.origin.tagopt\n--no-tags") ? 5 : 4)
  )
    return "The Antigravity clone has unexpected Git configuration or fetch rules";
  const head = await git("rev-parse", "HEAD");
  if (
    !/^[a-f0-9]{40}$/.test(head) ||
    (await git("symbolic-ref", "HEAD")) !== "refs/heads/" + branch ||
    (await git("symbolic-ref", "refs/remotes/origin/HEAD")) !==
      "refs/remotes/origin/" + branch
  )
    return "The Antigravity clone must track the default branch of its origin";
  const refs = await git("for-each-ref", "--format=%(refname) %(objectname)");
  const expected = [
    "refs/heads/" + branch,
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/" + branch,
  ]
    .sort()
    .map((ref) => ref + " " + head)
    .join("\n");
  if (
    refs !== expected ||
    (await git("fsck", "--no-progress", "--no-reflogs", "--unreachable")) !== ""
  )
    return "The Antigravity clone has extra references, local commits or unpublished objects";
  const issue = await checkoutIssue(
    path,
    {
      canonical: path,
      source: origin,
      revision: head,
      sparsePaths: [],
      metadataFile: null,
    },
    isolated,
    (reason) => reason,
    // Read the checkout's effective line-ending policy. Only the validated
    // autocrlf and eol values reach the isolated Git status command.
    runner,
  );
  if (issue)
    return issue.startsWith("has local changes")
      ? "The Antigravity clone has local changes or untracked files. Check git status --ignored and preserve your work before Update."
      : "The Antigravity clone " + issue;
  return { origin, head, branch };
}
