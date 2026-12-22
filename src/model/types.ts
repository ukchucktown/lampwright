declare const modelIdBrand: unique symbol;

export type ModelId<Kind extends string> = string & {
  readonly [modelIdBrand]: Kind;
};

export type InventoryId = ModelId<"Inventory">;
export type InstallationId = ModelId<"Installation">;
export type FindingId = ModelId<"Finding">;
export type LogicalSkillId = ModelId<"LogicalSkill">;
export type RemovalPlanId = ModelId<"RemovalPlan">;
export type RemovalActionId = ModelId<"RemovalAction">;
export type VerificationCheckId = ModelId<"VerificationCheck">;

export type JsonPrimitive = boolean | number | string | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

export type StrongIdentityEvidence =
  | {
      readonly strength: "strong";
      readonly kind: "source";
      readonly sourceId: string;
      readonly skillPath: string;
    }
  | {
      readonly strength: "strong";
      readonly kind: "plugin";
      readonly pluginId: string;
      readonly skillId: string;
    }
  | {
      readonly strength: "strong";
      readonly kind: "canonical-target";
      readonly canonicalPath: string;
    }
  | {
      readonly strength: "strong";
      readonly kind: "package";
      readonly packageId: string;
    };

export type WeakIdentityEvidence =
  | {
      readonly strength: "weak";
      readonly kind: "name";
      readonly normalizedName: string;
    }
  | {
      readonly strength: "weak";
      readonly kind: "content-hash";
      readonly algorithm: "sha256";
      readonly digest: string;
    };

export type SkillIdentityEvidence =
  StrongIdentityEvidence | WeakIdentityEvidence;

export interface SkillIdentity {
  readonly strongEvidence: readonly StrongIdentityEvidence[];
  readonly weakEvidence: readonly WeakIdentityEvidence[];
}

export interface LogicalSkillIdentity extends SkillIdentity {
  readonly strongEvidence: readonly [
    StrongIdentityEvidence,
    ...StrongIdentityEvidence[],
  ];
}

export interface SkillDescriptor {
  readonly name: string;
  readonly description: string | null;
}

export type HarnessExposureStatus = "enabled" | "disabled" | "unresolved";
export type NativeControlFormat = "toml" | "json" | "jsonc";
export type NativeControlDocumentScope =
  "user" | "shared-workspace" | "local-workspace" | "workspace";
export type NativeControlLayerApplicability = true | false | "unresolved";
export type NativeControlSelectorValue =
  | {
      readonly kind: "codex-skills-config";
      readonly matchingRules: readonly {
        readonly index: number;
        readonly selector: {
          readonly kind: "path" | "name";
          readonly value: string;
        };
        readonly enabled: boolean;
      }[];
    }
  | {
      readonly kind: "claude-skill-overrides";
      readonly mode: "on" | "name-only" | "user-invocable-only" | "off" | null;
    }
  | { readonly kind: "gemini-disabled-skills"; readonly disabled: boolean }
  | {
      readonly kind: "antigravity-plugin-enabled";
      readonly requiresSetup: boolean;
      readonly enabled: boolean | null;
    }
  | {
      readonly kind: "codex-plugin-enabled";
      readonly enabled: boolean | null;
    }
  | {
      readonly kind: "claude-enabled-plugins";
      readonly enabled: boolean | null;
    }
  | {
      readonly kind: "gemini-extension-enablement";
      readonly overrides: readonly string[];
      readonly enabled: boolean;
      readonly scopePath: string;
    };
export interface NativeControlDocumentEvidence {
  readonly path: string;
  readonly format: NativeControlFormat;
  readonly scope: Scope;
  /** The harness-specific configuration layer, distinct from Skill Scope. */
  readonly documentScope: NativeControlDocumentScope;
  /** Whether this layer contributes to the effective runtime setting. */
  readonly applies: NativeControlLayerApplicability;
  readonly exists: boolean;
  readonly canonicalPath: string | null;
  readonly preimageHash: Sha256Digest | null;
  readonly protection: ProtectionStatus;
  /** Closed, mechanism-specific evidence; null only when the document is unsafe. */
  readonly selectorValue: NativeControlSelectorValue | null;
}
export type HarnessExposureControl =
  | { readonly kind: "unsupported"; readonly reason: string }
  | {
      readonly kind: "native";
      readonly mechanism:
        | "codex-skills-config"
        | "claude-skill-overrides"
        | "gemini-disabled-skills";
      readonly availability: Readonly<
        Record<"disable" | "enable", NativeControlOperationAvailability>
      >;
      readonly selector: {
        readonly kind: "path" | "name";
        readonly value: string;
      };
      readonly layers: readonly NativeControlDocumentEvidence[];
      readonly writableLayerPaths: readonly string[];
    };
