# Native Plugin installation for a Catalog import

A marketplace commit selects the definitions and the files that relative
paths name inside its checkout. An external repository can
advance independently. Claude Code and Codex can select its exact commit through
the Plugin source in the definition. Neither shell install command accepts a
Plugin version override. [Claude sources][cs] · [Claude CLI][cc] · [Codex selectors][xs] · [Codex checkout][xg]

Registration makes a marketplace available. If the destination lacks a Plugin
entry, neither CLI offers a command to append it. A local marketplace needs a
separate edit. A Git marketplace needs a revision that contains the entry.
A refresh can expose an entry that the publisher already added. Editing a shared local file changes what every
reader sees. [Claude marketplace authoring][ca] · [Codex registration][xr] · [Codex lookup][xl]

A missing entry differs from a missing Plugin manifest. Claude Code can use the
entry as the manifest. Codex can generate a fallback manifest from metadata
in the entry. [Claude fields][cs] · [Codex fallback][xf] · [Install path][xu]

## Claude Code

- `claude plugin marketplace add <source>` accepts a local directory or file,
  a Git repository or a hosted JSON file. A hosted file alone cannot resolve
  relative paths. For a local marketplace, Claude Code loads relative Plugins
  in place, so edits take effect on reload. [Sources][cs] · [Loading][cl]
- `claude plugin install <name>@<marketplace>` and marketplace registration
  each accept `--scope user` (default), `project` (shared) or `local` (private
  to this project). Since v2.1.292, `install <name> --marketplace <source>`
  registers a new marketplace at user scope even for a project install.
  In an interactive session, v2.1.337 added direct Git installation through
  `/plugin install owner/repo`. A single Plugin installs at user scope without
  confirmation. The shell reference documents no equivalent direct Git form.
  [Install guide][ci] · [Shell commands][cc]
- A Git marketplace defaults to its default branch. Its `ref` accepts a branch
  or tag. Since v2.1.324, a nonreserved marketplace also accepts a reachable
  full lowercase commit ID. A Plugin source of type `github`, `url` or
  `git-subdir` uses its own default branch unless it specifies a `ref` or
  a full `sha`. The commit takes precedence. An npm source accepts an exact
  version and defaults to `latest` for a bare package. [Source fields][cs]
- Installation also installs and enables dependencies. An enable operation
  can reactivate disabled dependencies. A Plugin can start disabled through
  `defaultEnabled`, and local settings override project and user settings.
  Removal of the last marketplace declaration can uninstall every Plugin from
  it. [Dependencies and scopes][ci] · [Removal][cc]
- An install can return success for an existing copy. The outputs of
  `claude plugin marketplace list --json` and `claude plugin list --json --available`
  distinguish registration, available entries and installations. The latter
  reports scope, effective availability, version, path and load errors.
  It does not establish the installed commit. [CLI results][cc]

## Codex 0.179.0

- `codex plugin marketplace add <source>` registers a local directory in place
  or clones a Git marketplace. Git defaults to the clone's initial checkout.
  `--ref` selects a Git revision there. Codex requires a recognized marketplace
  manifest, such as `.claude-plugin/marketplace.json`. [CLI][xr] · [Registration][xa] · [Git checkout][xc] · [Layouts][xm] · [Validation][xv]
- `codex plugin add <name>@<marketplace> --json` requires a matching entry.
  It has no direct directory, Git URL or scope option. The separate
  `openai-curated-remote` service requires ChatGPT authentication and resolves
  a remote Plugin ID. [Command][xs] · [Lookup][xl] · [Service][xo] · [Authentication][xh]
- A definition can name a local path, a Git `url`, a `git-subdir` or an npm
  package. For Git, Codex checks that the actual commit matches `sha`.
  Without it, Codex uses `ref` or the default checkout. For npm, Codex passes
  the source version to `npm pack` or omits the selector. [Definitions][xd] · [Git][xg] · [npm][xn]
