import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join, dirname } from "node:path";
import { lstat } from "node:fs/promises";
import { CLAUDE_CODE_EXECUTABLE } from "../adapter/built-ins.js";
import type { CatalogImportAssignment } from "../catalog/import.js";
import { claudeConfigRoot } from "../inventory/claude-code-plugins.js";
import {
  localRegistration,
  marketplaceDocument as read,
  declaredDependencies,
} from "../inventory/catalog-marketplace.js";
import { pathKey, readStableRegularFile } from "../inventory/evidence.js";
import type { CatalogDestinationOptions } from "../inventory/catalog-destination.js";
import { isRecord } from "../model/json.js";
import type { ExecutionProcessRunner } from "./types.js";
import type { claudeSource } from "./catalog-github.js";
import {
  checkPlugin,
  ensureMarketplaceEntry,
  type CatalogPlugin,
} from "./catalog-marketplace.js";

type Json = Record<string, unknown>;
function except(data: Json, key: string) {
  return Object.fromEntries(Object.entries(data).filter(([k]) => k !== key));
}
function table(value: unknown): Json {
  if (value === undefined) return {};
  checkPlugin(isRecord(value));
  return value;
}

export async function installClaudePlugin(
  item: CatalogPlugin,
  assignment: CatalogImportAssignment,
  commit: string,
  source: Awaited<ReturnType<typeof claudeSource>>,
  context: CatalogDestinationOptions,
  processRunner: ExecutionProcessRunner,
  recheck: (checkpoint?: boolean) => Promise<void>,
) {
  const { scope } = assignment;
  const { environment, runner } = context;
  const home = claudeConfigRoot(environment);
  const workspace = environment.workspaceDirectory;
  const market = item.source.marketplace!;
  const key = item.name + "@" + market;
  const plugins = join(home, "plugins");
  const root = join(plugins, "marketplaces", market);
  const manifest = join(root, ".claude-plugin", "marketplace.json");
  const known = join(plugins, "known_marketplaces.json");
  const installed = join(plugins, "installed_plugins.json");
  const settings =
    scope === "user"
      ? join(home, "settings.json")
      : join(workspace, ".claude", "settings.json");
  const invoke = async (...args: string[]) =>
    processRunner.run({
      command: {
        executable: CLAUDE_CODE_EXECUTABLE,
        arguments: ["plugin", ...args, "--scope", scope],
      },
      cwd: workspace,
      environment: {
        CLAUDE_CONFIG_DIR: home,
        DO_NOT_TRACK: "1",
        DISABLE_TELEMETRY: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  checkPlugin(
    !declaredDependencies(source.manifest?.dependencies) &&
      !declaredDependencies(source.root?.dependencies),
    "plugin-dependencies",
  );
  if (source.manifest)
    checkPlugin(source.manifest.name === item.name, "unsupported-source");
  const registrations = (await read(known)) ?? {};
  const entry = registrations[market];
  const registry = (await read(installed)) ?? { version: 2, plugins: {} };
  const copies = table(registry.plugins);
  const prior = copies[key] ?? [];
  checkPlugin(registry.version === 2 && Array.isArray(prior));
  const matches = (row: unknown) =>
    isRecord(row) &&
    row.scope === scope &&
    (scope === "user" ||
      (typeof row.projectPath === "string" &&
        pathKey(row.projectPath) === pathKey(workspace)));
  checkPlugin(
    !prior.some(matches) &&
      prior.every((r) => isRecord(r) && r.gitCommitSha === commit),
    "version-review-required",
  );
  let rules = (await read(settings)) ?? {};
  checkPlugin(
    table(rules.enabledPlugins)[key] === undefined,
    "source-conflict",
  );
  const registered = table(rules.extraKnownMarketplaces)[market];
  if (registered !== undefined)
    checkPlugin(
      isRecord(registered) &&
        localRegistration(
          { source: registered.source, installLocation: root },
          root,
        ),
    );
  await recheck();
  const definition = await ensureMarketplaceEntry(
    item,
    manifest,
    !entry || localRegistration(entry, root),
    commit,
    !source.manifest,
    source.main,
    runner,
  );
  const unchanged = async () =>
    checkPlugin(
      isDeepStrictEqual(definition, await read(manifest)),
      "destination-changed",
    );
  await recheck(true);
  let current = registrations;
  if (!entry) {
    await unchanged();
    const added = await invoke("marketplace", "add", root);
    checkPlugin(added.exitCode === 0, "registration-failed");
    current = (await read(known)) ?? {};
    const updated = (await read(settings)) ?? {};
    const declared = table(updated.extraKnownMarketplaces)[market];
    checkPlugin(
      localRegistration(current[market], root) &&
        isDeepStrictEqual(except(current, market), registrations) &&
        isRecord(declared) &&
        localRegistration(
          { source: declared.source, installLocation: root },
          root,
        ) &&
        isDeepStrictEqual(
          except(updated, "extraKnownMarketplaces"),
          except(rules, "extraKnownMarketplaces"),
        ) &&
        isDeepStrictEqual(
          except(table(updated.extraKnownMarketplaces), market),
          except(table(rules.extraKnownMarketplaces), market),
        ),
      "registration-unverified",
    );
    rules = updated;
    await recheck(true);
  }
  await unchanged();
  checkPlugin(
    isDeepStrictEqual(current, await read(known)) &&
      isDeepStrictEqual(rules, (await read(settings)) ?? {}) &&
      isDeepStrictEqual(
        registry,
        (await read(installed)) ?? { version: 2, plugins: {} },
      ),
    "destination-changed",
  );
  await recheck();
  const result = await invoke("install", key);
  if (result.exitCode !== 0) return false;
  await unchanged();
  const after = await read(installed);
  const finalRules = await read(settings);
  const settingsMap = table(finalRules?.enabledPlugins);
  const all = table(after?.plugins);
  const records = all[key];
  checkPlugin(
    after?.version === 2 &&
      Array.isArray(records) &&
      isDeepStrictEqual(except(all, key), except(copies, key)) &&
      isDeepStrictEqual(
        records.filter((r) => !matches(r)),
        prior,
      ) &&
      records.length === prior.length + 1,
    "verification-failed",
  );
  checkPlugin(
    finalRules &&
      typeof settingsMap[key] === "boolean" &&
      isDeepStrictEqual(
        except(settingsMap, key),
        table(rules.enabledPlugins),
      ) &&
      isDeepStrictEqual(
        except(finalRules, "enabledPlugins"),
        except(rules, "enabledPlugins"),
      ) &&
      isDeepStrictEqual(current, await read(known)),
    "verification-failed",
  );
  const record = records.find(matches);
  checkPlugin(
    isRecord(record) &&
      record.gitCommitSha === commit &&
      typeof record.installPath === "string" &&
      pathKey(dirname(record.installPath)) ===
        pathKey(join(plugins, "cache", market, item.name)),
    "verification-failed",
  );
  const cache = record.installPath;
  if (source.manifest) {
    const actual = await read(join(cache, ".claude-plugin", "plugin.json"));
    checkPlugin(
      actual &&
        actual.name === item.name &&
        isDeepStrictEqual(actual.skills, source.manifest.skills) &&
        (!source.manifest.version ||
          actual.version === source.manifest.version) &&
        !declaredDependencies(actual.dependencies),
      "verification-failed",
    );
  }
  for (const resource of source.resources) {
    const path = join(cache, resource.path);
    const file = await lstat(path)
      .then((stats) => readStableRegularFile(path, stats))
      .catch(() => null);
    checkPlugin(
      file && pathKey(file.canonicalPath) === pathKey(path),
      "verification-failed",
    );
    const hash = createHash("sha1")
      .update("blob " + file.bytes.length + "\0")
      .update(file.bytes)
      .digest("hex");
    checkPlugin(hash === resource.sha, "verification-failed");
  }
  return true;
}
