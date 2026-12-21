import { VERCEL_SKILLS_PACKAGE_VERSION } from "../adapter/built-ins.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname, resolve, sep, delimiter, isAbsolute } from "node:path";
import {
  lstat,
  realpath,
  readlink,
  writeFile,
  mkdir,
  mkdtemp,
  rm,
  rename,
  unlink,
  readdir,
} from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type { CatalogItem } from "../catalog/document.js";
import {
  temporarySkillsPackage,
  type CatalogDestinationOptions,
  catalogDestinations,
} from "../inventory/catalog-destination.js";
import { parseManifestJson } from "../inventory/plugin-discovery.js";
import { readSkillMetadata } from "../inventory/metadata.js";
import { readStableRegularFile, pathKey } from "../inventory/evidence.js";
import { inspectGitProtection } from "../inventory/git-protection.js";
import { hasCode } from "../inventory/agent-destination.js";
import { isRecord } from "../model/json.js";
import { sanitizeInstallName } from "../inventory/vercel-skills.js";
import {
  vercelCanonicalPath,
  declaredVercelAgentPaths,
  vercelLegacyAgentPaths,
} from "../inventory/vercel-skills-paths.js";
import type { ExecutionProcessRunner } from "./types.js";

export type Skill = Extract<CatalogItem, { kind: "skill" }>;
export async function resolveSkillRevision(repository: string) {
  const response = await fetch(
    "https://api.github.com/repos/" + repository + "/commits/HEAD",
    { redirect: "error", signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw new Error("Revision unavailable");
  const data: unknown = await response.json();
  if (
    !isRecord(data) ||
    typeof data.sha !== "string" ||
    !/^[a-f0-9]{40}$/.test(data.sha)
  )
    throw new Error("Invalid commit");
  return data.sha;
}
function requireSafe(value: unknown): asserts value {
  if (!value) throw new Error("Cannot verify the Skill transfer");
}
async function stat(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return null;
  });
}
async function lockAt(path: string) {
  const stats = await stat(path);
  if (!stats) return null;
  const file = await readStableRegularFile(path, stats);
  requireSafe(file && pathKey(path) === pathKey(file.canonicalPath));
  const lock = parseManifestJson(file.bytes);
  requireSafe(isRecord(lock) && isRecord(lock.skills));
  return { ...lock, skills: lock.skills };
}
async function safeTree(
  root: string,
  relative = "",
  files = new Map<string, { bytes: Buffer; mode: number }>(),
  budget = { entries: 4096, bytes: 64 * 1024 * 1024 },
) {
  requireSafe(--budget.entries >= 0 && relative.split(sep).length <= 32);
  const path = join(root, relative);
  const stats = await lstat(path);
  requireSafe(pathKey(await realpath(path)) === pathKey(path));
  if (stats.isDirectory()) {
    for (const name of await readdir(path)) {
      requireSafe(
        name.toLowerCase() !== ".git" &&
          !(relative && name.toLowerCase() === "skill.md"),
      );
      await safeTree(root, join(relative, name), files, budget);
    }
  } else {
    budget.bytes -= stats.size;
    requireSafe(budget.bytes >= 0);
    const file = await readStableRegularFile(path, stats);
    requireSafe(file);
    files.set(relative, { bytes: file.bytes, mode: stats.mode & 0o777 });
  }
  return files;
}

