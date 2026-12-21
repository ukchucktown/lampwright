import {
  artifactLocation,
  protectionFor,
  pathIsWithin,
  isBroken,
  isLink,
  compareInstallation,
  resolvesOutsideRoot,
  portableRelativePath,
  absentDirectoryLocation,
  type ManifestComponent,
  type StableJsonDocument,
  readStableJson,
  directSkillDirectories,
  addPathComponents,
  componentResources,
  sourceFinding,
  materializePluginSkill,
} from "./plugin-discovery.js";
import { compareText } from "../model/order.js";

import { lstat, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import {
  CLAUDE_CODE_EXECUTABLE,
  CLAUDE_CODE_PLUGIN_ADAPTER_ID,
  type ClaudeCodePluginScope,
  claudeCodePluginUninstallArguments,
  claudeCodePluginUpdateArguments,
} from "../adapter/built-ins.js";

import {
  externalPluginLocator,
  localPluginLocator,
  pluginMarketplace,
} from "./plugin-marketplace.js";
import { stringifyModel } from "../model/json.js";
import type {
  ArtifactLocation,
  DeclarativeRecordCleanup,
  Installation,
  ManagedRemovalEvidence,
  ManagedUpdateEvidence,
  NonInstallationFinding,
  PluginBoundary,
  PluginResource,
  PluginSettingsRecordSnapshot,
  ProtectionStatus,
  Scope,
} from "../model/types.js";

import { isRecord, digest, pathKey } from "./evidence.js";

import { stableId } from "./identity.js";

import type {
  InventoryCommandRunner,
  InventoryScanEnvironment,
} from "./types.js";

const registryVersion = 2;
const safeQualifiedUninstallVersion = [2, 1, 212] as const;
const safeQualifiedUpdateVersion = [2, 1, 212] as const;
const agentId = "claude-code";

type RegistryScope = ClaudeCodePluginScope | "managed";

interface RegistryRecord {
  readonly scope: RegistryScope;
  readonly installPath: string;
  readonly version: string | null;
  readonly projectPath: string | null;
  readonly installedAt: string | null;
  readonly lastUpdated: string | null;
  readonly gitCommitSha: string | null;
  readonly raw: Record<string, unknown>;
}

interface RegistryEntry {
  readonly pluginKey: string;
  readonly pluginName: string;
  readonly marketplaceName: string;
  readonly index: number;
  readonly record: RegistryRecord;
  readonly recordPointer: string;
  readonly boundaryId: string;
  readonly duplicate: boolean;
}

interface ManagerProbe {
  readonly available: boolean;
  readonly version: readonly [number, number, number] | null;
}

interface PluginManifest {
  readonly name: string | null;
  readonly description: string | null;
  readonly version: string | null;
  readonly skills: readonly string[];
  readonly components: readonly ManifestComponent[];
  readonly document: StableJsonDocument | null;
  readonly raw: Record<string, unknown> | null;
  readonly invalid: boolean;
}

interface ClaudeMarketplaceSource {
  readonly source: NonNullable<Installation["source"]>;
  readonly ref: string | null;
  readonly local: boolean;
  readonly directory?: string;
}

interface MarketplacePluginEntry {
  readonly raw: Record<string, unknown>;
  readonly source: Installation["source"];
  readonly ref: string | null;
  readonly blockedReason: string | null;
  readonly hasPluginDependencies: boolean;
}

type MarketplaceUpdateEvidence =
  | {
      readonly kind: "unresolved";
      readonly reason: string;
      readonly source?: ClaudeMarketplaceSource;
    }
  | {
      readonly kind: "managed";
      readonly source: ClaudeMarketplaceSource;
      readonly marketplacePolicy: Record<string, unknown>;
      readonly entry: MarketplacePluginEntry;
    };

interface MaterializedPlugin {
  readonly installations: readonly Installation[];
  readonly boundary: PluginBoundary;
  readonly otherFindings: readonly NonInstallationFinding[];
}

export interface ClaudeCodePluginsScanResult {
  readonly installations: readonly Installation[];
  readonly plugins: readonly PluginBoundary[];
  readonly otherFindings: readonly NonInstallationFinding[];
}

export async function scanClaudeCodePlugins(
  environment: InventoryScanEnvironment,
  commandRunner: InventoryCommandRunner,
): Promise<ClaudeCodePluginsScanResult> {
  const configRoot = claudeConfigRoot(environment);
  const pluginsRoot = join(configRoot, "plugins");
  const cacheRoot = join(pluginsRoot, "cache");
  const registryPath = join(pluginsRoot, "installed_plugins.json");
  const registryResult = await readStableJson(registryPath, commandRunner);
  const registryEntries =
    registryResult.kind === "valid"
      ? parseRegistry(registryResult.document.value, environment)
      : null;
  const allReferencedPaths = new Set(
    (registryEntries ?? []).map((entry) => pathKey(entry.record.installPath)),
  );
  const applicableEntries = uniqueRegistryEntries(
    (registryEntries ?? []).filter((entry) =>
      appliesToWorkspace(entry.record, environment.workspaceDirectory),
    ),
  );
  const installPathUseCount = countInstallPaths(registryEntries ?? []);
  const pluginScopeCount = countPluginScopes(registryEntries ?? []);
  const manager =
    applicableEntries.length === 0
      ? { available: false, version: null }
      : await probeManager(commandRunner);
  let materialized: MaterializedPlugin[] = [];

  if (registryResult.kind === "valid" && registryEntries !== null) {
    materialized = await Promise.all(
      applicableEntries.map((entry) =>
        materializePlugin({
          environment,
          commandRunner,
          configRoot,
          cacheRoot,
          registry: registryResult.document,
          entry,
          manager,
          sharedUpdateRoot: (registryEntries ?? []).some(
            (other) =>
              other !== entry &&
              other.boundaryId !== entry.boundaryId &&
              (pathIsWithin(
                dirname(other.record.installPath),
                dirname(entry.record.installPath),
              ) ||
                pathIsWithin(
                  dirname(entry.record.installPath),
                  dirname(other.record.installPath),
                )),
          ),
          installPathUseCount:
            installPathUseCount.get(pathKey(entry.record.installPath)) ?? 0,
          pluginScopeCount: pluginScopeCount.get(entry.pluginKey) ?? 0,
        }),
      ),
    );
  }

  const nonInstallationTrees = await scanNonInstallationPluginTrees({
    environment,
    commandRunner,
    configRoot,
    cacheRoot,
    referencedPaths: allReferencedPaths,
  });

  return {
    installations: materialized
      .flatMap((plugin) => plugin.installations)
      .sort(compareInstallation),
    plugins: materialized
      .map((plugin) => plugin.boundary)
      .sort((left, right) => compareText(left.id, right.id)),
    otherFindings: [
      ...materialized.flatMap((plugin) => plugin.otherFindings),
      ...nonInstallationTrees,
    ].sort((left, right) =>
      compareText(left.location.path, right.location.path),
    ),
  };
}

async function materializePlugin(input: {
  readonly environment: InventoryScanEnvironment;
  readonly commandRunner: InventoryCommandRunner;
  readonly configRoot: string;
  readonly cacheRoot: string;
  readonly registry: StableJsonDocument;
  readonly entry: RegistryEntry;
  readonly manager: ManagerProbe;
  readonly sharedUpdateRoot: boolean;
  readonly installPathUseCount: number;
  readonly pluginScopeCount: number;
}): Promise<MaterializedPlugin> {
  const rootLocation = await artifactLocation(
    input.entry.record.installPath,
    input.commandRunner,
  );
  const pathIssue = await installPathSafetyIssue(
    input.entry,
    input.cacheRoot,
    rootLocation,
  );
  const manifestResult =
    rootLocation === null || isBroken(rootLocation)
      ? ({
          name: null,
          description: null,
          version: null,
          skills: [],
          components: [],
          document: null,
          raw: null,
          invalid: false,
        } satisfies PluginManifest)
      : await readPluginManifest(
          input.entry.record.installPath,
          input.commandRunner,
        );
  const unsafeReason = input.entry.duplicate
    ? "duplicate Claude plugin registry records identify the same scope"
    : (pathIssue ??
      (manifestResult.invalid
        ? "the Claude plugin manifest is invalid or unsafe to read"
        : null));
  const scope = modelScope(input.entry.record, input.environment);
  const skillPaths =
    rootLocation === null || isBroken(rootLocation) || unsafeReason !== null
      ? []
      : await discoverSkillDirectories(
          input.entry.record.installPath,
          manifestResult,
        );
  const locatedSkills = (
    await Promise.all(
      skillPaths.map(async (skillPath) => ({
        skillPath,
        location: await artifactLocation(skillPath, input.commandRunner),
      })),
    )
  ).filter(
    (
      skill,
    ): skill is {
      readonly skillPath: string;
      readonly location: ArtifactLocation;
    } => skill.location !== null,
  );
  const externalSkills = locatedSkills.filter((skill) =>
    resolvesOutsideRoot(rootLocation, skill.location),
  );
  const installations = await Promise.all(
    locatedSkills
      .filter((skill) => !resolvesOutsideRoot(rootLocation, skill.location))
      .map((skill) =>
        materializePluginSkill({
          agentId,
          adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
          scope,
          commandRunner: input.commandRunner,
          pluginMetadata: {
            pluginId: input.entry.pluginKey,
            pluginName: input.entry.pluginName,
            marketplace: input.entry.marketplaceName,
            scope: input.entry.record.scope,
            projectPath: input.entry.record.projectPath,

            installedAt: input.entry.record.installedAt,
            lastUpdated: input.entry.record.lastUpdated,
            gitCommitSha: input.entry.record.gitCommitSha,
          },
          pluginId: input.entry.pluginKey,
          version: input.entry.record.version ?? manifestResult.version,
          boundaryId: input.entry.boundaryId,
          manifest: manifestResult,
          pluginRoot: input.entry.record.installPath,
          skillPath: skill.skillPath,
          location: skill.location,
          reason: "Claude Code plugins do not support child skill uninstall",
          tag: input.entry.record.scope,
        }),
      ),
  );
  const linkedSourceFindings = await Promise.all(
    externalSkills.map((skill) =>
      sourceFinding({
        agentId,
        adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
        path: skill.skillPath,
        location: skill.location,
        classification: "source-artifact",
        sourceId: input.entry.pluginKey,
        sourceRoot: input.entry.record.installPath,
        scope,
        commandRunner: input.commandRunner,
        readMetadata: false,
      }),
    ),
  );
  const registryCleanup = recordCleanup(
    "claude-plugin-registry-record",
    input.registry,
    input.entry.recordPointer,
    input.entry.record.raw,
  );
  const settings = await scopeSettingsEvidence(
    input.environment,
    input.entry,
    input.commandRunner,
    input.pluginScopeCount === 1,
  );
  const dataLocation =
    input.pluginScopeCount === 1
      ? await artifactLocation(
          join(
            input.configRoot,
            "plugins",
            "data",
            pluginDataDirectoryName(input.entry.pluginKey),
          ),
          input.commandRunner,
        )
      : null;
  const rootProtection =
    rootLocation === null
      ? await protectionFor(
          absentDirectoryLocation(input.entry.record.installPath),
          input.commandRunner,
          true,
        )
      : await protectionFor(rootLocation, input.commandRunner);
  const removalSafetyReason =
    unsafeReason ??
    (settings.kind === "invalid"
      ? "the Claude plugin scope settings are invalid or unsafe to read"
      : null);
  const managed = await managedRemoval({
    environment: input.environment,
    commandRunner: input.commandRunner,
    entry: input.entry,
    manager: input.manager,
    unsafeReason: removalSafetyReason,
    registry: input.registry,
    settings,
    dataLocation,
  });
  const fallbackReason =
    removalSafetyReason ??
    (input.entry.record.scope === "managed"
      ? "managed Claude Code plugins are read-only"
      : input.installPathUseCount > 1 && rootLocation !== null
        ? "the Claude plugin cache path is shared by multiple installed scopes"
        : null);
  const cleanups = [
    registryCleanup,
    ...(settings.kind === "valid"
      ? settings.records.map((record) => record.cleanup)
      : []),
  ];
  const resources = await pluginResources({
    commandRunner: input.commandRunner,
    entry: input.entry,
    rootLocation,
    rootProtection,
    dataLocation,
    manifest: manifestResult,
    registryCleanup,
    settings,
    declarativeCleanupAvailable: fallbackReason === null,
  });
  const marketplace = await marketplaceUpdateEvidence(
    input.configRoot,
    input.entry,
    input.commandRunner,
  );
  const update = await managedUpdate({
    environment: input.environment,
    commandRunner: input.commandRunner,
    entry: input.entry,
    manager: input.manager,
    unsafeReason:
      removalSafetyReason ??
      (input.installPathUseCount > 1 || input.sharedUpdateRoot
        ? "the Claude Plugin cache boundary is shared or ambiguous"
        : null),
    registry: input.registry,
    rootLocation,
    manifest: manifestResult,
    marketplace,
  });

  return {
    installations,
    otherFindings: linkedSourceFindings,
    boundary: {
      id: input.entry.boundaryId,
      ...(marketplace.source
        ? {
            marketplace: pluginMarketplace(
              input.entry.marketplaceName,
              marketplace.source.directory ??
                marketplace.source.source.url ??
                marketplace.source.source.id,
              input.entry.pluginName,
              marketplace.kind === "managed" &&
                marketplace.entry.source !== null
                ? typeof marketplace.entry.raw.source === "string"
                  ? localPluginLocator(marketplace.entry.raw.source)
                  : externalPluginLocator(marketplace.entry.raw.source)
                : null,
              modelScope(input.entry.record, input.environment),
              input.entry.record.scope,
            ),
          }
        : {}),
      pluginId: input.entry.pluginKey,
      version: input.entry.record.version ?? manifestResult.version,
      adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
      exposedTo: [agentId],
      ownership: {
        kind: "plugin",
        pluginId: input.entry.pluginKey,
        independentlySelectable: false,
        confidence: "declared",
      },
      runtimeDefault: false,
      installationIds: installations.map((installation) => installation.id),
      resources,
      ...(settings.kind === "valid"
        ? { settingsRecords: settings.snapshots }
        : {}),
      availability: {
        status:
          input.entry.record.scope === "managed" ? "unresolved" : "enabled",
        control: {
          kind: "unsupported",
          reason:
            input.entry.record.scope === "managed"
              ? "managed Claude Code Plugins are controlled by policy"
              : "Claude Code Plugin availability evidence is not materialized",
        },
      },
      update,
      removal: {
        managed,
        fallback:
          fallbackReason === null
            ? { kind: "available", requiresSeparateConfirmation: true }
            : { kind: "unavailable", reason: fallbackReason },
        primaryArtifactPresent: false,
        supplementalArtifacts: [],
        recordCleanups: fallbackReason === null ? cleanups : [],
      },
    },
  };
}

async function managedUpdate(input: {
  readonly environment: InventoryScanEnvironment;
  readonly commandRunner: InventoryCommandRunner;
  readonly entry: RegistryEntry;
  readonly manager: ManagerProbe;
  readonly unsafeReason: string | null;
  readonly registry: StableJsonDocument;
  readonly rootLocation: ArtifactLocation | null;
  readonly manifest: PluginManifest;
  readonly marketplace: MarketplaceUpdateEvidence;
}): Promise<PluginBoundary["update"]> {
  if (input.entry.record.scope === "managed")
    return {
      kind: "unresolved",
      reason: "administrator-managed Claude Code Plugins are read-only",
    };
  if (input.unsafeReason !== null)
    return { kind: "unresolved", reason: input.unsafeReason };
  if (
    input.rootLocation === null ||
    isBroken(input.rootLocation) ||
    isLink(input.rootLocation)
  )
    return {
      kind: "unresolved",
      reason:
        "the installed Claude Plugin cache entry is absent, broken, or linked",
    };
  if (input.marketplace.kind === "unresolved")
    return { kind: "unresolved", reason: input.marketplace.reason };
  if (input.marketplace.entry.blockedReason !== null)
    return {
      kind: "unresolved",
      reason: input.marketplace.entry.blockedReason,
    };
  if (input.marketplace.entry.source === null)
    return {
      kind: "unresolved",
      reason: "the Claude marketplace Plugin source is malformed",
    };
  if (
    input.entry.record.version !== null &&
    input.manifest.version !== null &&
    input.entry.record.version !== input.manifest.version
  )
    return {
      kind: "unresolved",
      reason:
        "the Claude registry version disagrees with the cached Plugin manifest version",
    };
  if (
    input.manifest.name !== null &&
    input.manifest.name !== input.entry.pluginName
  )
    return {
      kind: "unresolved",
      reason:
        "the cached Claude Plugin manifest name disagrees with the qualified registry Plugin name",
    };
  const dependencyReason = pluginDependencyIssue(
    input.manifest.raw,
    input.marketplace.entry,
  );
  if (dependencyReason !== null)
    return { kind: "unresolved", reason: dependencyReason };

  const cacheBoundaryPath = dirname(input.entry.record.installPath);
  const cacheBoundaryLocation = await artifactLocation(
    cacheBoundaryPath,
    input.commandRunner,
  );
  if (
    cacheBoundaryLocation === null ||
    isBroken(cacheBoundaryLocation) ||
    isLink(cacheBoundaryLocation)
  )
    return {
      kind: "unresolved",
      reason: "the Claude Plugin version cache boundary is not readable",
    };
  const scope = input.entry.record.scope;
  const revisions: readonly [
    Extract<
      ManagedUpdateEvidence["currentRevision"][number],
      { readonly kind: "owner-value" }
    >,
    ...Extract<
      ManagedUpdateEvidence["currentRevision"][number],
      { readonly kind: "owner-value" }
    >[],
  ] = [
    {
      kind: "owner-value",
      path: input.registry.path,
      format: "json",
      recordPointer: `${input.entry.recordPointer}/installPath`,
      value: input.entry.record.installPath,
    },
    ...(input.entry.record.version === null
      ? []
      : [
          {
            kind: "owner-value" as const,
            path: input.registry.path,
            format: "json" as const,
            recordPointer: `${input.entry.recordPointer}/version`,
            value: input.entry.record.version,
          },
        ]),
    ...(input.entry.record.gitCommitSha === null
      ? []
      : [
          {
            kind: "owner-value" as const,
            path: input.registry.path,
            format: "json" as const,
            recordPointer: `${input.entry.recordPointer}/gitCommitSha`,
            value: input.entry.record.gitCommitSha,
          },
        ]),
  ];
  const invocation: ManagedUpdateEvidence["invocation"] = {
    kind: "direct",
    command: {
      executable: CLAUDE_CODE_EXECUTABLE,
      arguments: claudeCodePluginUpdateArguments(scope, input.entry.pluginKey),
    },
    workingDirectory:
      scope === "user"
        ? { kind: "isolated-temporary" }
        : {
            kind: "exact",
            path:
              input.entry.record.projectPath ??
              input.environment.workspaceDirectory,
          },
  };
  const effects = (
    [
      {
        kind: "mutation-root",
        path: cacheBoundaryPath,
        exists: true,
        protection: await protectionFor(
          cacheBoundaryLocation,
          input.commandRunner,
        ),
      },
      {
        kind: "configuration-path",
        path: input.registry.path,
        exists: true,
        protection: input.registry.protection,
      },
    ] satisfies ManagedUpdateEvidence["effects"]
  ).sort((left, right) => compareText(pathKey(left.path), pathKey(right.path)));
  const operation: ManagedUpdateEvidence = {
    adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
    operationId: `update-${scope}-plugin`,
    availability: !input.manager.available
      ? {
          kind: "unavailable",
          reason: "the Claude Code executable is not available",
        }
      : input.manager.version === null
        ? {
            kind: "unavailable",
            reason: "the installed Claude Code version could not be verified",
          }
        : compareVersion(input.manager.version, safeQualifiedUpdateVersion) < 0
          ? {
              kind: "unavailable",
              reason:
                "Claude Code 2.1.212 or newer is required for exact marketplace-qualified Update",
            }
          : { kind: "available" },
    trust: { kind: "trusted" },
    owner: {
      kind: "plugin",
      pluginId: input.entry.pluginKey,
      independentlySelectable: false,
      confidence: "declared",
    },
    externalId: input.entry.pluginKey,
    invocation,
    source: input.marketplace.entry.source,
    ref: input.marketplace.entry.ref,
    scope: modelScope(input.entry.record, input.environment),
    currentRevision: revisions,
    ownerRecordDigest: digest(
      Buffer.from(
        stringifyModel(
          [
            input.entry.record.raw,
            input.marketplace.marketplacePolicy,
            input.marketplace.entry.raw,
          ],
          0,
        ),
        "utf8",
      ),
    ),
    effects,
    network: {
      kind: "required",
      reason:
        "the Claude Owner retrieves the recorded Plugin source and can run npm ci or bun install inside a new cache entry",
    },
    packageDownload: { kind: "none" },
    localChanges: {
      kind: "unavailable",
      reason:
        "Claude registry evidence does not prove that cached Plugin content is unchanged",
    },
    verifications: [
      {
        kind: "record-present",
        path: input.registry.path,
        format: "json",
        recordPointer: input.entry.recordPointer,
      },
      ...revisions.map((revision) => ({
        kind: "revision-manifest-value" as const,
        path: revision.path,
        format: revision.format,
        recordPointer: revision.recordPointer,
        value: revision.value,
      })),
      {
        kind: "owner-state-present",
        externalId: input.entry.pluginKey,
      },
    ],
  };
  return { kind: "managed", operation };
}

async function marketplaceUpdateEvidence(
  configRoot: string,
  entry: RegistryEntry,
  commandRunner: InventoryCommandRunner,
): Promise<MarketplaceUpdateEvidence> {
  const knownPath = join(configRoot, "plugins", "known_marketplaces.json");
  const known = await readStableJson(knownPath, commandRunner);
  if (known.kind !== "valid" || !isRecord(known.document.value))
    return {
      kind: "unresolved",
      reason: "the Claude known-marketplace registry is absent or malformed",
    };
  const knownEntry = known.document.value[entry.marketplaceName];
  if (!isRecord(knownEntry))
    return {
      kind: "unresolved",
      reason:
        "the installed Plugin marketplace has no corroborating registry entry",
    };
  const marketplaceRoot = join(
    configRoot,
    "plugins",
    "marketplaces",
    entry.marketplaceName,
  );
  const marketplacesRoot = dirname(marketplaceRoot);
  const installLocation = optionalString(knownEntry.installLocation);
  if (
    installLocation === null ||
    !isAbsolute(installLocation) ||
    pathKey(installLocation) !== pathKey(marketplaceRoot)
  )
    return {
      kind: "unresolved",
      reason:
        "the known-marketplace installLocation does not match its bounded checkout",
    };
  const [marketplacesStats, marketplaceStats] = await Promise.all([
    lstat(marketplacesRoot).catch(() => null),
    lstat(marketplaceRoot).catch(() => null),
  ]);
  if (
    marketplacesStats?.isDirectory() !== true ||
    marketplacesStats.isSymbolicLink() ||
    marketplaceStats?.isDirectory() !== true ||
    marketplaceStats.isSymbolicLink()
  )
    return {
      kind: "unresolved",
      reason: "the bounded Claude marketplace checkout is absent or linked",
    };
  const marketplaceSource = parseMarketplaceSource(knownEntry.source);
  if (marketplaceSource === null) {
    const source = knownEntry.source;
    const command =
      isRecord(source) && source.source === "command"
        ? optionalString(source.command)
        : null;
    return {
      kind: "unresolved",
      reason:
        command === null
          ? "the known Claude marketplace source is malformed or unsupported"
          : `the known Claude marketplace command source can run through a platform shell and emit an external directory: ${JSON.stringify(command)}`,
    };
  }
  const manifest = await readStableJson(
    join(marketplaceRoot, ".claude-plugin", "marketplace.json"),
    commandRunner,
  );
  if (
    manifest.kind !== "valid" ||
    !isRecord(manifest.document.value) ||
    manifest.document.value.name !== entry.marketplaceName ||
    !Array.isArray(manifest.document.value.plugins)
  )
    return {
      kind: "unresolved",
      source: marketplaceSource,
      reason: "the Claude marketplace manifest is absent or malformed",
    };
  const matches = manifest.document.value.plugins.filter(
    (candidate) => isRecord(candidate) && candidate.name === entry.pluginName,
  );
  if (matches.length !== 1)
    return {
      kind: "unresolved",
      source: marketplaceSource,
      reason:
        "the Claude marketplace does not identify one exact Plugin source",
    };
  const parsed = await parseMarketplacePluginSource(
    matches[0]!,
    marketplaceRoot,
    marketplaceSource,
  );
  const { lastUpdated, ...marketplacePolicy } = knownEntry;
  void lastUpdated; // Refresh time does not change the selected source policy.
  return {
    kind: "managed",
    source: marketplaceSource,
    marketplacePolicy,
    entry: {
      raw: matches[0]!,
      ...parsed,
      hasPluginDependencies: hasDeclaredDependencies(matches[0]!.dependencies),
    },
  };
}

function parseMarketplaceSource(
  value: unknown,
): ClaudeMarketplaceSource | null {
  if (!isRecord(value)) return null;
  const kind = optionalString(value.source);
  if (value.ref !== undefined && optionalString(value.ref) === null)
    return null;
  const ref = optionalString(value.ref);
  if (kind === "github") {
    const repo = githubRepository(value.repo);
    return repo === null
      ? null
      : {
          source: {
            id: `github:${repo}`,
            url: `https://github.com/${repo}`,
          },
          ref,
          local: false,
        };
  }
  if (kind === "url" || kind === "git") {
    const url = safeUrl(value.url);
    return url === null
      ? null
      : { source: { id: `${kind}:${url}`, url }, ref, local: false };
  }
  if (kind === "directory" || kind === "file") {
    const path = optionalString(value.path);
    return path === null || !isAbsolute(path)
      ? null
      : {
          source: { id: `${kind}:${resolve(path)}`, url: null },
          ref,
          local: true,
          ...(kind === "directory" ? { directory: resolve(path) } : {}),
        };
  }
  return null;
}

async function parseMarketplacePluginSource(
  plugin: Record<string, unknown>,
  marketplaceRoot: string,
  marketplaceSource: ClaudeMarketplaceSource,
): Promise<Pick<MarketplacePluginEntry, "source" | "ref" | "blockedReason">> {
  const value = plugin.source;
  if (typeof value === "string") {
    if (!value.startsWith("./"))
      return {
        source: null,
        ref: null,
        blockedReason:
          "absolute and local Claude marketplace Plugin sources cannot grant Update authority",
      };
    const sourcePath = safeManifestPath(marketplaceRoot, value);
    if (sourcePath === null)
      return {
        source: null,
        ref: null,
        blockedReason:
          "the Claude marketplace Plugin source escapes its checkout",
      };
    const [marketplaceCanonicalPath, sourceStats, sourceCanonicalPath] =
      await Promise.all([
        realpath(marketplaceRoot).catch(() => null),
        lstat(sourcePath).catch(() => null),
        realpath(sourcePath).catch(() => null),
      ]);
    if (
      marketplaceCanonicalPath === null ||
      sourceStats?.isDirectory() !== true ||
      sourceStats.isSymbolicLink() ||
      sourceCanonicalPath === null ||
      !pathIsWithin(marketplaceCanonicalPath, sourceCanonicalPath)
    )
      return {
        source: null,
        ref: null,
        blockedReason:
          "the relative Claude marketplace Plugin source is absent, linked, or outside its checkout",
      };
    return {
      source: {
        id: `${marketplaceSource.source.id}:${portableRelativePath(marketplaceRoot, sourcePath)}`,
        url: marketplaceSource.source.url,
      },
      ref: marketplaceSource.ref,
      blockedReason: marketplaceSource.local
        ? "local Claude marketplace Plugin sources cannot grant Update authority"
        : null,
    };
  }
  if (!isRecord(value))
    return {
      source: null,
      ref: null,
      blockedReason: "the Claude marketplace Plugin source is malformed",
    };
  const kind = optionalString(value.source);
  if (kind === "command") {
    const command = optionalString(value.command);
    return {
      source: null,
      ref: null,
      blockedReason:
        command === null
          ? "the Claude command Plugin source is malformed"
          : `the Claude command Plugin source can run through a platform shell and emit an external directory: ${JSON.stringify(command)}`,
    };
  }
  if (kind === "github") {
    const repo = githubRepository(value.repo);
    if (
      (value.ref !== undefined && optionalString(value.ref) === null) ||
      (value.sha !== undefined && optionalString(value.sha) === null)
    )
      return malformedPluginSource();
    return repo === null
      ? malformedPluginSource()
      : {
          source: {
            id: `github:${repo}`,
            url: `https://github.com/${repo}`,
          },
          ref: optionalString(value.ref) ?? optionalString(value.sha),
          blockedReason: null,
        };
  }
  if (kind === "url" || kind === "git-subdir") {
    const url = safeUrl(value.url);
    if (
      (value.ref !== undefined && optionalString(value.ref) === null) ||
      (value.sha !== undefined && optionalString(value.sha) === null)
    )
      return malformedPluginSource();
    if (url === null) return malformedPluginSource();
    if (
      kind === "git-subdir" &&
      (optionalString(value.path) === null ||
        safeRelativePath(optionalString(value.path)!) === null)
    )
      return malformedPluginSource();
    return {
      source: {
        id:
          kind === "git-subdir"
            ? `${kind}:${url}:${safeRelativePath(optionalString(value.path)!)!}`
            : `${kind}:${url}`,
        url,
      },
      ref: optionalString(value.ref) ?? optionalString(value.sha),
      blockedReason: null,
    };
  }
  if (kind === "npm") {
    const packageName = optionalString(value.package);
    const packageVersion = optionalString(value.version);
    const registry = safeUrl(value.registry);
    return packageName === null ||
      !isExactNpmPackageName(packageName) ||
      (value.version !== undefined &&
        (packageVersion === null ||
          !isExactNpmPackageVersion(packageVersion))) ||
      (value.registry !== undefined && registry === null)
      ? malformedPluginSource()
      : {
          source: { id: `npm:${packageName}`, url: registry },
          ref: packageVersion,
          blockedReason: null,
        };
  }
  if (kind === "archive") {
    const url = safeUrl(value.url);
    return url === null ||
      (value.sha256 !== undefined && optionalString(value.sha256) === null)
      ? malformedPluginSource()
      : {
          source: { id: `archive:${url}`, url },
          ref: optionalString(value.sha256),
          blockedReason: null,
        };
  }
  return {
    source: null,
    ref: null,
    blockedReason: "the Claude marketplace Plugin source type is unsupported",
  };
}

function malformedPluginSource(): Pick<
  MarketplacePluginEntry,
  "source" | "ref" | "blockedReason"
> {
  return {
    source: null,
    ref: null,
    blockedReason: "the Claude marketplace Plugin source is malformed",
  };
}

function pluginDependencyIssue(
  manifest: Record<string, unknown> | null,
  marketplace: MarketplacePluginEntry,
): string | null {
  if (
    (manifest?.dependencies !== undefined &&
      !isRecord(manifest.dependencies)) ||
    (marketplace.raw.dependencies !== undefined &&
      !isRecord(marketplace.raw.dependencies))
  )
    return "the Claude Plugin dependency declaration is malformed";
  if (
    marketplace.hasPluginDependencies ||
    hasDeclaredDependencies(manifest?.dependencies)
  )
    return "the Claude Plugin declares dependencies that can install an unselected Plugin boundary";
  return null;
}

function hasDeclaredDependencies(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0;
}

function githubRepository(value: unknown): string | null {
  const repo = optionalString(value);
  return repo !== null && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repo)
    ? repo
    : null;
}