export type NativeControlOperationAvailability =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: string };
export interface HarnessExposure {
  readonly harnessId: string;
  readonly status: HarnessExposureStatus;
  readonly control: HarnessExposureControl;
}

export type Scope =
  | { readonly kind: "user" }
  | { readonly kind: "workspace"; readonly workspacePath: string }
  | { readonly kind: "agent"; readonly agentId: string };

export type OwnershipConfidence = "declared" | "inferred";

export type FilesystemOwnership = {
  readonly kind: "filesystem";
  readonly confidence: OwnershipConfidence;
};

export type ManagerOwnership = {
  readonly kind: "manager";
  readonly managerId: string;
  readonly confidence: OwnershipConfidence;
};

export type PluginOwnership = {
  readonly kind: "plugin";
  readonly pluginId: string;
  readonly independentlySelectable: boolean;
  readonly confidence: OwnershipConfidence;
};

export type AgentRuntimeOwnership = {
  readonly kind: "agent-runtime";
  readonly agentId: string;
  readonly confidence: OwnershipConfidence;
};

export type UnknownOwnership = {
  readonly kind: "unknown";
  readonly confidence: "unknown";
};

export type Ownership =
  | FilesystemOwnership
  | ManagerOwnership
  | PluginOwnership
  | AgentRuntimeOwnership
  | UnknownOwnership;

export type ManagedOwnership = ManagerOwnership | PluginOwnership;

export type GitProtection =
  | { readonly kind: "outside-worktree" }
  | { readonly kind: "ignored"; readonly worktreeRoot: string }
  | { readonly kind: "protected"; readonly worktreeRoot: string };

export type SystemProtection =
  | { readonly kind: "none" }
  | { readonly kind: "system-skill"; readonly agentId: string };

export type FilesystemProtection =
  | { readonly kind: "writable" }
  | { readonly kind: "read-only"; readonly reason: string };

export interface ProtectionStatus {
  readonly git: GitProtection;
  readonly system: SystemProtection;
  readonly filesystem: FilesystemProtection;
}

export type ArtifactType =
  | { readonly kind: "file" }
  | { readonly kind: "directory" }
  | {
      readonly kind: "symbolic-link";
      readonly target: string;
      readonly broken: boolean;
    }
  | {
      readonly kind: "junction";
      readonly target: string;
      readonly broken: boolean;
    };

export interface ArtifactLocation {
  readonly path: string;
  readonly canonicalPath: string | null;
  readonly artifactType: ArtifactType;
}

export interface SourceReference {
  readonly id: string;
  readonly url: string | null;
}

export interface PluginReference {
  readonly id: string;
  readonly version: string | null;
}

export interface ManagerReference {
  readonly id: string;
}

export type RemovalTarget =
  | { readonly kind: "installation"; readonly installationId: InstallationId }
  | { readonly kind: "logical-skill"; readonly logicalSkillId: LogicalSkillId }
  | { readonly kind: "plugin"; readonly pluginBoundaryId: string }
  | { readonly kind: "source-group"; readonly groupId: InstallationGroupId };

export type InventoryRecordReference =
  | { readonly kind: "installation"; readonly installationId: InstallationId }
  | { readonly kind: "finding"; readonly findingId: FindingId };

export type DependencySource =
  | {
      readonly kind: "manifest";
      readonly path: string;
    }
  | {
      readonly kind: "adapter";
      readonly adapterId: string;
    };

export interface HardDependency {
  readonly kind: "hard";
  readonly dependentInstallationId: InstallationId;
  readonly target: RemovalTarget;
  readonly source: DependencySource;
  readonly reason: string;
}

export interface SoftReference {
  readonly kind: "soft";
  readonly referringRecord: InventoryRecordReference;
  readonly target: RemovalTarget;
  readonly evidence: string;
}

export type Dependency = HardDependency | SoftReference;

export type InstallationClassification =
  | "active-installation"
  | "managed-plugin-resource"
  | "standalone-project-skill";

export type InstallationStatus = "active" | "broken" | "unresolved";

export interface SuspensionArtifactEvidence {
  readonly location: ArtifactLocation;
  readonly protection: ProtectionStatus;
}

