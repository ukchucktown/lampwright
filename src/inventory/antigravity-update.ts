import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import {
  ANTIGRAVITY_EXECUTABLE,
  ANTIGRAVITY_PLUGIN_ADAPTER_ID,
  CLAUDE_CODE_PLUGIN_ADAPTER_ID,
  CODEX_PLUGIN_ADAPTER_ID,
} from "../adapter/built-ins.js";
import { stringifyModel } from "../model/json.js";
import type {
  ManagedUpdateEffect,
  PluginBoundary,
  UpdateEvidence,
} from "../model/types.js";
import { defaultLocalStateRoot } from "../state/root.js";
import {
  associationEvidence,
  antigravityBindingsPath,
} from "./catalog-association.js";
import {
  bindingsSchema,
  inspectSource,
  receiptSchema,
  regularFile,
  type AntigravityBinding,
} from "./antigravity-source.js";
import {
  type AntigravityEvidence,
  configIssue,
} from "./antigravity-evidence.js";
import { parseRecord } from "./antigravity-records.js";
import { digest, pathKey } from "./evidence.js";
import { inspectGitProtection } from "./git-protection.js";
import type {
  InventoryCommandRunner,
  InventoryScanEnvironment,
} from "./types.js";

function unresolved(reason: string): UpdateEvidence {
  return { kind: "unresolved", reason };
}

async function receiptEffect(
  path: string,
  exists: boolean,
  runner: InventoryCommandRunner,
): Promise<ManagedUpdateEffect> {
  let parent = dirname(path);
  while (true) {
    const stats = await lstat(parent).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stats) {
      if (
        !stats.isDirectory() ||
        pathKey(await realpath(parent)) !== pathKey(parent)
      )
        throw new Error("Unsafe receipt directory");
      break;
    }
    parent = dirname(parent);
  }
  const writable = await access(parent, constants.W_OK).then(
    () => true,
    () => false,
  );
  return {
    kind: "configuration-path",
    path,
    exists,
    protection: {
      git: await inspectGitProtection(path, false, runner),
      system: { kind: "none" },
      filesystem: writable
        ? { kind: "writable" }
        : {
            kind: "read-only",
            reason: "The Antigravity receipt directory is not writable",
          },
    },
  };
}

function contains(parent: string, path: string) {
  const part = relative(pathKey(parent), pathKey(path));
  return (
    part === "" ||
    (!part.startsWith(".." + sep) && part !== ".." && !part.includes(":"))
  );
}

