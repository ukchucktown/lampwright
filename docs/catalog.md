# Catalog export and import

**Proposed feature** · [Feature](https://github.com/ukchucktown/lampwright/issues/292) · [Decision map](https://github.com/ukchucktown/lampwright/issues/278) · [Implementation plan](./catalog-implementation-plan.md)

A Catalog lets someone reproduce selected Skills and Plugins on another machine. Export records where they came from, which agents use them and where they apply. The Catalog leaves enabled and disabled state out of the transfer. Import shows the differences, asks for approval and uses the appropriate native tools to install missing assignments.

This is a design for review. The commands below do not exist in the current CLI. The maintainer chose YAML for the Catalog and JSON for CLI reports. The schema details, command spelling, initial support matrix and safeguards for uncertain cases remain proposals.

[Export](#export) · [Example file](#yaml-catalog) · [Import](#import) · [Native tools](#first-release-proposal) · [Interfaces](#what-the-user-sees) · [Acceptance](#acceptance-examples)

## A transfer in practice

A developer exports a project Skill for Codex and the user-wide `pstack` Plugin from a local marketplace. The Plugin has copies in Claude Code, Codex and Antigravity. The destination has only Codex. Its marketplace already contains a different Plugin.

1. The developer opens the destination project and previews the Catalog. Lampwright shows what Codex can use and which assignments must wait.
2. After approval, Lampwright adds the missing marketplace definition, preserves the unrelated definition and installs the Codex copy. The Skill goes into the destination project after the required writes pass protection checks.
3. A second import finds the Codex assignments satisfied. It makes no changes. The report still lists the absent agents.
4. After the developer installs Claude Code, import offers the missing copy. If that would introduce a newer revision, the plan shows the existing Codex copy and asks separately for its upgrade. Declining skips `pstack` for this run. Other items can proceed.

The original file stays unchanged throughout. The destination can use a different operating system, username or workspace path.

## Terms and boundaries

- **Catalog** means a human-readable, versioned document that people can edit and share through version control. It references original sources. [Inventory](../CONTEXT.md) remains the live evidence on one machine.
- **Item** means one standalone Skill or one complete Plugin from a specified source. A Plugin carries its owned Skills and other resources together. Its child Skills never become independent install requests.
- **Assignment** means an item, agent and scope. An agent can read several Installations. A single Installation can serve several agents. The plan counts assignments separately from physical writes.
- **Marketplace** means a source of Plugin definitions. A Catalog can describe how to reconstruct the selected definitions and their registrations. It can also include standalone Skills that have no marketplace.

[The current product specification](./spec.md#4-non-goals-for-v1) excludes Plugin installation. This proposal would permit it only through an approved Catalog import with native installation support. Before implementation, reconcile that exception in the specification and record its rationale. Preserve [stateless Inventory](./adr/0001-stateless-inventory-and-declarative-adapters.md), [Git protection](./adr/0003-treat-git-worktree-content-as-protected.md) and [complete Plugin control](./adr/0013-control-complete-plugins-through-native-settings.md).

Outside this feature are continuous sync, pruning, file backups, arbitrary shell commands, credential transfer, global installation of managers, installation of agent runtimes and automatic rollback of external tools. Session setup, account connections and credentials stay on the destination.

## Export

### Choose what travels

The user chooses **All** or **Selected**, then **User**, **Project** or **Both**. Project means the current workspace. Lampwright filters by scope before it groups assignments and shows the scope in every preview. An empty selection never means All.

| User choice | Export result |
| --- | --- |
| All | Include every eligible assignment in scope across Inventory and Disabled, regardless of search, scroll position or collapsed branches. |
| Skill row | Include each evidenced assignment for that Skill. For a shared Skill, preview the full agent list and allow the user to remove assignments before save. |
| Skill group | Expand the group to its selected Skills. A group label alone cannot establish identity. |
| Marketplace or Plugin parent | Include all assignments of the selected Plugins in scope, including disabled copies. Include only the definitions those Plugins need. |
| Individual Plugin copy | Include just that copy's assignments. Preserve individual agent identities behind compact labels such as `agy`. |
| Partial parent | Include only the checked assignments. A cleared copy stays out even after collapse. Deduplicate overlapping selections by source, item, scope and agent. |
| Plugin-owned Skill | Show the owning Plugin. Require selection of that Plugin or a copy. Never silently widen a child selection. |

Export reads the existing checkboxes. Their meaning for Update, Disable and Removal stays the same. In the export preview, make disabled assignments visible even if lifecycle controls cannot check them. Let the user narrow a parent selection there. Leaving export restores the prior view, checks and focus.

### Leave availability on each machine

Export records installation intent only. A disabled copy is as eligible as an enabled copy. The Catalog has no availability field. Skip an existing copy on the destination even if it is disabled. A disabled state alone never triggers installation, replacement or an upgrade. Never reinstall a suspended copy over its reserved destination. Report the reservation and leave recovery to the user.

For a new copy, accept the native installer’s initial state. Do not run Enable, Disable or suspension as part of import. Tell the user about possible activation of hooks and other resources before approval. A user can change availability afterward in Lampwright.

### Check reproducibility locally

Use declared Owner evidence to identify the source, exact Skill directory or Plugin entry, scope and agent. Compare the recorded source with the installed definition. A matching name or content hash alone does not establish identity. A pin on a marketplace does not by itself pin a Plugin in another repository.

Exclude a selection if it lacks a reproducible source, contains unexportable local edits, has ambiguous ownership or lacks a supported way to reconstruct it. Examples include local-only files, a broken record without an installation, runtime-default Plugins, System Skills, caches and vendored source. A suspended Skill can qualify only if the Owner record still proves the original source, assignments and content identity. Never transfer Disabled Storage or Quarantine contents.

Explain each exclusion in the preview and report. Do not write unresolved placeholders. For a private source, include only a credential-free reference that the Owner can use. Warn that a recipient can see private repository names. Export cannot promise that another account can access it. An agent missing on a different machine is an import concern.

Preview the sources, scopes and revision choices alongside counts for items, assignments and exclusions. If the user cancels or no items qualify, leave the output path untouched.

Recheck the selection before the write. Refuse an existing destination unless the user separately approves replacement of that exact file. Write atomically to a safe path. Protect links, junctions and non-ignored worktree paths. Offer standard output so the user can manage the file in Git independently.

## YAML Catalog

Use a single UTF-8 YAML document. Export uses the `.yaml` extension, stable key and list order, two-space indentation and a final newline. Comments are welcome in hand-edited files. Import leaves the file untouched. Omit timestamps, scan IDs, absolute paths, environment values, commands, credentials, machine-local identifiers and embedded content.

Both interfaces validate the parsed data against the same versioned Catalog schema. The proposed parser uses YAML 1.2 with string keys and JSON-compatible values. Reject duplicate keys, custom tags, anchors, aliases, merge keys and multiple documents. Quote any string that YAML would otherwise read as a number, boolean or null. Report both the field and the source location when available.

The same evidence and choices produce the same bytes. Sort marketplaces and definitions by name, items by kind and source identity, and assignments by scope and canonical agent ID. Use locale-independent order.

This illustrative document uses fictional sources. The local marketplace name identifies a Catalog definition. The destination chooses its physical directory.

```yaml
schemaVersion: 1
marketplaces:
  - name: team-tools
    kind: local
    plugins:
      - name: review
        source:
          kind: github
          repository: example/review
items:
  - kind: plugin
    name: review
    marketplace: team-tools
    revision:
      policy: latest
    assignments:
      - agent: claude-code
        scope: user
      - agent: codex
        scope: user
  - kind: skill
    name: lint
    manager: vercel-skills
    source:
      kind: github
      repository: example/engineering
      directory: skills/lint
    revision:
      policy: latest
    assignments:
      - agent: codex
        scope: project
```

- Require the schema version, both lists and at least one item. An empty marketplace list is valid. Each item needs a nonempty assignment list. Use canonical agent IDs. Resolve `user` against the destination profile and `project` against the explicitly reviewed workspace. Never promote project scope to user scope.
- A local marketplace definition describes only the selected original sources. For a remote marketplace, retain its canonical origin and optional reference plus the expected source of each selected Plugin. Verify the upstream definition before use. Direct Plugins carry their original source instead of a marketplace name. A Plugin must have exactly one source route.
- Use a structured repository identifier and safe relative subdirectory. For GitHub use `owner/repository` and a repository-relative directory with forward slashes. Resolve case and path collisions on the destination before any write. Reject absolute, drive-relative, network-share, traversal and encoded escape paths, embedded credentials, executable fields and unsupported source schemes. Resolve no remote schema or file includes.
- Default an omitted revision to `latest`, the latest release or tip that the Owner selects for the source. Export defaults to this policy even when the installed version is known. Offer exact pins in the preview only for supported routes. An exact pin uses `{policy: version, value: "1.2.3"}` or `{policy: commit, value: "<full Git object ID>"}`. The latter placeholder illustrates the shape. A real Catalog needs the complete hexadecimal ID. Preserve an explicit source branch or tag separately from an exact pin. A moving tag cannot prove an immutable revision.
- Validate the entire file before a network call or mutation. Reject unknown schema versions or fields, invalid values, duplicate definitions, dangling references, contradictory assignments and ambiguous entries. Report the field location and redact secret values. Enforce documented limits for file size, nesting and collection sizes. A valid request that a destination cannot support gets an individual outcome.

## Import

### Preview from local evidence

Parse the Catalog as untrusted data. Scan the chosen machine and workspace. Expand the requested assignments and any user overrides into a review plan. Show intended changes, unchanged items, skips, conflicts, missing prerequisites and actions that still need remote evidence. A dry run makes no network requests, writes no state and invokes no install or update command. It cannot promise a specific remote version for `latest`.

Match an item through its kind, Owner, normalized original source, repository subdirectory and stable Skill or Plugin identifier. For marketplace Plugins, verify the definition and registration as well. Match assignments by canonical agent and destination scope. Use the repository's identity rules for shared Installations. A new path or a familiar display name is insufficient proof.

Apply these rules before any write. A valid independent item can proceed when another item cannot.

| Destination evidence | Result |
| --- | --- |
| The agent is absent | Skip that assignment and name the missing agent. Never install the runtime or silently direct the item elsewhere. |
| The assignment exists, including a disabled copy | Leave it untouched by default. Report a pin mismatch or local changes. A repeated `latest` import does not check for routine updates. |
| The source conflicts, the Owner is ambiguous or an unrelated file occupies the destination | Skip the affected item. Explain the collision. An overwrite option cannot change the source. |
| Another agent already has a compatible copy | Prefer a supported [Add agent](./spec.md#add-an-agent-to-an-installed-skill) operation when it can reuse the same revision and preserve every existing assignment. Otherwise evaluate a native install. |
| A shared directory would expose the item to additional agents | Show the actual readers. If the current assignment set cannot be honored, skip the affected action. The user may explicitly edit the assignments and review a new plan. Never silently broaden access. |
| Project scope has no confirmed destination, or the manager would write outside it | Skip that assignment. Never substitute a global install. Disclose separate user-wide prerequisites such as marketplace registration. |
| The manager is missing | Offer a supported exact package version through an available `npx` runner. Require the existing package trust approval. Otherwise skip the affected assignments and name the missing tool. |

An override affects only this run. Rebuild the plan when a user changes an assignment. Show every shared effect, including other workspaces, before approval. Plan each physical write once and retain an outcome for each assignment.

### Reconstruct marketplaces additively

For the selected Plugins, compare the expected marketplace origin, definition key and source. Reuse compatible registrations and definitions. Create a missing local marketplace in a safe destination location. Append missing definitions to a compatible local manifest only if the existing format and unrelated data can survive intact. Register it with just the agents that need it. An existing remote marketplace needs an upstream definition. Never edit its cache to simulate one.

Group changes to a shared manifest behind a single check of its previous contents. Show which agents read it. Preserve unrelated entries, order, unknown data and existing source choices. A name collision with a different origin blocks the conflicting source. A conflicting Plugin definition blocks that Plugin only. A malformed manifest or a concurrent edit stops all writes that depend on it. Do not register an empty marketplace if all its dependent assignments will skip.

### Keep versions consistent

The unit for a version decision is one source-backed item and the copies that the operation could affect. Compare existing copies across the relevant agents in the requested scope. Include shared effects in adjacent scopes. Never silently update a copy outside the approved set. An absent agent does not force a version decision until it becomes available.

1. If no new assignment needs installation, skip the existing item by default. A pinned mismatch is a visible conflict. Leave routine changes to [Update](./update.md).
2. If a missing assignment can reuse the installed content at the intended revision, preview that assignment. If a fresh install needs remote resolution, disclose the source and request permission to resolve it. A read-only local plan cannot assert that an update exists.
3. Resolve a single revision for the item. Require evidence that each participating native tool can install and verify it. A package version for the Manager says nothing about the Skill revision. Do not weaken an unsupported pin to `latest`.
4. If the new install would introduce a different revision, offer one item-level plan that upgrades the older copies and adds the missing assignments. Show every affected agent, old and intended revisions, and other effects. Require a distinct upgrade approval. On decline, skip the entire item before its first write.
5. If existing copies disagree, the version is unknown, an unselected copy would change, or a downgrade would be necessary, skip the item unless a supported, verifiable upgrade can reconcile every affected copy with approval. Do not attempt a best-effort split across versions.

An explicit replacement of a matching source needs its own review. Permit it only when a supported Owner operation can preserve unrelated content, availability and local work. If no such operation exists, explain why. A general confirmation never authorizes replacement, a downgrade, a source change or an upgrade. Do not use Remove followed by Install as a fallback.

### Trust, execution and recovery

The Catalog grants no execution authority. Installed Adapters and Inventory evidence determine supported actions. No Catalog field supplies executable names, shell fragments, runner flags, trust decisions or unrestricted paths. Use only structured invocations. Use destination credentials through native tools. Never serialize secrets into the Catalog, reports or logs.

Separate the local preview, permission for remote resolution and confirmation of the final changes. Disclose any download, cache write, dependency, hook or additional registration. If the actual resolution or affected set differs from the review, stop for a new review. Apply the [existing trust rules](./cli.md) for the exact Adapter and temporary package. A run that lacks a required approval performs no affected action.

Before execution, rescan and compare the Catalog, overrides, source and manifest evidence, Owner operations, target paths, protections and approved effects. Recheck affected destinations before each action. Block non-ignored Git writes, unsafe links, path traversal, ambiguous ownership, unexpected side effects and unbounded manager operations. The checkout exceptions in [ADR 0018](./adr/0018-allow-codex-to-refresh-its-marketplace-checkout.md) and [ADR 0019](./adr/0019-allow-antigravity-to-refresh-verified-plugin-clones.md) do not grant new install rights.

Execute prerequisite actions first. Verify required marketplace entries and registrations before their Plugins. Verify approved upgrades before new assignments that depend on them. On failure, stop dependents, continue independent work and rescan even after a command error. A successful exit alone cannot prove installation. Check the intended Owner, source, assignment, scope, revision evidence and collateral changes. Report unexpected changes or unverifiable results explicitly.

Cancellation before execution leaves the installation unchanged. If the user cancels after execution starts, stop before the next action, inspect any in-flight result and report completed changes. Do not promise rollback. A retry rebuilds the plan from current evidence. It reuses verified work and surfaces incomplete registrations, partial upgrades or destination conflicts for review.

## First release proposal

Use the [Skill research](https://github.com/ukchucktown/lampwright/issues/281#issuecomment-7894067395) and [Plugin research](https://github.com/ukchucktown/lampwright/issues/282#issuecomment-7894068283) as evidence for tests. Neither investigation ran live installation trials.

| Route | Proposed first support | Condition for a safe import |
| --- | --- | --- |
| Vercel-managed standalone Skill | GitHub source, explicit Skill name and directory, user or project scope | Verify exact selection, actual readers, manager version, lock effects and revision. Guard against a manager that rewrites an existing directory or adds other agents. |
| Claude Code Plugin | Compatible marketplace, user or project installation where supported | Review registration scope separately. Block an unapproved dependency install or activation. A Git definition can pin a Plugin commit. |
| Codex Plugin | User installation through a compatible marketplace | Require a matching entry. Never repeat a native add to test existence. A repeated add can replace local edits and enable a disabled copy. Verify Git pins from the Plugin source. |
| Antigravity Plugin | User installation from the original GitHub source with an explicit association where necessary | Verify native source and revision evidence. No documented exact pin selector exists. A verified local staging route needs proof before support. Do not claim an exact pin based on a version string. |
| Other Owners and source types | Assess each through the same capability checks | Do not infer installation support from discovery or Update alone. Explain unsupported exports and skip unsupported destination requests. |

An unsupported destination does not invalidate a Catalog. Exclude an item at export only if the source evidence or a reproducible route is missing.

## What the user sees

### Terminal UI

Offer **Export Catalog** and **Import Catalog** from the Skills & plugins area. Keep normal navigation, help and cancellation. Do not bind an existing destructive shortcut to import.

**Export** opens a review of All or Selected, scope, file destination, included assignments and exclusions. If the user has checks, default to Selected. Otherwise ask for All or a selection. Never silently export everything. Show why an item cannot travel and let the user inspect full values in a narrow terminal.

**Import** opens a file picker or path prompt, then shows the destination and one row per item. Expand for agent and scope details. Let the user omit an item, change assignments, inspect a conflict or decline an upgrade. Recompute the plan after each change. Show the final effects before confirmation and a per-assignment report afterward.

An illustrative preview for a project that already has Codex follows. The counts refer to requested assignments.

```text
Import Catalog    Project: current workspace
1 install    1 unchanged    1 skipped

review
  Claude Code   user      skipped     Agent missing
  Codex         user      unchanged   Already installed
lint
  Codex         project   install     Source verified
```

### CLI and automation

Proposed examples use the same selectors as existing actions where possible. IDs from the source Inventory serve only to make an export selection. They never enter the Catalog.

```console
lampwright catalog export --all --scope both --out team.yaml --dry-run
lampwright catalog export --all --scope both --out team.yaml --yes
lampwright catalog export --select "plugin:<boundary-id>" --scope user --out team.yaml --yes
lampwright catalog import team.yaml --workspace . --dry-run --json
lampwright catalog import team.yaml --workspace . --yes --json
```

- Require either `--all` or repeated `--select` for export. `plugin:` selects one copy. `marketplace-plugin:` selects a parent. `marketplace:` selects its installed Plugins. Support `logical-skill:`, `installation:` and `group:` for standalone Skills. Reject independent Plugin child selections. Scope values are `user`, `project` and `both`.
- Use `--out -` to write only the YAML Catalog to standard output. Send human diagnostics to standard error. Reject a simultaneous `--json` report on that stream. A dry run never writes the Catalog. The review lists exclusions before approval. With a file destination, `--json` emits one machine-readable plan or report even on error.
- Require a destination workspace for unattended project imports. Show the resolved workspace in interactive mode. Use `--assignments <file>` for per-run agent choices. The file lists items by source identity and scope, with the desired agent IDs for this run. Omit an agent to skip it. Leave an item out of the file to keep its Catalog assignments. Allow only scope-preserving agent changes and omissions. Never edit the input file.
- Without approval, return the review. `--yes` permits ordinary reviewed actions. Require separate grants for source resolution when necessary, package trust, replacement and upgrades. Bind each exceptional grant to the exact action and reviewed evidence. Support automation through opaque approval IDs from a plan. Reject stale grants and grants for another plan. A missing grant never becomes approval.
- Proposed flags are `--resolve` for an approved lookup and repeatable `--approve <id>` for individual decisions. Use the existing `--trust-package` and `--trust-adapter` formats. Regenerate the plan before execution. If the evidence differs from the approved plan, return a new review. Never read a grant from the Catalog.
- The `--json` flag selects the report format only. Use versioned JSON envelopes for export plans, export reports, import plans and import reports. Include a plan identifier, item and assignment totals, stable reason codes, required approvals, prerequisite relationships, actions and verification outcomes. Distinguish skipped assignments from completed changes. Keep the Catalog document separate from machine-local reports.
- Report decisions as `install`, `link`, `upgrade`, `replace`, `unchanged`, `skipped` or `blocked`. For each attempted change, report `verified`, `failed` or `unresolved`. If a write succeeds before a later failure, mark the item partial and list the verified changes.

| Outcome | Example | Proposed CLI exit status |
| --- | --- | --- |
| Success | Approved export with disclosed exclusions, fully verified import, or no changes necessary | `0` |
| Execution failure | A native action failed, partially completed or could not be verified | `1` |
| Invalid request | Invalid options, malformed file or unknown schema | `2` |
| Needs attention | No exportable selection, conflict, missing agent, missing approval, skipped assignment or stale plan | `3` |

For mixed results, return `1` if any action fails or remains unverified. Otherwise return `3` if any assignment needs attention. A dry run lists future approvals. Their absence does not cause a dry run to fail. Describe each actual skip even when other actions succeed. The [CLI conventions](./cli.md) remain unchanged for existing commands.

## Acceptance examples

| Starting point | Observable result |
| --- | --- |
| Select a Plugin parent, then only Codex in a separate export | The first Catalog names all assignments in scope. The second names only Codex. Neither lists the owned Skills separately. |
| Export the same item once enabled and once disabled | Both Catalogs are identical. No enable or disable operation runs during import. An existing disabled copy stays disabled. |
| Select a local-only Skill and a reproducible Plugin | Preview explains the Skill exclusion. Only the Plugin enters the Catalog. An all-excluded selection creates no file. |
| Move between different operating systems and project roots | User and project assignments resolve on the destination. No source-machine path appears in the Catalog. |
| A requested agent is missing, then becomes available | First run reports the skip. Retry adds only the outstanding assignment when compatible. The next import invokes no mutating command. |
| A shared path exposes a Skill to another agent | Preview names that agent. Without a compatible assignment choice the destination stays untouched. |
| A marketplace has an unrelated definition and a conflicting source | The unrelated definition survives unchanged. The conflict never overwrites a source. Other eligible Plugins proceed. |
| An older copy would diverge from a missing copy | Decline skips the whole item. Approval allows the reviewed upgrade and missing install only after revision checks. |
| A native command fails after a write | Rescan reports the actual effects. Dependents stop. Independent work continues. Retry never blindly repeats a destructive command. |
| The Catalog or a protected destination changes after review | Refuse stale actions. No override permits a protected write. A clean preview and cancellation leave the machine unchanged. |

For delivery order, platform coverage and the final approval gate, see the [implementation plan](./catalog-implementation-plan.md).
