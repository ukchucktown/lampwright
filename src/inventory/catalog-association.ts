import { bindingsSchema, regularFile } from "./antigravity-source.js";
import {
  configSchema,
  importsSchema,
  parseRecord,
  pluginName,
} from "./antigravity-records.js";
import { join } from "node:path";
import type { InventoryScanEnvironment } from "./types.js";
import { lampwrightConfigDirectory } from "../preferences/themes.js";
import { claudeConfigRoot } from "./claude-code-plugins.js";
import {
  externalPluginLocator,
  pluginMarketplace,
} from "./plugin-marketplace.js";
import {
  localRegistration,
  marketplaceDocument,
} from "./catalog-marketplace.js";
import { isRecord } from "../model/json.js";

export function antigravityBindingsPath(environment: InventoryScanEnvironment) {
  const directory =
    environment.lampwrightConfigDirectory ??
    lampwrightConfigDirectory({
      homeDirectory: environment.homeDirectory,
      platform: process.platform,
      environment: {
        APPDATA: environment.agentProcessEnvironment?.APPDATA,
        LOCALAPPDATA: environment.agentProcessEnvironment?.LOCALAPPDATA,
        XDG_CONFIG_HOME: environment.configDirectory,
      },
    });
  return join(directory, "antigravity-updates.json");
}

export function associationPaths(
  environment: InventoryScanEnvironment,
  market: string,
) {
  const plugins = join(claudeConfigRoot(environment), "plugins");
  const root = join(plugins, "marketplaces", market);
  return {
    root,
    manifest: join(root, ".claude-plugin", "marketplace.json"),
    registry: join(plugins, "known_marketplaces.json"),
  };
}

/** Reconstruct a named binding from the current definition, even without a peer copy. */
export async function associationEvidence(
  environment: InventoryScanEnvironment,
  market: string,
  name: string,
  repository: string,
) {
  const { root, manifest, registry } = associationPaths(environment, market);
  const owner = await marketplaceDocument(registry);
  if (
    owner &&
    Object.hasOwn(owner, market) &&
    !localRegistration(owner[market], root)
  )
    return null;
  const definition = await marketplaceDocument(manifest);
  if (definition?.name !== market || !Array.isArray(definition.plugins))
    return null;
  const entries = definition.plugins.filter(
    (item) =>
      isRecord(item) &&
      typeof item.name === "string" &&
      item.name.toLowerCase() === name.toLowerCase(),
  );
  if (entries.length !== 1 || entries[0].name !== name) return null;
  const evidence = pluginMarketplace(
    market,
    root,
    name,
    externalPluginLocator(entries[0].source),
    { kind: "user" },
  );
  return evidence.pluginKey && evidence.repository === repository.toLowerCase()
    ? evidence
    : null;
}

export async function readBindings(path: string) {
  const file = await regularFile(path);
  return file
    ? parseRecord(file.bytes.toString("utf8"), bindingsSchema)
    : { version: 1 as const, plugins: [] };
}

/** A control record can survive a missing bundle. A native add must never overwrite it. */
export async function antigravityDestinationIssue(
  environment: InventoryScanEnvironment,
  name: string,
) {
  if (!pluginName.safeParse(name).success) return "unsupported-source" as const;
  const root = join(environment.homeDirectory, ".gemini", "config");
  const [bindings, settings, record] = await Promise.all([
    readBindings(antigravityBindingsPath(environment)),
    regularFile(join(root, "config.json")),
    regularFile(join(root, "import_manifest.json")),
  ]);
  const config = parseRecord(
    settings?.bytes.toString("utf8") ?? "{}",
    configSchema,
  );
  const imports = parseRecord(
    record?.bytes.toString("utf8") ?? "{}",
    importsSchema,
  );
  const matches = (value: string) => value.toLowerCase() === name.toLowerCase();
  if (!bindings || bindings.plugins.some((entry) => matches(entry.name)))
    return "association-conflict" as const;
  if (
    !config ||
    !imports ||
    Object.keys(config.plugins ?? {}).some(matches) ||
    imports.imports?.some((item) => matches(item.name))
  )
    return "destination-conflict" as const;
  return null;
}