async function updateEvidence(
  facts: AntigravityEvidence,
  entry: AntigravityBinding,
  stateRoot: string,
  runner: InventoryCommandRunner,
): Promise<UpdateEvidence> {
  const { bundle, user, checkoutIssue, bundleIssue, protection } = facts;
  if (checkoutIssue) return unresolved(checkoutIssue);
  if (
    !user ||
    !bundle.treeHash ||
    bundle.scope.kind !== "user" ||
    bundleIssue ||
    !user.configValid
  )
    return unresolved(
      "Antigravity requires an unambiguous, verified user Plugin and safe settings",
    );
  const { config, imports, record } = user;
  const checkout = bundle.checkout;
  if (!user.executablePresent)
    return unresolved("The agy executable is unavailable");
  if (
    checkout &&
    (entry.method !== "install" ||
      !("github" in entry.source) ||
      entry.source.subdirectory !== undefined ||
      checkout.origin !== "https://github.com/" + entry.source.github + ".git")
  )
    return unresolved(
      "Only the exact public GitHub origin can refresh this Antigravity clone",
    );
  const unsafeConfig = configIssue(user);
  if (!checkout && unsafeConfig) return unresolved(unsafeConfig);
  if (!user.importsValid)
    return unresolved("Antigravity import records are unsafe or unsupported");
  // Recheck the reviewed bytes when granting authority. The selected record
  // must still belong to the document that Inventory used for discovery.
  const file = await regularFile(imports.path);
  if (
    (file ? digest(file.bytes).digest : null) !==
    (bundle.importHash?.digest ?? null)
  )
    return unresolved("Antigravity import evidence is malformed or changed");
  if (
    record &&
    record.source !==
      (entry.method === "install" ? "antigravity" : "claude-code")
  )
    return unresolved(
      "The selected refresh method disagrees with the Antigravity import record",
    );
  const binding = digest(
    Buffer.from(stringifyModel({ entry, root: bundle.root }, 0)),
  ).digest;
  const receiptPath = join(stateRoot, "antigravity-v1", binding + ".json");
  const previous = await regularFile(receiptPath);
  const receipt = previous
    ? parseRecord(previous.bytes.toString("utf8"), receiptSchema)
    : null;
  if (previous && receipt?.binding !== binding)
    return unresolved("The Antigravity Update receipt is invalid");
  const staleHead = receipt && receipt.head !== (checkout?.head ?? null);
  const receiptHash = previous ? digest(previous.bytes).digest : null;
  const expected = receipt?.treeHash ?? entry.treeHash;
  const actual = { algorithm: "sha256" as const, digest: bundle.treeHash };
  const source = entry.source;
  const url =
    "github" in source ? "https://github.com/" + source.github + ".git" : null;
  const subdirectory =
    "github" in source ? (source.subdirectory ?? null) : null;
  const acquisition = url
    ? {
        executable: "git",
        arguments: [
          "clone",
          checkout ? "--single-branch" : "--depth=1",
          "--no-tags",
          "--no-recurse-submodules",
          "--",
          url,
          checkout ? "./input/" + entry.name : "repository",
        ],
      }
    : null;
  let sourceHash: string | null = null;
  if ("path" in source) {
    const root = source.path;
    if (
      [dirname(config.path), stateRoot].some(
        (path) => contains(path, root) || contains(root, path),
      )
    )
      return unresolved(
        "The local source overlaps Antigravity or Lampwright state",
      );
    sourceHash = await inspectSource(root, entry.name, entry.method);
  }
  const effects: ManagedUpdateEffect[] = [
    {
      kind: checkout ? "antigravity-plugin-checkout" : "mutation-root",
      path: bundle.root,
      protection,
      exists: true,
    },
    ...[config, imports].map((document) => ({
      kind: "configuration-path" as const,
      path: document.path,
      exists: document.exists,
      protection: document.protection,
    })),
    await receiptEffect(receiptPath, previous !== null, runner),
  ];
  return {
    kind: "managed",
    operation: {
      adapterId: ANTIGRAVITY_PLUGIN_ADAPTER_ID,
      operationId: "refresh-" + entry.method,
      availability: staleHead
        ? {
            kind: "unavailable",
            reason:
              "The installed Git revision differs from the last verified Antigravity Update",
          }
        : { kind: "available" },
      trust: { kind: "trusted" },
      owner: facts.ownership,
      externalId: entry.name,
      scope: bundle.scope,
      ref: null,
      source: {
        id:
          "path" in source
            ? source.path
            : source.github + (subdirectory ? "#" + subdirectory : ""),
        url,
      },
      invocation: {
        kind: "direct",
        command: {
          executable: ANTIGRAVITY_EXECUTABLE,
          arguments: [
            "plugin",
            entry.method,
            "./input/" + entry.name,
            ...(entry.method === "import" ? ["--force"] : []),
          ],
        },
        workingDirectory: { kind: "isolated-temporary" },
      },
      antigravity: {
        ...(checkout ? { checkout } : {}),
        method: entry.method,
        binding,
        sourceHash,
        acquisition,
        subdirectory,
        receiptPath,
        receiptHash,
      },
      currentRevision: [
        { kind: "content-hash", path: bundle.root, digest: actual },
      ],
      ownerRecordDigest: digest(
        Buffer.from(
          stringifyModel(
            {
              binding,
              receiptHash,
              config: config.preimageHash,
              record: record ?? null,
            },
            0,
          ),
        ),
      ),
      effects,
      network: url
        ? {
            kind: "required",
            reason:
              "Download the public GitHub repository " +
              url +
              " to an isolated directory and verify the selected Plugin before replacement",
          }
        : { kind: "none" },
      packageDownload: { kind: "none" },
      localChanges: {
        kind: expected === bundle.treeHash ? "unchanged" : "changed",
        path: bundle.root,
        expectedDigest: { algorithm: "sha256", digest: expected },
        actualDigest: actual,
      },
      verifications: [
        { kind: "path-present", path: bundle.root },
        { kind: "owner-state-present", externalId: entry.name },
        { kind: "revision-content-hash", path: bundle.root },
      ],
    },
  };
}

