# Module design

This document places implementation seams so the CLI, terminal UI, adapters, and platform integrations can be developed independently without duplicating cleanup logic.

## Design objective

The application should expose a small number of deep module interfaces. Callers choose what they want; modules hide discovery, ownership resolution, safety rules, ordering, filesystem behavior, and verification.

The terminal UI and non-interactive CLI are callers of the same interfaces. Neither may implement discovery, safety, or removal rules itself.

## Catalog document

The [Catalog contract](./catalog.md) defines the shared parser, writer and
identity key. The document module accepts text or values and performs no
I/O. Inventory supplies local evidence, Planning compares assignments and
Execution applies approved operations. Neither UI interprets YAML or builds
manager commands.

## Inventory module

Interface:

```ts
scan(request: ScanRequest): Promise<Inventory>
```

The module owns:

- Platform and project root resolution
- Built-in and local adapter discovery
- Filesystem, link, manifest, and manager evidence collection
- Finding classification
- Git protection lookup
- Skill identity evidence and logical grouping
- Normalized and namespaced metadata
- Hard-dependency and soft-reference discovery
- Materialization of planner-ready Owner operations, fallback evidence,
  resolved direct or ephemeral-package invocations, protected managed effects,
  concrete verification checks, exact declarative record cleanup, and physical
  Plugin boundaries from compiled Adapters
- Materialization of per-harness Skill and complete-Plugin availability status,
  safe native enablement controls, exact configuration evidence, and
  availability verification
- Materialization of planner-ready Managed Update operations, current revision
  evidence, source policy, declared mutation roots, network disclosure, local
  change evidence, and concrete Update verification
- Semantic Inventory fingerprinting over normalized evidence, excluding scan
  time

The returned Inventory is immutable and disposable. Tests exercise the module through `scan` against temporary filesystem fixtures and fake command execution.

Git protection performs a bounded ancestor-marker lookup before it invokes
Git. The Inventory interface hides that optimization. Tests assert both the
protection outcome and the number of structured Git commands, so discovery
cannot regress to one worktree probe per Artifact outside a worktree.

The normalized Harness Exposure and native evidence contract is defined in
[Native Skill and Plugin availability controls](./availability-controls.md). Status and
control support are independent; malformed or ambiguous configuration is
unresolved rather than silently treated as an enabled default.

## Planning module

Interface:

```ts
plan(inventory: Inventory, intent: RemovalIntent): RemovalPlan
planAvailability(
  inventory: Inventory,
  disabledEntries: readonly DisabledEntry[],
  intent: AvailabilityIntent,
  enablePreviews?: readonly EnablePreview[],
): AvailabilityPlan
availabilityEnableEntries(
  inventory: Inventory,
  disabledEntries: readonly DisabledEntry[],
  intent: AvailabilityIntent,
): readonly DisabledEntry[]
planUpdate(inventory: Inventory, intent: UpdateIntent): UpdatePlan
```

This is an in-process module with no side effects. It owns:

- Target resolution
- Plugin ownership expansion
- Dependency ordering
- Protection and ambiguity blocks
- Managed versus brute-force action selection
- Confirmation and package-trust requirements
- Verification expectations
- Normalized intent materialization for fresh-scan/replan validation
- Harness Exposure expansion, Native Disable selection, Suspended Disable
  eligibility, name-control ambiguity, and enablement ordering
- Update Target expansion, complete-member authority, Owner operation
  selection, local-change blocks, and Update verification expectations

Planning consumes only materialized Inventory evidence. It does not load or
interpret Adapter catalogs and does not probe the live machine. This preserves
the two-argument pure interface while allowing Inventory and Adapter loading to
evolve behind their own seams.

The returned plan is a complete value suitable for terminal rendering, JSON output, approval, and later execution. Tests should assert plans rather than internal rule functions.

Complete means Execution receives resolved structured invocations, precise
record mutations with expected hashes and protection, and concrete verification
checks. It must not reopen an Adapter catalog to recover executable behavior.

## Execution module

Interface:

```ts
const execution = createExecutionModule(options)
execution.execute(plan: RemovalPlan, approvals: Approvals): Promise<ExecutionReport>
execution.executeAvailability(
  plan: AvailabilityPlan,
  approvals: Approvals,
): Promise<AvailabilityReport>
execution.executeUpdate(
  plan: UpdatePlan,
  approvals: Approvals,
): Promise<UpdateReport>
```

The module owns:

- Plan freshness checks
- Managed command invocation
- Explicit failure boundaries
- Quarantine operations
- Declarative record cleanup
- Dependency-aware continuation
- Final rescans and verification
- Audit reporting
- Exact native availability configuration mutation and verification
- Suspended Disable and Enable through the Disabled Storage module
- Managed Update invocation and lifecycle-identity verification