function privateEnvironment(root: string) {
  const env: Record<string, string> = {
    HOME: root,
    USERPROFILE: root,
    XDG_STATE_HOME: join(root, "state"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
    TMPDIR: root,
    TEMP: root,
    TMP: root,
    NPM_CONFIG_CACHE: join(root, "npm"),
    DO_NOT_TRACK: "1",
    DISABLE_TELEMETRY: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "https",
  };
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC"])
    if (process.env[key]) env[key] = process.env[key]!;
  return env;
}

// npm .cmd files cannot be executed directly by spawn without a shell.
export async function windowsManagerCommand(
  tool: string,
  args: readonly string[],
  directories = (process.env.PATH ?? "").split(delimiter),
) {
  requireSafe(tool === "skills" || tool === "npx");
  for (const dir of directories) {
    if (!isAbsolute(dir)) continue;
    const binary = join(dir, tool + ".exe");
    if ((await stat(binary))?.isFile())
      return { executable: binary, arguments: args };
    if (!(await stat(join(dir, tool + ".cmd")))?.isFile()) continue;
    const entry = join(
      dir,
      "node_modules",
      tool === "npx" ? "npm/bin/npx-cli.js" : "skills/bin/cli.mjs",
    );
    requireSafe((await stat(entry))?.isFile());
    return { executable: process.execPath, arguments: [entry, ...args] };
  }
  throw new Error("No supported Manager launcher");
}

async function stage(
  root: string,
  runner: ExecutionProcessRunner,
  tool: "skills" | "npx",
  item: Skill,
  project: boolean,
  targets: string[],
  commit: string,
) {
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const environment = privateEnvironment(root);
  const run = (args: string[]) =>
    runner.run({
      cwd: workspace,
      environment,
      isolatedEnvironment: true,
      command: {
        executable: tool,
        arguments:
          tool === "npx"
            ? ["--yes", temporarySkillsPackage.split(":")[1]!, ...args]
            : args,
      },
    });
  const probe = tool === "skills" ? await run(["--version"]) : null;
  requireSafe(!probe || probe.exitCode === 0);
  const version = probe?.stdout.trim() ?? VERCEL_SKILLS_PACKAGE_VERSION;
  requireSafe(
    version === VERCEL_SKILLS_PACKAGE_VERSION || version === "1.11.0",
  );
  const source = [item.source.repository, item.source.directory]
    .filter(Boolean)
    .join("/");
  const result = await run([
    "add",
    source + "#" + commit,
    "--skill",
    item.name,
    "--agent",
    ...targets,
    "--copy",
    "--yes",
    "--json",
    ...(project ? [] : ["--global"]),
    ...(version === "1.11.0"
      ? ["--no-config", ...(project ? ["--project"] : [])]
      : []),
  ]);
  requireSafe(result.exitCode === 0);
  const lock = await lockAt(
    project
      ? join(workspace, "skills-lock.json")
      : join(root, "state", "skills", ".skill-lock.json"),
  );
  requireSafe(lock && Object.keys(lock.skills).length === 1);
  const record = lock.skills[item.name];
  const expected = [item.source.directory, "SKILL.md"]
    .filter(Boolean)
    .join("/");
  requireSafe(
    isRecord(record) &&
      record.source === item.source.repository &&
      record.sourceType === "github" &&
      record.commit === commit &&
      record.ref === commit &&
      record.skillPath === expected,
  );
  const env = { homeDirectory: root, workspaceDirectory: workspace };
  const scope = project ? "project" : "global";
  const name = sanitizeInstallName(item.name);
  const paths = declaredVercelAgentPaths(scope, env, name);
  let content;
  for (const agent of targets) {
    const path =
      agent === "universal"
        ? vercelCanonicalPath(scope, env, name)
        : paths.find((p) => p.agentId === agent)!.path;
    const files = await safeTree(path);
    requireSafe(files.has("SKILL.md"));
    const meta = await readSkillMetadata(join(path, "SKILL.md"), "");
    requireSafe(meta.status === "active" && meta.skill.name === item.name);
    requireSafe(!content || isDeepStrictEqual(content, files));
    content = files;
  }
  requireSafe(content);
  return { lock, content };
}

export async function installCatalogSkill(
  options: CatalogDestinationOptions,
  runner: ExecutionProcessRunner,
  item: Skill,
  project: boolean,
  targets: string[],
  commit: string,
  recheck: () => Promise<void>,
  catalogPath: string,
  manager: "skills" | "npx",
) {
  const local = await catalogDestinations(options);
  requireSafe(local.skills === manager);
  const paths = new Map(
    targets.map((t) => {
      const d = local.skill(item.name, project, t)!;
      return [d.path, d] as const;
    }),
  );
  const lock = paths.values().next().value!.lock;
  requireSafe(pathKey(lock) !== catalogPath);
  const before = await lockAt(lock);
  const name = sanitizeInstallName(item.name);
  requireSafe(
    !before ||
      !Object.keys(before.skills).some((k) => sanitizeInstallName(k) === name),
  );
  const scope = project ? "project" : "global";
  const all = [
    ...declaredVercelAgentPaths(scope, options.environment, name),
    ...vercelLegacyAgentPaths(scope, options.environment, name),
  ];
  async function validate() {
    await recheck();
    for (const { path } of all) {
      // A dangling link could become a new, unintended reader.
      if ((await stat(path))?.isSymbolicLink()) {
        const target = pathKey(resolve(dirname(path), await readlink(path)));
        for (const dest of paths.keys())
          requireSafe(
            target !== pathKey(dest) && !target.startsWith(pathKey(dest) + sep),
          );
      }
    }
    requireSafe(isDeepStrictEqual(before, await lockAt(lock)));
  }
  await validate();
  const root = await mkdtemp(join(await realpath(tmpdir()), "lampwright-"));
  const staged = await stage(
    root,
    runner,
    local.skills,
    item,
    project,
    targets,
    commit,
  ).finally(() => rm(root, { recursive: true, force: true }));
  const expected = before
    ? { ...before, skills: { ...before.skills, ...staged.lock.skills } }
    : staged.lock;
  const permitted = async (path: string, directory = false) => {
    requireSafe(
      (await inspectGitProtection(path, false, options.runner, directory))
        .kind !== "protected",
    );
  };
  const ensureParent = async (path: string): Promise<void> => {
    const parent = dirname(path);
    if (!(await stat(parent))) {
      await ensureParent(parent);
      await permitted(parent, true);
      await mkdir(parent);
    }
    requireSafe(
      (await lstat(parent)).isDirectory() &&
        pathKey(await realpath(parent)) === pathKey(parent),
    );
  };
  // A project often ignores only the lock itself and the Skill tree.
  // Stage the replacement in an ignored peer directory on the same device.
  let temp = lock;
  if (before) {
    const name = "." + randomUUID() + ".json";
    const parents = new Set([
      dirname(lock),
      ...[...paths.keys()].map((path) => dirname(path)),
    ]);
    for (const parent of parents) {
      const candidate = join(parent, name);
      if (
        (await inspectGitProtection(candidate, false, options.runner)).kind !==
        "protected"
      ) {
        temp = candidate;
        break;
      }
    }
    requireSafe(temp !== lock);
  }
  await validate();
  await permitted(temp);
  for (const dest of paths.keys())
    for (const relative of staged.content.keys())
      await permitted(join(dest, relative));
  await ensureParent(lock);
  await ensureParent(temp);
  requireSafe(
    (await lstat(dirname(temp))).dev === (await lstat(dirname(lock))).dev,
  );
  let created = false;
  try {
    const mode = before ? (await lstat(lock)).mode & 0o777 : 0o600;
    if (before) {
      await writeFile(temp, JSON.stringify(expected, null, 2) + "\n", {
        flag: "wx",
        mode,
      });
      created = true;
    }
    for (const path of paths.keys()) {
      await ensureParent(path);
      await permitted(path, true);
      await mkdir(path);
      for (const [relative, { bytes, mode }] of staged.content) {
        const file = join(path, relative);
        await ensureParent(file);
        await permitted(file);
        await writeFile(file, bytes, { flag: "wx", mode });
      }
    }
    await permitted(lock);
    requireSafe(isDeepStrictEqual(before, await lockAt(lock)));
    if (created) {
      requireSafe(isDeepStrictEqual(expected, await lockAt(temp)));
      await rename(temp, lock);
      created = false;
    } else
      await writeFile(lock, JSON.stringify(expected, null, 2) + "\n", {
        flag: "wx",
        mode,
      });
    requireSafe(isDeepStrictEqual(expected, await lockAt(lock)));
    for (const path of paths.keys()) {
      const actual = await safeTree(path);
      requireSafe(actual.size === staged.content.size);
      for (const [relative, file] of actual)
        requireSafe(file.bytes.equals(staged.content.get(relative)!.bytes));
    }
  } catch {
    throw new PartialCatalogWrite();
  } finally {
    if (created) await unlink(temp).catch(() => {});
  }
}

export class PartialCatalogWrite extends Error {}