export async function associateAntigravityUpdates(
  plugins: readonly PluginBoundary[],
  environment: InventoryScanEnvironment,
  runner: InventoryCommandRunner,
  evidence: ReadonlyMap<string, AntigravityEvidence>,
): Promise<readonly PluginBoundary[]> {
  if (
    !plugins.some(
      (plugin) =>
        plugin.antigravity?.scope.kind === "user" || plugin.marketplace,
    )
  )
    return plugins;
  const homeDirectory = environment.homeDirectory;
  const vars = {
    APPDATA: environment.agentProcessEnvironment?.APPDATA,
    LOCALAPPDATA: environment.agentProcessEnvironment?.LOCALAPPDATA,
    XDG_CONFIG_HOME: environment.configDirectory,
    XDG_STATE_HOME: environment.stateDirectory ?? undefined,
  };
  const stateRoot = defaultLocalStateRoot({
    homeDirectory,
    platform: process.platform,
    variables: vars,
  });
  const path = antigravityBindingsPath(environment);
  const file = await regularFile(path).catch(() => undefined);
  if (file === null) return plugins;
  const bindings = file
    ? parseRecord(file.bytes.toString("utf8"), bindingsSchema)
    : null;
  return Promise.all(
    plugins.map(async (plugin): Promise<PluginBoundary> => {
      if (plugin.marketplace && !bindings)
        return {
          ...plugin,
          marketplace: {
            ...plugin.marketplace,
            antigravityIssue:
              "Cannot verify the installed copy set. Check the Antigravity associations in antigravity-updates.json.",
          },
        };
      if (plugin.marketplace && bindings) {
        const mirrors = bindings.plugins.filter(
          (entry) =>
            entry.marketplace?.id === plugin.marketplace?.id &&
            entry.marketplace?.pluginKey === plugin.marketplace?.pluginKey,
        );
        const missing = mirrors.some(
          (entry) =>
            entry.name !== plugin.pluginId.split("@")[0] ||
            !plugins.some(
              (copy) =>
                copy.antigravity?.scope.kind === "user" &&
                copy.pluginId === entry.name,
            ),
        );
        const stale = bindings.plugins.some(
          (entry) =>
            entry.name === plugin.pluginId.split("@")[0] &&
            entry.marketplace &&
            !plugins.some(
              (peer) =>
                peer.marketplace?.id === entry.marketplace?.id &&
                peer.marketplace?.pluginKey === entry.marketplace?.pluginKey,
            ),
        );
        if (missing || mirrors.length > 1 || stale)
          return {
            ...plugin,
            marketplace: {
              ...plugin.marketplace,
              antigravityIssue:
                "The associated Antigravity user Plugin is absent, ambiguous, or has a different name",
            },
          };
      }
      if (plugin.antigravity?.scope.kind !== "user") return plugin;
      if (!bindings)
        return {
          ...plugin,
          update: unresolved(
            "Antigravity Update associations are invalid or ambiguous",
          ),
        };
      const entry = bindings.plugins.find(
        (candidate) => candidate.name === plugin.pluginId,
      );
      if (!entry) return plugin;
      const key = entry.marketplace;
      const local =
        key?.name && "github" in entry.source && !entry.source.subdirectory
          ? await associationEvidence(
              environment,
              key.name,
              entry.name,
              entry.source.github,
            ).catch(() => null)
          : null;
      const anchor = key?.name
        ? local?.id === key.id && local.pluginKey === key.pluginKey
          ? local
          : null
        : key
          ? plugins.find(
              (candidate) =>
                (candidate.adapterId === CLAUDE_CODE_PLUGIN_ADAPTER_ID ||
                  candidate.adapterId === CODEX_PLUGIN_ADAPTER_ID) &&
                !candidate.runtimeDefault &&
                candidate.pluginId.split("@")[0] === entry.name &&
                candidate.marketplace?.id === key.id &&
                candidate.marketplace.pluginKey === key.pluginKey,
            )?.marketplace
          : null;
      if (
        key &&
        bindings.plugins.filter(
          (item) =>
            item.marketplace?.id === key.id &&
            item.marketplace.pluginKey === key.pluginKey,
        ).length !== 1
      )
        return {
          ...plugin,
          update: unresolved(
            "Multiple Antigravity associations claim this marketplace entry",
          ),
        };
      if (key && !anchor)
        return {
          ...plugin,
          update: unresolved(
            key.name
              ? "The selected local marketplace entry is missing or no longer matches"
              : "The selected marketplace entry has no verified installed copy",
          ),
        };
      const facts = evidence.get(plugin.id);
      if (!facts)
        return {
          ...plugin,
          update: unresolved("Antigravity Plugin evidence is unavailable"),
        };
      const update = await updateEvidence(
        facts,
        entry,
        stateRoot,
        runner,
      ).catch(() =>
        unresolved(
          "The Antigravity source, manifest, or Update receipt is missing, unsafe or inconsistent",
        ),
      );
      return {
        ...plugin,
        ...(anchor
          ? {
              marketplace: {
                id: anchor.id,
                name: anchor.name,
                pluginKey: anchor.pluginKey,
                ...(anchor.repository ? { repository: anchor.repository } : {}),
                scope: plugin.antigravity.scope,
              },
            }
          : {}),
        update,
      };
    }),
  );
}
