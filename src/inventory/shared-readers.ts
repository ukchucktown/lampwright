import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  ANTIGRAVITY_EXECUTABLE,
  CODEX_EXECUTABLE,
  GEMINI_CLI_EXECUTABLE,
} from "../adapter/built-ins.js";
import type { Installation, Scope } from "../model/types.js";
import { pathKey } from "./evidence.js";
import type { DiscoveryRoot, InventoryScanEnvironment } from "./types.js";

const genericAgentId = "agent-skills";
type ReaderScope = Extract<Scope, { kind: "user" | "workspace" }>;
interface SharedRoot {
  readonly path: string;
  readonly scope: ReaderScope;
  readonly agentId: string | null;
  readonly depth: "recursive" | "immediate";
  /** Additional readers beyond those already recorded by discovery or a Manager. */
  readonly additionalReaders: readonly string[];
  readonly excludeGemini?: boolean;
}
interface GeminiRoot {
  readonly path: string;
  readonly source: "gemini" | "agents";
  readonly scope: ReaderScope;
  readonly rank: number;
}
export interface GeminiDiscovery {
  readonly home: string;
  readonly managerAvailable: boolean;
  readonly skillRoots: readonly GeminiRoot[];
}

interface SharedReaders {
  readonly gemini: GeminiDiscovery;
  readonly roots: readonly DiscoveryRoot[];
  readonly codexRoot: DiscoveryRoot;
  immediateOnly(root: DiscoveryRoot): boolean;
  readersAt(directory: string): readonly string[];
  exposedTo(installation: Installation): readonly string[];
}

/** Probe once per scan. A shared directory cannot identify its readers. */
export async function sharedReaders(
  environment: InventoryScanEnvironment,
  executablePresent: (name: string) => Promise<boolean>,
): Promise<SharedReaders> {
  const home = environment.homeDirectory;
  const workspace = environment.workspaceDirectory;
  const google = join(home, ".gemini");
  const codexHome =
    environment.agentHomeDirectories?.codex ?? join(home, ".codex");
  const geminiHome = environment.agentHomeDirectories?.["gemini-cli"] ?? google;
  const directory = async (path: string) =>
    (await lstat(path).catch(() => null))?.isDirectory() === true;
  const [codexExecutable, codexDirectory, gemini, app, cliHome, agy] =
    await Promise.all([
      executablePresent(CODEX_EXECUTABLE).catch(() => false),
      directory(codexHome),
      executablePresent(GEMINI_CLI_EXECUTABLE).catch(() => false),
      directory(join(google, "antigravity")),
      directory(join(google, "antigravity-cli")),
      executablePresent(ANTIGRAVITY_EXECUTABLE).catch(() => false),
    ]);
  const cli = cliHome || agy;
  const shared = [
    ...(codexExecutable || codexDirectory ? ["codex"] : []),
    ...(gemini ? ["gemini-cli"] : []),
  ];
  const userScope = { kind: "user" } as const;
  const workspaceScope = {
    kind: "workspace",
    workspacePath: workspace,
  } as const;
  const user = { path: join(home, ".agents", "skills"), scope: userScope };
  const project = {
    path: join(workspace, ".agents", "skills"),
    scope: workspaceScope,
  };
  const legacy = join(google, "skills");
  const cliOnly = cli && (!gemini || pathKey(geminiHome) !== pathKey(google));
  // The workspace takes precedence when the scan runs from home.
  const locations = new Map<string, SharedRoot>();
  function add(location: SharedRoot) {
    locations.set(pathKey(location.path), location);
  }
  add({
    ...user,
    agentId: genericAgentId,
    depth: "recursive",
    additionalReaders: shared,
  });
  add({
    ...project,
    agentId: genericAgentId,
    depth: "recursive",
    additionalReaders: [
      ...shared,
      ...(app ? ["antigravity"] : []),
      ...(cli ? ["antigravity-cli"] : []),
    ],
  });
  add({
    path: join(google, "config", "skills"),
    scope: userScope,
    agentId: "antigravity",
    depth: "immediate",
    additionalReaders: ["antigravity", "antigravity-cli"],
  });
  add({
    path: join(google, "antigravity-cli", "skills"),
    scope: userScope,
    agentId: "antigravity-cli",
    depth: "immediate",
    additionalReaders: [],
  });
  // When both products use the legacy root, Gemini discovers the files.
  if (cli)
    add({
      path: legacy,
      scope: userScope,
      agentId: cliOnly ? "antigravity-cli" : null,
      depth: "immediate",
      additionalReaders: ["antigravity-cli"],
      excludeGemini: cliOnly,
    });

  const roots: DiscoveryRoot[] = [];
  for (const { scope, path, agentId } of locations.values()) {
    if (agentId !== null)
      roots.push({ ...scope, path, agentId, adapterId: null });
  }
  const codexRoot: DiscoveryRoot = {
    kind: "agent",
    path: join(codexHome, "skills"),
    agentId: "codex",
    adapterId: null,
  };
  function immediateOnly(root: DiscoveryRoot) {
    const location = locations.get(pathKey(root.path));
    return (
      root.adapterId === null &&
      location?.agentId !== null &&
      location?.depth === "immediate"
    );
  }

  // Keep Gemini's native locations even without its executable, except when
  // the default user path belongs only to Antigravity CLI.
  const geminiRoots = new Map<string, GeminiRoot>();
  function include(root: GeminiRoot) {
    if (root.source === "agents" && !gemini) return;
    const key = pathKey(root.path);
    if (locations.get(key)?.excludeGemini) return;
    geminiRoots.set(key, root);
  }
  include({
    path: join(geminiHome, "skills"),
    scope: userScope,
    source: "gemini",
    rank: 1,
  });
  include({ ...user, source: "agents", rank: 2 });
  include({
    path: join(workspace, ".gemini", "skills"),
    scope: workspaceScope,
    source: "gemini",
    rank: 3,
  });
  include({ ...project, source: "agents", rank: 4 });
  const geminiDiscovery: GeminiDiscovery = {
    home: geminiHome,
    managerAvailable: gemini,
    skillRoots: [...geminiRoots.values()].sort((a, b) => a.rank - b.rank),
  };

  function exposedTo(installation: Installation): readonly string[] {
    const agents = new Set(installation.exposedTo);
    // A lock-only record has an expected path, but no actual reader.
    if (installation.plugin !== null || agents.size === 0)
      return installation.exposedTo;
    const artifacts = [
      installation.location,
      ...(installation.removal.supplementalArtifacts ?? []).map(
        (item) => item.location,
      ),
    ];
    const parents = artifacts
      .filter((location) => location.canonicalPath !== null)
      .map((location) => pathKey(dirname(location.path)));
    // Vercel names the legacy destination after Gemini. Correct that label
    // before adding readers from other paths, regardless of artifact order.
    if (parents.some((key) => locations.get(key)?.excludeGemini))
      agents.delete("gemini-cli");
    for (const parent of parents) {
      const applicable = locations.get(parent)?.additionalReaders;
      if (applicable?.length) {
        agents.delete(genericAgentId);
        for (const reader of applicable) agents.add(reader);
      }
    }
    return [...agents];
  }
  return {
    gemini: geminiDiscovery,
    roots,
    codexRoot,
    readersAt(directory) {
      return locations.get(pathKey(directory))?.additionalReaders ?? [];
    },
    immediateOnly,
    exposedTo,
  };
}
