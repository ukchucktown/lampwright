import {
  antigravityBindingsPath,
  antigravityDestinationIssue,
} from "./catalog-association.js";
import { dirname, join } from "node:path";
import { access, lstat, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { sharedReaders } from "./shared-readers.js";
import {
  ANTIGRAVITY_EXECUTABLE,
  CLAUDE_CODE_EXECUTABLE,
  CODEX_EXECUTABLE,
  VERCEL_SKILLS_ADAPTER_HASH,
  VERCEL_SKILLS_EXECUTABLE,
  VERCEL_SKILLS_PACKAGE_NAME,
  VERCEL_SKILLS_PACKAGE_VERSION,
} from "../adapter/built-ins.js";
import { pathKey, readStableRegularFile, digest } from "./evidence.js";
import { inspectGitProtection } from "./git-protection.js";
import { hasCode } from "./agent-destination.js";
import type {
  InventoryCommandRunner,
  InventoryScanEnvironment,
} from "./types.js";
import {
  canonicalGlobalAgentIds,
  declaredVercelAgentPaths,
  detectedAgents,
  vercelCanonicalPath,
} from "./vercel-skills-paths.js";
import {
  vercelDestinationLock,
  globalLockCandidates,
  sanitizeInstallName,
  supportsPinnedPackage,
} from "./vercel-skills.js";
import { claudeConfigRoot } from "./claude-code-plugins.js";
import { codexHome } from "./codex-plugins.js";
import { inspectCatalogMarketplace } from "./catalog-marketplace.js";

export type CatalogDestinationOptions = {
  environment: InventoryScanEnvironment;
  runner: InventoryCommandRunner;
  executablePresent: (name: string) => Promise<boolean>;
};

const executables = new Map([
  ["claude-code", CLAUDE_CODE_EXECUTABLE],
  ["codex", CODEX_EXECUTABLE],
  ["antigravity", ANTIGRAVITY_EXECUTABLE],
]);
export const temporarySkillsPackage =
  "npx:" +
  VERCEL_SKILLS_PACKAGE_NAME +
  "@" +
  VERCEL_SKILLS_PACKAGE_VERSION +
  ":" +
  VERCEL_SKILLS_ADAPTER_HASH;

export async function catalogDestinations({
  environment,
  runner,
  executablePresent,
}: CatalogDestinationOptions) {
  const evidence = new Map<string, string>();
  const workspace = environment.workspaceDirectory;
  const validWorkspace = await lstat(workspace)
    .then(
      async (stats) =>
        stats.isDirectory() &&
        pathKey(await realpath(workspace)) === pathKey(workspace),
    )
    .catch(() => false);
  const paths = declaredVercelAgentPaths("global", environment, "probe");
  const detected = new Set(
    await detectedAgents(
      environment,
      new Map(paths.map((p) => [p.agentId, p])),
    ),
  );
  const sharedRoots = await sharedReaders(environment, executablePresent);
  // A shared .gemini home alone does not prove Gemini CLI reads Skills.
  detected.delete("gemini-cli");
  const tools = new Set<string>();
  for (const [agent, executable] of executables)
    if (await executablePresent(executable)) {
      tools.add(agent);
      if (agent === "antigravity") detected.add("antigravity-cli");
      else detected.add(agent);
    }
  const agents = new Set(detected);
  if (agents.has("antigravity-cli")) agents.add("antigravity");
  const skills = (await executablePresent(VERCEL_SKILLS_EXECUTABLE))
    ? "skills"
    : supportsPinnedPackage(environment.nodeVersion) &&
        (await executablePresent("npx"))
      ? "npx"
      : null;
  const globalReaders = new Set(canonicalGlobalAgentIds());
  const claude = claudeConfigRoot(environment);
  const codex = codexHome(environment);
  const agy = join(environment.homeDirectory, ".gemini", "config");
  const directory = (path: string) =>
    inspectDestination(path, true, runner, evidence);
  const documents = new Map<string, Promise<boolean>>();
  const safeDocument = (path: string) => {
    const existing = documents.get(path);
    if (existing) return existing;
    const result = inspectDestination(path, false, runner, evidence).then(
      (reason) => reason === null,
    );
    documents.set(path, result);
    return result;
  };
  const locks = new Map<boolean, ReturnType<typeof vercelDestinationLock>>();
  async function lockIssue(path: string, project: boolean) {
    if (!(await safeDocument(path))) return "protected-destination" as const;
    const result =
      locks.get(project) ?? vercelDestinationLock(environment, project);
    locks.set(project, result);
    return result;
  }
  function skill(name: string, project: boolean, target: string) {
    const scope = project ? "project" : "global";
    const sanitized = sanitizeInstallName(name);
    const shared = vercelCanonicalPath(scope, environment, sanitized);
    const paths = declaredVercelAgentPaths(scope, environment, sanitized);
    const effective = paths.map((p) => ({
      ...p,
      path: !project && globalReaders.has(p.agentId) ? shared : p.path,
    }));
    const path =
      target === "universal"
        ? shared
        : effective.find((p) => p.agentId === target)?.path;
    if (!path) return null;
    const readers = [
      ...new Set([
        ...effective
          .filter(
            (p) => detected.has(p.agentId) && pathKey(p.path) === pathKey(path),
          )
          .map((p) => p.agentId),
        ...sharedRoots.readersAt(dirname(path)),
      ]),
    ].sort();
    const lock = project
      ? join(environment.workspaceDirectory, "skills-lock.json")
      : globalLockCandidates(environment)[0]!.path;
    return { path, shared, lock, readers };
  }
  const pluginReaders = (target: string) =>
    target === "antigravity"
      ? ["antigravity", "antigravity-cli"].filter((a) => detected.has(a))
      : [target];
  async function plugin(
    name: string,
    market: string | undefined,
    target: string,
    project: boolean,
    sharedCache: boolean,
  ) {
    const base = target === "codex" ? codex : claude;
    const path =
      target === "antigravity"
        ? join(agy, "plugins", name)
        : join(base, "plugins", "cache", market!, name);
    const readers = pluginReaders(target);
    const controls =
      target === "codex"
        ? [join(codex, "config.toml")]
        : target === "antigravity"
          ? [join(agy, "config.json"), join(agy, "import_manifest.json")]
          : [
              join(claude, "plugins", "installed_plugins.json"),
              project
                ? join(
                    environment.workspaceDirectory,
                    ".claude",
                    "settings.json",
                  )
                : join(claude, "settings.json"),
            ];
    if (target === "antigravity") {
      controls.push(antigravityBindingsPath(environment));
      const issue = await antigravityDestinationIssue(environment, name).catch(
        () => "protected-destination" as const,
      );
      if (issue) return { path, readers, reason: issue };
    }
    for (const document of controls)
      if (!(await safeDocument(document)))
        return { path, readers, reason: "protected-destination" as const };
    return {
      path,
      readers,
      reason: sharedCache ? null : await directory(path),
    };
  }
  return {
    agents,
    tools,
    skills,
    validWorkspace,
    evidence,
    skill,
    plugin,
    pluginReaders,
    directory,
    lockIssue,
    marketplace: inspectCatalogMarketplace(
      claude,
      codex,
      safeDocument,
      evidence,
    ),
  };
}

async function inspectDestination(
  path: string,
  directory: boolean,
  runner: InventoryCommandRunner,
  evidence: Map<string, string>,
) {
  try {
    const absent = (error: unknown) => {
      if (!hasCode(error, "ENOENT")) throw error;
      return null;
    };
    const initial = await lstat(path).catch(absent);
    if (initial?.isSymbolicLink()) return "protected-destination" as const;
    if (initial && directory) return "destination-conflict" as const;
    if (initial) {
      if (
        !initial.isFile() ||
        initial.nlink !== 1 ||
        pathKey(await realpath(path)) !== pathKey(path)
      )
        return "protected-destination" as const;
      const file = await readStableRegularFile(path, initial);
      if (!file) return "protected-destination" as const;
      evidence.set(path, digest(file.bytes).digest);
      await access(path, constants.W_OK);
    }
    let parent = dirname(path);
    while (!(await lstat(parent).catch(absent))) {
      if (
        dirname(parent) === parent ||
        (await inspectGitProtection(parent, false, runner, true)).kind ===
          "protected"
      )
        return "protected-destination" as const;
      parent = dirname(parent);
    }
    if (
      !(await lstat(parent)).isDirectory() ||
      pathKey(await realpath(parent)) !== pathKey(parent)
    )
      return "protected-destination" as const;
    const stats = await lstat(parent);
    evidence.set(parent, [stats.dev, stats.ino].join(":"));
    await access(parent, constants.W_OK);
    return (await inspectGitProtection(path, false, runner, directory)).kind ===
      "protected"
      ? ("protected-destination" as const)
      : null;
  } catch {
    return "protected-destination" as const;
  }
}

export function offlineInventoryRunner(
  base: InventoryCommandRunner,
): InventoryCommandRunner {
  const runner: InventoryCommandRunner = {
    async run(command) {
      if (command.executable === "fsutil") return base.run(command);
      if (command.executable !== "git") return { exitCode: null, stdout: "" };
      return base.run({
        ...command,
        environment: {
          ...command.environment,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
        },
      });
    },
  };
  return runner;
}
