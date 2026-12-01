# Allow Codex to refresh its marketplace checkout

Codex keeps a Git marketplace in a checkout under its own home. When the
marketplace advances, the native upgrade replaces that checkout and refreshes
the configured Plugins it supplies. The general Git protection rule would
therefore prevent updates even when the checkout contains only published work.

For a named native marketplace upgrade, Lampwright can authorize Codex to
replace its checkout. The local Codex configuration, installation metadata,
Git origin, and checked-out revision must corroborate its identity. Evidence
of local work, an unexpected worktree, or incomplete ownership blocks the
operation. The exception applies only to the reviewed Codex command.
[General Git protection](./0003-treat-git-worktree-content-as-protected.md).