function isExactNpmPackageName(value: string): boolean {
  return (
    value.length <= 214 &&
    /^(?:@[a-z\d](?:[a-z\d._~-]*[a-z\d])?\/)?[a-z\d](?:[a-z\d._~-]*[a-z\d])?$/.test(
      value,
    )
  );
}

function isExactNpmPackageVersion(value: string): boolean {
  return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:(?:0|[1-9]\d*)|(?:\d*[A-Za-z-][0-9A-Za-z-]*))(?:\.(?:(?:0|[1-9]\d*)|(?:\d*[A-Za-z-][0-9A-Za-z-]*)))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
    value,
  );
}

function safeUrl(value: unknown): string | null {
  const text = optionalString(value);
  if (text === null) return null;
  try {
    const url = new URL(text);
    return ["https:", "http:", "ssh:", "git:"].includes(url.protocol)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function safeRelativePath(value: string): string | null {
  if (isAbsolute(value)) return null;
  const normalized = value.replaceAll("\\", "/");
  const segments = normalized.split("/");
  return normalized.length === 0 || segments.includes("..") ? null : normalized;
}

async function managedRemoval(input: {
  readonly environment: InventoryScanEnvironment;
  readonly commandRunner: InventoryCommandRunner;
  readonly entry: RegistryEntry;
  readonly manager: ManagerProbe;
  readonly unsafeReason: string | null;
  readonly registry: StableJsonDocument;
  readonly settings: ScopeSettingsEvidence;
  readonly dataLocation: ArtifactLocation | null;
}): Promise<ManagedRemovalEvidence | null> {
  if (input.entry.record.scope === "managed") return null;
  const scope = input.entry.record.scope;
  const unavailableReason =
    input.unsafeReason ??
    (!input.manager.available
      ? "the Claude Code executable is not available"
      : input.manager.version === null
        ? "the installed Claude Code version could not be verified"
        : compareVersion(input.manager.version, safeQualifiedUninstallVersion) <
            0
          ? "Claude Code 2.1.212 or newer is required for exact marketplace-qualified uninstall"
          : null);
  const effects = [
    {
      kind: "modify-path" as const,
      path: input.registry.path,
      protection: input.registry.protection,
    },
    ...(input.settings.kind === "valid" ? input.settings.effects : []),
    ...(input.dataLocation === null
      ? []
      : [
          {
            kind: "remove-path" as const,
            path: input.dataLocation.path,
            protection: await protectionFor(
              input.dataLocation,
              input.commandRunner,
            ),
          },
        ]),
  ];
  const workingDirectory =
    scope === "user"
      ? ({ kind: "isolated-temporary" } as const)
      : ({
          kind: "exact",
          path:
            input.entry.record.projectPath ??
            input.environment.workspaceDirectory,
        } as const);

  return {
    adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
    operationId: `uninstall-${scope}-plugin`,
    availability:
      unavailableReason === null
        ? { kind: "available" }
        : { kind: "unavailable", reason: unavailableReason },
    trust: { kind: "trusted" },
    externalId: input.entry.pluginKey,
    invocation: {
      kind: "direct",
      command: {
        executable: CLAUDE_CODE_EXECUTABLE,
        arguments: claudeCodePluginUninstallArguments(
          scope,
          input.entry.pluginKey,
        ),
      },
      workingDirectory,
    },
    effects,
    verifications: [
      {
        kind: "record-absent",
        path: input.registry.path,
        format: "json",
        recordPointer: input.entry.recordPointer,
      },
      ...(input.settings.kind === "valid"
        ? input.settings.records.map((record) => ({
            kind: "record-absent" as const,
            path: record.document.path,
            format: "json" as const,
            recordPointer: record.recordPointer,
          }))
        : []),
    ],
  };
}

interface SettingsRecordEvidence {
  readonly id: string;
  readonly document: StableJsonDocument;
  readonly recordPointer: string;
  readonly cleanup: DeclarativeRecordCleanup;
}

type ScopeSettingsEvidence =
  | { readonly kind: "invalid" }
  | {
      readonly kind: "valid";
      readonly records: readonly SettingsRecordEvidence[];
      readonly snapshots: readonly PluginSettingsRecordSnapshot[];
      readonly effects: readonly {
        readonly kind: "modify-path";
        readonly path: string;
        readonly protection: ProtectionStatus;
      }[];
    };

async function scopeSettingsEvidence(
  environment: InventoryScanEnvironment,
  entry: RegistryEntry,
  commandRunner: InventoryCommandRunner,
  includePluginConfig: boolean,
): Promise<ScopeSettingsEvidence> {
  if (entry.record.scope === "managed") {
    return { kind: "valid", records: [], snapshots: [], effects: [] };
  }
  const scopePath = settingsPathFor(environment, entry.record);
  const userPath = join(claudeConfigRoot(environment), "settings.json");
  const fieldsByPath = new Map<
    string,
    Set<"enabledPlugins" | "pluginConfigs">
  >();
  fieldsByPath.set(scopePath, new Set(["enabledPlugins"]));
  if (includePluginConfig) {
    const fields = fieldsByPath.get(userPath) ?? new Set();
    fields.add("pluginConfigs");
    fieldsByPath.set(userPath, fields);
  }
  const records: SettingsRecordEvidence[] = [];
  const snapshots: PluginSettingsRecordSnapshot[] = [];
  const effects = new Map<
    string,
    {
      readonly kind: "modify-path";
      readonly path: string;
      readonly protection: ProtectionStatus;
    }
  >();
  for (const [path, fields] of fieldsByPath) {
    const result = await readStableJson(path, commandRunner);
    if (result.kind === "invalid") return { kind: "invalid" };
    if (result.kind === "absent") {
      for (const field of fields) {
        snapshots.push(
          settingsRecordSnapshot(
            path,
            `/${field}/${escapePointer(entry.pluginKey)}`,
            undefined,
            false,
          ),
        );
      }
      if (fields.has("enabledPlugins")) {
        effects.set(pathKey(path), {
          kind: "modify-path",
          path,
          protection: await protectionFor(
            absentFileLocation(path),
            commandRunner,
            true,
          ),
        });
      }
      continue;
    }
    if (!isRecord(result.document.value)) return { kind: "invalid" };
    if (fields.has("enabledPlugins")) {
      const enabled = result.document.value.enabledPlugins;
      if (enabled !== undefined && !isRecord(enabled)) {
        return { kind: "invalid" };
      }
      if (isRecord(enabled) && Object.hasOwn(enabled, entry.pluginKey)) {
        snapshots.push(
          settingsRecordSnapshot(
            path,
            `/enabledPlugins/${escapePointer(entry.pluginKey)}`,
            enabled[entry.pluginKey],
            true,
          ),
        );
        records.push(
          settingsRecordEvidence(
            "scope-settings-record",
            "claude-plugin-settings-record",
            result.document,
            `/enabledPlugins/${escapePointer(entry.pluginKey)}`,
            enabled[entry.pluginKey],
          ),
        );
      } else
        snapshots.push(
          settingsRecordSnapshot(
            path,
            `/enabledPlugins/${escapePointer(entry.pluginKey)}`,
            undefined,
            false,
          ),
        );
      effects.set(pathKey(path), {
        kind: "modify-path",
        path,
        protection: result.document.protection,
      });
    }
    if (fields.has("pluginConfigs")) {
      const configs = result.document.value.pluginConfigs;
      if (configs !== undefined && !isRecord(configs)) {
        return { kind: "invalid" };
      }
      if (isRecord(configs) && Object.hasOwn(configs, entry.pluginKey)) {
        snapshots.push(
          settingsRecordSnapshot(
            path,
            `/pluginConfigs/${escapePointer(entry.pluginKey)}`,
            configs[entry.pluginKey],
            true,
          ),
        );
        records.push(
          settingsRecordEvidence(
            "user-plugin-config-record",
            "claude-plugin-config-record",
            result.document,
            `/pluginConfigs/${escapePointer(entry.pluginKey)}`,
            configs[entry.pluginKey],
          ),
        );
        effects.set(pathKey(path), {
          kind: "modify-path",
          path,
          protection: result.document.protection,
        });
      } else
        snapshots.push(
          settingsRecordSnapshot(
            path,
            `/pluginConfigs/${escapePointer(entry.pluginKey)}`,
            undefined,
            false,
          ),
        );
    }
  }
  return {
    kind: "valid",
    records,
    snapshots: snapshots.sort((left, right) =>
      compareText(
        `${pathKey(left.path)}:${left.recordPointer}`,
        `${pathKey(right.path)}:${right.recordPointer}`,
      ),
    ),
    effects: [...effects.values()],
  };
}

function settingsRecordSnapshot(
  path: string,
  recordPointer: string,
  value: unknown,
  present: boolean,
): PluginSettingsRecordSnapshot {
  const base = { path, format: "json" as const, recordPointer };
  return present
    ? {
        ...base,
        present: true,
        digest: digest(Buffer.from(stringifyModel(value, 0), "utf8")),
      }
    : { ...base, present: false, digest: null };
}

function settingsRecordEvidence(
  id: string,
  namespace: string,
  document: StableJsonDocument,
  recordPointer: string,
  value: unknown,
): SettingsRecordEvidence {
  return {
    id,
    document,
    recordPointer,
    cleanup: recordCleanup(namespace, document, recordPointer, value),
  };
}

function settingsPathFor(
  environment: InventoryScanEnvironment,
  record: RegistryRecord,
): string {
  const configRoot = claudeConfigRoot(environment);
  if (record.scope === "user" || record.scope === "managed") {
    return join(configRoot, "settings.json");
  }
  const workspace = record.projectPath ?? environment.workspaceDirectory;
  return join(
    workspace,
    ".claude",
    record.scope === "local" ? "settings.local.json" : "settings.json",
  );
}

async function pluginResources(input: {
  readonly commandRunner: InventoryCommandRunner;
  readonly entry: RegistryEntry;
  readonly rootLocation: ArtifactLocation | null;
  readonly rootProtection: ProtectionStatus;
  readonly dataLocation: ArtifactLocation | null;
  readonly manifest: PluginManifest;
  readonly registryCleanup: DeclarativeRecordCleanup;
  readonly settings: ScopeSettingsEvidence;
  readonly declarativeCleanupAvailable: boolean;
}): Promise<readonly PluginResource[]> {
  const resources: PluginResource[] = [
    {
      kind: "configuration",
      id: "installed-registry-record",
      location: null,
      protection: null,
      cleanupId: input.declarativeCleanupAvailable
        ? input.registryCleanup.id
        : null,
    },
  ];
  if (input.settings.kind === "valid") {
    for (const record of input.settings.records) {
      resources.push({
        kind: "configuration",
        id: record.id,
        location: null,
        protection: null,
        cleanupId: input.declarativeCleanupAvailable ? record.cleanup.id : null,
      });
    }
  }
  if (input.rootLocation !== null) {
    resources.push({
      kind: "other",
      id: "installed-plugin-root",
      location: input.rootLocation,
      protection: input.rootProtection,
      cleanupId: null,
    });
    const defaultComponents: readonly ManifestComponent[] = [
      { kind: "command", id: "commands", relativePath: "commands" },
      { kind: "agent", id: "agents", relativePath: "agents" },
      { kind: "hook", id: "hooks", relativePath: "hooks" },
      { kind: "configuration", id: "settings", relativePath: "settings.json" },
      { kind: "configuration", id: "mcp-servers", relativePath: ".mcp.json" },
      { kind: "configuration", id: "lsp-servers", relativePath: ".lsp.json" },
      { kind: "other", id: "workflows", relativePath: "workflows" },
      { kind: "other", id: "output-styles", relativePath: "output-styles" },
      { kind: "other", id: "themes", relativePath: "themes" },
      { kind: "other", id: "monitors", relativePath: "monitors" },
      { kind: "other", id: "executables", relativePath: "bin" },
    ];
    resources.push(
      ...(await componentResources(
        [...defaultComponents, ...input.manifest.components],
        input.manifest.document,
        input.commandRunner,
        (path) =>
          safeManifestPath(
            input.entry.record.installPath,
            path === "." || path.startsWith("./") || path.startsWith("." + sep)
              ? path
              : "./" + path,
          ),
      )),
    );
  }
  if (input.dataLocation !== null) {
    resources.push({
      kind: "configuration",
      id: "persistent-data",
      location: input.dataLocation,
      protection: await protectionFor(input.dataLocation, input.commandRunner),
      cleanupId: null,
    });
  }
  return resources.sort((left, right) => compareText(left.id, right.id));
}

async function discoverSkillDirectories(
  pluginRoot: string,
  manifest: PluginManifest,
): Promise<readonly string[]> {
  const roots = new Map<string, string>();
  const defaultRoot = join(pluginRoot, "skills");
  roots.set(pathKey(defaultRoot), defaultRoot);
  for (const configured of manifest.skills) {
    const resolvedPath = safeManifestPath(pluginRoot, configured);
    if (resolvedPath !== null) roots.set(pathKey(resolvedPath), resolvedPath);
  }
  if (manifest.skills.length === 0) {
    const rootSkill = join(pluginRoot, "SKILL.md");
    if ((await lstat(rootSkill).catch(() => null))?.isFile() === true) {
      roots.set(pathKey(pluginRoot), pluginRoot);
    }
  }
  const skills = new Map<string, string>();
  for (const path of (
    await Promise.all(
      [...roots.values()].map((root) => directSkillDirectories(root, true)),
    )
  ).flat())
    skills.set(pathKey(path), path);
  return [...skills.values()].sort(compareText);
}

async function readPluginManifest(
  pluginRoot: string,
  commandRunner: InventoryCommandRunner,
): Promise<PluginManifest> {
  const result = await readStableJson(
    join(pluginRoot, ".claude-plugin", "plugin.json"),
    commandRunner,
  );
  if (result.kind === "absent") {
    return {
      name: null,
      description: null,
      version: null,
      skills: [],
      components: [],
      document: null,
      raw: null,
      invalid: false,
    };
  }
  if (result.kind === "invalid" || !isRecord(result.document.value)) {
    return {
      name: null,
      description: null,
      version: null,
      skills: [],
      components: [],
      document: null,
      raw: null,
      invalid: true,
    };
  }
  const value = result.document.value;
  const name = optionalString(value.name);
  if (name === null) {
    return {
      name: null,
      description: null,
      version: null,
      skills: [],
      components: [],
      document: result.document,
      raw: value,
      invalid: true,
    };
  }
  const skills = stringList(value.skills);
  const components = parseManifestComponents(pluginRoot, value);
  if (
    skills === null ||
    skills.some(
      (skillPath) => safeManifestPath(pluginRoot, skillPath) === null,
    ) ||
    components === null
  ) {
    return {
      name,
      description: optionalString(value.description),
      version: optionalString(value.version),
      skills: [],
      components: [],
      document: result.document,
      raw: value,
      invalid: true,
    };
  }
  return {
    name,
    description: optionalString(value.description),
    version: optionalString(value.version),
    skills,
    components,
    document: result.document,
    raw: value,
    invalid: false,
  };
}

function parseManifestComponents(
  pluginRoot: string,
  manifest: Record<string, unknown>,
): readonly ManifestComponent[] | null {
  const components: ManifestComponent[] = [];
  const fields = [
    ["commands", "command", "commands", false],
    ["agents", "agent", "agents", false],
    ["workflows", "other", "workflows", false],
    ["outputStyles", "other", "output-styles", false],
    ["hooks", "hook", "hooks", true],
    ["mcpServers", "configuration", "mcp-servers", true],
    ["lspServers", "configuration", "lsp-servers", true],
  ] as const;
  function addPaths(kind: PluginResource["kind"], id: string, value: unknown) {
    const paths = stringList(value);
    if (
      !paths ||
      paths.some((path) => safeManifestPath(pluginRoot, path) === null)
    )
      return false;
    addPathComponents(components, kind, "manifest-" + id, paths);
    return true;
  }
  for (const [field, kind, id, inline] of fields) {
    const value = manifest[field];
    if (inline && isRecord(value))
      components.push({ kind, id: "inline-" + id, relativePath: null });
    else if (!addPaths(kind, id, value)) return null;
  }
  const experimental = manifest.experimental;
  if (isRecord(experimental)) {
    if (!addPaths("other", "themes", experimental.themes)) return null;
    const monitors = experimental.monitors;
    if (Array.isArray(monitors)) {
      if (monitors.some((m) => !isRecord(m))) return null;
      components.push({
        kind: "other",
        id: "inline-monitors",
        relativePath: null,
      });
    } else if (!addPaths("other", "monitors", monitors)) return null;
  }
  return components;
}

function parseRegistry(
  value: unknown,
  environment: InventoryScanEnvironment,
): readonly RegistryEntry[] | null {
  if (
    !isRecord(value) ||
    value.version !== registryVersion ||
    !isRecord(value.plugins)
  ) {
    return null;
  }
  const entries: Omit<RegistryEntry, "duplicate">[] = [];
  for (const [pluginKey, records] of Object.entries(value.plugins).sort(
    ([left], [right]) => compareText(left, right),
  )) {
    const parsedKey = parsePluginKey(pluginKey);
    if (parsedKey === null || !Array.isArray(records)) return null;
    for (const [index, raw] of records.entries()) {
      if (!isRecord(raw)) return null;
      const scope = registryScope(raw.scope);
      const installPath = optionalString(raw.installPath);
      const projectPath = optionalString(raw.projectPath);
      if (
        scope === null ||
        installPath === null ||
        !isAbsolute(installPath) ||
        ((scope === "project" || scope === "local") &&
          (projectPath === null || !isAbsolute(projectPath)))
      ) {
        return null;
      }
      const record: RegistryRecord = {
        scope,
        installPath: resolve(installPath),
        version: optionalString(raw.version),
        projectPath: projectPath === null ? null : resolve(projectPath),
        installedAt: optionalString(raw.installedAt),
        lastUpdated: optionalString(raw.lastUpdated),
        gitCommitSha: optionalString(raw.gitCommitSha),
        raw,
      };
      entries.push({
        pluginKey,
        ...parsedKey,
        index,
        record,
        recordPointer: `/plugins/${escapePointer(pluginKey)}/${String(index)}`,
        boundaryId: boundaryId(pluginKey, record, environment),
      });
    }
  }
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = recordIdentity(entry.pluginKey, entry.record);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return entries.map((entry) => ({
    ...entry,
    duplicate:
      (counts.get(recordIdentity(entry.pluginKey, entry.record)) ?? 0) > 1,
  }));
}

function appliesToWorkspace(
  record: RegistryRecord,
  workspaceDirectory: string,
): boolean {
  return (
    record.scope === "user" ||
    record.scope === "managed" ||
    (record.projectPath !== null &&
      pathKey(record.projectPath) === pathKey(workspaceDirectory))
  );
}

function uniqueRegistryEntries(
  entries: readonly RegistryEntry[],
): readonly RegistryEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const identity = recordIdentity(entry.pluginKey, entry.record);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function modelScope(
  record: RegistryRecord,
  environment: InventoryScanEnvironment,
): Scope {
  return record.scope === "user" || record.scope === "managed"
    ? { kind: "user" }
    : {
        kind: "workspace",
        workspacePath: record.projectPath ?? environment.workspaceDirectory,
      };
}

function boundaryId(
  pluginKey: string,
  record: RegistryRecord,
  environment: InventoryScanEnvironment,
): string {
  return stableId(
    "plugin-boundary",
    CLAUDE_CODE_PLUGIN_ADAPTER_ID,
    pluginKey,
    record.scope,
    record.projectPath ?? environment.homeDirectory,
  );
}

function recordIdentity(pluginKey: string, record: RegistryRecord): string {
  return stringifyModel([pluginKey, record.scope, record.projectPath ?? ""], 0);
}

function countInstallPaths(
  entries: readonly RegistryEntry[],
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  for (const entry of entries) {
    const key = pathKey(entry.record.installPath);
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return result;
}

function countPluginScopes(
  entries: readonly RegistryEntry[],
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  for (const entry of entries) {
    result.set(entry.pluginKey, (result.get(entry.pluginKey) ?? 0) + 1);
  }
  return result;
}

async function installPathSafetyIssue(
  entry: RegistryEntry,
  cacheRoot: string,
  location: ArtifactLocation | null,
): Promise<string | null> {
  if (!pathIsWithin(cacheRoot, entry.record.installPath)) {
    return "the Claude plugin install path is outside the configured cache";
  }
  const expectedParent = join(
    cacheRoot,
    entry.marketplaceName,
    entry.pluginName,
  );
  if (!pathIsWithin(expectedParent, entry.record.installPath)) {
    return "the Claude plugin install path does not match its qualified plugin ID";
  }
  if (location === null) {
    const pathStats = await lstat(entry.record.installPath).catch(() => null);
    if (
      pathStats !== null &&
      !pathStats.isDirectory() &&
      !pathStats.isSymbolicLink()
    ) {
      return "the Claude plugin install path is not a directory or directory link";
    }
  }
  if (
    location?.canonicalPath !== null &&
    location?.canonicalPath !== undefined
  ) {
    const canonicalCache = await realpath(cacheRoot).catch(() => null);
    if (
      canonicalCache !== null &&
      !pathIsWithin(canonicalCache, location.canonicalPath)
    ) {
      return "the Claude plugin install path resolves outside its cache";
    }
  }
  return null;
}

async function probeManager(
  commandRunner: InventoryCommandRunner,
): Promise<ManagerProbe> {
  try {
    const result = await commandRunner.run({
      executable: CLAUDE_CODE_EXECUTABLE,
      arguments: ["--version"],
    });
    return {
      available: result.exitCode === 0,
      version: result.exitCode === 0 ? parseVersion(result.stdout) : null,
    };
  } catch {
    return { available: false, version: null };
  }
}

function parseVersion(value: string): readonly [number, number, number] | null {
  const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(value);
  return match === null
    ? null
    : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

async function scanNonInstallationPluginTrees(input: {
  readonly environment: InventoryScanEnvironment;
  readonly commandRunner: InventoryCommandRunner;
  readonly configRoot: string;
  readonly cacheRoot: string;
  readonly referencedPaths: ReadonlySet<string>;
}): Promise<NonInstallationFinding[]> {
  const findings: NonInstallationFinding[] = [];
  const cacheMarketplaces = await readdir(input.cacheRoot, {
    withFileTypes: true,
  }).catch(() => []);
  for (const marketplace of cacheMarketplaces) {
    if (!marketplace.isDirectory()) continue;
    const marketplacePath = join(input.cacheRoot, marketplace.name);
    const plugins = await readdir(marketplacePath, {
      withFileTypes: true,
    }).catch(() => []);
    for (const plugin of plugins) {
      if (!plugin.isDirectory()) continue;
      const pluginPath = join(marketplacePath, plugin.name);
      const versions = await readdir(pluginPath, {
        withFileTypes: true,
      }).catch(() => []);
      for (const version of versions) {
        if (!version.isDirectory()) continue;
        const versionPath = join(pluginPath, version.name);
        if (input.referencedPaths.has(pathKey(versionPath))) continue;
        findings.push(
          ...(await sourceSkillFindings({
            pluginRoot: versionPath,
            classification: "cache-or-vendor-artifact",
            sourceId: `${plugin.name}@${marketplace.name}`,
            scope: { kind: "user" },
            commandRunner: input.commandRunner,
          })),
        );
      }
    }
  }
  findings.push(
    ...(await sourceSkillFindings({
      pluginRoot: input.environment.workspaceDirectory,
      classification: "source-artifact",
      sourceId: `workspace:${input.environment.workspaceDirectory}`,
      scope: {
        kind: "workspace",
        workspacePath: input.environment.workspaceDirectory,
      },
      commandRunner: input.commandRunner,
      requireManifest: true,
    })),
  );
  findings.push(
    ...(await marketplaceSourceFindings({
      marketplacesRoot: join(input.configRoot, "plugins", "marketplaces"),
      commandRunner: input.commandRunner,
    })),
  );
  return [
    ...new Map(
      findings.map((finding) => [
        `${finding.classification}:${pathKey(finding.location.path)}`,
        finding,
      ]),
    ).values(),
  ];
}

async function marketplaceSourceFindings(input: {
  readonly marketplacesRoot: string;
  readonly commandRunner: InventoryCommandRunner;
}): Promise<NonInstallationFinding[]> {
  const findings: NonInstallationFinding[] = [];
  const marketplaces = await readdir(input.marketplacesRoot, {
    withFileTypes: true,
  }).catch(() => []);
  for (const marketplace of marketplaces) {
    if (!marketplace.isDirectory()) continue;
    const marketplaceRoot = join(input.marketplacesRoot, marketplace.name);
    const canonicalMarketplaceRoot = await realpath(marketplaceRoot).catch(
      () => null,
    );
    if (canonicalMarketplaceRoot === null) continue;
    const manifestResult = await readStableJson(
      join(marketplaceRoot, ".claude-plugin", "marketplace.json"),
      input.commandRunner,
    );
    if (
      manifestResult.kind !== "valid" ||
      !isRecord(manifestResult.document.value) ||
      !Array.isArray(manifestResult.document.value.plugins)
    ) {
      continue;
    }
    for (const plugin of manifestResult.document.value.plugins) {
      if (!isRecord(plugin)) continue;
      const pluginName = optionalString(plugin.name);
      const sourcePath = optionalString(plugin.source);
      if (pluginName === null || sourcePath === null) continue;
      const pluginRoot = safeManifestPath(marketplaceRoot, sourcePath);
      if (pluginRoot === null) continue;
      const pluginStats = await lstat(pluginRoot).catch(() => null);
      const canonicalPluginRoot = await realpath(pluginRoot).catch(() => null);
      if (
        pluginStats === null ||
        !pluginStats.isDirectory() ||
        canonicalPluginRoot === null ||
        !pathIsWithin(canonicalMarketplaceRoot, canonicalPluginRoot)
      ) {
        continue;
      }
      findings.push(
        ...(await sourceSkillFindings({
          pluginRoot,
          classification: "source-artifact",
          sourceId: `${pluginName}@${marketplace.name}`,
          scope: { kind: "user" },
          commandRunner: input.commandRunner,
        })),
      );
    }
  }
  return findings;
}

async function sourceSkillFindings(input: {
  readonly pluginRoot: string;
  readonly classification: "source-artifact" | "cache-or-vendor-artifact";
  readonly sourceId: string;
  readonly scope: Scope;
  readonly commandRunner: InventoryCommandRunner;
  readonly requireManifest?: boolean;
}): Promise<NonInstallationFinding[]> {
  const manifest = await readPluginManifest(
    input.pluginRoot,
    input.commandRunner,
  );
  if (
    manifest.invalid ||
    (input.requireManifest === true && manifest.raw === null)
  ) {
    return [];
  }
  const skillPaths = await discoverSkillDirectories(input.pluginRoot, manifest);
  const canonicalRoot = await realpath(input.pluginRoot).catch(() => null);
  const findings: NonInstallationFinding[] = [];
  for (const skillPath of skillPaths) {
    const location = await artifactLocation(skillPath, input.commandRunner);
    if (location === null) continue;
    if (
      canonicalRoot !== null &&
      location.canonicalPath !== null &&
      !pathIsWithin(canonicalRoot, location.canonicalPath)
    ) {
      continue;
    }
    findings.push(
      await sourceFinding({
        agentId,
        adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
        path: skillPath,
        location,
        classification: input.classification,
        sourceId: input.sourceId,
        sourceRoot: input.pluginRoot,
        scope: input.scope,
        commandRunner: input.commandRunner,
      }),
    );
  }
  return findings;
}

function recordCleanup(
  namespace: string,
  document: StableJsonDocument,
  recordPointer: string,
  record: unknown,
): DeclarativeRecordCleanup {
  return {
    id: stableId(namespace, pathKey(document.path), recordPointer),
    location: document.location,
    adapterId: CLAUDE_CODE_PLUGIN_ADAPTER_ID,
    format: "json",
    recordPointer,
    expectedFileHash: digest(document.bytes),
    expectedRecordHash: digest(Buffer.from(stringifyModel(record, 0), "utf8")),
    protection: document.protection,
  };
}

function absentFileLocation(path: string): ArtifactLocation {
  return { path, canonicalPath: null, artifactType: { kind: "file" } };
}

export function claudeConfigRoot(
  environment: InventoryScanEnvironment,
): string {
  return resolve(
    environment.agentHomeDirectories?.[agentId] ??
      join(environment.homeDirectory, ".claude"),
  );
}

function pluginDataDirectoryName(pluginKey: string): string {
  return pluginKey.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function safeManifestPath(pluginRoot: string, value: string): string | null {
  if (
    value !== "." &&
    value !== "./" &&
    !value.startsWith(`.${sep}`) &&
    !value.startsWith("./")
  ) {
    return null;
  }
  const candidate = resolve(pluginRoot, value);
  return pathIsWithin(pluginRoot, candidate) ? candidate : null;
}

function parsePluginKey(
  pluginKey: string,
): { readonly pluginName: string; readonly marketplaceName: string } | null {
  const separator = pluginKey.lastIndexOf("@");
  const pluginName = pluginKey.slice(0, separator);
  const marketplaceName = pluginKey.slice(separator + 1);
  const safeName = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
  if (
    separator <= 0 ||
    separator === pluginKey.length - 1 ||
    !safeName.test(pluginName) ||
    !safeName.test(marketplaceName)
  ) {
    return null;
  }
  return { pluginName, marketplaceName };
}

function registryScope(value: unknown): RegistryScope | null {
  return value === "user" ||
    value === "project" ||
    value === "local" ||
    value === "managed"
    ? value
    : null;
}

function stringList(value: unknown): readonly string[] | null {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    return null;
  }
  return [...new Set(value as string[])].sort(compareText);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function escapePointer(value: string): string {
  return value.replace(/~/g, "~0").replace(/\//g, "~1");
}
