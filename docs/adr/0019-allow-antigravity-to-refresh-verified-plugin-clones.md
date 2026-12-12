# Allow Antigravity to refresh a verified Plugin clone

Antigravity can install a user Plugin as a shallow Git clone. Its native
refresh replaces that directory, so the general Git protection rule would
block an Update even for a clean copy that the owner installed.

As in [the Codex checkout decision](./0018-allow-codex-to-refresh-its-marketplace-checkout.md),
Inventory retains Git protection. Only an approved `agy plugin install`
Update can replace the exact user Plugin clone. The installed manifest,
Antigravity import record, and explicit GitHub association must agree on
the target. The clone must have one worktree and one branch whose commit
matches the default branch of its sole origin. The origin must match the
public GitHub source in the association.

Local changes, hidden index changes, ignored files, local hooks, extra
references, and incomplete evidence block replacement. Execution verifies
the original clone again before the command. It stages a fresh clone with
its Git metadata and checks the resulting commit and Plugin content.

The exception grants no authority over settings, import records, receipts,
or other worktrees. It never applies to removal, availability controls,
Claude imports, or workspace Plugins. Force cannot override these checks.
