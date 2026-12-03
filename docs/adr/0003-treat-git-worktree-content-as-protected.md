# Treat non-ignored Git worktree content as protected

Lampwright will not mutate any artifact inside a Git worktree unless Git classifies it as ignored, even when force is requested. Skills committed to or merely present as unignored project source belong to the repository's normal change workflow, while `lampwright` is responsible for installed or generated capabilities rather than editing source code.

[ADR 0018](./0018-allow-codex-to-refresh-its-marketplace-checkout.md) adds a narrow exception for a verified Codex marketplace checkout.