/** Planner-ready Availability evidence; ownership alone never authorizes suspension. */
export type SuspensionEvidence =
  | {
      readonly kind: "available";
      readonly artifacts: readonly [
        SuspensionArtifactEvidence,
        ...SuspensionArtifactEvidence[],
      ];
      readonly managerRecord: "not-applicable" | "preserved";
      readonly managerMayRecreate: boolean;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface AgentDestinationPreview {
  readonly directories: readonly string[];
  readonly state: "absent" | "linked" | "blocked";
  readonly reason: string | null;
}

export interface Installation {
  readonly id: InstallationId;
  readonly classification: InstallationClassification;
  readonly status: InstallationStatus;
  readonly skill: SkillDescriptor;
  readonly identity: SkillIdentity;
  readonly source: SourceReference | null;
  readonly plugin: PluginReference | null;
  readonly manager: ManagerReference | null;
  readonly adapterId: string | null;
  readonly pluginBoundaryId: string | null;
  /** The agent that owns this Installation's lifecycle location. */
  readonly agentId: string;
  /**
   * Every agent that can load this Skill at its discovered locations.
   *
   * Distinct from `agentId`: a Manager owns the Installation while placing
   * agent-native copies or links that several agents read. Populated from each
   * discovery path's declared evidence, never from the shape of a path.
   *
   * Empty only when no agent can currently load the Skill, as for a lock-only
   * record whose artifacts are absent. An active Installation always names at
   * least one agent.
   */
  readonly exposedTo: readonly string[];
  /** Per-harness availability is independent from lifecycle ownership. */
  readonly harnessExposures: readonly HarnessExposure[];
  /** Complete artifact-set authority for Suspended Disable. */
  readonly suspension: SuspensionEvidence;
  readonly scope: Scope;
  readonly location: ArtifactLocation;
  readonly contentHash: string | null;
  readonly modifiedAt: string | null;
  readonly ownership: Ownership;
  readonly protection: ProtectionStatus;
  /** Current Manager destinations for an active canonical Skill eligible for Add agent. */
  readonly agentDestinations?: readonly {
    /** Inventory confirmed a directory copy against this Installation. */
    readonly verifiedCopy?: true;
    readonly path: string;
    readonly agents: readonly string[];
  }[];
  /** Complete offline evidence for one Owner-controlled Update operation. */
  readonly update: UpdateEvidence;
  readonly removal: RemovalEvidence;
  readonly tags: readonly string[];
  readonly metadata: JsonObject;
}

export type NonInstallationClassification =
  "source-artifact" | "cache-or-vendor-artifact" | "system-skill" | "unknown";

interface NonInstallationFindingBase {
  readonly id: FindingId;
  readonly skill: SkillDescriptor;
  readonly identity: SkillIdentity;
  readonly source: SourceReference | null;
  readonly plugin: PluginReference | null;
  readonly manager: ManagerReference | null;
  readonly adapterId: string | null;
  readonly agentId: string | null;
  readonly scope: Scope | null;
  readonly location: ArtifactLocation;
  readonly contentHash: string | null;
  readonly modifiedAt: string | null;
  readonly ownership: Ownership;
  readonly protection: ProtectionStatus;
  readonly tags: readonly string[];
  readonly metadata: JsonObject;
}

export type NonInstallationFinding = NonInstallationFindingBase &
  (
    | {
        readonly classification:
          "source-artifact" | "cache-or-vendor-artifact" | "unknown";
      }
    | {
        readonly classification: "system-skill";
        readonly ownership: AgentRuntimeOwnership;
        readonly protection: ProtectionStatus & {
          readonly system: {
            readonly kind: "system-skill";
            readonly agentId: string;
          };
        };
      }
  );

export interface LogicalSkill {
  readonly id: LogicalSkillId;
  readonly skill: SkillDescriptor;
  readonly identity: LogicalSkillIdentity;
  readonly installationIds: readonly [InstallationId, ...InstallationId[]];
  /** The Group containing every Installation, or null when they disagree. */
  readonly groupId: InstallationGroupId | null;
  /** Whether Installations of one Skill belong to different Groups. */
  readonly spansGroups: boolean;
}

export type InstallationGroupId = ModelId<"InstallationGroup">;

/**
 * How strongly a Group's shared origin is known.
 *
 * `declared` evidence comes from an Owner's own record, such as a Manager lock
 * entry naming a source. `structural` is reserved for evidence derived from the
 * filesystem, such as a shared repository remote; no discovery path emits it
 * yet.
 */
export type InstallationGroupTier = "declared" | "structural";

export type InstallationGroupEvidence =
  | {
      readonly tier: "declared";
      readonly kind: "manager-source";
      readonly managerId: string;
      readonly sourceId: string;
    }
  | {
      readonly tier: "structural";
      readonly kind: "repository-remote";
      readonly remoteUrl: string;
    };

/**
 * Installations a single act of installation put in place together.
 *
 * A Group is navigational and selectable: it expands to its exact member
 * Installations. It never merges Skill identities, and membership is not
 * evidence that two Skills are the same Skill. Plugin bundles are represented
 * by their `PluginBoundary` instead, so they are never also a Group.
 */
export interface InstallationGroup {
  readonly id: InstallationGroupId;
  readonly label: string;
  readonly tier: InstallationGroupTier;
  readonly evidence: InstallationGroupEvidence;
  readonly scope: Scope;
  readonly installationIds: readonly [InstallationId, ...InstallationId[]];
}

export interface WeakIdentityHint {
  readonly evidence: WeakIdentityEvidence;
  readonly installationIds: readonly [
    InstallationId,
    InstallationId,
    ...InstallationId[],
  ];
}

export interface Inventory {
  readonly schemaVersion: 1;
  readonly id: InventoryId;
  readonly scannedAt: string;
  readonly installations: readonly Installation[];
  readonly otherFindings: readonly NonInstallationFinding[];
  readonly logicalSkills: readonly LogicalSkill[];
  readonly identityHints: readonly WeakIdentityHint[];
  readonly groups: readonly InstallationGroup[];
  readonly plugins: readonly PluginBoundary[];
  readonly dependencies: readonly Dependency[];
}

export type ApprovalRequirement =
  | { readonly kind: "confirmation" }
  | { readonly kind: "brute-force-confirmation" }
  | {
      readonly kind: "force-override";
      readonly safeguards: readonly ("dependency" | "ambiguity")[];
    }
  | {
      readonly kind: "adapter-trust";
      readonly adapterId: string;
      readonly contentHash: string;
    }
  | {
      readonly kind: "package-trust";
      readonly runner: PackageRunner;
      readonly packageName: string;
      readonly packageVersion: string;
      readonly adapterHash: string;
    };

export interface ExecutionApprovals {
  readonly grants: readonly ApprovalRequirement[];
}

export type FallbackAvailability =
  | {
      readonly kind: "available";
      readonly requiresSeparateConfirmation: true;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface EphemeralPackageExecution {
  readonly runner: PackageRunner;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly adapterHash: string;
  readonly mayDownload: true;
}

export type PackageRunner = "npx";

export interface ExecutableCommand {
  readonly executable: string;
  readonly arguments: readonly string[];
}

export type ManagedRemovalInvocation =
  | {
      readonly kind: "direct";
      readonly command: ExecutableCommand;
      readonly workingDirectory?:
        | { readonly kind: "exact"; readonly path: string }
        | { readonly kind: "isolated-temporary" }
        | null;
    }
  | {
      readonly kind: "ephemeral-package";
      readonly packageExecution: EphemeralPackageExecution;
      readonly packageArguments: readonly string[];
    };

export type ManagedUpdateInvocation =
  | {
      readonly kind: "direct";
      readonly command: ExecutableCommand;
      readonly workingDirectory:
        | { readonly kind: "exact"; readonly path: string }
        | { readonly kind: "isolated-temporary" };
    }
  | {
      readonly kind: "ephemeral-package";
      readonly packageExecution: EphemeralPackageExecution;
      readonly packageArguments: readonly string[];
      readonly workingDirectory:
        | { readonly kind: "exact"; readonly path: string }
        | { readonly kind: "isolated-temporary" };
    };

export type AdapterExecutionTrust =
  | { readonly kind: "trusted" }
  | {
      readonly kind: "blocked";
      readonly adapterId: string;
      readonly contentHash: string;
    };

export type UpdateEvidence =
  | { readonly kind: "unsupported"; readonly reason: string }
  | { readonly kind: "unresolved"; readonly reason: string }
  | {
      readonly kind: "managed";
      readonly operation: ManagedUpdateEvidence;
    };

export type ManagedUpdateAvailability =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: string };

export type UpdateRevisionEvidence =
  | {
      readonly kind: "owner-value";
      readonly path: string;
      readonly format: DeclarativeDocumentFormat;
      readonly recordPointer: string;
      readonly value: string | number;
    }
  | {
      readonly kind: "content-hash";
      readonly path: string;
      readonly digest: Sha256Digest;
    };

export type UpdateLocalChangeEvidence =
  | {
      readonly kind: "unchanged" | "changed";
      readonly path: string;
      readonly expectedDigest: Sha256Digest;
      readonly actualDigest: Sha256Digest;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface ManagedUpdateEffect {
  readonly kind:
    | "mutation-root"
    | "configuration-path"
    | "codex-marketplace-checkout"
    | "antigravity-plugin-checkout";
  readonly path: string;
  readonly exists: boolean;
  readonly protection: ProtectionStatus;
}

export type ManagedUpdateVerificationEvidence =
  | { readonly kind: "path-present"; readonly path: string }
  | {
      readonly kind: "record-present";
      readonly path: string;
      readonly format: DeclarativeDocumentFormat;
      readonly recordPointer: string;
    }
  | { readonly kind: "owner-state-present"; readonly externalId: string }
  | {
      readonly kind: "revision-content-hash";
      readonly path: string;
    }
  | {
      readonly kind: "revision-manifest-value";
      readonly path: string;
      readonly format: DeclarativeDocumentFormat;
      readonly recordPointer: string;
      readonly value: string | number;
    }
  | {
      readonly kind: "command-succeeds";
      readonly command: ExecutableCommand;
      readonly successExitCodes: readonly number[];
    };

export interface AntigravityCheckout {
  readonly origin: string;
  readonly head: string;
  readonly branch: string;
}

export interface CodexClone {
  readonly path: string;
  readonly origin: string;
  readonly head: string;
  readonly catalogDigest: string;
  readonly configDigest: string;
  readonly refs: string;
  readonly network: "required";
}
export interface ManagedUpdateEvidence {
  readonly codexClone?: CodexClone;
  /** Antigravity stages a verified source before refreshing a single user Plugin. */
  readonly antigravity?: {
    readonly checkout?: AntigravityCheckout;
    readonly method: "install" | "import";
    readonly binding: string;
    readonly sourceHash: string | null;
    readonly acquisition: ExecutableCommand | null;
    readonly subdirectory: string | null;
    readonly receiptPath: string;
    readonly receiptHash: string | null;
  };
  readonly adapterId: string;
  readonly operationId: string;
  readonly availability: ManagedUpdateAvailability;
  readonly trust: AdapterExecutionTrust;
  readonly owner: ManagedOwnership;
  readonly externalId: string;
  readonly invocation: ManagedUpdateInvocation;
  readonly source: SourceReference;
  /** `null` means that the recorded Owner policy does not pin a named ref. */
  readonly ref: string | null;
  readonly scope: Scope;
  readonly currentRevision: readonly [
    UpdateRevisionEvidence,
    ...UpdateRevisionEvidence[],
  ];
  readonly ownerRecordDigest: Sha256Digest;
  readonly effects: readonly ManagedUpdateEffect[];
  readonly network:
    | { readonly kind: "none" }
    | { readonly kind: "required"; readonly reason: string };
  readonly packageDownload:
    | { readonly kind: "none" }
    | {
        readonly kind: "possible";
        readonly packageName: string;
        readonly packageVersion: string;
      };
  readonly localChanges: UpdateLocalChangeEvidence;
  readonly verifications: readonly ManagedUpdateVerificationEvidence[];
}

export type ManagedRemovalAvailability =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface ManagedRemovalEvidence {
  readonly codexClone?: CodexClone;
  readonly adapterId: string;
  readonly operationId: string;
  readonly availability: ManagedRemovalAvailability;
  readonly trust: AdapterExecutionTrust;
  readonly externalId: string | null;
  readonly invocation: ManagedRemovalInvocation;
  readonly effects: readonly ManagedRemovalEffect[];
  readonly verifications: readonly ManagedVerificationEvidence[];
}

export interface ManagedRemovalEffect {
  readonly kind: "remove-path" | "modify-path";
  readonly path: string;
  readonly protection: ProtectionStatus;
}

export type DeclarativeDocumentFormat = "json" | "jsonc" | "yaml";

export interface Sha256Digest {
  readonly algorithm: "sha256";
  readonly digest: string;
}

export type ManagedVerificationEvidence =
  | {
      readonly kind: "path-absent";
      readonly path: string;
    }
  | {
      readonly kind: "record-absent";
      readonly path: string;
      readonly format: DeclarativeDocumentFormat;
      readonly recordPointer: string;
    }
  | {
      readonly kind: "owner-state-absent";
      readonly externalId: string;
    }
  | {
      readonly kind: "command-succeeds";
      readonly command: ExecutableCommand;
      readonly successExitCodes: readonly number[];
    };

export interface DeclarativeRecordCleanup {
  readonly id: string;
  readonly location: ArtifactLocation;
  readonly adapterId: string;
  readonly format: DeclarativeDocumentFormat;
  readonly recordPointer: string;
  readonly expectedFileHash: Sha256Digest;
  readonly expectedRecordHash: Sha256Digest;
  readonly protection: ProtectionStatus;
}

export interface SupplementalRemovalArtifact {
  readonly location: ArtifactLocation;
  readonly protection: ProtectionStatus;
}

export interface RemovalEvidence {
  readonly managed: ManagedRemovalEvidence | null;
  readonly fallback: FallbackAvailability;
  readonly primaryArtifactPresent?: boolean;
  readonly supplementalArtifacts?: readonly SupplementalRemovalArtifact[];
  readonly recordCleanups: readonly DeclarativeRecordCleanup[];
}

export type PluginResourceKind =
  "agent" | "command" | "hook" | "configuration" | "other";

export interface PluginResource {
  readonly retainedDuringMarketplaceUpgrade?: true;
  readonly kind: PluginResourceKind;
  readonly id: string;
  readonly location: ArtifactLocation | null;
  readonly protection: ProtectionStatus | null;
  readonly cleanupId: string | null;
}

export type PluginAvailabilityControl =
  | { readonly kind: "unsupported"; readonly reason: string }
  | {
      readonly kind: "native";
      readonly mechanism:
        | "antigravity-plugin-enabled"
        | "codex-plugin-enabled"
        | "claude-enabled-plugins"
        | "gemini-extension-enablement";
      readonly availability: Readonly<
        Record<"disable" | "enable", NativeControlOperationAvailability>
      >;
      readonly selector: {
        readonly kind: "plugin-id";
        readonly value: string;
      };
      readonly layers: readonly NativeControlDocumentEvidence[];
      readonly writableLayerPaths: readonly string[];
    };

export interface PluginAvailability {
  readonly status: HarnessExposureStatus;
  readonly control: PluginAvailabilityControl;
}

interface PluginSettingsRecordSnapshotBase {
  readonly path: string;
  readonly format: DeclarativeDocumentFormat;
  readonly recordPointer: string;
}

export type PluginSettingsRecordSnapshot = PluginSettingsRecordSnapshotBase &
  (
    | { readonly present: true; readonly digest: Sha256Digest }
    | { readonly present: false; readonly digest: null }
  );

export interface GeminiExtensionUpdatePolicy {
  readonly kind: "gemini-extension";
  readonly installType: "git" | "local" | "github-release";
  readonly autoUpdate: boolean | null;
  readonly allowPreRelease: boolean | null;
}

/** Local owner evidence for grouping installed Plugins across harnesses. */
export interface PluginMarketplace {
  /** External whole-repository GitHub Plugin source from the entry, independent of the marketplace origin. */
  readonly repository?: string;
  readonly antigravityIssue?: string;
  readonly ownerScope?: string;
  readonly id: string;
  readonly name: string;
  readonly pluginKey: string | null;
  readonly scope: Scope;
}

export interface PluginBoundary {
  readonly codexLocalMarketplace?: true;
  /** Local origin and fingerprints for the Antigravity Plugin directory and owner records. */
  readonly antigravity?: {
    readonly checkout?: AntigravityCheckout;
    readonly scope: Scope;
    readonly root: string;
    readonly source: string | null;
    readonly treeHash: string | null;
    readonly importHash: Sha256Digest | null;
  };
  readonly marketplace?: PluginMarketplace;
  readonly id: string;
  readonly pluginId: string;
  readonly version: string | null;
  readonly adapterId: string | null;
  /** Agent harnesses that load or manage this installed Plugin. */
  readonly exposedTo: readonly string[];
  readonly ownership: PluginOwnership;
  /**
   * Whether the agent runtime ships this Plugin with itself.
   *
   * Declared by the owning system, never inferred from a name or version. A
   * Runtime defaults are visible inventory evidence, but stay outside every
   * removal boundary even when their Owner advertises a removal operation.
   */
  readonly runtimeDefault: boolean;
  readonly installationIds: readonly InstallationId[];
  readonly resources: readonly PluginResource[];
  /** Opaque hashes of settings records whose state the Owner must preserve. */
  readonly settingsRecords?: readonly PluginSettingsRecordSnapshot[];
  /** Owner policy fields that a Plugin Update must preserve exactly. */
  readonly updatePolicy?: GeminiExtensionUpdatePolicy;
  /** Whole-Plugin runtime availability, independent from child Skill controls. */
  readonly availability: PluginAvailability;
  /** Complete offline evidence for one whole-Plugin Update operation. */
  readonly update: UpdateEvidence;
  readonly removal: RemovalEvidence;
}

interface RemovalActionBase {
  readonly id: RemovalActionId;
  readonly affectedInstallationIds: readonly InstallationId[];
  readonly dependsOn: readonly RemovalActionId[];
  readonly approvals: readonly ApprovalRequirement[];
}

interface SingleTargetRemovalActionBase extends RemovalActionBase {
  readonly target: RemovalTarget;
}

export type ManagedRemovalAction = SingleTargetRemovalActionBase & {
  readonly codexClone?: CodexClone;
  readonly kind: "managed-removal";
  readonly owner: ManagedOwnership;
  readonly adapterId: string;
  readonly operationId: string;
  readonly invocation: ManagedRemovalInvocation;
  readonly fallback: FallbackAvailability;
  readonly effects: readonly ManagedRemovalEffect[];
  readonly verifications: readonly ManagedVerificationEvidence[];
};

export type QuarantineAction = SingleTargetRemovalActionBase & {
  readonly kind: "quarantine";
  readonly location: ArtifactLocation;
};

export type RecordCleanupAction = RemovalActionBase & {
  readonly kind: "record-cleanup";
  readonly affectedTargets: readonly RemovalTarget[];
  readonly location: ArtifactLocation;
  readonly adapterId: string;
  readonly format: DeclarativeDocumentFormat;
  readonly expectedFileHash: Sha256Digest;
  readonly protection: ProtectionStatus;
  readonly records: readonly RecordCleanupRecord[];
};

export interface RecordCleanupRecord {
  readonly recordPointer: string;
  readonly expectedRecordHash: Sha256Digest;
}

export type RemovalAction =
  ManagedRemovalAction | QuarantineAction | RecordCleanupAction;

export type PlanBlock =
  | {
      readonly kind: "hard-dependency";
      readonly target: RemovalTarget;
      readonly dependency: HardDependency;
      readonly overridable: true;
    }
  | {
      readonly kind: "ambiguous-ownership";
      readonly target: RemovalTarget;
      readonly reason: string;
      readonly overridable: true;
    }
  | {
      readonly kind: "git-protection";
      readonly target: RemovalTarget;
      readonly path: string;
      readonly overridable: false;
    }
  | {
      readonly kind: "system-skill";
      readonly target: RemovalTarget;
      readonly agentId: string;
      readonly overridable: false;
    }
  | {
      readonly kind: "runtime-default-plugin";
      readonly target: Extract<RemovalTarget, { kind: "plugin" }>;
      readonly pluginId: string;
      readonly exposedTo: readonly string[];
      readonly overridable: false;
    }
  | {
      readonly kind: "filesystem-permission";
      readonly target: RemovalTarget;
      readonly path: string;
      readonly reason: string;
      readonly overridable: false;
    }
  | {
      readonly kind: "cleanup-conflict";
      readonly target: RemovalTarget;
      readonly path: string;
      readonly reason: string;
      readonly overridable: false;
    }
  | {
      readonly kind: "adapter-trust";
      readonly target: RemovalTarget;
      readonly adapterId: string;
      readonly contentHash: string;
      readonly overridable: false;
    }
  | {
      readonly kind: "plugin-boundary";
      readonly target: RemovalTarget;
      readonly pluginId: string;
      readonly alternative: Extract<RemovalTarget, { kind: "plugin" }>;
      readonly overridable: false;
    }
  | {
      readonly kind: "managed-removal-unavailable";
      readonly target: RemovalTarget;
      readonly reason: string;
      readonly fallback: FallbackAvailability;
      readonly overridable: false;
    };

export type PlanWarning =
  | {
      readonly kind: "soft-reference";
      readonly target: RemovalTarget;
      readonly reference: SoftReference;
    }
  | {
      readonly kind: "plugin-impact";
      readonly antigravity?: { readonly scope: Scope; readonly root: string };
      readonly target: RemovalTarget;
      readonly pluginId: string;
      readonly affectedResources: readonly string[];
    }
  | {
      readonly kind: "ephemeral-download";
      readonly target: RemovalTarget;
      readonly packageExecution: EphemeralPackageExecution;
    }
  | {
      readonly kind: "unreconciled-owner-state";
      readonly target: RemovalTarget;
      readonly owner: ManagedOwnership;
      readonly reason: string;
    };

export type VerificationCheck =
  | {
      readonly id: VerificationCheckId;
      readonly kind: "target-unavailable";
      readonly target: RemovalTarget;
    }
  | {
      readonly id: VerificationCheckId;
      readonly kind: "path-absent";
      readonly actionId: RemovalActionId;
      readonly path: string;
    }
  | {
      readonly id: VerificationCheckId;
      readonly kind: "owner-state-absent";
      readonly actionId: RemovalActionId;
      readonly owner: ManagedOwnership;
      readonly externalId: string;
    }
  | {
      readonly id: VerificationCheckId;
      readonly kind: "record-absent";
      readonly actionId: RemovalActionId;
      readonly path: string;
      readonly format: DeclarativeDocumentFormat;
      readonly recordPointer: string;
      readonly expectedRecordHash: Sha256Digest | null;
    }
  | {
      readonly id: VerificationCheckId;
      readonly kind: "command-succeeds";
      readonly actionId: RemovalActionId;
      readonly command: ExecutableCommand;
      readonly successExitCodes: readonly number[];
    };

export interface RemovalPlan {
  readonly schemaVersion: 1;
  readonly id: RemovalPlanId;
  readonly inventoryId: InventoryId;
  readonly createdAt: string;
  readonly intent: RemovalPlanIntent;
  readonly targets: readonly RemovalTarget[];
  readonly actions: readonly RemovalAction[];
  readonly blocks: readonly PlanBlock[];
  readonly warnings: readonly PlanWarning[];
  readonly verificationChecks: readonly VerificationCheck[];
}

export type RemovalPlanMode = "managed-first" | "brute-force";

export type RemovalPlanIntent =
  | {
      readonly kind: "targets";
      readonly targets: readonly RemovalTarget[];
      readonly force: boolean;
      readonly mode: RemovalPlanMode;
    }
  | {
      readonly kind: "all";
      readonly includePlugins: boolean;
      readonly force: boolean;
      readonly mode: RemovalPlanMode;
    };

export interface ExecutionError {
  readonly code: string;
  readonly message: string;
  readonly details: JsonObject;
}

interface ActionResultBase {
  readonly actionId: RemovalActionId;
  readonly startedAt: string;
  readonly completedAt: string;
}

export type ActionResult =
  | (ActionResultBase & {
      readonly status: "succeeded" | "unchanged";
      readonly details: JsonObject;
    })
  | (ActionResultBase & {
      readonly status: "failed";
      readonly error: ExecutionError;
    })
  | (ActionResultBase & {
      readonly status: "blocked";
      readonly blockedByActionIds: readonly [
        RemovalActionId,
        ...RemovalActionId[],
      ];
      readonly reason: string;
    })
  | (ActionResultBase & {
      readonly status: "skipped";
      readonly reason: string;
    });

export type TargetResult =
  | {
      readonly target: RemovalTarget;
      readonly status: "removed" | "unchanged";
      readonly actionIds: readonly RemovalActionId[];
    }
  | {
      readonly target: RemovalTarget;
      readonly status: "partially-removed" | "unresolved" | "failed";
      readonly actionIds: readonly RemovalActionId[];
      readonly reason: string;
    }
  | {
      readonly target: RemovalTarget;
      readonly status: "blocked";
      readonly actionIds: readonly RemovalActionId[];
      readonly reason: string;
    };

export type VerificationResult =
  | {
      readonly checkId: VerificationCheckId;
      readonly status: "passed";
      readonly details: JsonObject;
    }
  | {
      readonly checkId: VerificationCheckId;
      readonly status: "failed";
      readonly error: ExecutionError;
    }
  | {
      readonly checkId: VerificationCheckId;
      readonly status: "skipped";
      readonly reason: string;
    };

export type ExecutionStatus = "succeeded" | "partial" | "failed" | "blocked";

export interface ExecutionReport {
  readonly schemaVersion: 1;
  readonly planId: RemovalPlanId;
  readonly inventoryId: InventoryId;
  readonly finalInventoryId: InventoryId | null;
  readonly rescanError: ExecutionError | null;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly status: ExecutionStatus;
  readonly actionResults: readonly ActionResult[];
  readonly targetResults: readonly TargetResult[];
  readonly verificationResults: readonly VerificationResult[];
  readonly fallbackPlans: readonly RemovalPlan[];
}
