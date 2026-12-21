# Test guide

Run `npm ci` once. Choose the smallest suite that exercises the behavior
you changed. Before a handoff, run the full checks in
[Contributing](../CONTRIBUTING.md).

| Command | Where a new test belongs |
| --- | --- |
| `npm run test:unit` | [Unit](../tests/unit) covers rules in isolation, such as planner decisions, input validation and navigation. Supply values or fake dependencies. |
| `npm run test:integration` | [Integration](../tests/integration) covers interactions between modules or with real files, Git, schemas, workflows and platform behavior. |
| `npm run test:e2e` | [End to end](../tests/e2e) covers user journeys through the public API, the compiled CLI or the terminal UI. |
| `npm test` | Every suite. Vitest returns a failure if the selection contains no tests. |

Pass a name filter after the separator. For example,
`npm run test:e2e -- -t "keeps scan and dry-run completely read-only"`
checks the original fixture after preview.

## Select affected tests

- Run `npm run test:affected` for local staged, unstaged and untracked changes.
- Use `npm run test:affected -- --base origin/main` to include commits since
  the common ancestor. For a child branch, use its integration branch as
  the base instead.
- Append `--list` after the separator to inspect the selection. For example,
  `npm run test:affected -- --list` prints the local selection.

Vitest follows static imports and literal dynamic imports. An edit to a test
selects that file. A source edit also selects the compiled executable and
release guard tests because they read inputs outside the module graph.
Use public module entry points in focused tests. The package entry point
imports every area, so tests of that surface can run for many changes.

The command falls back to the full suite for a missing comparison, an empty
selection, a deletion or rename, shared fixtures, schemas, configuration,
workflow changes and other unknown inputs. Type declarations and shared
`types.ts` files also trigger a full run. If a new test reads a source file
through a computed path, add that dependency to the selection rules.
Run the full suite whenever the graph is uncertain.

## Isolation and builds

Keep reusable builders in [support](../tests/support) and sample data in
[fixtures](../tests/fixtures). Put snapshots beside their owning test.
Use the isolated environment fixture for every real profile. Keep the home,
workspace, cache, temporary files and state under its root. Inject fake
Manager commands. For machine-wide signals, supply only fixture paths in
[the scan environment](./inventory.md#vercel-update-evidence).
Never scan a developer’s installations in a test.

The compiled CLI suite builds fresh code in a temporary package with the
current schemas and package metadata. It removes the package on completion.
Unit and integration tests use source modules directly. No test needs an
existing `dist` directory.

## Validation policy

Routine pull requests compare against the base commit and include every
end-to-end journey. [CI](../.github/workflows/ci.yml) runs the full suite on
integration branch pushes, final feature pull requests, main and manual runs.
The [coordinated feature workflow](./agents/sdlc.md) also retains its
independent validation from the trusted base. The platform matrix checks
format, lint, types and package contents. Release candidate and publication
jobs always use the full suite.

## Coverage review

| Removed duplication | Remaining evidence |
| --- | --- |
| Source text checks for exports, verifier code, release wording and Availability guide phrases | The [package audit](../scripts/verify-package.mjs) checks shipped files, schema definitions and the executable. [CLI tests](../tests/integration/cli-availability.test.ts) validate actual response envelopes. The [release checklist](./release.md#manual-release-checklist) covers release prose and policy. |
| Duplicated help invocations and hardcoded report documentation | [Compiled CLI and TUI tests](../tests/e2e/cli.test.ts) exercise help, cancellation and a full removal and restore. [Controller tests](../tests/integration/tui.test.ts) exercise report details. |
| Repeated checks for telemetry constants in source text | [Owner command tests](../tests/unit/execution.test.ts) and [lifecycle tests](../tests/e2e/end-to-end.test.ts) inspect actual command environments. The runtime network check remains. |
| Every combination of agent label and row kind | [Antigravity UI tests](../tests/integration/tui-antigravity.test.ts) retain App, CLI and shared-reader cases, including identity and deduplication. |
| Equivalent Codex cache version examples | [Codex discovery](../tests/integration/codex-plugins.test.ts) still covers single versions, numeric ordering, prereleases and fallback for nonstandard names. |
| Repeated viewport sizes and synthetic block labels | [Overlay tests](../tests/integration/tui.test.ts) keep wide, narrow and resize-only behavior. [Update reviews](../tests/integration/tui-update.test.ts) still refuse execution. [Update planning](../tests/unit/update-planning-execution.test.ts) checks the protection rules. |
