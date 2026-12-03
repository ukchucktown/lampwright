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

When a Plugin declares the whole marketplace repository as its source, Codex
also copies the checkout into the Plugin's version directory. The same
exception applies to that installed copy. Lampwright checks the origin,
recorded commit and local work of each copy. Its own manifests must identify
the same marketplace, Plugin, repository root and installed version. The plan
lists each verified checkout that Codex can replace. Local changes in any copy
block the entire marketplace upgrade.

Lampwright requires exactly one origin URL that matches the recorded source.
It inspects repository and worktree configuration before it checks the working
files. For a sparse checkout, the worktree configuration may contain the
settings Git uses for the recorded directories. The on-disk rules and the
files Git omits must agree with those directories.

Codex records the installed commit but does not record which tags came from
the remote. Lampwright asks Git for the checkout's tags across all reference
storage formats. A tag blocks replacement because the offline scan cannot
establish that another copy exists.
