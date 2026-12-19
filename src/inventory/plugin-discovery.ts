import { compareText } from "../model/order.js";

import { constants } from "node:fs";
import {
  access,
  lstat,
  readlink,
  realpath,
  stat,
  readdir,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep, isAbsolute } from "node:path";
import { type ParseError, parseTree } from "jsonc-parser";
import { parseWindowsReparseKind } from "../filesystem/windows-reparse.js";
import type {
  ArtifactLocation,
  ProtectionStatus,
  Installation,
  InstallationId,
  FindingId,
  NonInstallationFinding,
  PluginResource,
  StrongIdentityEvidence,
  Scope,
  JsonObject,
} from "../model/types.js";
import {
  readStableRegularFile,
  hasDuplicateKeys,
  pathKey,
} from "./evidence.js";
import { inspectGitProtection } from "./git-protection.js";
import { skillHints, stableId } from "./identity.js";
import { hashSkillDirectory } from "./content-hash.js";
import { readSkillMetadata } from "./metadata.js";
import type { InventoryCommandRunner } from "./types.js";

export async function artifactLocation(
  path: string,
  commandRunner: InventoryCommandRunner,
  mode: "directory" | "directory-link" | "file-or-directory" = "directory",
): Promise<ArtifactLocation | null> {
  const pathStats = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (pathStats === null) return null;
  if (pathStats.isSymbolicLink()) {
    const target = await readlink(path);
    const followed = await stat(path).catch(() => null);
    const kind = await linkArtifactType(path, target, commandRunner);
    return {
      path,
      canonicalPath:
        followed === null ||
        (mode === "directory-link" && !followed.isDirectory())
          ? null
          : await realpath(path),
      artifactType: {
        kind,
        target,
        broken: followed === null,
      },
    };
  }
  if (pathStats.isDirectory()) {
    return {
      path,
      canonicalPath: await realpath(path),
      artifactType: { kind: "directory" },
    };
  }
  if (mode === "file-or-directory" && pathStats.isFile()) {
    return {
      path,
      canonicalPath: await realpath(path),
      artifactType: { kind: "file" },
    };
  }
  return null;
}

async function linkArtifactType(
  path: string,
  target: string,
  commandRunner: InventoryCommandRunner,
): Promise<"symbolic-link" | "junction"> {
  if (process.platform !== "win32") return "symbolic-link";
  const result = await commandRunner.run({
    executable: "fsutil",
    arguments: ["reparsepoint", "query", path],
  });
  if (result.exitCode === 0) {
    return parseWindowsReparseKind(result.stdout) ?? "symbolic-link";
  }
  return target.startsWith("\\\\?\\") || target.startsWith("\\??\\")
    ? "junction"
    : "symbolic-link";
}

export async function protectionFor(
  location: ArtifactLocation,
  commandRunner: InventoryCommandRunner,
  absent = false,
  followLinks = false,
): Promise<ProtectionStatus> {
  const writablePath =
    absent || (followLinks ? isBroken(location) : isLink(location))
      ? await nearestExistingAncestor(dirname(location.path))
      : location.path;
  const filesystem = await access(writablePath, constants.W_OK)
    .then(() => ({ kind: "writable" as const }))
    .catch(() => ({
      kind: "read-only" as const,
      reason: "filesystem denied write access",
    }));
  return {
    git: await inspectGitProtection(
      location.path,
      location.artifactType.kind === "directory",
      commandRunner,
    ),
    system: { kind: "none" },
    filesystem,
  };
}

async function nearestExistingAncestor(path: string): Promise<string> {
  let candidate = path;
  while (true) {
    try {
      await lstat(candidate);
      return candidate;
    } catch (error: unknown) {
      if (!isMissing(error)) return candidate;
    }
    const parent = dirname(candidate);
    if (parent === candidate) return candidate;
    candidate = parent;
  }
}

export function pathIsWithin(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath);
  return (
    relativePath.length === 0 ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

export function isBroken(location: ArtifactLocation): boolean {
  return (
    (location.artifactType.kind === "symbolic-link" ||
      location.artifactType.kind === "junction") &&
    location.artifactType.broken
  );
}

export function isLink(location: ArtifactLocation): boolean {
  return (
    location.artifactType.kind === "symbolic-link" ||
    location.artifactType.kind === "junction"
  );
}

export function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { readonly code?: unknown }).code === "ENOENT" ||
      (error as { readonly code?: unknown }).code === "ENOTDIR")
  );
}

async function modificationTime(path: string): Promise<string | null> {
  const stats = await lstat(path).catch(() => null);
  return stats === null || !Number.isFinite(stats.mtimeMs)
    ? null
    : stats.mtime.toISOString();
}

export function compareInstallation(
  left: Installation,
  right: Installation,
): number {
  return compareText(left.location.path, right.location.path);
}

