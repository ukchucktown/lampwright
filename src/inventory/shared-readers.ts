import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { GEMINI_CLI_EXECUTABLE } from "../adapter/built-ins.js";
import type { Installation } from "../model/types.js";
import { pathKey } from "./evidence.js";
import type { DiscoveryRoot, InventoryScanEnvironment } from "./types.js";

/** Probe once per scan. A shared directory cannot identify its readers. */
export async function sharedReaders(
  environment: InventoryScanEnvironment,
  executablePresent: (name: string) => Promise<boolean>,
) {
  const home = environment.homeDirectory;
  const google = join(home, ".gemini");
  const directory = async (path: string) =>
    (await lstat(path).catch(() => null))?.isDirectory() === true;
  const [codexExecutable, codexHome, gemini, app, cliHome, agy] =
    await Promise.all([
      executablePresent("codex").catch(() => false),
      directory(
        environment.agentHomeDirectories?.codex ?? join(home, ".codex"),
      ),
      executablePresent(GEMINI_CLI_EXECUTABLE).catch(() => false),
      directory(join(google, "antigravity")),
      directory(join(google, "antigravity-cli")),
      executablePresent("agy").catch(() => false),
    ]);
  const cli = cliHome || agy;
  const shared = [
    ...(codexExecutable || codexHome ? ["codex"] : []),
    ...(gemini ? ["gemini-cli"] : []),
  ];
  const user = join(home, ".agents", "skills");
  const workspace = join(environment.workspaceDirectory, ".agents", "skills");
  const config = join(google, "config", "skills");
  const legacy = join(google, "skills");
  const readers = new Map<string, string[]>([
    [pathKey(user), shared],
    [
      pathKey(workspace),
      [
        ...shared,
        ...(app ? ["antigravity"] : []),
        ...(cli ? ["antigravity-cli"] : []),
      ],
    ],
    [pathKey(config), ["antigravity", "antigravity-cli"]],
  ]);
  if (cli) readers.set(pathKey(legacy), ["antigravity-cli"]);
  const geminiHome = environment.agentHomeDirectories?.["gemini-cli"] ?? google;
  const cliOnly = cli && (!gemini || pathKey(geminiHome) !== pathKey(google));
  const roots: DiscoveryRoot[] = [
    { kind: "user", path: config, agentId: "antigravity", adapterId: null },
    {
      kind: "user",
      path: join(google, "antigravity-cli", "skills"),
      agentId: "antigravity-cli",
      adapterId: null,
    },
  ];
  if (cliOnly)
    roots.push({
      kind: "user",
      path: legacy,
      agentId: "antigravity-cli",
      adapterId: null,
    });

  function exposedTo(installation: Installation): readonly string[] {
    const agents = new Set(installation.exposedTo);
    // A lock-only record has an expected path, but no actual reader.
    if (installation.plugin !== null || agents.size === 0)
      return installation.exposedTo;
    const locations = [
      installation.location,
      ...(installation.removal.supplementalArtifacts ?? []).map(
        (item) => item.location,
      ),
    ];
    const parents = locations
      .filter((location) => location.canonicalPath !== null)
      .map((location) => pathKey(dirname(location.path)));
    // Vercel names the legacy destination after Gemini. Correct that label
    // before adding readers from other paths, regardless of artifact order.
    if (cliOnly && parents.includes(pathKey(legacy)))
      agents.delete("gemini-cli");
    for (const parent of parents) {
      const applicable = readers.get(parent);
      if (!applicable?.length) continue;
      agents.delete("agent-skills");
      for (const reader of applicable) agents.add(reader);
    }
    return [...agents];
  }
  return {
    gemini,
    antigravityOnlyRoot: cliOnly ? legacy : null,
    roots,
    exposedTo,
  };
}
