import { lstat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { GitProtection } from "../model/types.js";
import type { InventoryCommandRunner } from "./types.js";

// Only scanner-created runners share ancestor lookups. Execution always probes afresh.
export const markers = Symbol("Git worktree markers");
type ScanRunner = InventoryCommandRunner & { [markers]?: MarkerCache };
export async function inspectGitProtection(
  artifactPath: string,
  artifactIsDirectory: boolean,
  commandRunner: InventoryCommandRunner,
  creatingDirectory = false,
): Promise<GitProtection> {
  const worktree = await resolveWorktree(
    artifactIsDirectory ? artifactPath : dirname(artifactPath),
    artifactPath,
    commandRunner,
  );
  if (worktree.kind === "outside-worktree") return { kind: "outside-worktree" };
  if (worktree.kind === "protected")
    return { kind: "protected", worktreeRoot: worktree.path };

  const relativeArtifactPath = relative(worktree.path, artifactPath)
    .split(sep)
    .join("/");
  const result = await commandRunner.run({
    executable: "git",
    arguments: [
      "-C",
      worktree.path,
      "check-ignore",
      "--quiet",
      "--",
      relativeArtifactPath.length === 0
        ? "."
        : creatingDirectory
          ? `${relativeArtifactPath}/`
          : relativeArtifactPath,
    ],
  });

  return result.exitCode === 0
    ? { kind: "ignored", worktreeRoot: worktree.path }
    : { kind: "protected", worktreeRoot: worktree.path };
}

type PathState = "exists" | "absent" | "uncertain";

type WorktreeResolution =
  | { readonly kind: "outside-worktree" }
  | { readonly kind: "classify"; readonly path: string }
  | { readonly kind: "protected"; readonly path: string };

async function resolveWorktree(
  startPath: string,
  artifactPath: string,
  commandRunner: ScanRunner,
): Promise<WorktreeResolution> {
  const marker = await findWorktreeMarker(
    resolve(startPath),
    commandRunner[markers],
  );
  if (marker.kind === "outside-worktree") return marker;
  if (marker.kind === "worktree")
    return { kind: "classify", path: marker.path };
  if ((await pathState(artifactPath)) !== "exists")
    return { kind: "protected", path: marker.path };

  const result = await commandRunner.run({
    executable: "git",
    arguments: ["-C", startPath, "rev-parse", "--show-toplevel"],
  });
  if (result.exitCode === 0) {
    const output = result.stdout.replace(/\r?\n$/, "");
    return {
      kind: "classify",
      path: output.length === 0 ? marker.path : resolve(output),
    };
  }

  return { kind: "classify", path: marker.path };
}

type WorktreeMarkerResult =
  | { readonly kind: "outside-worktree" }
  | { readonly kind: "worktree"; readonly path: string }
  | { readonly kind: "uncertain"; readonly path: string };

type MarkerCache = Map<string, Promise<WorktreeMarkerResult>>;
function findWorktreeMarker(
  path: string,
  cache?: MarkerCache,
): Promise<WorktreeMarkerResult> {
  const known = cache?.get(path);
  if (known) return known;
  const result = inspectMarker(path, cache);
  cache?.set(path, result);
  return result;
}
async function inspectMarker(
  currentPath: string,
  cache?: MarkerCache,
): Promise<WorktreeMarkerResult> {
  try {
    const current = await lstat(currentPath);
    if (!current.isDirectory() || current.isSymbolicLink())
      return { kind: "uncertain", path: currentPath };
  } catch (error: unknown) {
    if (!isMissingPathError(error))
      return { kind: "uncertain", path: currentPath };
  }

  try {
    const marker = await lstat(join(currentPath, ".git"));
    return marker.isDirectory() || marker.isFile()
      ? { kind: "worktree", path: currentPath }
      : { kind: "uncertain", path: currentPath };
  } catch (error: unknown) {
    if (!isMissingPathError(error))
      return { kind: "uncertain", path: currentPath };
  }

  const parentPath = dirname(currentPath);
  if (parentPath === currentPath) return { kind: "outside-worktree" };
  return findWorktreeMarker(parentPath, cache);
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function pathState(path: string): Promise<PathState> {
  try {
    await lstat(path);
    return "exists";
  } catch (error: unknown) {
    return isMissingPathError(error) ? "absent" : "uncertain";
  }
}