export function resolvesOutsideRoot(
  root: ArtifactLocation | null,
  artifact: ArtifactLocation,
): boolean {
  return (
    root?.canonicalPath !== null &&
    root?.canonicalPath !== undefined &&
    artifact.canonicalPath !== null &&
    !pathIsWithin(root.canonicalPath, artifact.canonicalPath)
  );
}

export function portableRelativePath(
  rootPath: string,
  artifactPath: string,
): string {
  return relative(rootPath, artifactPath).split(sep).join("/");
}

export function absentDirectoryLocation(path: string): ArtifactLocation {
  return {
    path,
    canonicalPath: null,
    artifactType: { kind: "directory" },
  };
}

export interface ManifestComponent {
  readonly kind: PluginResource["kind"];
  readonly id: string;
  readonly relativePath: string | null;
}

export interface StableJsonDocument {
  readonly path: string;
  readonly bytes: Buffer;
  readonly value: unknown;
  readonly location: ArtifactLocation;
  readonly protection: ProtectionStatus;
}

type JsonReadResult =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid"; readonly path: string }
  | { readonly kind: "valid"; readonly document: StableJsonDocument };

export const jsonDocuments = Symbol("Stable JSON documents");
export function readStableJson(
  path: string,
  runner: InventoryCommandRunner & {
    [jsonDocuments]?: Map<string, Promise<JsonReadResult>>;
  },
): Promise<JsonReadResult> {
  const cache = runner[jsonDocuments];
  const known = cache?.get(path);
  if (known) return known;
  const pending = readJsonDocument(path, runner);
  cache?.set(path, pending);
  return pending;
}

async function readJsonDocument(
  path: string,
  commandRunner: InventoryCommandRunner,
): Promise<JsonReadResult> {
  const initialStats = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (initialStats === null) return { kind: "absent" };
  const file = await readStableRegularFile(path, initialStats);
  if (file === null) return { kind: "invalid", path };
  const value = parseManifestJson(file.bytes);
  if (value === undefined) return { kind: "invalid", path };
  const location: ArtifactLocation = {
    path,
    canonicalPath: file.canonicalPath,
    artifactType: { kind: "file" },
  };
  return {
    kind: "valid",
    document: {
      path,
      bytes: file.bytes,
      value,
      location,
      protection: await protectionFor(location, commandRunner),
    },
  };
}

export async function directSkillDirectories(
  root: string,
  requireRegular = false,
): Promise<readonly string[]> {
  const rootStats = await lstat(root).catch(() => null);
  if (rootStats === null) return [];
  const direct = await lstat(join(root, "SKILL.md")).catch(() => null);
  if (direct && (!requireRegular || direct.isFile())) {
    return [root];
  }
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map(async (entry) => {
        const path = join(root, entry.name);
        return (await lstat(join(path, "SKILL.md")).catch(() => null)) === null
          ? null
          : path;
      }),
  );
  return candidates.filter((path): path is string => path !== null);
}

export async function componentResources(
  components: readonly ManifestComponent[],
  document: Pick<StableJsonDocument, "location" | "protection"> | null,
  commandRunner: InventoryCommandRunner,
  resolvePath: (relativePath: string) => string | null,
): Promise<PluginResource[]> {
  const seen = new Set<string>();
  const resources = await Promise.all(
    components.map(
      async ({ kind, id, relativePath }): Promise<PluginResource | null> => {
        if (relativePath === null)
          return document === null
            ? null
            : {
                kind,
                id,
                location: document.location,
                protection: document.protection,
                cleanupId: null,
              };
        const path = resolvePath(relativePath);
        if (path === null) return null;
        const key = pathKey(path);
        if (seen.has(key)) return null;
        seen.add(key);
        const location = await artifactLocation(
          path,
          commandRunner,
          "file-or-directory",
        );
        return location === null
          ? null
          : {
              kind,
              id,
              location,
              protection: await protectionFor(location, commandRunner),
              cleanupId: null,
            };
      },
    ),
  );
  return resources.filter((resource) => resource !== null);
}

export function addPathComponents(
  components: ManifestComponent[],
  kind: PluginResource["kind"],
  id: string,
  paths: readonly string[],
): void {
  for (const [index, relativePath] of paths.entries()) {
    components.push({
      kind,
      id: paths.length === 1 ? id : `${id}-${String(index + 1)}`,
      relativePath,
    });
  }
}

export function parseManifestJson(bytes: Buffer, fatal = true): unknown {
  try {
    const text = fatal
      ? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      : bytes.toString("utf8");
    const value: unknown = JSON.parse(text);
    const errors: ParseError[] = [];
    const tree = parseTree(text, errors, {
      allowTrailingComma: false,
      disallowComments: true,
    });
    if (tree && !errors.length && !hasDuplicateKeys(tree)) return value;
  } catch {
    return undefined;
  }
  return undefined;
}

