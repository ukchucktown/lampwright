import { parse as parseToml } from "@iarna/toml";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../model/json.js";
import { hasCode } from "./agent-destination.js";
import { digest, pathKey, readStableRegularFile } from "./evidence.js";
import { parseManifestJson } from "./plugin-discovery.js";
import { codexMarketplaceRoot } from "./codex-plugins.js";
import { externalPluginLocator } from "./plugin-marketplace.js";

export async function marketplaceDocument(
  path: string,
  evidence?: Map<string, string>,
) {
  const stats = await lstat(path).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  });
  if (!stats) return null;
  const file = await readStableRegularFile(path, stats);
  if (!file || pathKey(file.canonicalPath) !== pathKey(path))
    throw new Error("Unsafe marketplace file");
  evidence?.set(path, digest(file.bytes).digest);
  const data: unknown = path.endsWith(".toml")
    ? parseToml(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes))
    : parseManifestJson(file.bytes);
  if (!isRecord(data)) throw new Error("Invalid marketplace file");
  return data;
}

export function declaredDependencies(value: unknown) {
  return (
    value !== undefined &&
    value !== null &&
    !(Array.isArray(value) && !value.length) &&
    !(isRecord(value) && !Object.keys(value).length)
  );
}

export function localRegistration(entry: unknown, root: string) {
  if (
    !isRecord(entry) ||
    !isRecord(entry.source) ||
    entry.source.source !== "directory" ||
    typeof entry.source.path !== "string"
  )
    return false;
  return (
    pathKey(entry.source.path) === pathKey(root) &&
    typeof entry.installLocation === "string" &&
    pathKey(entry.installLocation) === pathKey(root)
  );
}

// A registered marketplace can describe a Plugin even when no copy is installed.
export function inspectCatalogMarketplace(
  claude: string,
  codex: string,
  safeDocument: (path: string) => Promise<boolean>,
  evidence: Map<string, string>,
) {
  const cache = new Map<string, ReturnType<typeof marketplaceDocument>>();
  function read(path: string) {
    const entry = cache.get(path) ?? marketplaceDocument(path, evidence);
    cache.set(path, entry);
    return entry;
  }
  return async function inspect(
    target: string,
    market: string,
    name: string,
    repository: string,
    pin: string | null = null,
  ) {
    const claudeRoot = join(claude, "plugins", "marketplaces", market);
    const registry = join(claude, "plugins", "known_marketplaces.json");
    try {
      const isCodex = target === "codex";
      const config = isCodex ? await read(join(codex, "config.toml")) : null;
      if (
        config?.plugins !== undefined &&
        (!isRecord(config.plugins) ||
          Object.hasOwn(config.plugins, name + "@" + market))
      )
        return "destination-conflict";
      // A Codex registration describes a local path even when Claude owns
      // that directory as a remote checkout. Only a local owner can extend it.
      const claudeRecords = await read(registry);
      if (
        (isCodex || target === "antigravity") &&
        claudeRecords &&
        Object.hasOwn(claudeRecords, market) &&
        !localRegistration(claudeRecords[market], claudeRoot)
      )
        return "remote-marketplace";
      const records = isCodex ? config?.marketplaces : claudeRecords;
      if (records != null && !isRecord(records)) return "marketplace-conflict";
      const entry =
        records && Object.hasOwn(records, market) ? records[market] : undefined;
      if (entry !== undefined && !isRecord(entry))
        return "marketplace-conflict";
      if (isCodex && entry && entry.source_type !== "local")
        return "remote-marketplace";
      const root =
        isCodex && entry
          ? codexMarketplaceRoot(codex, market, entry)
          : claudeRoot;
      if (
        !root ||
        (!isCodex &&
          entry &&
          (!entry.installLocation ||
            typeof entry.installLocation !== "string" ||
            pathKey(entry.installLocation) !== pathKey(root)))
      )
        return "marketplace-conflict";
      if (isCodex && pathKey(root) !== pathKey(claudeRoot))
        return "marketplace-conflict";
      const path = join(root, ".claude-plugin", "marketplace.json");
      if (isCodex) {
        const native = join(root, ".agents", "plugins", "marketplace.json");
        if (await read(native)) return "marketplace-conflict";
      }
      const manifest = await read(path);
      if (!manifest && entry) return "marketplace-conflict";
      if (
        !entry &&
        (target === "claude-code" || isCodex) &&
        manifest &&
        !(await safeDocument(path))
      )
        return "protected-destination";
      if (
        !isCodex &&
        entry &&
        (!isRecord(entry.source) ||
          !["github", "git", "url"].includes(String(entry.source.source))) &&
        !localRegistration(entry, root)
      )
        return "marketplace-conflict";
      if (!entry && target === "claude-code" && !(await safeDocument(registry)))
        return "protected-destination";
      if (manifest) {
        if (manifest.name !== market || !Array.isArray(manifest.plugins))
          return "marketplace-conflict";
        const matches = manifest.plugins.filter(
          (p) => isRecord(p) && p.name === name,
        );
        if (
          matches.length > 1 ||
          (matches.length === 1 &&
            externalPluginLocator(matches[0].source) !==
              "repo:github:" + repository)
        )
          return "marketplace-conflict";
        if (matches.length === 1) {
          if (
            pin &&
            (matches[0].source?.sha !== pin ||
              matches[0].source?.ref !== undefined)
          )
            return "pin-conflict";
          if (declaredDependencies(matches[0].dependencies))
            return "plugin-dependencies";
          return entry || target === "antigravity"
            ? []
            : ["register-marketplace"];
        }
        if (
          entry &&
          (isCodex
            ? entry.source_type !== "local"
            : !localRegistration(entry, root))
        )
          return "remote-marketplace";
      }
      if (!(await safeDocument(path))) return "protected-destination";
      return manifest
        ? [
            ...(!entry && target !== "antigravity"
              ? ["register-marketplace"]
              : []),
            "add-marketplace-entry",
          ]
        : target === "claude-code" || isCodex
          ? ["create-marketplace", "register-marketplace"]
          : ["create-marketplace"];
    } catch {
      return "marketplace-conflict";
    }
  };
}
