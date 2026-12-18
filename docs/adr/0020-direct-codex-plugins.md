# Allow Codex to replace one verified Plugin clone

A local marketplace can point at a GitHub repository that changes independently
of the catalog. A marketplace upgrade can miss those changes. Codex can
refresh an installed Plugin with `codex plugin add`, but the command also
enables a disabled Plugin. Both add and remove can discard unpublished work.

Only the native commands for one complete Plugin can replace its clone.
The local marketplace under Claude Code's user marketplace directory must
identify one HTTPS GitHub repository at its root on `main`. The Codex
configuration, installed manifest, sole cache version and Git origin must
agree. A disabled Plugin blocks Update because Codex cannot preserve its state.

Inventory retains Git protection. Before approval, Lampwright checks the
local clone for changes and unexpected Git state without network access.
After approval, Lampwright checks the clone against a fresh copy of the
public repository. Local remote references alone cannot establish publication.
If any local object lacks a published copy or a tag differs, Lampwright
blocks the command. It checks the reviewed evidence again before the command
and verifies the result afterward.

This exception grants no authority over the marketplace, another Plugin
or any other worktree. Force cannot bypass these checks.
