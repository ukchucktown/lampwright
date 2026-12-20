# Catalog implementation plan

**Proposed sequence** · [Product specification](./catalog.md) · [Feature](https://github.com/ukchucktown/lampwright/issues/292) · [Decision map](https://github.com/ukchucktown/lampwright/issues/278)

The first useful result is a transfer that a developer can repeat safely. Prove that case with one standalone Skill before work on shared marketplaces. Keep all work on the feature integration branch until the complete experience passes verification.

[Work packages](#work-in-dependency-order) · [Acceptance](#integrated-acceptance) · [Merge policy](#merge-policy) · [Review](#design-review-before-implementation)

## Architecture

Use the [existing module boundaries](./module-design.md). Introduce one public Catalog workflow for both interfaces. Keep the schema and its transformations independent of agent commands. The names below describe proposed contracts.

| Owner | Responsibility | Observable contract |
| --- | --- | --- |
| Catalog document | Parse one YAML document, validate the data against the shared Catalog schema and serialize it deterministically. | A versioned Catalog or field-specific errors. A valid document round-trips deterministically. |
| Inventory | Discover installed sources, readers, protected locations, scopes, capabilities and tools. Supply bounded evidence for **absent** destinations too. | An immutable snapshot and a local capability assessment for the requested sources and assignments. Evidence distinguishes an absent agent from an unsupported manager. |
| Planning | Project export selections, compare destination assignments, group shared effects and resolve approvals. | An Export Plan or Import Plan. The same inputs produce the same result. No network, filesystem or manager calls. |
| Execution | Save approved exports. Resolve external sources after permission, apply approved operations and rescan. | A resolved review when facts change, or a report with per-assignment results and evidence. Native process success alone cannot yield a verified result. |
| CLI and terminal UI | Collect scope, selection, destination and approvals. Render the same plans and reports. | Equivalent requests produce equivalent effects, regardless of interface. |

### Contracts between modules

The public workflow can expose the following operations. Treat these as interface sketches. Keep dependencies injectable and return plans and reports as values.

| Operation | Inputs | Result |
| --- | --- | --- |
| `planCatalogExport` | Inventory, disabled evidence, selection, scope, output-path evidence and revision choices | Preview with candidate Catalog, inclusion reasons, exclusions and output protections |
| `writeCatalog` | Reviewed export, current evidence and destination approval | File or stream result and exclusion report |
| `planCatalogImport` | Validated Catalog, workspace, local evidence, overrides and any approved resolution evidence | Deterministic plan with per-assignment decisions, dependencies, actions and approval IDs |
| `resolveCatalogSources` | Bounded resolution requests and grants | Evidence for a new plan, with no installation changes |
| `executeCatalogImport` | Fresh plan, approvals, native runners and rescan capability | Verified per-assignment outcomes, partial effects and reasons for a retry |

Keep path and manager lookups out of both planning functions. Execution supplies output-path evidence for file export. The CLI and TUI never construct a native command.

### Data and authority

1. **Keep selection separate from action authority.** Build an export projection from the full Inventory and selection intent. Preserve a parent check even if some agent copies lack a lifecycle checkbox. Never infer permission to disable, remove or update from an export selection. Keep assignment identities distinct from physical paths and checkmarks.
2. **Describe missing installs explicitly.** Today, a missing Installation supplies no Owner operation. Extend local discovery to assess a requested destination from supported, versioned Adapter definitions. Materialize structured arguments, platform variants, declared writes, network needs, prerequisites, revision evidence and verification checks. Keep executable resolution out of the Catalog. Follow [planner-ready evidence](./adr/0004-materialize-planning-evidence-in-inventory.md).
3. **Unify matching and reporting.** Use a source-backed item identity plus agent and scope for an assignment. Carry one typed decision per assignment into review, execution and reporting. Group actions that share a path, registration, manifest or lock record. Maintain the reverse mapping from each action to every affected assignment. Two requested agents may need one physical write.
4. **Separate discovery from downloads.** Produce an offline plan first. When local evidence cannot fix a revision, list the exact resolution request. After explicit permission, resolve through a restricted native operation or isolated temporary checkout. Return evidence to Planning. Bind approvals to the Catalog digest, overrides, destination, relevant snapshot, resolved revisions and exact effects. Reject changes before mutation.
5. **Reuse supported operations.** Use Add agent for a verified compatible link and Update for a separately approved upgrade. Introduce native installation only for a missing assignment or an explicitly approved safe replacement. Keep those choices separate. Never turn Update into Remove followed by Install.
6. **Do not persist a second inventory.** Use live state and existing execution audit conventions. A retry needs only the Catalog and a fresh scan. Keep logs local. Sanitize text and suppress credentials, untrusted terminal controls and unnecessary local identifiers in reports.

## Work in dependency order

Each row is a candidate child issue for the coordinated feature. The order reflects prerequisites. These are implementation tasks to schedule after design review. The Wayfinder tickets remain the record of product decisions.

| Work package | Depends on | Completion evidence |
| --- | --- | --- |
| Contract and fixtures | Design review | Approved scope change, shared vocabulary, schema, valid examples and adversarial fixtures. |
| Export and local preview | Contract and fixtures | Full and selective exports round-trip. Exclusions, scope and assignments match in both interfaces. |
| Destination comparison | Export and local preview | An offline plan predicts a first transfer, a repeat and a missing-agent retry. No native installer runs. |
| Standalone Skill transfer | Destination comparison | An isolated source and target prove a complete native Skill transfer, approval checks and a no-op retry. |
| Marketplace and Plugin transfer | Destination comparison | A missing local marketplace, partial marketplace and conflicting definition all produce the expected isolated effects. |
| Version agreement and recovery | Both transfer paths | A mixed import demonstrates upgrade approval, conflict isolation, a partial failure and a safe retry. |
| CLI and TUI parity | Version agreement and recovery | Users can finish the same transfer, decline an upgrade and read the same outcome in either interface. |
| Integrated acceptance | CLI and TUI parity | The tested feature commit has a cross-platform evidence record and a complete transfer on two machines. |

### Contract and fixtures

- Reconcile the [product specification](./spec.md#4-non-goals-for-v1) with the new installation authority. Update [domain terms](../CONTEXT.md) and [module design](./module-design.md) together. Record the boundary between approved source resolution and execution. Review any Adapter schema extension before the new operation can run.
- Use the existing `yaml` dependency for both interfaces. Check input size first. Inspect the parsed document for unsupported YAML features and enforce depth and collection limits before conversion. Preserve field locations for validation errors.
- Define the Catalog schema, overrides, validation limits, JSON report envelopes, reason codes and CLI flags. Preserve existing CLI envelopes. Add a separate versioned schema if the existing union cannot expand compatibly. Include published schemas and type declarations in the package audit.
- Build a common example set. Include a shared standalone Skill, a Plugin with multiple copies, a project installation, an unrelated marketplace entry and a local-only Skill. Run the same cases against the CLI and controller. Keep all homes, workspace roots, caches, state, credentials and managers isolated.

### Export and local preview

- Extend the Inventory projection to retain original source evidence and distinguish sources from caches, runtime content and ambiguous records. Check safe source reproduction on the exporting machine. Leave missing destination agents to import.
- Implement scope filters, full and selected export, exclusion reasons, assignment review, canonical serialization, safe file creation and explicit replacement. A change to availability alone must never change the bytes for the same selection.
- Review a terminal prototype with the maintainer before the final TUI layout. Cover a partially selected Plugin, a shared Skill and excluded items. Keep preview and cancellation free of persistent writes.

### Destination comparison

- Introduce a comparison result for every requested assignment. Detect collisions in both the destination and the Catalog itself. Include shared readers, ambiguous sources, missing agents, disabled or reserved copies and Git protection. Determine which actions depend on one another.
- Apply assignment overrides to this run only. Preserve the original file. Reject unsupported scope changes. Present unresolved remote facts honestly in dry runs. Use the same result to drive TUI rows and CLI JSON. Test the case where Codex and another installed agent read the same directory but only Codex appears in the Catalog. Show the mismatch and skip the write unless the user changes the requested assignments.
- Exercise the same Catalog against an empty destination, an exact match and a partially compatible destination. Prove the offline path makes no network request or mutation.

### Standalone Skill transfer

Start with one GitHub-backed Skill from a repository that holds several Skills. Verify that the native tool selects only the requested directory. Account for collisions in the Manager lock, shared destinations, existing links, junctions and additional agent readers. Account for manager configuration that could change scope or edit unrelated files.

Test direct execution and the existing temporary package trust flow. Pin the manager version independently of the Skill revision. Verify each destination and the actual commit or equivalent source evidence after a command. A manager that cannot constrain the effects must return a specific unsupported result.

### Marketplace and Plugin transfer

Build one path through the complete feature for Claude Code, then verify Codex and Antigravity against the same marketplace. Separate the following operations so that a failure does not repeat a successful write.

- Compare and, if safe, create or extend a local definition. Protect concurrent edits and unrelated entries. Native registration and definition edits are distinct effects.
- Register the marketplace only where necessary. Verify its source, scope and visibility before installation. For a remote marketplace that lacks the definition, report a conflict.
- Install the complete Plugin through the correct native tool. Verify ownership, source, assignment and scope. Preserve the relationship between a direct Antigravity source and its marketplace entry. Do not infer that a marketplace revision pins an external repository.
- Exercise unsupported pins, dependency activation, protected destinations and a previously disabled Codex copy. Do not invoke an installer as a presence probe.

### Version agreement and recovery

Preflight all affected copies of an item before its first write. Resolve one intended revision and require a distinct upgrade grant when necessary. Reuse existing protections for unpublished work and shared side effects. If approval fails or the manager cannot honor the revision, leave that item alone. Do not lose independent work.

Inject failures after registration, after an upgrade and after an installer writes but returns an error. Rescan each affected destination. Show which actions completed and what remains uncertain. Repeating the import must leave verified copies untouched. Never automatically delete or downgrade a successful copy to compensate.

### CLI and TUI parity

Expose the same plans, source evidence, conflict explanations, approvals, assignment overrides and reports. Check keyboard navigation, checkbox inheritance, narrow terminals, resize and cancellation. Exercise the installed CLI with interactive prompts, standard output and noninteractive JSON. Automation must be able to distinguish no work, an absent prerequisite, a rejected plan and an execution failure. Keep the YAML Catalog stream separate from JSON reports and human output.

## Integrated acceptance

### Automated checks

| Test surface | What must hold |
| --- | --- |
| Document and model | Stable YAML round-trip, comments, quoted numeric identifiers, duplicate keys, tags, aliases, multiple documents, unknown versions, conflicting entries, invalid paths and credential redaction. |
| Inventory and Planning | Strong identity, exact scope, local-only preview, no false matches, coverage of disabled items, correct shared effects and zero independent targets for owned Skills. |
| Execution with fake command runners | Exact arguments, approvals, trust refusal, stale evidence, unsupported operations, partial progress and verification after failure. Use real temporary filesystems for paths, permissions, links, junctions and Git checks. |
| CLI and TUI controller | Equivalent plans and outcomes through user-visible controls. Compare every documented command and report against the schema. Test profiles with different installed agents. |
| Cross-platform package | Fresh install, formatting, lint, type checks, full tests, build and package audit on the supported [CI matrix](../.github/workflows/ci.yml). Install the candidate in isolation. Verify the CLI, schemas and both interfaces. |

Use existing [Add agent tests](../tests/add-agent.test.ts), [shared-reader tests](../tests/shared-readers.test.ts), [marketplace tests](../tests/codex-marketplace-update.test.ts), [update execution tests](../tests/update-planning-execution.test.ts) and [tree interaction tests](../tests/tui-plugin-tree.test.ts) as examples of observable behavior. Avoid tests that assert the shape of private helpers.

### Transfer between machines

Use disposable profiles on separate machines. Use isolated repositories and managers with test data. Never scan or modify a developer’s actual installations in a test. Record the exact platform and native tool versions. Any live test with external side effects needs a controlled test environment and the appropriate approvals.

1. Prepare a source with a user-wide Plugin on several agents, a project Skill and a local-only Skill. Disable one copy. Export a YAML Catalog with the TUI. Confirm the preview explains the exclusion and the document omits availability and secrets.
2. Move only the Catalog to a different machine and workspace. Give the destination one requested agent, an existing disabled copy and an unrelated marketplace definition. Preview with the CLI. Compare the complete filesystem and configuration before and after preview and cancellation.
3. Approve the supported actions. Verify the new assignments through native records and a fresh scan. Verify that the disabled copy and unrelated definition remain untouched.
4. Run the same import again. Record zero mutating calls and no new files or settings from that repeat. Make another requested agent available. Show that a subsequent import offers only the outstanding assignment and any separately approved prerequisites.
5. Exercise a source collision, a blocked shared path and an older installed copy. Decline an upgrade once, then approve a supported upgrade. Check the revision on every affected copy. Force one native failure and confirm that only dependent actions stop.
6. Reverse the interface roles with a fresh destination. Export through the CLI and import through the TUI. Compare normalized assignments, actions and results with the earlier run.

### Merge policy

Use the [coordinated feature workflow](./agents/sdlc.md) for [Catalog export and import across machines](https://github.com/ukchucktown/lampwright/issues/292). Keep the [decision map](https://github.com/ukchucktown/lampwright/issues/278) and research branches separate.

- Create implementation children only after the corresponding design choices are clear. Give each child observable acceptance criteria and native blockers. Its branch starts from the integration branch. Its pull request must target `feat/issue-292-catalog-export-import-integration`.
- Verify each child on integration. Check that GitHub records completed child issues before the final review. Never use a pull request to `main` for an individual capability.
- Attach a record of the integrated tests, source and destination profiles, redacted examples, verification results and known limitations to the feature issue. Identify the exact commit. Run the entire matrix against that commit. Repeat verification after changes.
- Only after the integrated feature passes, open one final pull request to `main`. The maintainer must explicitly approve the verified commit before merge. Publication requires a separate decision.

## Design review before implementation

The [map](https://github.com/ukchucktown/lampwright/issues/278) retains the original discussions. The following decisions need evidence before work on the affected route.

- Confirm the first-release matrix of native tools, scopes and sources against the [Skill research](https://github.com/ukchucktown/lampwright/issues/281#issuecomment-7894067395) and [Plugin research](https://github.com/ukchucktown/lampwright/issues/282#issuecomment-7894068283).
- Identify the same-source replacement operations that preserve unrelated data. For any route that lacks this guarantee, report replacement as unavailable.
- Identify cases that need a remote lookup before installation. Validate the approval flow with a user who wants unattended execution as well as a user who wants to inspect each exception.

Review these choices one at a time. Require a reviewed specification before the first implementation task.
