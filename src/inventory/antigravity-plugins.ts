import { constants } from "node:fs";
import { access, lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, posix, relative, sep } from "node:path";
import { z } from "zod";

import {
  ANTIGRAVITY_PLUGIN_ADAPTER_ID as adapterId,
  ANTIGRAVITY_EXECUTABLE,
} from "../adapter/built-ins.js";
import type {
  Installation,
  PluginBoundary,
  PluginResource,
  ProtectionStatus,
  Scope,
  PluginAvailability,
} from "../model/types.js";
import {
  configSchema,
  importsSchema,
  parseRecord,
  pluginName,
} from "./antigravity-records.js";
import { antigravityCheckout } from "./antigravity-checkout.js";
import { readAvailabilityDocument } from "./availability-evidence.js";
import { hashSkillDirectory } from "./content-hash.js";
import { pathKey, readStableRegularFile } from "./evidence.js";
import { inspectGitProtection } from "./git-protection.js";
import { stableId } from "./identity.js";
import type {
  DiscoveryRoot,
  InventoryScanEnvironment,
  InventoryCommandRunner,
} from "./types.js";

const exposedTo = ["antigravity", "antigravity-cli"];
const manifestSchema = z.looseObject({
  name: pluginName,
  version: z.string().trim().min(1).optional(),
  source: z.string().optional(),
});
const manifests = [
  "plugin.json",
  ".antigravity-plugin/plugin.json",
  ".gemini-plugin/plugin.json",
];
const fallback = {
  kind: "unavailable",
  reason: "Antigravity has no verified filesystem fallback for a Plugin",
} as const;

async function regularDirectory(path: string) {
  return (await lstat(path).catch(() => null))?.isDirectory() === true;
}

