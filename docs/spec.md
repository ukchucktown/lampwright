# Lampwright v1 specification

Status: Accepted product direction; implementation under active refinement
Last updated: 2026-12-20

## 1. Summary

`lampwright` is a cross-platform terminal application that discovers, updates,
disables, enables, and safely removes AI agent skills regardless of whether
they were installed as standalone files, by a skill manager, or through an
agent plugin system.

The accepted Session setup increment also controls native availability for
Skills, complete Plugins, MCP Registrations, and App Bindings before a new
session. Its specification is [Session setup](./session-setup.md). The delivery
issues distinguish this planned support from existing application behavior.

The application is outcome-oriented: a user chooses a logical skill, one
physical installation, or a containing plugin and asks Lampwright to control
that target in the selected scope. Update asks the current Owner to refresh an
existing lifecycle boundary under its recorded source policy. Disabling
prefers a harness-supported control and may suspend a complete
planner-authorized artifact set when no safe native control exists. For an
explicitly supported Manager-owned Installation, suspension preserves the
Manager record and displaces every declared discovery artifact. Removal
determines ownership, prefers the owner's supported uninstall operation, and
offers a separately confirmed recoverable filesystem fallback when managed
removal is unavailable or fails.

The primary interface is an interactive terminal UI. The supported npm
invocation is version-pinned as `npx lampwright@0.1.0` for the first release.
Before registry publication is verified, it runs from a trusted checkout as
`node dist/cli.js`. A compact non-interactive interface and JSON output support
automation and agent sessions.

## 2. Product principles

1. **Live state over a second registry.** Inventory is rebuilt from the filesystem, manager records, plugin manifests, and adapter evidence on every run.
2. **Ownership before deletion.** A discovered `SKILL.md` does not by itself prove that a directory is an independently removable installation.
3. **Managed removal first.** Use an available owner's lifecycle operation before direct filesystem cleanup.
4. **Explicit fallback.** Never silently replace a failed managed removal with brute-force deletion.
5. **Recoverability.** Brute-force cleanup moves artifacts into quarantine instead of permanently deleting them.
6. **Native disable before suspension.** Prefer a harness-supported availability control and displace only a complete, planner-authorized artifact set when no safe native control exists.
7. **Strong identity.** Skill names and content hashes alone never merge installations into one logical skill or authorize a name-wide availability change.
8. **Project source is protected.** Lampwright protects non-ignored files in Git worktrees. Section 9.2 defines the exceptions for verified owner checkouts.
9. **Pluggable support without executable extensions.** Tool support is described through local, versioned JSONC adapters.
10. **Cross-platform behavior.** macOS, Linux, and Windows are first-class; adapters do not assume a shell or POSIX paths.
11. **Owner-controlled Update.** Update uses the current Owner operation and
    never uses a filesystem or remove-and-install substitute.
12. **Small command surface.** The interface stays focused on scan, update,
    disable, enable, remove, restore, purge, and Catalog export and import.
13. **Explicit setup scope.** Session setup selects one harness through native
    controls and discloses any effect beyond the selected workspace.

## 3. Goals

- Find installed skills across common agent, manager, and plugin layouts.
- Search installed skills by normalized and tool-specific metadata.
- Distinguish logical skills from their physical installations.
- Explain who owns each installation and what else would be affected by removal.
- Update an existing Manager-owned Installation or complete Plugin boundary
  through its current Owner.
- Disable unused standalone and explicitly supported Manager-owned Skills without deleting their content, and enable them again.
- Remove standalone, manager-owned, and independently selectable plugin-owned skills.
- Explicitly uninstall a non-default containing Plugin selected from Inventory
  or included in a CLI plan.
- Fall back to recoverable brute-force cleanup when managed removal cannot be used.
- Preserve a reliable audit trail without maintaining an installation database.
- Allow new tool support through local declarative adapters.
- Provide deterministic JSON output and non-interactive execution for automation.
- Prepare native capability availability for a future Codex, Claude Code, or
  Gemini CLI session through the shared TUI and CLI modules.

