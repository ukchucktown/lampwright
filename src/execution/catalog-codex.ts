import { dirname, join } from "node:path";
import { lstat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { CODEX_EXECUTABLE } from "../adapter/built-ins.js";
import type { CatalogImportAssignment } from "../catalog/import.js";
import type { CatalogDestinationOptions } from "../inventory/catalog-destination.js";
import {
  marketplaceDocument as read,
  localRegistration,
  declaredDependencies,
} from "../inventory/catalog-marketplace.js";
import { claudeConfigRoot } from "../inventory/claude-code-plugins.js";
import {
  codexHome,
  agentPluginSchema,
  readPluginManifest,
  supplementalConfigIssue,
} from "../inventory/codex-plugins.js";
import {
  directClone,
  catalogCheckoutCommit,
} from "../inventory/codex-direct.js";
import { hasCode } from "../inventory/agent-destination.js";
import { digest, pathKey } from "../inventory/evidence.js";
import { isRecord } from "../model/json.js";
import { parseManifestJson } from "../inventory/plugin-discovery.js";
import {
  checkPlugin,
  ensureMarketplaceEntry,
  ensureDirectory,
  verifyPluginResources,
  type CatalogPlugin,
} from "./catalog-marketplace.js";
import type { pluginSource } from "./catalog-github.js";
import type { ExecutionProcessRunner } from "./types.js";

function table(value: unknown) {
  if (value === undefined) return {};
  checkPlugin(isRecord(value));
  return value;
}

// Compare parsed TOML, allowing only the one named table that this step owns.
function without(
  config: Record<string, unknown>,
  section: string,
  name: string,
) {
  const copy = { ...config };
  const values = { ...table(copy[section]) };
  delete values[name];
  if (Object.keys(values).length) copy[section] = values;
  else delete copy[section];
  return copy;
}

async function missing(path: string) {
  return lstat(path).then(
    () => false,
    (err: unknown) => hasCode(err, "ENOENT"),
  );
}

export async function installCodexPlugin(
  item: CatalogPlugin,
  assignment: CatalogImportAssignment,
  commit: string,
  source: Awaited<ReturnType<typeof pluginSource>>,
  context: CatalogDestinationOptions,
  processRunner: ExecutionProcessRunner,
  recheck: (checkpoint?: boolean) => Promise<void>,
) {
  const { environment, runner } = context;
  const market = item.source.marketplace!;
  const name = item.name;
  const key = name + "@" + market;
  const home = codexHome(environment);
  const configPath = join(home, "config.toml");
  const root = join(
    claudeConfigRoot(environment),
    "plugins",
    "marketplaces",
    market,
  );
  const manifest = join(root, ".claude-plugin", "marketplace.json");
  const registry = join(
    claudeConfigRoot(environment),
    "plugins",
    "known_marketplaces.json",
  );
  const owner = await read(registry);
  const sameOwner = async () => isDeepStrictEqual(owner, await read(registry));
  checkPlugin(
    !owner ||
      !Object.hasOwn(owner, market) ||
      localRegistration(owner[market], root),
    "remote-marketplace",
  );
  const shadow = join(root, ".agents", "plugins", "marketplace.json");
  const cache = join(home, "plugins", "cache", market, name);
  const origin = "https://github.com/" + item.source.repository + ".git";
  checkPlugin(
    assignment.scope === "user" &&
      (source.main || (item.revision && "commit" in item.revision)),
    "unsupported-codex-source",
  );
  checkPlugin(
    !declaredDependencies((source.codex ?? source.manifest)?.dependencies) &&
      !declaredDependencies(source.root?.dependencies),
    "plugin-dependencies",
  );
  // A recognized agent manifest takes precedence over a Codex overlay.
  const expected =
    source.root?.$schema === agentPluginSchema
      ? source.root
      : (source.codex ?? source.manifest ?? source.root);
  checkPlugin(expected && expected.name === name, "plugin-name-mismatch");
  let config = (await read(configPath)) ?? {};
  const registration = table(config.marketplaces)[market];
  const registered = (entry: unknown) =>
    isRecord(entry) &&
    entry.source_type === "local" &&
    typeof entry.source === "string" &&
    pathKey(entry.source) === pathKey(root);
  checkPlugin(registration === undefined || registered(registration));
  checkPlugin(
    !Object.hasOwn(table(config.plugins), key) && (await missing(cache)),
    "destination-conflict",
  );
  checkPlugin(await missing(shadow), "marketplace-conflict");
  if (!(await missing(home)))
    checkPlugin(
      !(await supplementalConfigIssue(environment, home)),
      "protected-destination",
    );
  await recheck();
  checkPlugin(await sameOwner(), "destination-changed");
  const definition = await ensureMarketplaceEntry(
    item,
    manifest,
    true,
    commit,
    !source.manifest,
    source.main,
    runner,
    "codex",
  );
  const entries = definition.plugins;
  checkPlugin(Array.isArray(entries));
  const listed = entries.filter(
    (p) =>
      isRecord(p) &&
      typeof p.name === "string" &&
      p.name.toLowerCase() === name.toLowerCase(),
  );
  checkPlugin(
    listed.length === 1 &&
      listed[0].source?.url === origin &&
      listed[0].source.source === "url",
    "unsupported-source",
  );
  await ensureDirectory(home, runner);
  await recheck(true);
  const unchanged = async () => {
    checkPlugin(
      (await sameOwner()) &&
        isDeepStrictEqual(definition, await read(manifest)) &&
        (await missing(shadow)) &&
        isDeepStrictEqual(config, (await read(configPath)) ?? {}) &&
        (await missing(cache)) &&
        !(await supplementalConfigIssue(environment, home)),
      "destination-changed",
    );
  };
  const run = async (...args: string[]) =>
    processRunner.run({
      cwd: home,
      environment: {
        CODEX_HOME: home,
        DO_NOT_TRACK: "1",
        DISABLE_TELEMETRY: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      command: {
        executable: CODEX_EXECUTABLE,
        arguments: ["plugin", ...args, "--json"],
      },
    });
  if (!registration) {
    await unchanged();
    const result = await run("marketplace", "add", root);
    checkPlugin(result.exitCode === 0, "registration-failed");
    const reply = parseManifestJson(Buffer.from(result.stdout));
    const after = await read(configPath);
    checkPlugin(
      isRecord(reply) &&
        reply.marketplaceName === market &&
        typeof reply.installedRoot === "string" &&
        pathKey(reply.installedRoot) === pathKey(root) &&
        after &&
        registered(table(after.marketplaces)[market]) &&
        isDeepStrictEqual(
          without(config, "marketplaces", market),
          without(after, "marketplaces", market),
        ),
      "registration-unverified",
    );
    config = after;
    await recheck(true);
  }
  await unchanged();
  await recheck();
  const result = await run("add", key);
  if (result.exitCode !== 0) return false;
  const reply = parseManifestJson(Buffer.from(result.stdout));
  const after = await read(configPath);
  checkPlugin(
    isRecord(reply) &&
      reply.name === name &&
      reply.marketplaceName === market &&
      reply.pluginId === key &&
      typeof reply.version === "string" &&
      typeof reply.installedPath === "string" &&
      pathKey(dirname(reply.installedPath)) === pathKey(cache) &&
      pathKey(join(cache, reply.version)) === pathKey(reply.installedPath),
    "verification-failed",
  );
  checkPlugin(
    after &&
      table(table(after.plugins)[key]).enabled === true &&
      isDeepStrictEqual(
        without(config, "plugins", key),
        without(after, "plugins", key),
      ) &&
      (await sameOwner()) &&
      isDeepStrictEqual(definition, await read(manifest)) &&
      (await missing(shadow)),
    "verification-failed",
  );
  if (item.revision) {
    checkPlugin(
      (await catalogCheckoutCommit(reply.installedPath, origin, runner).catch(
        () => null,
      )) === commit,
      "verification-failed",
    );
  } else {
    const clone = await directClone(
      reply.installedPath,
      origin,
      digest(Buffer.from(JSON.stringify(definition))).digest,
      digest(Buffer.from(JSON.stringify(after))).digest,
      runner,
    ).catch(() => null);
    checkPlugin(
      clone && typeof clone !== "string" && clone.head === commit,
      "verification-failed",
    );
  }
  const installed = await readPluginManifest(reply.installedPath, runner);
  checkPlugin(
    !installed.invalid &&
      installed.name === name &&
      (!expected.version ||
        (expected.version === reply.version &&
          expected.version === installed.version)) &&
      !declaredDependencies(installed.document?.value.dependencies),
    "verification-failed",
  );
  await verifyPluginResources(reply.installedPath, source.resources);
  return true;
}