function publicSource(value: string | undefined) {
  if (!value) return null;
  if (/^[\w.-]+(?:\/[\w.-]+)*$/.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function resourceKind(path: string): PluginResource["kind"] {
  if (path.startsWith("agents/")) return "agent";
  if (path.startsWith("commands/")) return "command";
  if (path.startsWith("hooks/") || path === "hooks.json") return "hook";
  return path.endsWith(".json") ? "configuration" : "other";
}

async function hasManifest(root: string) {
  for (const file of manifests) {
    const path = join(root, file);
    if (
      (await regularDirectory(dirname(path))) &&
      (await lstat(path).catch(() => null))?.isFile()
    )
      return true;
  }
  return false;
}

async function requiresMcpSetup(path: string): Promise<boolean | null> {
  const file = await lstat(path)
    .then((stats) => readStableRegularFile(path, stats))
    .catch(() => null);
  if (!file) return null;
  const variables = z.union([
    z.array(z.unknown()),
    z.record(z.string(), z.unknown()),
  ]);
  const mcp = parseRecord(
    file.bytes.toString("utf8"),
    z.looseObject({
      mcpServers: z.record(
        z.string(),
        z.looseObject({ variables: variables.optional() }),
      ),
    }),
  );
  if (!mcp) return null;
  return Object.values(mcp.mcpServers).some(
    (server) => Object.keys(server.variables ?? {}).length > 0,
  );
}

/** Match portable manifest paths only against ordinary files already inside the bundle. */
function selectSkills(
  resources: readonly PluginResource[],
  declaration: unknown,
) {
  const files = resources.filter((resource) =>
    resource.id.endsWith("/SKILL.md"),
  );
  const byPath = new Map<string, PluginResource>();
  const categories = new Map<string, PluginResource[]>();
  for (const file of files) {
    const directory = posix.dirname(file.id);
    byPath.set(file.id, file);
    byPath.set(directory, file);
    const category = posix.dirname(directory);
    const children = categories.get(category) ?? [];
    children.push(file);
    categories.set(category, children);
  }
  const selected = new Set(categories.get("skills"));
  const entries: readonly unknown[] =
    declaration === undefined
      ? []
      : Array.isArray(declaration)
        ? declaration
        : [declaration];
  let valid = true;
  for (const entry of entries) {
    if (typeof entry !== "string" || /[\\:\p{Cc}]/u.test(entry)) {
      valid = false;
      continue;
    }
    const key = entry.replace(/^\.\//u, "").replace(/\/$/u, "");
    if (
      key
        .split("/")
        .some((part) => !part.trim() || part === "." || part === "..")
    ) {
      valid = false;
      continue;
    }
    const direct = byPath.get(key);
    if (direct) {
      selected.add(direct);
      continue;
    }
    const children = categories.get(key);
    if (!children) valid = false;
    else for (const child of children) selected.add(child);
  }
  return {
    valid,
    skills: files
      .filter((file) => selected.has(file))
      .map((file) => file.location!.path),
    resources: resources.filter((file) => !selected.has(file)),
  };
}

async function inspectBundle(root: string, runner: InventoryCommandRunner) {
  const resources: PluginResource[] = [];
  const hasGit = await lstat(join(root, ".git")).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
  );
  const cloneProtection = hasGit
    ? { kind: "protected" as const, worktreeRoot: root }
    : undefined;
  let unsafe = false;
  async function visit(path: string): Promise<void> {
    const key = relative(root, path).split(sep).join("/");
    const stats = await lstat(path);
    if (
      stats.isSymbolicLink() ||
      (!stats.isDirectory() && (!stats.isFile() || stats.nlink !== 1)) ||
      basename(path).toLowerCase() === ".git"
    ) {
      unsafe = true;
      return;
    }
    const protection: ProtectionStatus = {
      git:
        cloneProtection ??
        (await inspectGitProtection(path, stats.isDirectory(), runner)),
      system: { kind: "none" },
      filesystem: await access(path, constants.W_OK)
        .then(() => ({ kind: "writable" as const }))
        .catch(() => ({
          kind: "read-only" as const,
          reason: "Antigravity resource is not writable",
        })),
    };
    if (
      (!hasGit && protection.git.kind === "protected") ||
      protection.filesystem.kind !== "writable"
    )
      unsafe = true;
    if (stats.isDirectory()) {
      if (path === root)
        resources.push({
          id: "plugin-root",
          kind: "other",
          location: {
            path,
            canonicalPath: await realpath(path),
            artifactType: { kind: "directory" },
          },
          protection,
          cleanupId: null,
        });
      for (const entry of (await readdir(path)).sort())
        if (path !== root || entry !== ".git") await visit(join(path, entry));
    } else
      resources.push({
        id: key,
        kind: resourceKind(key),
        location: {
          path,
          canonicalPath: await realpath(path),
          artifactType: { kind: "file" },
        },
        protection,
        cleanupId: null,
      });
  }
  await visit(root).catch(() => {
    unsafe = true;
  });
  const documents = resources.filter((resource) =>
    manifests.includes(resource.id),
  );
  const path = documents[0]?.location?.path;
  const stable =
    path && documents.length === 1
      ? await lstat(path)
          .then((stats) => readStableRegularFile(path, stats))
          .catch(() => null)
      : null;
  const manifest = stable
    ? parseRecord(stable.bytes.toString("utf8"), manifestSchema)
    : null;
  const treeHash = unsafe
    ? null
    : await hashSkillDirectory(root, [".git"]).catch(() => null);
  const mcp = resources.find((item) => item.id === "mcp_config.json")?.location;
  const setup = mcp ? await requiresMcpSetup(mcp.path) : false;
  return {
    ...selectSkills(resources, manifest?.skills),
    hasGit,
    cloneProtection,
    manifest,
    treeHash,
    setup,
  };
}

type Document = Awaited<ReturnType<typeof readAvailabilityDocument>>;

function availability(
  document: Document,
  name: string,
  reason: string | null,
  requiresSetup: boolean,
): PluginAvailability {
  const config = document.unsafe
    ? null
    : parseRecord(document.text ?? "{}", configSchema);
  const enabled = config?.plugins?.[name]?.enabled ?? null;
  const mechanism = "antigravity-plugin-enabled";
  const protection = document.evidence.protection;
  const blocked =
    reason ??
    (config === null
      ? "Antigravity configuration is malformed or unsafe"
      : protection.git.kind === "protected" ||
          protection.filesystem.kind !== "writable"
        ? "Antigravity configuration is protected or read-only"
        : null);
  const operation = blocked
    ? { kind: "unavailable" as const, reason: blocked }
    : { kind: "available" as const };
  return {
    status:
      config === null
        ? "unresolved"
        : (enabled ?? !requiresSetup) === false
          ? "disabled"
          : "enabled",
    control: {
      kind: "native",
      mechanism,
      availability: {
        enable: requiresSetup
          ? {
              kind: "unavailable",
              reason:
                "Open /plugin in Antigravity to configure the required MCP variables before enabling this Plugin",
            }
          : operation,
        disable: operation,
      },
      selector: { kind: "plugin-id", value: name },
      layers: [
        {
          ...document.evidence,
          selectorValue:
            config === null
              ? null
              : { kind: mechanism, enabled, requiresSetup },
        },
      ],
      writableLayerPaths: [document.evidence.path],
    },
  };
}

export async function scanAntigravityPlugins(
  environment: InventoryScanEnvironment,
  runner: InventoryCommandRunner,
  executablePresent: (name: string) => Promise<boolean>,
  materialize: (
    root: Extract<DiscoveryRoot, { kind: "plugin" }>,
    file: string,
    cloneProtection?: ProtectionStatus["git"],
  ) => Promise<Installation>,
) {
  const home = join(environment.homeDirectory, ".gemini");
  const configRoot = join(home, "config");
  const workspace = join(environment.workspaceDirectory, ".agents");
  const roots: { path: string; scope: Scope }[] = [];
  if ((await regularDirectory(home)) && (await regularDirectory(configRoot)))
    roots.push({ path: join(configRoot, "plugins"), scope: { kind: "user" } });
  if (await regularDirectory(workspace))
    roots.push({
      path: join(workspace, "plugins"),
      scope: {
        kind: "workspace",
        workspacePath: environment.workspaceDirectory,
      },
    });
  const installations: Installation[] = [];
  const plugins: PluginBoundary[] = [];
  const bundles = [];
  for (const { path, scope } of roots) {
    if (!(await regularDirectory(path))) continue;
    for (const folder of (await readdir(path).catch(() => [])).sort()) {
      const root = join(path, folder);
      if (folder.startsWith(".") || !(await regularDirectory(root))) continue;
      if (!(await hasManifest(root))) continue;
      const bundle = await inspectBundle(root, runner);
      if (!bundle.resources.some((resource) => manifests.includes(resource.id)))
        continue;
      bundles.push({ ...bundle, root, scope, folder });
    }
  }
  if (!bundles.length) return { installations, plugins };
  const hasUser = bundles.some((bundle) => bundle.scope.kind === "user");
  const read = (name: string) =>
    readAvailabilityDocument(
      join(configRoot, name),
      "json",
      { kind: "user" },
      "user",
      true,
      runner,
    );
  const documents = hasUser
    ? await Promise.all([read("config.json"), read("import_manifest.json")])
    : null;
  const available =
    hasUser &&
    (await executablePresent(ANTIGRAVITY_EXECUTABLE).catch(() => false));
  for (const {
    root,
    manifest,
    folder,
    resources,
    skills,
    scope,
    treeHash: contentHash,
    hasGit,
    cloneProtection,
    valid,
    setup,
  } of bundles) {
    const name = manifest?.name ?? folder;
    if (!name.trim()) continue;
    const version = manifest?.version ?? null;
    const id = stableId("plugin-boundary", adapterId, pathKey(root));
    const duplicate = bundles.some(
      (other) =>
        other.root !== root &&
        [other.folder, other.manifest?.name].some(
          (value) => value?.toLowerCase() === name.toLowerCase(),
        ),
    );
    const user = scope.kind === "user" ? documents : null;
    const imports =
      user && !user[1].unsafe
        ? parseRecord(user[1].text ?? "{}", importsSchema)
        : null;
    const record = imports?.imports?.find((item) => item.name === name);
    const source = publicSource(record?.source ?? manifest?.source);
    const proof =
      hasGit &&
      contentHash &&
      manifest?.name === folder &&
      record?.source === "antigravity" &&
      !duplicate
        ? await antigravityCheckout(root, runner).catch(() => null)
        : null;
    const checkout = typeof proof === "string" ? null : proof;
    const checkoutIssue =
      hasGit && !checkout
        ? typeof proof === "string"
          ? proof
          : "Cannot verify the Antigravity checkout. Check its manifest, user import record, links and Git history."
        : null;
    const treeHash = hasGit && !checkout ? null : contentHash;
    const children: Installation[] = [];
    for (const file of skills) {
      const child = await materialize(
        {
          kind: "plugin",
          path: root,
          agentId: exposedTo[0]!,
          adapterId,
          scope,
          plugin: { id: name, version },
          independentlySelectable: false,
        },
        file,
        cloneProtection,
      ).catch(() => null);
      if (!child) continue;
      children.push({
        ...child,
        pluginBoundaryId: id,
        exposedTo,
        identity: {
          ...child.identity,
          strongEvidence: child.identity.strongEvidence.map((item) =>
            item.kind === "plugin" ? { ...item, pluginId: id } : item,
          ),
        },
        removal: { ...child.removal, fallback },
      });
    }
    const invalid =
      !manifest ||
      setup === null ||
      !valid ||
      manifest.permissions !== undefined ||
      manifest.variables !== undefined ||
      name !== folder ||
      duplicate ||
      treeHash === null ||
      children.length !== skills.length ||
      new Set(
        children.map((child) =>
          child.skill.name.normalize("NFKC").toLowerCase(),
        ),
      ).size !== children.length ||
      children.some((child) => child.status !== "active");
    const reason = invalid
      ? "Antigravity Plugin name, manifest, or bundle is unsafe or ambiguous"
      : !user
        ? "Antigravity cannot verify workspace Plugin controls"
        : null;
    const state: PluginAvailability =
      reason || !user
        ? {
            status: "unresolved",
            control: {
              kind: "unsupported",
              reason: reason ?? "Unsupported Antigravity Plugin",
            },
          }
        : availability(
            user[0],
            name,
            !available
              ? "The agy executable is unavailable"
              : checkout
                ? "Git protects this Antigravity Plugin clone from availability changes"
                : null,
            setup === true,
          );
    const removalIssue =
      state.control.kind === "unsupported"
        ? state.control.reason
        : state.control.availability.disable.kind === "unavailable"
          ? state.control.availability.disable.reason
          : imports === null
            ? "Antigravity import records are unsafe or unsupported"
            : null;
    plugins.push({
      id,
      pluginId: name,
      version,
      adapterId,
      exposedTo,
      antigravity: {
        ...(checkout ? { checkout } : {}),
        scope,
        root,
        source,
        treeHash,
        importHash: user?.[1].evidence.preimageHash ?? null,
      },
      ownership: {
        kind: "plugin",
        pluginId: name,
        independentlySelectable: false,
        confidence: "declared",
      },
      runtimeDefault: false,
      installationIds: children.map((item) => item.id),
      resources,
      availability: state,
      update: checkoutIssue
        ? { kind: "unresolved", reason: checkoutIssue }
        : {
            kind: "unsupported",
            reason:
              "Associate a clean user Plugin with a source in antigravity-updates.json to enable Update",
          },
      removal: {
        fallback,
        recordCleanups: [],
        managed:
          user && manifest && name === folder
            ? {
                adapterId,
                operationId: "uninstall-plugin",
                externalId: name,
                trust: { kind: "trusted" },
                availability: removalIssue
                  ? { kind: "unavailable", reason: removalIssue }
                  : { kind: "available" },
                invocation: {
                  kind: "direct",
                  command: {
                    executable: ANTIGRAVITY_EXECUTABLE,
                    arguments: ["plugin", "uninstall", name],
                  },
                  workingDirectory: { kind: "isolated-temporary" },
                },
                effects: [
                  {
                    kind: "remove-path",
                    path: root,
                    protection: resources[0]!.protection!,
                  },
                  ...user.map(({ evidence }) => ({
                    kind: "modify-path" as const,
                    path: evidence.path,
                    protection: evidence.protection,
                  })),
                ],
                verifications: [
                  { kind: "path-absent", path: root },
                  {
                    kind: "record-absent",
                    path: user[0].evidence.path,
                    format: "json",
                    recordPointer: "/plugins/" + name,
                  },
                ],
              }
            : null,
      },
    });
    installations.push(...children);
  }
  return { installations, plugins };
}