`ExecutionModuleOptions` injects a fresh Inventory scan closure, pure replanner,
Quarantine module, structured process runner, live Git inspector, package-trust
store, audit writer, clock, local-state root, and optional concurrency bound.
The module compares the full freshly replanned value excluding only its
timestamp. It never reloads an Adapter or reconstructs an Owner command.

Actions expose only approved plan authority. Managed commands run without a
shell; exact `npx` packages use an isolated temporary working directory and
Lampwright-owned cache. Quarantine provenance is reconstructed from the fresh
Inventory. Declarative record cleanup verifies the complete file and selected
record hashes, captures its preimage in Quarantine, and fails closed on links,
hard links, ambiguous documents, or changes. A bounded dependency scheduler
continues independent branches and blocks dependents of failed or skipped
actions.

The final rescan drives concrete verification and any offerable fallback.
Non-target checks are bound to their authorizing action and skipped unless it
completed successfully. Managed actions retain the exact declaration evidence
needed to validate that binding without reloading an Adapter. A post-mutation
rescan failure is returned and audited as a typed report error; it cannot claim
verification or fallback. A
fallback is a new complete `brute-force` plan against the final Inventory, not
an action hidden inside the managed plan. Audit and exact package-trust state
are written lazily. See [Execution](./execution.md) and
[ADR 0005](./adr/0005-treat-owner-processes-as-declared-mutation-boundaries.md).

The external interface does not expose process spawning or filesystem primitives. Those are internal seams with production and test adapters.

Availability execution uses the same freshness, protection, exact-preimage,
dependency, audit, rescan, and typed-report rules as removal. It does not turn a
name match into identity authority, construct a harness command in the
presentation layer, or move a fallback artifact outside Disabled Storage.

Update execution also uses the shared freshness, process, trust, dependency,
audit, and rescan implementation. It accepts only a self-contained Update Plan.
It does not contact a remote source before Execution, construct an Owner command
from presentation state, create a filesystem fallback, or write an Update
preimage to Quarantine or Disabled Storage. The final Inventory must preserve
the strong identity, source, ref, Scope, and Owner of each successful target.

### Add agent

For one Installation, `createAddAgentModule().previewBatch` accepts the
selected agent IDs. Its plan contains the Installation ID, the selected
agents, one action per destination, and any block. Each action identifies
the agents that share its destination. `executeBatch` returns the overall
status, a message, and the status, path, agents, and message for each
destination it attempted. The overall status is `succeeded`, `partial`,
`blocked`, or `failed`. The CLI retains its single-agent plan and report.

The terminal UI reads the `stage` field of `TuiAddAgentState` to select the
picker controls and content. The `selection` stage holds the search and checked
agents. The `review` stage retains that picker model alongside its plan so
Escape can restore the selection. The `execution` stage requires the
confirmed plan. Success refreshes Inventory. For other outcomes, the
`result` stage holds the report until the user dismisses it.

## Disabled Storage module

Interface:

```ts
list(): Promise<readonly DisabledEntry[]>
suspend(request: SuspendRequest): Promise<SuspendResult>
previewEnable(entry: DisabledEntry): Promise<EnablePreview>
enable(entry: DisabledEntry): Promise<EnableResult>
```

The module owns operating-system state paths, atomic no-clobber displacement,
manifests, integrity, collision and Git-protection checks, transaction recovery,
and exact restoration metadata for Suspended Disable. One request may authorize
one artifact or a complete nonempty artifact set; callers never sequence path
moves themselves. Version 2 entries preserve that set as one Disabled operation,
while version 1 single-artifact entries remain readable and enableable. Entries
never expire and the interface intentionally exposes no purge operation.
`list()` and previews create no state. Native disabled state remains in
Inventory and is never duplicated into Disabled Storage.

See [Disabled Storage](./disabled-storage.md) for the versioned manifest and
failure behavior.

## Quarantine module

Interface:

```ts
list(): Promise<readonly QuarantineEntry[]>
listOperations(): Promise<readonly QuarantineOperation[]>
quarantine(request: QuarantineRequest): Promise<QuarantineResult>
previewRestore(entry: QuarantineEntry, resolution?: RestoreResolution): Promise<RestorePreview>
restore(entry: QuarantineEntry, resolution?: RestoreResolution): Promise<RestoreResult>
previewPurge(selection: QuarantineSelection): Promise<PurgePreview>
purge(selection: QuarantineSelection): Promise<PurgeResult>
previewRestoreOperation(operation: QuarantineOperation): Promise<RestoreOperationPreview>
restoreOperation(operation: QuarantineOperation): Promise<RestoreOperationResult>
previewPurgeOperation(operation: QuarantineOperation): Promise<PurgeOperationPreview>
purgeOperation(operation: QuarantineOperation): Promise<PurgeOperationResult>
```