### Catalog installation boundary

The [Catalog contract](./catalog.md) extends the product to reproduce selected
Skills and complete Plugins on another machine. This is the only new authority
to install a missing capability. It applies to a reviewed Catalog import
through a supported Owner. The document describes desired assignments and
cannot supply executable instructions or grant approval.

Inventory provides the source, destination, Owner and protection evidence.
Planning stays offline. After approval, Execution may create a missing
marketplace definition or registration and invoke the supported native
operation for the selected assignments. It must disclose and verify every
effect. An existing source conflict blocks that item. A replacement or
upgrade needs its own explicit approval. Existing ownership, trust and Git
protections still apply. No existing command gains installation authority.

## 4. Non-goals for v1

- Installation of Managers or agent runtimes, or general Plugin installation outside the approved Catalog boundary.
- Executable adapter plugins or remote adapter downloads.
- A public adapter registry.
- Telemetry or transmission of local inventory data.
- Whole-machine or full-home-directory scans by default.
- Editing tracked or unignored project files.
- Removing system skills supplied as inseparable runtime components.
- Silently uninstalling plugins as part of an ordinary remove-all operation.
- Providing transactional rollback across external managers.
- Measuring or promising an exact token saving from disabled Skills.
- Finding remote updates during Inventory scan, browse, Planning, or dry-run.
- Synchronizing arbitrary filesystem-owned Skills with remote sources.
- Constructing Update from Remove followed by Install.
- Updating every target through one `--all` intent.
- Providing automatic rollback for an Owner Update.
- Permanent MCP registration deletion, account disconnection, credential
  revocation, active-session control, per-tool filters, and saved setup presets
  in the Session setup increment.

## 5. Runtime and distribution

- Language: TypeScript.
- Runtime: Node.js 20 or newer.
- Distribution: npm package named `lampwright`.
- Executable: `lampwright`.
- First-release npm invocation: `npx lampwright@0.1.0`.
- Trusted-checkout invocation: `node dist/cli.js` after build.
- License: MIT.
- Supported operating systems: current macOS, mainstream Linux distributions, and supported Windows releases.

Lampwright may itself be downloaded by `npx`. It must not add dependencies to a user's project, install global packages, or install missing managers.

## 6. Inventory and discovery

### 6.1 Scan boundaries

A normal scan includes:

- Built-in adapter locations for supported agents, managers, and plugin systems.
- User-wide locations appropriate to the current operating system.
- The current project and its recognized agent skill locations.
- Explicit custom roots supplied for the current invocation.
- Roots declared by local adapters.

A normal scan must not recursively crawl the entire home directory. Arbitrary locations require an explicit scan root. Deep scanning is not part of the v1 default interface.

### 6.2 Finding classification

Every finding is classified as one of:

- Active installation
- Managed plugin resource
- Standalone project skill
- Source artifact
- Cache or vendor artifact
- System skill
- Unknown

Source, cache, vendor, and unknown findings are hidden from ordinary cleanup results unless the user enables the relevant inspection filter. System Skills remain visible in their own non-selectable section so their protected status is clear. Their discovery never authorizes deletion.

A System Skill is a Skill that an agent runtime supplies as an inseparable part of itself, or a Skill that the account service of an agent supplies and keeps current. The Skills in a Claude synced bucket that the bucket manifest names are System Skills.

### 6.3 Inventory fields

The normalized inventory schema includes:

- Stable inventory ID for the current scan
- Skill name and description
- Skill identity evidence
- Source identifier and URL
- Plugin identifier and version
- Manager and adapter identifiers
- Agent and scope
- Per-harness enabled or disabled status and native availability-control evidence
- Filesystem path and canonical path
- Link type and target
- Content hash and modification time
- Ownership classification and confidence
- Installation status
- Tags
- Hard dependencies and soft references
- Git protection status
- Adapter-specific namespaced metadata

The inventory is never a durable source of truth. A disposable cache may accelerate search, but deleting the cache must not change behavior.

### 6.4 Logical grouping

