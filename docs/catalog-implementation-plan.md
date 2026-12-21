# Catalog implementation plan

**One feature, one final pull request.** The maintainer approved the [product specification](https://github.com/ukchucktown/lampwright/issues/292). The complete transfer must pass verification. The maintainer then decides whether to merge the exact commit.

The [Catalog contract](https://github.com/ukchucktown/lampwright/issues/293) and [test separation](https://github.com/ukchucktown/lampwright/issues/306) precede export and destination preview. The [decision map](https://github.com/ukchucktown/lampwright/issues/278) holds the research and background. The implementation issues below belong to the feature itself.

## Delivery rules

- Use `feat/issue-292-catalog-export-import-integration` for integration. Start every child branch from it and target it with the child pull request. Put exactly one closing reference to the child in the PR body.
- Check the base before you open the PR and again before merge. The [repository check](../.github/scripts/sdlc-contract-lib.mjs) recognizes a child by its base branch. A child that targets `main` directly would bypass the feature checks. Retarget it immediately.
- The [workflow](./agents/sdlc.md) checks the parent, labels and native blockers. The `ready-for-agent` label identifies implementation work. Start a child only when its native blockers close. After each merge, verify that the child issue closed and its changes reached integration.
- Keep the feature off `main` until [integrated acceptance](#integrated-acceptance). Do not release individual slices. Spec approval does not authorize a merge or publication.

## Work in dependency order

The table lists prerequisites, not priority. Follow the GitHub links for acceptance criteria. The export path and the destination preview can proceed independently after both prerequisites close.

| Implementation issue | Requires | What the user can verify |
| --- | --- | --- |
| [Define the Catalog contract and installation boundary](https://github.com/ukchucktown/lampwright/issues/293) | None | One YAML model preserves source, scope and targets. The product spec defines limited installation authority before code changes. |
| [Separate test suites and prune redundant coverage](https://github.com/ukchucktown/lampwright/issues/306) | [Contract](https://github.com/ukchucktown/lampwright/issues/293) | [Focused local tests](./testing.md) support development. Integrated acceptance still uses the full platform matrix. |
| [Export a reproducible YAML Catalog from the CLI](https://github.com/ukchucktown/lampwright/issues/294) | [Contract](https://github.com/ukchucktown/lampwright/issues/293), [Test separation](https://github.com/ukchucktown/lampwright/issues/306) | All and Selected export reproducible assignments. Exclusions appear before save. |
| [Export the current Inventory selection in the TUI](https://github.com/ukchucktown/lampwright/issues/295) | [CLI export](https://github.com/ukchucktown/lampwright/issues/294) | Existing checkboxes export the same selection as the CLI. |
| [Preview Catalog assignments against the destination](https://github.com/ukchucktown/lampwright/issues/296) | [Contract](https://github.com/ukchucktown/lampwright/issues/293), [Test separation](https://github.com/ukchucktown/lampwright/issues/306) | A local dry run explains eligible, installed, unavailable and conflicting assignments. |
| [Browse a Catalog and select eligible assignments](https://github.com/ukchucktown/lampwright/issues/297) | [Destination preview](https://github.com/ukchucktown/lampwright/issues/296) | Opening a file starts unchecked. Ctrl+A selects eligible assignments across the Catalog. |
| [Install and verify a standalone Skill through Vercel’s skills CLI](https://github.com/ukchucktown/lampwright/issues/298) | [Destination preview](https://github.com/ukchucktown/lampwright/issues/296) | A reviewed standalone Skill transfer succeeds and a repeat makes no writes. |
| [Confirm a selective import and report results in the TUI](https://github.com/ukchucktown/lampwright/issues/299) | [Catalog browser](https://github.com/ukchucktown/lampwright/issues/297), [Skill install](https://github.com/ukchucktown/lampwright/issues/298) | Only checked assignments and approved prerequisites reach execution. |
| [Extend a marketplace and install a Claude Code Plugin](https://github.com/ukchucktown/lampwright/issues/300) | [Skill install](https://github.com/ukchucktown/lampwright/issues/298) | A missing marketplace or definition can be added safely for a Claude Code Plugin. |
| [Install a selected Codex Plugin from a shared marketplace](https://github.com/ukchucktown/lampwright/issues/301) | [Claude Code](https://github.com/ukchucktown/lampwright/issues/300) | A Codex copy can share the marketplace without changes to existing copies. |
| [Install an Antigravity Plugin from its original source](https://github.com/ukchucktown/lampwright/issues/302) | [Claude Code](https://github.com/ukchucktown/lampwright/issues/300) | Antigravity uses its own native route and preserves the source association. |
| [Keep versions consistent across agents during import](https://github.com/ukchucktown/lampwright/issues/303) | [TUI confirmation](https://github.com/ukchucktown/lampwright/issues/299), [Codex](https://github.com/ukchucktown/lampwright/issues/301), [Antigravity](https://github.com/ukchucktown/lampwright/issues/302) | An upgrade requires separate approval. A refusal or failure leaves independent work free to continue. |
| [Verify the complete Catalog transfer as one feature](https://github.com/ukchucktown/lampwright/issues/304) | [TUI export](https://github.com/ukchucktown/lampwright/issues/295), [Version consistency](https://github.com/ukchucktown/lampwright/issues/303) | The complete transfer works across machines and interfaces on the exact integrated revision. |

## Shared design

Use one comparison for every item. For each selected source and scope, compare requested targets with verified local assignments. Keep the reasons for each match, skip or conflict. Plan only the missing eligible assignments. One physical write can satisfy multiple targets. Neither the CLI nor the terminal UI decides ownership or constructs native commands.

| Module | Responsibility |
| --- | --- |
| Catalog document | Parse one bounded YAML document. Validate the version, sources and targets. Produce stable output and useful field errors. Exclude enabled state, credentials, machine paths and embedded content. |
| [Inventory](./inventory.md) | Supply source identity, Owner evidence, effective readers, scope, tools and protection facts. Assess requested destinations even if the item is absent. Distinguish a missing runtime from a missing Manager. |
| [Planning](./planning.md) | Project export choices and compare imports from immutable local evidence. Group effects by destination, manifest or lock. Keep the selected targets separate from approvals. |
| [Execution](./execution.md) | Recheck evidence, invoke only reviewed Owner operations and rescan after success or failure. Stop dependent work and report partial effects. Retry from fresh Inventory. |
| [CLI](./cli.md) and [TUI](./tui.md) | Share plans, approvals and outcomes. Keep YAML output separate from JSON automation reports. Reuse the existing browser, selection and review controls. |

### Implementation boundaries

- First reconcile the [installation exclusion](./spec.md#4-non-goals-for-v1) with Catalog import. Preserve [stateless Inventory](./adr/0001-stateless-inventory-and-declarative-adapters.md), [Git protection](./adr/0003-treat-git-worktree-content-as-protected.md) and [planner-ready evidence](./adr/0004-materialize-planning-evidence-in-inventory.md). No Catalog field can supply a command or a grant.
- Treat `universal` as a shared Skill target within a scope. Resolve readers on the destination. Preserve separate named assignments when both exist. Never silently turn a named-only request into a universal one.
- Use [Vercel Skill evidence](https://github.com/ukchucktown/lampwright/issues/281#issuecomment-7894067395) and [native Plugin evidence](https://github.com/ukchucktown/lampwright/issues/282#issuecomment-7894068283) to bound each operation. A Manager version, marketplace reference and installed content revision prove different things. Verify pins and scope support for each route. Unsupported requests stay visible with a reason.
- Keep previews offline and free of writes. Disclose downloads and shared effects. If remote resolution changes the scope of the work, request a fresh review. Require the existing trust checks before an exact temporary `npx` package can run. An ordinary confirmation never grants trust, an upgrade or replacement.
- Skip matching copies by default. Reuse Add agent when it can safely add a compatible assignment. Require an explicit upgrade choice before any changes to an item that would otherwise acquire different versions. Never fall back to a removal and reinstall.

## Verification by behavior

Build one set of isolated source and destination fixtures. Exercise public module interfaces, CLI commands and controller actions against the same facts. Use fake command runners and real temporary filesystems. Keep all homes, profiles, workspaces, state and caches separate from the developer’s installations.

| Parent acceptance scenario | Evidence to retain |
| --- | --- |
| Open `lampwright import team.yaml` | The Catalog supplies the two-pane list. Unrelated local items stay out. All checks start clear and Enter alone does nothing. |
| Select across groups | Ctrl+A includes eligible descendants of collapsed and off-screen groups. Installed, unavailable, conflicting and blocked assignments stay visible and unchecked. |
| Review a partial selection | Clear one child, return from review, then use Ctrl+U. Reopening starts empty. Navigation and search never grant approval. |
| Confirm a selective import | Only checked assignments and their approved prerequisites change. The input file remains identical. |
| Transfer a mixed Skill | One Skill retains `universal` and a named assignment on a machine with different readers. Verify each outcome and avoid duplicate physical writes. |
| Export one Plugin copy | Export the Codex assignment alone. Verify that Claude Code and Antigravity remain untouched and owned Skills stay with the Plugin. |
| Retry with a newly available agent | Only the outstanding assignment and separately approved prerequisites change. Run again and verify zero mutating calls or writes. |
| Change availability | The same selection produces identical YAML before and after a state change. A disabled destination copy remains disabled. |
| Extend a marketplace | Preserve unrelated definitions. Refuse a conflicting source. Decline one upgrade and verify independent work still completes. |
| Exercise failures through both interfaces | Test missing tools, unsafe paths, user and project scope, stale approvals, cancellation and partial failure. Compare the reports and final scans. |

## Integrated acceptance

[Verify the complete Catalog transfer as one feature](https://github.com/ukchucktown/lampwright/issues/304) is the last child. It covers every path above. The maintainer reviews one result for the whole feature.

1. Prepare isolated profiles on two machines. Export through the TUI on the source, transfer only the YAML file and import through the CLI on the destination. Repeat with fresh profiles and reverse the interfaces. Include all three agents and the Vercel `skills` CLI. Record native tool versions and any unsupported combinations.
2. On the integration branch, run the [full CI matrix](../.github/workflows/ci.yml) and verify the packaged CLI. Check formatting, lint, types, tests, build and package contents. Attach redacted evidence for each parent criterion, including before and after scans, to the [feature issue](https://github.com/ukchucktown/lampwright/issues/292).
3. Record the exact integrated commit. If any change lands, including a change from the final verification issue, repeat the checks on the new commit. Keep the parent open and check the closure of every child issue.
4. Open one final pull request from `feat/issue-292-catalog-export-import-integration` to `main`. Reference only the parent for closure. Require the maintainer’s explicit approval of the verified commit before merge. Release approval remains separate.
