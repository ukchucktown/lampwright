# Catalog export and import

A Catalog describes what to install on another machine. It records each source
once and lists the requested targets by scope. The [approved specification](https://github.com/ukchucktown/lampwright/issues/292)
and [implementation plan](./catalog-implementation-plan.md) define the feature.

**Delivery status.** The integration branch supports the document API,
export and import previews in the CLI and terminal UI. Both interfaces can install
standalone Skills and Plugins for Claude Code, Codex and Antigravity.

## Catalog v1

This example contains a Skill
with both shared and named targets, and a Plugin with three agent copies.

```yaml
schemaVersion: 1
items:
  - kind: skill
    name: lint
    source:
      repository: example/engineering
      directory: skills/lint
    targets:
      project: [universal, claude-code]

  - kind: plugin
    name: review
    source:
      repository: example/review
      marketplace: team-tools
    targets:
      user: [claude-code, codex, antigravity]
```

- Use one UTF-8 YAML 1.2 document with `schemaVersion: 1` and a nonempty
  `items` list. Quote numeric or boolean names so YAML preserves their type.
  The reader rejects duplicate keys, non-string keys, aliases, anchors, tags,
  merge keys, explicit YAML directives and unknown fields.
- Each item has a `kind`, `name`, `source` and `targets`. A repository is a
  GitHub `owner/repository` identifier. Omit credentials and URL syntax.
  A Skill can name a repository-relative `directory` with forward slashes.
  Omission means the repository root. A Plugin can name a local
  `marketplace`. Omission specifies a direct source. Never embed files,
  executable instructions, local paths, credentials or availability state.
- Each target list contains unique identifiers. Include `user`, `project`
  or both. Resolve project scope in the destination workspace. Preserve
  `universal` on a Skill alongside any named assignments. The destination
  determines which agents read its shared location. Named targets alone
  never authorize wider exposure. Plugins accept only named agents.
- Omit `revision` for the latest version. For an exact pin use
  `revision: {version: "1.2.3"}` or `revision: {commit: "<full commit>"}`.
  A version must be an exact semantic version. A commit needs 40 hexadecimal
  digits. The Manager package version is independent of the item pin.
- The reader accepts up to 1,000 items and 128 targets per list. Both the
  input and the canonical output must fit in 1 MiB. The YAML tree limit is
  50,000 nodes and 16 levels of ancestry, including mapping pairs.

### Shared document API

The package exports `Catalog`, `CatalogItem`, `parseCatalog(text)`,
`serializeCatalog(catalog)` and `catalogItemId(item)`. Both interfaces use
this API. The [JSON Schema](../schemas/catalog-v1.schema.json) at
`lampwright/catalog-v1.schema.json` describes the decoded data. The reader
also enforces YAML restrictions, size limits and unique item identities.
Validation raises `ModelValidationError`. Schema errors identify the field
path or its parent for an unknown key. Syntax errors report a character
offset when available. Structural limits apply to the whole document.
No document operation uses a manager, the network or persistent state.

The identity key is a JSON tuple of kind, lowercase repository, source
directory or marketplace (empty when absent), and name. The last two
components preserve case. Targets and revisions do not change the key.
Combine all assignments for one key in one item. Reject duplicate keys
even if their revisions differ. Inventory must still verify actual ownership
and destination collisions before any write.

The reader returns an immutable value. The writer validates its input and
emits items in key order, target lists in identifier order and user scope
before project scope. Both sorts use ordinal comparison. The writer uses
lowercase repository names and commit IDs, two-space indentation and a final
newline. Comments and input layout do not affect canonical output.

## CLI and TUI contract

```console
lampwright export --all --scope both --workspace . --out team.yaml --dry-run --json
lampwright export --select 'plugin:<boundary-id>' --scope user --out team.yaml --yes
lampwright import team.yaml
lampwright import team.yaml --all --workspace . --dry-run --json
lampwright import team.yaml --select '<item-id>' --target codex --scope user --dry-run
```

**Export.** Choose All or Selected in local Inventory. The CLI requires
either `--all` or repeated `--select` values from the current Inventory.
Accept `logical-skill:`, `installation:`, `group:`, `marketplace:`,
`marketplace-plugin:` and `plugin:` selectors. A Plugin parent includes
all copies in scope. A copy includes only its assignments. Owned Skills
travel with their Plugin. The `--scope` filter accepts `user`, `project` or `both` (default).

Preview exclusions before save. An empty selection or an entirely excluded
selection produces no file. An existing output file needs separate approval
for replacement. Use `--out -` for YAML alone on stdout. Reject `--json`
on the same stream. Human preview and exclusion notices use stderr for
that destination. Standard output needs no write approval.

A file preview with no `--yes` returns the plan and exit status 3.
Use `--dry-run` for a read-only preview with the usual dry-run status.
To approve replacement, repeat the same request with `--yes` and
`--approve <id>`. The `replace` action lists the exact replacement ID in
`approvals`. An ordinary confirmation alone never overwrites an existing file.

The destination must have an existing directory without linked ancestors.
An existing file must be a single regular file within the Catalog size limit.
Lampwright checks Git protection for both the output and any staging file.
It rescans Inventory and checks the file identity and contents again before
a write. A changed source, plan or destination needs another review. The
report includes `verified` after a write. No output survives an empty
selection because the writer does not run.

### Export in the terminal UI

Press Ctrl+E in Inventory or Disabled to review the checks in the current view.
The review uses the Inventory and Disabled Storage entries already on screen.
A change to the scope or selection mode needs no scan. Lampwright checks
Inventory again when you submit a file path and before it writes the file.
A checked Plugin includes all its copies in scope, even disabled copies.
A checked copy includes only that assignment. The review shows each source,
its targets and the reasons for any exclusions.

- Press `a` to switch between Checked and All. All includes eligible disabled
  assignments across Inventory. An empty selection never means All.
- Press `s` to cycle through both scopes, user scope and project scope.
  Use the arrow keys or Page Up and Page Down to scroll.
- Press Enter, type a file path, then press Enter to review the destination.
  Press `y` to save a new file. An existing file requires `r` to replace it.
- Press Esc before confirmation to cancel. Your original checks and focus
  stay in place. Export never authorizes a change to an installed item.

### Export evidence

`catalogAssignments` projects individual source and scope evidence.
`projectCatalogExport` applies the selected Inventory keys and combines
targets for one item. The CLI uses `createCatalogExporter` for preview
and save. These interfaces accept the same Inventory as the TUI.

A Vercel Skill uses the Manager lock, Skill path and observed placements.
A shared reader alone adds no named assignment. A stale lock needs a
unique Disabled Storage match with the same declared Manager, Installation
ID, source and original locations. A Plugin uses the repository of its
marketplace entry or a verified direct Antigravity source. The optional
`marketplace.repository` Inventory field records an external GitHub
repository for a whole Plugin. A local path or a marketplace repository
alone cannot establish this source. Unsupported entries appear in the
report with a reason. Their local selectors stay out of the YAML.

### Import preview

Run `lampwright import team.yaml --all --workspace . --dry-run --json`
to compare all assignments with the destination. Use `--select` with an
`itemId` from the plan to narrow the next preview. Pass each ID as one
literal argument. Repeat `--target` to restrict the agent list. The
`--scope` filter accepts `user`, `project` or `both` (default). Supply
`--workspace` for any selected project assignment.

The preview reads local Inventory, Disabled Storage and the destination
files. It checks for executables. It starts no Manager, makes no network
requests, writes no files and saves no approvals.

- Each result lists the actual `readers` and any `prerequisites`.
  A named Skill assignment that would reach an extra reader gets
  `extra-readers`. Select `universal` only if you intend to share the Skill.
- Each action groups assignments for one destination. A `reuse-skill`
  action needs compatible content. A suspended Skill still counts as
  installed, but cannot supply active content for a new assignment.
- The plan lists any required marketplace changes, package trust or
  revision checks. `network` describes a future installation. A missing
  Manager can require a pinned `npx` package. The preview skips a pin
  that it cannot verify.

### Review versions across agents

Lampwright leaves matching copies alone by default. When another agent
needs the same item, preview the current copies with `--dry-run`. To
compare those copies with the proposed commit, repeat the same selection
with `--resolve` and the approved lookup IDs. This step writes nothing.

```console
lampwright import team.yaml --all --workspace . --dry-run --json
lampwright import team.yaml --all --workspace . --resolve --approve '<lookup-id>' --json
```

Read `revisions` for the current commit on each agent, the proposed commit
and any required `approvalId`. To approve an upgrade, repeat the original
selection with `--yes`, the lookup approval and `--approve '<upgrade-id>'`.
Include any separate Plugin activation or package approvals. Omit an
upgrade ID to skip that item and continue with independent work.

The terminal UI shows version decisions after you press `l`. Press `u`
to accept the displayed upgrade or `n` to skip that item. These keys
grant no activation or package trust. Return with Esc to revise your
selection. A change to the proposed commit invalidates the decision.

Lampwright checks each affected copy before it starts a dependent
installation. Only a supported, single-Plugin Owner Update can upgrade
an existing Claude Code or Codex copy. Lampwright refuses a marketplace
refresh, a disabled target, a protected checkout or a change that needs
force. An existing Skill or Antigravity Plugin can participate at the
same verified commit. The importer holds an item that would need an
upgrade through either of those routes.

If an Owner changes files and then fails, check `revisions[].observed`.
Run a fresh preview. The next import leaves verified copies in place
and plans only the work that remains.

### Pins and replacement

A full commit pin can select a new standalone Skill. Vercel must record
the actual checkout commit. A new Claude Code or Codex definition can
specify an exact external GitHub `sha`. An existing entry must already
specify that commit without a moving reference. Lampwright never rewrites
a branch to satisfy a pin. A clean detached Codex checkout can prove
a Catalog pin. It grants no Update authority. The importer skips new
semantic version pins, Antigravity pins and unverifiable commits.

To request a same-source refresh, focus one installed Plugin assignment
and press `r`. In the CLI, use `--replace` with one explicit `--select`,
scope and target throughout preview, resolution and confirmation. A
`replace-` approval permits a safe Owner Update at the same commit.
The Owner may leave the copy unchanged. A replacement cannot change
the revision, force a reinstall or replace a conflicting source.

### Install a standalone Skill from the CLI

Preview the selected assignments first. For example, the following request
limits the plan to a shared user Skill. Replace the item ID with the exact
value from your preview.

```console
lampwright import team.yaml --select '<item-id>' --target universal --scope user --dry-run --json
lampwright import team.yaml --select '<item-id>' --target universal --scope user --approve '<lookup-id>' --yes --json
```

Each new Skill has a `lookup-` ID in the action's `approvals` list.
Repeat `--approve` for each allowed lookup. The grant lets Lampwright ask
GitHub for the repository's default commit. It sends the repository name
to GitHub. This route requires a public repository and Git.

- `--yes` confirms ordinary changes. Without it, the CLI returns a plan.
  Only `--resolve` with a lookup grant can contact GitHub during review.
- Lampwright prefers an installed `skills` CLI. It supports versions
  `1.9.0` and `1.11.0`. An unsupported installed version stops the operation.
- When the plan lists `package-trust:npx:…`, pass the exact part after
  `package-trust:` to `--trust-package`. This authorizes a temporary npm
  download and cache for the approved package version and Adapter.
- A `reuse-skill` action uses Add agent with the existing content. It needs
  confirmation but no network access. The same item can still need a
  lookup if another scope requires a new installation.

The [Owner process boundary](./adr/0005-treat-owner-processes-as-declared-mutation-boundaries.md)
explains how Lampwright verifies the Manager's result. The JSON report
includes the resolved `commit` for a new installation. If a write fails,
inspect the destination before you retry. Lampwright reports any changes
it cannot verify as `unresolved`. It never deletes an occupied destination
to retry. Repeat the preview after you add an agent or change a source.

### Install a Claude Code Plugin

Choose the Claude Code assignment in the browser or preview it from the CLI.
Use the exact item ID from your plan.

```console
lampwright import team.yaml --select '<item-id>' --target claude-code --scope user --dry-run --json
lampwright import team.yaml --select '<item-id>' --target claude-code --scope user --approve '<lookup-id>' --approve '<activation-id>' --yes --json
```

Each Plugin needs its own `lookup-` and `activate-` approvals. The first
allows Lampwright to read the public GitHub repository’s revision, Plugin
manifest and file tree. The second permits Claude Code to activate that
Plugin, including hooks. Lampwright blocks declared dependencies that can
install or activate another Plugin. Neither approval replaces `--yes`.

A new local marketplace contains only the approved entries. Lampwright
preserves unrelated definitions and registrations. It never adds an entry
to a remote marketplace checkout. The publisher must add the entry there.
A generated unpinned GitHub source uses `ref: main` only when `main` matches the
default commit. Existing definitions keep their original policy.

Lampwright checks the local definition before registration and checks the
registration before installation. It calls Claude Code in the selected
scope. Use `--workspace` with project assignments. A fresh scan checks the
installed Plugin. Lampwright also verifies the source commit and resource
files, including nested Skills. A missing or changed resource leaves the
result unresolved. If installation fails after registration, preview again.
The next plan reuses the completed registration.

### Install a Codex Plugin

Choose the Codex assignment in the browser or use `--target codex --scope user`.
The CLI requires the same lookup, activation and confirmation approvals
as a Claude Code Plugin. Codex has no project route.

Lampwright checks the local marketplace under Claude Code’s marketplace
directory. A Codex-only request can create or extend the shared definition.
It leaves Claude Code copies alone. Lampwright checks both agents’ registration records before a
change. A remote marketplace stays untouched.

Codex registers the local directory once. Lampwright verifies the returned
directory and the registration in `config.toml` before it invokes
`codex plugin add`. It never uses that command to test for an existing copy.
A disabled copy, an occupied cache or a conflicting record stops a new add.

Verification checks the Plugin’s GitHub origin, clean checkout on `main`,
approved commit, resources and Codex settings. The marketplace revision
cannot prove the installed Plugin revision. After a failed installation,
preview again to reuse any completed registration.

### Install an Antigravity Plugin

Select `antigravity` in user scope. The App and CLI can read the same copy.
Lampwright shows the detected readers and installs the Plugin once on the
destination. It skips project assignments and pins that it cannot verify.

Approve the GitHub lookup and Plugin activation before you confirm.
Lampwright checks the original repository and commit in a private checkout.
It passes a snapshot to `agy plugin install` for a native root manifest
or `agy plugin import` for a Claude Code manifest. Lampwright runs the
conversion in a temporary home first. It checks the resulting files and
native import record against the actual installation.

For a named marketplace, Lampwright creates or reuses the local definition.
Antigravity needs no marketplace registration or installed copy on another
agent. Lampwright records the GitHub source and verified content hash in
[`antigravity-updates.json`](./update.md). Later scans check the local
definition before they trust the association. If the definition disappears
or changes source, Lampwright stops and leaves the Plugin untouched.

### Interactive import

In an interactive terminal, run `lampwright import team.yaml`. The browser
starts with nothing checked. It groups Skills by source and Plugins by
marketplace or direct source. The detail pane explains why an assignment
is eligible, installed, unavailable or blocked. Each group shows how many
eligible assignments you checked. For example, `1/2` means you checked one
of the two eligible assignments. Unavailable and installed assignments do
not count toward that total.

| Key | Effect |
| --- | --- |
| Left and Right | Expand or collapse an item, or move between a parent and its assignments. |
| Space | Toggle the eligible assignments under a group or item, or one eligible assignment. |
| Ctrl+A | Check all eligible assignments, including those outside the search results and in collapsed groups. |
| Ctrl+U | Clear all checks throughout the Catalog. |
| `/` | Search assignments by name. Press Esc to close search and keep your checks. |
| `t` | Edit the focused Skill’s targets for this session. |
| Enter | With checks, refresh the destination evidence and review only the chosen assignments. |
| Esc in review | Return to the same position with your checks intact. |

The review uses the current directory for project assignments. It shows
the proposed changes, readers and prerequisites. Esc discards the current
approvals and keeps the checks. Each new session starts unchecked.

To change a Skill’s targets, press `t`. Use the numbered keys to toggle
`universal`, Claude Code, Codex or Antigravity. If the Skill lists both
scopes, `s` switches between them. Enter refreshes the plan. Check the
newly eligible assignments you want. Lampwright never edits the input file.

For example, a Codex assignment alone can give other readers access.
Add `universal` only if you want those readers to have access. Check the
shared assignment and review the new list of readers.

During review, press `l` to allow the listed GitHub revision lookups.
Press `a` to permit activation of the listed Plugins.
If the plan needs a temporary package, `p` approves the displayed version,
download and cache. Press `y` to confirm the changes. Lampwright
checks the Catalog and destination again. A changed file or stale plan
requires a new review.

Press Esc during execution to stop before the next operation. The report
lists results and reasons for each assignment. Esc returns to a fresh
destination scan. Check any failed or unverified changes before you retry.

The browser and CLI use `createCatalogPreview` with a validated Catalog.
Each call to `preview` reads the destination again and passes the selected
assignments to `previewCatalogImport`. An empty selection returns an empty plan.

### Installation authority

Apply the [installation boundary](./spec.md#catalog-installation-boundary)
and [network rules](./spec.md#14-privacy-and-network-behavior). A dry run
uses only local evidence. Only explicit confirmation or `--yes` permits
ordinary changes. The [existing Adapter and package trust rules](./cli.md)
remain separate. Use `--trust-package` and `--trust-adapter` for those grants.
A Catalog supplies no executable, approval or environment variable.

For unattended changes, return the plan if ordinary confirmation is
absent. Run no actions in that case. For an exceptional decision, the plan
returns an approval ID. Repeat `--approve <id>` for each approved network
lookup, replacement or upgrade. Bind each ID to the exact operation,
item and plan evidence. Reject stale approvals. If an exceptional grant
is absent, skip the affected work and continue with independent approved
actions. Resolution that changes the effects needs a fresh review.

| Route | Initial behavior |
| --- | --- |
| Standalone Skill | Use Vercel’s `skills` CLI for the exact source and targets. Offer a trusted, pinned temporary `npx` invocation if necessary. Reuse a compatible Installation where possible. |
| Claude Code Plugin | Use the native marketplace operation in a supported scope. Disclose any separate registration or dependency effects. |
| Codex Plugin | Verify the user marketplace entry first. A repeated native add can discard edits and enable a disabled copy. |
| Antigravity Plugin | Verify the original source and user installation. Retain any marketplace association and account for shared App and CLI readers. |

An invalid field such as a URL in `source.repository` invalidates the
entire document. A valid item can lack a supported route. For example,
a direct GitHub Plugin source is valid, but this release needs
`source.marketplace` for Claude Code and Codex. Skip those assignments
when it is absent. Report the reason for each absent agent, unsupported
scope or unverifiable pin. Never promote project
scope to user scope or substitute latest for a pin. Exclude unsupported assignments
from export.

Recreate missing marketplace definitions from selected
sources only. Preserve unrelated content. A conflicting source blocks the
item. A missing assignment that needs an upgrade requires separate approval
before any change to that item. On refusal, skip the item and continue with
independent work.

Existing copies stay untouched by default. An enabled or disabled copy
qualifies equally. Use native defaults for new installations. If the user
cancels before execution, write nothing. After execution starts, stop before
the next action and verify actual effects. A failure stops dependent actions.
Report partial progress and rescan on retry.

## JSON automation contract

With `--json`, write one object to stdout, even on a nonzero exit. Keep
diagnostics off that stream. Existing commands retain their current formats.

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Envelope version `1`, independent of the YAML version. |
| `kind` | `catalog-export-plan`, `catalog-import-plan`, `catalog-export-report` or `catalog-import-report`. Invalid input uses the CLI error envelope. |
| `planId` | Stable identity of the reviewed input, choices, destination evidence and effects. |
| `results` | Ordered records per assignment with `itemId`, `scope`, `target`, `status` and a reason code for exclusions, skips, blocks and failures. An export exclusion without an item identity uses its Inventory selector. |
| `current` | Installed assignments with their verifiable commits and versions. |
| `revisions` | Per-item decisions after resolution, including the proposed commit, approval ID and the observed copies after execution when available. |
| `actions` | Ordered operations with affected assignments, prerequisites, network disclosure and approval requirements. Reports also include verification outcomes. |

Preview statuses are `eligible`, `unchanged`, `excluded`, `skipped` and
`blocked`. Reports retain non-action outcomes and distinguish `completed`,
`failed` and `unresolved` changes. Mark cancellation in the report with
`cancelled: true` and identify every incomplete assignment.

Use exit status `2` for invalid usage or documents. For valid requests,
`1` means execution or verification failure, including partial failure.
Otherwise `3` means blocked or stale work, cancellation, missing approval,
an empty selection or skipped import work. A dry run may list future
approvals. For success, including an unchanged import or an approved export
with disclosed exclusions, use `0`.