export async function sourceFinding(input: {
  readonly path: string;
  readonly agentId: "codex" | "claude-code";
  readonly adapterId: string;
  readonly location: ArtifactLocation;
  readonly sourceId: string;
  readonly sourceRoot: string;
  readonly classification: "source-artifact" | "cache-or-vendor-artifact";
  readonly scope: Scope;
  readonly state?: string;
  readonly commandRunner: InventoryCommandRunner;
  readonly readMetadata?: boolean;
  readonly fallbackName?: string;
}): Promise<NonInstallationFinding> {
  const { agentId, adapterId } = input;
  const fallbackName = input.fallbackName ?? basename(input.path);
  const metadata =
    isBroken(input.location) || input.readMetadata === false
      ? null
      : await readSkillMetadata(join(input.path, "SKILL.md"), fallbackName);
  const name = metadata?.skill.name ?? fallbackName;
  return {
    id: stableId(
      "finding",
      adapterId,
      input.classification,
      ...(agentId === "codex" ? [input.sourceId] : []),
      pathKey(input.path),
    ) as FindingId,
    classification: input.classification,
    skill: metadata?.skill ?? { name, description: null },
    identity: {
      strongEvidence: [],
      weakEvidence: [
        {
          strength: "weak",
          kind: "name",
          normalizedName: name.normalize("NFKC").toLowerCase(),
        },
      ],
    },
    source: { id: input.sourceId, url: null },
    plugin: null,
    manager: null,
    adapterId,
    agentId,
    scope: input.scope,
    location: input.location,
    contentHash: null,
    modifiedAt: await modificationTime(input.path),
    ownership: { kind: "unknown", confidence: "unknown" },
    protection: await protectionFor(input.location, input.commandRunner),
    tags: [agentId, "plugin", input.classification],
    metadata: {
      [agentId + "-plugin"]: {
        state: input.state ?? input.classification,
        sourceRoot: input.sourceRoot,
        ...(agentId === "codex" ? { removalAuthority: false } : {}),
      },
    },
  };
}

export async function materializePluginSkill(input: {
  agentId: string;
  adapterId: string;
  pluginId: string;
  version: string | null;
  boundaryId: string;
  commandRunner: InventoryCommandRunner;
  scope: Scope;
  pluginRoot: string;
  skillPath: string;
  location: ArtifactLocation;
  reason: string;
  tag: string;
  pluginMetadata: JsonObject;
  manifest: {
    name: string | null;
    description: string | null;
    version: string | null;
  };
}): Promise<Installation> {
  const { agentId, adapterId } = input;
  const location = input.location;
  const protection = await protectionFor(location, input.commandRunner);
  const fallbackName = basename(input.skillPath);
  const metadata = isBroken(location)
    ? null
    : await readSkillMetadata(join(input.skillPath, "SKILL.md"), fallbackName);
  const contentHash =
    location.artifactType.kind === "directory"
      ? await hashSkillDirectory(input.skillPath, [], metadata?.bytes).catch(
          () => null,
        )
      : null;
  const skillName = metadata?.skill.name ?? fallbackName;
  const skillId = portableRelativePath(input.pluginRoot, input.skillPath);
  const strongEvidence: StrongIdentityEvidence[] = [
    {
      strength: "strong",
      kind: "plugin",
      pluginId: input.pluginId,
      skillId,
    },
  ];
  const weakEvidence = skillHints(skillName, contentHash);
  return {
    id: stableId(
      "installation",
      adapterId,
      input.boundaryId,
      skillId,
    ) as InstallationId,
    classification: "managed-plugin-resource",
    status: isBroken(location) ? "broken" : (metadata?.status ?? "unresolved"),
    skill: metadata?.skill ?? { name: skillName, description: null },
    identity: { strongEvidence, weakEvidence },
    source: { id: input.pluginId, url: null },
    plugin: {
      id: input.pluginId,
      version: input.version,
    },
    manager: null,
    adapterId,
    pluginBoundaryId: input.boundaryId,
    agentId,
    exposedTo: [agentId],
    harnessExposures: [],
    suspension: {
      kind: "unavailable",
      reason: "Plugin-owned Skills cannot be suspended independently",
    },
    scope: input.scope,
    location,
    contentHash,
    modifiedAt: await modificationTime(input.skillPath),
    ownership: {
      kind: "plugin",
      pluginId: input.pluginId,
      independentlySelectable: false,
      confidence: "declared",
    },
    protection,
    update: {
      kind: "unsupported",
      reason:
        "Plugin-owned Skills update only through their complete Plugin boundary",
    },
    removal: {
      managed: null,
      fallback: {
        kind: "unavailable",
        reason: input.reason,
      },
      primaryArtifactPresent: false,
      supplementalArtifacts: [],
      recordCleanups: [],
    },

    tags: [agentId, "plugin", input.tag],
    metadata: {
      ...metadata?.metadata,
      [agentId + "-plugin"]: {
        ...input.pluginMetadata,
        skillId,
        independentlySelectable: false,
        manifest: {
          name: input.manifest.name,
          description: input.manifest.description,
          version: input.manifest.version,
        },
      },
    },
  };
}
