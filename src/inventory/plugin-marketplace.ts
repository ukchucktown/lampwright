import { isAbsolute, posix } from "node:path";

import type { PluginMarketplace, Scope } from "../model/types.js";
import { pathKey } from "./evidence.js";
import { stableId } from "./identity.js";

/** Use the declared repository and manifest entry, independent of checkout location. */
export function pluginMarketplace(
  name: string,
  source: string,
  pluginName: string,
  locator: string | null,
  scope: Scope,
  ownerScope?: string,
): PluginMarketplace {
  const identity = repositoryIdentity(source);
  const id = stableId("marketplace", identity);
  const repository = /^repo:github:([a-z0-9-]+\/[a-z0-9_][a-z0-9_.-]*)$/u.exec(
    locator ?? "",
  )?.[1];
  return {
    id,
    name,
    ...(repository ? { repository } : {}),
    scope,
    ...(ownerScope ? { ownerScope } : {}),
    pluginKey:
      locator === null
        ? null
        : stableId("marketplace-plugin", id, pluginName, locator),
  };
}

function repositoryIdentity(source: string): string {
  const github =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/i.exec(
      source,
    );
  const repository = github?.[1]?.replace(/\.git$/i, "").toLowerCase();
  return repository
    ? `github:${repository}`
    : isAbsolute(source)
      ? pathKey(source)
      : source;
}

export function localPluginLocator(path: string): string {
  return "path:" + (posix.normalize(path).replace(/\/$/, "") || ".");
}

/** Local manifests use different spellings for equivalent external Git sources. */
export function externalPluginLocator(source: unknown): string | null {
  if (!source || typeof source !== "object") return null;
  const spec = source as Record<string, unknown>;
  const kind = spec.source;
  if (
    kind === "github" &&
    typeof spec.repo === "string" &&
    /^[\w.-]+\/[\w.-]+$/.test(spec.repo)
  ) {
    return "repo:" + repositoryIdentity("https://github.com/" + spec.repo);
  }
  if (
    (kind === "git" || kind === "url" || kind === "git-subdir") &&
    typeof spec.url === "string"
  ) {
    if (!/^(?:https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(spec.url)) return null;
    if (
      typeof spec.path === "string" &&
      (isAbsolute(spec.path) ||
        spec.path.includes("\\") ||
        spec.path.split("/").includes(".."))
    )
      return null;
    const subdir =
      typeof spec.path === "string"
        ? posix.normalize(spec.path).replace(/\/$/, "")
        : "";
    if (kind === "git-subdir" && !subdir) return null;
    return (
      "repo:" +
      repositoryIdentity(spec.url) +
      (subdir && subdir !== "." ? "#" + subdir : "")
    );
  }
  if (
    kind === "npm" &&
    typeof spec.package === "string" &&
    /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(spec.package) &&
    (spec.registry === undefined || typeof spec.registry === "string")
  )
    return "npm:" + JSON.stringify([spec.registry ?? null, spec.package]);
  return null;
}

/** Credentials and query parameters in a Git remote do not belong in a reviewed plan. */
export function displayMarketplaceSource(source: string): string {
  try {
    const url = new URL(source);
    if (url.username || url.password || url.search || url.hash) {
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return url.toString();
    }
  } catch {
    /* Local paths and SSH shorthand are already displayable. */
  }
  return source;
}