- A repeat add can replace the cache, discard edits and enable a disabled
  Plugin in user settings. A Git marketplace upgrade can replace its checkout
  and reinstall other configured Plugins from it. Without a name, the upgrade
  targets all configured Git marketplaces. [Cache replacement][xp] · [User settings][xu] · [Upgrade][xw] · [Scope][xr]
- The add result gives the path and version. `codex plugin list --json --available`
  reports source, install status, availability and policy. The version can
  come from an uninstalled local source, and the source can declare a commit.
  Neither field alone proves which files Codex installed. [Add result][xy] · [List fields][xz]

## Antigravity

- `agy plugin install` accepts a GitHub repository URL, a local Plugin
  directory or a Plugin name qualified as `<plugin>@<marketplace>`.
  The official marketplace is the default. Google also lists the partner
  marketplace. Both require sign-in. Google documents profile installation
  and manual workspace placement. A native Plugin requires `plugin.json`.
  [Marketplace][am] · [Plugin guide][ag] · [Manifest][ab]
- The guides and `agy plugin --help` show no custom marketplace registration,
  entry creation, workspace install flag or exact version or commit selector.
  Google does not specify the GitHub revision or whether a repeat install
  preserves disabled state. A local directory supplies its current files.
  Lampwright's [Update procedure][lu] selects the default branch for GitHub
  sources. That choice belongs to Lampwright. [CLI guide][ag] · [Marketplace][am]
- Updates replace the Plugin directory, so local edits can disappear.
  Lampwright also records replacement of a Git clone by `agy plugin install`.
  A Plugin that requires configuration can start disabled. Separate
  `enable` and `disable` commands target a name. `agy plugin list --json`
  reports the source, path, version and enabled state. Google's example
  shows no installed commit. [Directory replacement][ab] · [Clone evidence][la] · [CLI results][ag]

The evidence covers vendor documentation, release source and Lampwright's
records. The Antigravity help check used an isolated temporary home and reported no version. No live
installation or replacement test ran.

[ca]: https://code.claude.com/docs/en/plugins/create-marketplace
[cc]: https://code.claude.com/docs/en/plugins/cli-reference
[ci]: https://code.claude.com/docs/en/plugins/install
[cl]: https://code.claude.com/docs/en/plugins/loading
[cs]: https://code.claude.com/docs/en/plugins/marketplace-reference
[ag]: https://antigravity.google/docs/plugins/?tab=ide
[am]: https://antigravity.google/docs/marketplace/
[ab]: https://antigravity.google/docs/build-plugins/
[lu]: https://github.com/ukchucktown/lampwright/blob/612098bb27261f157f795b48bb7a67606fefe050/docs/update.md#verify-a-git-clone
[la]: https://github.com/ukchucktown/lampwright/blob/612098bb27261f157f795b48bb7a67606fefe050/docs/adr/0019-allow-antigravity-to-refresh-verified-plugin-clones.md
[xs]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/plugin_cmd.rs#L71-L225
[xr]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/marketplace_cmd.rs#L43-L84
[xl]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/plugin_cmd.rs#L948-L1005
[xg]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/loader.rs#L1870-L1914
[xa]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/marketplace_add.rs#L118-L184
[xc]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/marketplace_add/install.rs#L6-L39
[xv]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/marketplace.rs#L310-L331
[xo]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/plugin-materialization/src/remote.rs#L37
[xh]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/plugin_cmd.rs#L887-L916
[xd]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/marketplace.rs#L603-L651
[xn]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/npm_source.rs#L66-L84
[xp]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/plugin-materialization/src/store.rs#L681-L731
[xu]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/manager.rs#L2752-L2791
[xw]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/manager.rs#L3445-L3478
[xy]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/plugin_cmd.rs#L245-L265
[xz]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/cli/src/plugin_cmd.rs#L534-L604
[xf]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/plugin-materialization/src/store_tests.rs#L512-L532
[xm]: https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core-plugins/src/marketplace.rs#L22-L27
