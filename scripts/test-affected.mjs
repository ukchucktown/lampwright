import console from "node:console";
import { execFileSync, spawnSync } from "node:child_process";
import { relative, resolve, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();

// Read the index separately. A restored worktree file can mask a staged deletion.
export function changedPaths(cwd, base) {
  const files = new Set();
  const refs = base ? [git(cwd, "merge-base", "HEAD", base)] : [];
  for (const options of [
    ["--cached"],
    [],
    ...refs.map((ref) => [ref, "HEAD"]),
  ]) {
    const fields = git(
      cwd,
      "diff",
      "--no-renames",
      "--name-status",
      "-z",
      ...options,
      "--",
    ).split("\0");
    for (let i = 0; i < fields.length - 1; i += 2) {
      if (!["A", "M"].includes(fields[i])) return null;
      files.add(fields[i + 1]);
    }
  }
  for (const file of git(
    cwd,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ).split("\0"))
    if (file) files.add(file);
  return [...files];
}

// Only ordinary source and test edits fit the static module graph.
// Shared data, configuration, scripts, snapshots and unknown paths run in full.
export function requiresFullRun(paths) {
  return (
    !paths?.length ||
    paths.some(
      (file) =>
        !(
          /^tests\/(unit|integration|e2e)\/.*\.test\.ts$/.test(file) ||
          (file.startsWith("src/") &&
            file.endsWith(".ts") &&
            !/(?:^src\/index|\/types|\.d)\.ts$/.test(file))
        ),
    )
  );
}

async function selectedTests(base, ci) {
  let paths;
  try {
    paths = changedPaths(process.cwd(), base);
  } catch {
    console.warn("Git comparison unavailable. Running all suites.");
    return [];
  }
  if (requiresFullRun(paths)) return [];
  const { createVitest } = await import("vitest/node");
  const context = await createVitest("test", {
    watch: false,
    run: true,
    related: paths.map((file) => resolve(file).split(sep).join("/")),
  });
  try {
    const specs = await context.getRelevantTestSpecifications();
    if (!specs.length) return [];
    const selected = new Set(
      specs.map((spec) =>
        relative(process.cwd(), spec.moduleId).split(sep).join("/"),
      ),
    );
    // Child processes and the release guard read files outside Vitest's graph.
    if (paths.some((file) => file.startsWith("src/"))) {
      selected.add("tests/integration/release-readiness.test.ts");
      selected.add("tests/e2e/cli.test.ts");
    }
    if (ci) selected.add("tests/e2e/");
    return [...selected].sort();
  } finally {
    await context.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const hasBase = args[0] === "--base";
  const base = hasBase ? args.splice(0, 2)[1] : undefined;
  if (
    args.some((arg) => arg !== "--ci" && arg !== "--list") ||
    (hasBase && (!base || base.startsWith("-")))
  )
    throw Error("Expected [--base REF] [--ci] [--list]");
  const files = await selectedTests(base, args.includes("--ci"));
  console.log(
    files.length
      ? "Affected tests:\n" + files.join("\n")
      : "Full test run: shared, unknown, removed or no changed inputs.",
  );
  if (!args.includes("--list")) {
    const result = spawnSync(
      process.execPath,
      [resolve("node_modules/vitest/vitest.mjs"), "run", ...files],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