`QuarantineResult` distinguishes a committed entry from an already-absent
source. An entry is either a displaced filesystem artifact or the captured
preimage of a declarative manager-record cleanup. Its versioned manifest records
the original `ArtifactLocation`, content integrity, restoration metadata,
timestamps, and a nonempty collection of provenance subjects so one global
record mutation can retain evidence for every affected Owner and Installation.
When an approved Brute-force Removal produces several entries, persisted
operation provenance (the approved plan identity and display names) groups them
for presentation and restore/purge review. `listOperations()` retains legacy
entries as one-entry operations; it never infers grouping from matching names or
content. Operation previews examine every entry without writes. Restore is
blocked as a group for known conflicts, while execution reports an honest
partial outcome for later races.

Restore accepts a free original or explicit alternate destination; replacing a
record postimage is a distinct resolution guarded by the exact expected hash.
The preview operations perform the same integrity, collision, and Git checks
needed to describe Restore or Purge without recovering transactions or
mutating state, so presentation dry runs do not reproduce Quarantine rules.

The module owns platform-specific state paths, atomic no-clobber moves or copies,
transaction recovery, manifests, collision and Git-protection checks, 30-day
retention, and integrity verification. State is created lazily under the shared
local-state root, which follows operating-system conventions and supports an
explicit override. `list()` and already-absent quarantine requests do not create
state; expiry runs only through `purge({ kind: "expired" })`. Callers never
manipulate quarantine directories directly.

## Adapter module

Interface:

```ts
loadAdapters(request: AdapterLoadRequest): Promise<AdapterCatalog>
```

The module owns JSONC parsing, schema validation, operating-system variants,
trust checks, structured command templates, and compilation into internal
discovery and lifecycle rules. Adapter schema version 1 remains removal-only.
Adapter schema version 2 adds an explicit Managed Update operation. Application
callers do not interpret adapter files.

Built-in ecosystem support should use the same compiled adapter representation as local adapters where possible. Ecosystem-specific code is justified only when the declarative schema cannot express a required read-only parser or platform behavior; it remains behind the Inventory or Execution interfaces rather than becoming a new external seam.

## Presentation modules

The terminal UI and CLI format Inventory, plan, and report values and gather
user intent or approvals. They must not:

- Traverse skill directories directly
- Infer ownership or identity
- Invoke managers
- Invoke Owner Update operations
- Delete, quarantine, or restore files
- Edit harness availability settings or manipulate Disabled Storage directly
- Reimplement dependency or protection rules

This keeps interactive and automated behavior equivalent and allows both presentation modules to be built in parallel after the core value types stabilize.

## Preferences module

Interface:

```ts
createThemePreferences(options: ThemePreferencesOptions): ThemePreferences

interface ThemePreferences {
  list(): Promise<readonly ThemeChoice[]>
  selected(): Promise<string | null>
  select(name: string): Promise<void>
}
```

The module owns the Lampwright configuration directory, the parser for theme
files, and the saved theme selection. `list` and `selected` only read.
`select` is the one operation that writes, and it changes only the `theme`
value of `config.toml`. The CLI creates the module and passes it to the
terminal UI, so the terminal UI does not read or write the configuration
directory directly. [ADR 0017](./adr/0017-keep-theme-preferences-in-a-configuration-file.md)
records the decision to keep this state.

## Session setup extension

The [Session setup contract](./session-setup.md#shared-contracts-and-compatibility)
adds `scanSessionSetup` to Inventory, `planSessionSetup` to Planning, and
`executeSessionSetup` to Execution. Its snapshot and plans remain immutable
values. Exact Skill Harness Exposures, complete Plugins, MCP Registrations,
and App Bindings retain their distinct identities and native authority.

These functions reuse existing discovery, protection, configuration mutation,
dependency execution, audit, and verification seams. They do not introduce a
second safety engine, a persistent registry, or a general MCP lifecycle module.
The new intent permits only native Enable and Disable for one harness and
workspace context. A Control Scope can still be user-wide and must appear in
the complete plan.

The TUI and CLI call the same injected functions. Existing public lifecycle
interfaces and v1 JSON retain their behavior. The new setup schema is separate,
and optional TUI dependencies preserve existing embedding hosts. The detailed
profile and source requirements are in [Session setup controls](./session-setup-controls.md).

## Parallel work boundaries

After the core types and fixture harness are merged, future sessions can work independently on:

- Individual built-in adapters
- Terminal UI
- Non-interactive CLI and JSON schemas
- Quarantine implementation
- Cross-platform fixture coverage

Each adapter issue should add fixtures and assert observable Inventory, plan,
and report behavior through the deep module interfaces.