Installations may be grouped into a Logical Skill only with strong evidence:

- Same normalized source and skill path
- Same plugin identifier and skill identifier
- Same canonical directory or link target
- Same explicit package identity

Matching names or hashes are displayed as possible relationships but never merge records automatically.

The terminal UI shows one row for the Installations with no shared source that have both the same normalized name and the same content hash. This row is presentation only. The Inventory and the JSON output keep one record for each copy, and a plan from the row names each copy as a separate target. A matching name with different content, or a matching hash with a different name, does not combine rows.

Installation Groups are a separate navigational batch-selection mechanism. In v1 they form only from declared manager-and-source evidence in one Scope; structural grouping is deferred until a concrete discovery path and safety boundary justify it.

## 7. Search and terminal UI

The area selector is `Skills & plugins | Session setup`. The default remains
Skills & plugins. The requirements below describe that existing lifecycle
area. [Session setup](./session-setup.md#tui-integration) defines the additional
area, its harness selection, native-only actions, and independent view state.

Running `lampwright` without a subcommand opens the terminal UI. The
version-pinned first-release invocation is `npx lampwright@0.1.0`; before that
registry release is verified, `node dist/cli.js` runs the same entry point from
a built trusted checkout.

The UI must:

- Open a global search overlay when the user presses `/` or begins typing from
  the inventory. Search uses a case-insensitive regular expression against
  Skill names only. Invalid expressions and expressions that match empty text
  cannot be applied. Category, Owner, agent exposure, path, and description
  remain visible in the preview but do not affect matching; explicit metadata
  field syntax is deferred for later prototyping.
- Present matching Skill names in a flat list with the focused Skill's
  description, category, ownership, exposure, and paths in a right-hand
  preview. System Skills remain visible but cannot be staged.
- Stage individual matches with Space, stage every visible removable match with
  Ctrl+A, and add staged matches to the existing inventory selection with
  Enter. Enter returns to the prior inventory position, `/` can start another
  additive search, Escape cancels search without changing the inventory
  selection, Ctrl+U clears the search expression, and Ctrl+U in the inventory
  clears its selection.
- Show one row per Logical Skill by default.
- Group installed custom Plugins by their recorded marketplace source. Show the
  agents and the Skill count on each Plugin row. Count each Skill name once
  per Plugin across all copies. Keep the section totals constant as rows open
  and close. Press Enter on a marketplace Plugin to see its installed copies.
  Each copy shows its version. The detail pane includes its Scope and availability.
  Press Right to open a branch or move to its first child. Press Left to close
  an open branch or return to the parent. List runtime-default Plugins in the
  read-only `System plugins` section.
- Show the focused Logical Skill's physical paths in the detail pane. Selecting
  an individual Installation in the terminal is deferred; the CLI accepts that
  target directly.
- Keep long descriptions and physical paths reachable through an independently
  scrollable and resizable detail pane. Detail navigation never changes the
  selected Removal Targets.
- Permit terminal selection of a Logical Skill, declared Installation Group,
  or non-default Plugin boundary. Show each Plugin's owning agent harness,
  owned Skill names, descriptions, and other known resources before removal.
  A Plugin's child Skill rows are read-only and use normal entry scrolling; only
  the Plugin boundary row selects complete Plugin removal or whole-Plugin
  availability. Enter reviews removal and `d` reviews Native Disable. The CLI
  also permits an individual Installation target.
- Display ownership, dependency, Git protection, and removal-method summaries before planning.
- Clearly distinguish removable, blocked, unresolved, and source-only findings.
- Present `Inventory | Disabled (N) | Trash (N)` as peer views. Inventory shows
  every Skill with at least one enabled Harness Exposure; Disabled shows every
  Skill with a natively disabled Harness Exposure plus every Suspended Disable.
  A natively disabled Plugin appears once as its complete Plugin boundary in
  Disabled. A partially disabled Skill may appear in both views with its
  per-harness state explained.
- Let an Inventory selection open a Disable review and let a Disabled selection
  open an Enable review. Both reviews name every affected harness, distinguish
  Native Disable from Suspended Disable, and remain scrollable before execution.
- Keep Disabled Storage separate from Trash. Disabled items do not expire and
  the Disabled view offers no purge action.
- Lead Removal Plan review with a plain-language outcome, affected capabilities,
  actions, warnings, blocks, recovery behavior, and verification summary. Keep
  exact commands and internal records available through an explicit technical
  details view, and keep long reviews scrollable within the terminal.

Selecting a Logical Skill means making that identity unavailable across all selected installations. Selecting one Installation limits removal to that occurrence.

## 8. Adapters

### 8.1 Model

Adapters are declarative JSONC files validated against a versioned JSON Schema. They may be built into the package or explicitly loaded from a local file. HTTPS and other remote adapter sources are not supported in v1.

An adapter may declare:

- Adapter ID and schema version
- Supported operating systems
- Tool and executable probes
- Discovery roots and recognized manifests
- Inventory extraction and metadata mappings
- Ownership and grouping rules
- Hard-dependency declarations
- Managed removal actions
- Managed Update actions in Adapter schema version 2
- Native enable and disable actions when the harness exposes a safe declarative
  lifecycle control
- Ephemeral package runner actions
- Verification rules

Commands are represented as an executable plus an argument array with optional operating-system variants. Shell command strings, pipes, redirection, and implicit shell interpolation are forbidden.

### 8.2 Trust

Built-in adapters are trusted as package content. A local adapter that can invoke commands requires approval for its exact content hash. A changed file requires renewed approval.

Read-only adapters that only describe roots and parse files may be used without command-execution approval, subject to schema validation.

### 8.3 Initial built-in adapters

The first release supports:

1. Generic Agent Skills directories and links
2. Vercel `npx skills`
3. Claude Code plugins
4. Codex plugins
5. Gemini CLI standalone skills and extensions

The generic fallback remains available when no adapter claims ownership.

Adapter schema version 1 remains valid and grants no Update authority. Adapter
schema version 2 distinguishes Managed Removal from Managed Update. It retains
the structured command, local trust, protection, and verification requirements.

## 9. Removal planning

Every mutation starts with a Removal Plan built from a fresh inventory.

The plan contains:

- Selected targets and resolved ownership boundaries
- Actions in dependency order
- Files, links, manager records, and plugins affected
- Hard dependencies and soft references
- Git-protected and system-owned blocks
- Whether an action may download an ephemeral package
- Expected verification checks
- Fallback availability

Hard dependencies block removal by default. Soft references warn but do not block. An explicit force override may bypass dependency and ambiguity safeguards, but never Git protection, operating-system permissions, system-skill protection, or adapter package trust.

### 9.1 Plugin boundaries

A plugin-owned skill may be removed independently only when the owning plugin or adapter declares that its skills are independently selectable. Otherwise the skill is blocked as an individual target. The containing Plugin remains visible with its harness and owned Skills, and a non-default Plugin boundary may be selected explicitly from the Inventory TUI or CLI.

Removing a Plugin must show all owned skills, agents, commands, hooks, configuration, and other known resources. Ordinary `--all` removal excludes plugins; including them requires an explicit `--include-plugins` choice. A runtime-default Plugin supplied by an agent harness is never removable, including when explicitly targeted or forced.

A non-default Plugin may be disabled or enabled only as one complete Plugin
boundary through a supported harness-native control. The Plugin and every owned
Skill or resource remain installed. The action changes the complete owner gate
and preserves any independent child policy, so a child can remain disabled
after Plugin Enable. Plugin availability never displaces content into Disabled
Storage, and Plugin-owned
Skills remain nonselectable as individual Availability Targets. Runtime-default,
managed-policy, unsupported, unresolved, malformed, ambiguous, protected,
read-only, stale, or raced Plugin controls fail closed and cannot be forced.
Removal and availability protections are evaluated independently.

Session setup may independently control a package-provided MCP Registration or
App Binding only through a verified native policy. This does not authorize
manifest edits, individual Plugin-owned Skill control, or an implicit owner
operation. [ADR 0015](./adr/0015-scope-session-setup-to-native-availability.md)
records this narrow refinement of the complete-Plugin boundary.

### 9.2 Project protection

For every path inside a Git worktree, the planner asks Git whether the path is
ignored. If Git does not classify it as ignored, the path is Git-protected and
Lampwright blocks mutation. A native Codex marketplace upgrade can replace its own
verified checkout under [ADR 0018](./adr/0018-allow-codex-to-refresh-its-marketplace-checkout.md).
An Antigravity Update can replace only the verified user Plugin clone under
[ADR 0019](./adr/0019-allow-antigravity-to-refresh-verified-plugin-clones.md).
For a local marketplace, Codex can refresh one enabled Plugin or remove one
complete Plugin under [ADR 0020](./adr/0020-direct-codex-plugins.md).
Only the verified clone qualifies. Both operations require approval for a
network check that confirms the publication of local Git data.
All other operations retain Git protection. Force cannot grant that authority.
Inventory uses a bounded ancestor search for a `.git` directory or file before
it starts a Git process. When that search proves that an Artifact is outside a
worktree, Inventory does not run `git rev-parse` for that Artifact. Linked
worktrees, `.git` files, permission errors, unreadable evidence, and absent
effect paths retain conservative protection.

### 9.3 Availability planning

Every legacy disable or enable mutation starts with an Availability Plan built
from a fresh Inventory and the current Disabled Storage entries. A disable target
expands to every represented Harness Exposure. The plan succeeds only when the
selected capability will be unavailable across all of those exposures; a
partial result must not be presented as fully disabled.

Session setup uses its own explicit intent and plan. It selects one Harness
Exposure or another exact supported target, admits only native controls, and
does not use Disabled Storage. Its review names the actual Control Scope,
including user-wide effects. Legacy selectors retain their all-exposure
behavior. [Session setup scope](./session-setup.md#scope-and-control-rules)
defines owner gates, shared policies, dependencies, and no-op verification.

Codex path-based skill configuration, Claude Code skill overrides, and Gemini
CLI disabled-skill settings are the initial Skill Native Disable controls.
Codex Plugin settings, Claude Code enabled-Plugin settings, and Gemini extension
enablement rules are the initial whole-Plugin Native Disable controls. A
name-based Skill control is blocked when it could affect another Skill Identity
with the same harness-visible name. Plugin-owned and System Skills are never
individually disabled by Lampwright.

Inventory represents runtime status separately from native-control support and
materializes the exact, fail-closed configuration evidence defined in
[Native availability controls](./availability-controls.md). Planning and
Execution must not infer additional harness configuration conventions.

When any exposure lacks a safe native control, Planning may choose one
Suspended Disable for the complete Installation artifact set. An independently
filesystem-owned Installation contributes its one artifact. An explicitly
supported Manager-owned Installation contributes its primary location and every
declared supplemental discovery artifact while its Manager record remains
unchanged. The set must be complete, active, writable, outside Git protection,
free of path overlap, and outside Plugin or System ownership. Hard Dependencies
block disabling by default. Force may override dependency or ambiguity
safeguards, but never ownership, completeness, Git, System Skill, filesystem,
integrity, collision, or configuration-protection blocks. A Manager-created
replacement at a displaced path is an Enable conflict and is never overwritten.

### 9.4 Update planning

Every Update mutation starts with an Update Plan from a fresh Inventory. Update
uses only a supported Owner lifecycle operation. Planning never constructs an
Update from filesystem replacement or from Remove followed by Install.

An Update Target is one Logical Skill, Installation, declared Installation
Group, complete Plugin boundary, marketplace, or Plugin across its installed agents. A Logical Skill or Installation Group
requires safe Update authority for every represented Installation. Plugin-owned
Skills are not independent Update Targets.

Inventory materializes the exact Owner invocation, current revision evidence,
recorded source and ref, declared mutation roots, network disclosure, trust,
and verification evidence. Planning uses only that local evidence. It does not
contact a remote source or claim that an update is available.

Planning blocks System Skills, runtime-default Plugins, Suspended Disable
entries, Git-protected effects, read-only effects, ambiguous selectors,
untrusted commands, proven local changes, and incomplete Owner evidence. Force
does not override these blocks. [Owner-managed Update](./update.md) defines the
complete target and plan rules.

An Update does not add the target to an agent harness that did not have it.
When an Owner operation creates a link to the target at a declared path that
was absent before the operation, Lampwright removes that link after the
operation. Lampwright does not delete content that the Owner creates at such a
path. The final verification reports a changed Harness Exposure set.

### Add an agent to an installed Skill

For a Vercel-managed Skill, the user can add a Harness Exposure to an active
canonical Installation. The canonical Installation is the directory where the
Manager keeps the Skill content. Add agent uses the current Manager registry
for the Scope of that Installation. Inventory supplies the supported agents
and the paths that they share. Planning identifies the requested destination,
the directories that it must create, and each agent that reads the destination.

After confirmation, Execution creates a directory link to the canonical Skill.
On Windows, it creates a junction. The link preserves the content and Manager
record. If the selected agent already reads that directory, Execution verifies
the current exposure. An occupied destination, linked parent, or Git-protected
write blocks creation. A fresh Inventory verifies the link and the original
Installation before Execution reports success.

The terminal picker accepts several agents for one Installation. A single
confirmation applies to every distinct destination in the reviewed set. Before
the first write, Execution checks each destination against a fresh plan.
During execution it checks the remaining destinations and allows the parent
directories that an earlier action created. The final scan verifies each
result. If only some links succeed, the report identifies those links and the
reason for each failure.

The preview uses an advisory write check on the nearest existing destination
directory. On Windows, that check can miss an ACL denial. If the filesystem
denies directory or link creation, Execution reports the destination as
`blocked`. If another process creates the destination after review, only a
verified link to the selected Installation qualifies as `unchanged`.

## 10. Removal execution

### 10.1 Managed removal

If an Owner and its lifecycle operation are available, Lampwright uses Managed Removal. A manager executable already present on the machine may be invoked directly.

An adapter may request ephemeral execution through an existing package runner when:

- The adapter pins an exact package and version.
- The plan discloses that the package may be downloaded into the runner's cache.
- The user approves the package, version, runner, and adapter hash on first use.
- No project manifest, lock file, or global tool installation is modified by acquiring the package.

### 10.2 Failed managed removal

If Managed Removal fails, Lampwright stops actions that depend on it, reports the failure, and rescans the affected target. Brute-force Removal may then be offered as a second, separately confirmed action. Lampwright must never silently fall back.

### 10.3 Brute-force removal

Brute-force Removal may clean removable files, links, and declaratively supported manager records even when the Owner cannot execute. The plan must identify any manager state it cannot reconcile.

Filesystem artifacts are moved into Quarantine rather than permanently deleted. Brute-force behavior must remain inside known or explicitly supplied roots and must honor all Git and system protections.

### 10.4 Batch behavior

Execution follows dependency order. A failed action blocks its dependents but independent actions continue. The final result reports removed, unchanged, partially removed, blocked, and unresolved targets. A final rescan verifies outcomes.

### 10.5 Disable and enable execution

Availability execution accepts only the native configuration mutations or
Suspended Disable paths contained in an approved fresh plan. Native mutations
validate exact configuration preimages and preserve unrelated settings.
Suspension and re-enablement use Disabled Storage rather than Quarantine.
Enabling never overwrites an occupied or changed destination. A final rescan
and Disabled Storage listing verify every affected exposure and report blocked,
partial, failed, unchanged, disabled, or enabled outcomes honestly.

Session setup reuses the native writer, freshness checks, protection, dependency
execution, audit, and final rescan. It verifies saved policy and effective
workspace availability separately from account connectivity and active-session
state. It admits no delete, credential, or suspension mutation.

### 10.6 Managed Update execution

Execution accepts only the structured Owner invocation and the declared effects
in an approved fresh Update Plan. The Owner operation may access the network
only after the plan discloses that behavior. Execution uses the same freshness,
trust, process, protection, audit, dependency, and rescan rules as Managed
Removal.

Update has no brute-force fallback. Update also has no automatic rollback in
the first version. Quarantine and Disabled Storage do not store Update
preimages.

A final rescan reports `updated`, `unchanged`, `partially-updated`, `blocked`,
`failed`, or `unresolved`. Lampwright reports `updated` only when observable
revision or content evidence changes for at least one represented Installation,
every Owner action succeeds, every final verification passes, and the lifecycle
identity stays stable. A successful mix of changed and unchanged Installations
reports `updated`. Human output shows both counts. `partially-updated` requires
an action or verification that does not complete successfully after another
Installation changes. Lampwright does not describe `unchanged` as `up-to-date`
without verifiable remote revision evidence. These semantics refine the
existing status values and do not change the stable JSON schema version.

## 11. Quarantine and local state

Read-only scans, TUI browsing, and dry runs create no files. A theme that the user confirms in the theme picker writes the `theme` value of the Lampwright configuration file. No other action in the terminal UI writes that file, and a preview in the picker writes nothing. [ADR 0017](./adr/0017-keep-theme-preferences-in-a-configuration-file.md) records this decision.

Persistent state is created lazily only for:

- Local adapter trust decisions
- Ephemeral package trust decisions
- Removal audit records
- Update audit records
- Confirmed native availability and Session setup audit records
- Quarantine manifests and content
- Disabled Storage manifests and suspended content
- Optional rebuildable search cache

State follows one canonical application identifier and supports an explicit
directory override. macOS and Linux use `$XDG_STATE_HOME/lampwright` when that
variable is an absolute path and otherwise use `~/.local/state/lampwright`.
Windows uses `%LOCALAPPDATA%\\lampwright`, then `%APPDATA%\\lampwright`, then
`~/AppData/Local/lampwright`. Transaction, recovery, and claim filenames use
the `.lampwright-` prefix.

Quarantine entries record original path, link information, content hash, ownership evidence, adapter, removal time, and restoration metadata. Entries are retained for 30 days by default and may be restored or purged explicitly. Automatic expiry may remove entries during a later mutating Lampwright run, never during read-only use.

Restoration must not overwrite an occupied destination without an explicit conflict decision. Managed uninstalls are logged but are not represented as automatically reversible unless the Owner itself supports restoration.

Disabled Storage is a separate, non-expiring lifecycle store. It records every
original Artifact Location and integrity value in one suspended set, affected
Harness Exposures, Skill identity and ownership evidence, disable time, and
exact re-enablement metadata.
It has no retention purge and never appears in Trash. Native disabled state
remains live harness evidence and is not copied into Disabled Storage.

## 12. Command-line interface

The intended minimal command surface is:

```console
lampwright                  # interactive fuzzy-search UI
lampwright scan             # print inventory
lampwright add-agent <target> <agent-id> # expose an installed Skill to another agent
lampwright update <target>  # ask the current Owner to update one target
lampwright disable <target> # disable selected target(s) without removal
lampwright enable <target>  # enable native or suspended target(s)
lampwright remove <target>  # plan and remove selected target(s)
lampwright restore <entry>  # restore quarantined artifacts
lampwright purge <entry>    # permanently delete quarantine entries
```

Shared automation options include:

- `--json` for structured output
- `--dry-run` for a complete non-mutating plan
- `--yes` to accept ordinary confirmations
- `--force` to override removable safety blocks such as dependencies or ambiguity
- `--adapter <path>` to load a local adapter

The first Update version requires an explicit target and does not accept
`--all`. Update uses the existing target-selector syntax. Interactive and
non-interactive paths must call the same planners, executors, and Disabled
Storage module.

The Session setup extension adds `scan --session-setup`, exact `setup:<id>`
selectors for Enable and Disable, `--harness`, and `--workspace`. Its distinct
versioned JSON leaves legacy output unchanged. The full syntax and rejection
rules are in [Session setup CLI parity](./session-setup.md#cli-parity).

## 13. Cross-platform requirements

- Use platform path APIs; never construct paths with hard-coded separators.
- Recognize directories, symbolic links, Windows junctions, and broken links.
- Avoid shell-specific behavior in the core and adapters.
- Resolve user configuration, state, and cache locations according to operating-system conventions.
- Tests must use temporary homes and workspaces; they must not inspect or mutate the developer's real skill installations.
- CI must exercise supported Node versions across macOS, Linux, and Windows.

## 14. Privacy and network behavior

Lampwright has no telemetry. Inventory, paths, skill metadata, and search queries remain local.

A scan, search, plan, dry-run, quarantine, restore, or local Adapter operation
uses no network access. An explicitly approved ephemeral package runner may
access the network as described in its plan. A reviewed Managed Update may also
let the Owner process access the network. Lampwright discloses that access
before execution and does not perform a hidden remote Update check.

Catalog validation, export, destination scans, selection and dry runs stay
offline. Only after explicit approval may Execution resolve a declared source
or run a native installation that needs network access. The plan identifies
each such operation. New effects or a change of revision invalidate the
previous approval. No operation may upload the Catalog or Inventory.

For Codex Plugins, a scan reads the Codex configuration file and the Codex
plugin cache. A scan does not run `codex plugin list`, because that command
contacts a remote catalog.
[ADR 0016](./adr/0016-read-codex-plugins-from-local-evidence.md) records this
decision.

## 15. MVP acceptance criteria

The v1 MVP is complete when:

1. A published package can run through `npx` on macOS, Linux, and Windows.
   Before publication, the built executable is run from a trusted checkout;
   publication and `npx` verification require separate explicit approval.
2. A zero-footprint scan inventories generic, Vercel, Claude Code, Codex, and Gemini skill installations from isolated fixtures.
3. The TUI provides additive, name-only regular-expression search and can
   select Logical Skills, declared Installation Groups, and non-default Plugin
   boundaries. Plugin rows show their owning harnesses, owned Skill names, and
   other resource impact; runtime-default Plugins remain protected. The
   non-interactive CLI additionally accepts an individual Installation target;
   exposing individual paths in the TUI remains future prototyping work.
4. The planner reports ownership, dependencies, plugin impact, Git protection, and exact actions.
5. Supported managers/plugins are used for removal when available.
6. Failed managed removal never silently triggers fallback.
7. Brute-force removal quarantines artifacts and can restore them.
8. Git protection and System Skill protection hold even with force. A named Codex marketplace upgrade requires the ownership and cleanliness checks in section 9.2.
9. Local JSONC adapters can extend discovery and removal without changing application code.
10. Non-interactive scan, disable, enable, dry-run, remove, restore, and purge workflows produce stable JSON.
11. A final rescan verifies and reports the result of every removal.
12. Tests demonstrate that unrelated installations, plugin resources, and project files remain untouched.
13. Native and suspended disable operations can be enabled again without
    deleting Skill content. Complete explicitly supported Manager-owned artifact
    sets may be suspended without changing Manager records, while System,
    Plugin-owned, incomplete, ambiguous-name, and Git-protected cases remain
    untouched.

The post-MVP Update acceptance criteria are defined in
[Owner-managed Update](./update.md#acceptance-criteria).

The Session setup acceptance criteria and ordered implementation issues are in
[Session setup](./session-setup.md#safety-and-acceptance).

## 16. Delivery sequence

Implementation should proceed in dependency-ordered slices:

1. Package and cross-platform test foundation
2. Domain types, inventory, identity, and protection model
3. Generic discovery and Git protection
4. Adapter schema, loader, and trust
5. Removal planner and dependency graph
6. Quarantine, executor, and verification
7. Built-in adapters developed in parallel
8. Terminal UI and non-interactive CLI developed against the same application services
9. Cross-platform hardening, documentation, and npm release readiness

The GitHub issue tracker is the authoritative execution backlog.

The implementation seams and parallel work boundaries are defined in [Module design](./module-design.md).
