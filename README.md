# Lampwright

**Switch agent Skills off. Keep them installed.**

![Lampwright lists more than 70 Skills, disables three after a review, shows them in the Disabled view, and enables one again](./.github/assets/lampwright-demo.gif)

If Lampwright saves context for you, a star on GitHub helps other people find
it.

`lampwright` is a cross-platform terminal application that manages AI agent
Skills and Plugins. It discovers installed content, lets you disable and enable
unused Skills, updates Owner-managed content, and safely removes what you no
longer need.

Lampwright's main advantage is reversible availability control. You can keep a
large Skill collection installed and expose only the Skills that you need at
the time. A smaller active set can reduce the Skill metadata that a harness
loads into model context and may lower token use. The actual savings depend on
the harness and how it loads Skills.

## Reversible Skill control

Disable makes a Skill unavailable but does not delete its identity or content.
Enable makes the Skill available again.

Lampwright prefers the native controls in Codex, Claude Code, and Gemini CLI.
When a standalone or supported Manager-owned Skill has no native control,
Lampwright can move its complete artifact set to non-expiring Disabled Storage.
Enable restores that set to its original paths and never overwrites an occupied
destination.

This model works well for installations with hundreds of Skills. You can keep
specialized Skills available on disk and activate only the set that fits your
current work.

To reproduce a selection on another machine, export a
[Catalog](./docs/catalog.md). Lampwright uses the original sources and
the destination’s native tools to install missing assignments. For public
registry search, see [Lampwright and similar tools](./docs/comparison.md).

## Features

| Feature | What Lampwright does |
| --- | --- |
| Live Inventory | Finds standalone, Manager-owned, and Plugin-owned Skills in Codex, Claude Code, Gemini CLI, and Antigravity, in the shared `.agents/skills` directories that many harnesses read, and in the agent directories of the Vercel `skills` Manager. |
| Catalog transfer | Exports Skills and Plugins to YAML. Import checks the destination and lets you select the missing assignments. |
| Reversible disable and enable | Uses native harness controls when possible, or safely suspends complete supported artifact sets in Disabled Storage. |
| Plugin availability | Disables or enables a supported Plugin as one complete boundary while its files stay installed. |
| Add an agent | Links an existing Vercel-managed Skill to the directory of a selected agent, including Antigravity CLI. |
| Owner-managed Update | Asks the current Owner to update an existing target, then rescans and verifies the local result. |
| Safe removal | Uses the Owner's removal operation first. A separately confirmed filesystem fallback moves content to recoverable Quarantine. |
| Built-in protection | Protects System Skills, Git worktrees, read-only paths, and incomplete ownership boundaries. Verified Owner Updates can replace eligible Plugin checkouts. Codex can also remove a verified Plugin clone from a local marketplace. |
| Terminal and automation interfaces | Provides an interactive terminal UI, dry runs, stable JSON, and a non-interactive CLI. |
| Themes | Uses the colors of your terminal by default. You can add custom themes as TOML files, and a theme picker previews each theme on the real screen. |
| Cross-platform support | Runs on macOS, Linux, and Windows with Node.js 20 or newer. |
| Private by design | Adds no telemetry and does not transmit local paths, Inventory data, metadata, or search queries. |

## Supported harnesses

Support depends on the harness, the location of the Skill or Plugin, and
the controls that its Owner provides.

| Type of support | Harnesses | What Lampwright can do |
| --- | --- | --- |
| Native controls | Codex, Claude Code, and Gemini CLI | Disable and enable a Skill or a complete Plugin through the configuration of the harness. Lampwright also finds and removes the Plugins of these harnesses, and it updates a Plugin through its Owner. For Codex Git marketplaces, the review lists every installed Plugin the upgrade can refresh. |
| Native Plugin controls | Antigravity App and CLI | Find standalone Skills and bundled Skills. Disable, enable, or remove eligible user Plugins as a unit. Update a user Plugin after a one-time source association. Workspace Plugins remain read-only. |
| Shared directory | Each harness that reads `~/.agents/skills` or `<workspace>/.agents/skills`. The path registry of `skills@1.9.0` lists 22 agents that read the project directory, for example Cursor, GitHub Copilot, OpenCode, and Pi. | Find each Skill, disable it through Disabled Storage, and remove it. |
| Vercel `skills` Manager | The 76 agents in the path registry of `skills@1.9.0`, for example Junie, Windsurf, and Continue | Find a Skill that the Manager owns in the directory of each agent, update it and remove it through the Manager, and disable it through Disabled Storage. |

The Agents column of the Inventory shows the harnesses that can load each
Skill. The name `universal` in that column is the shared `.agents/skills`
directory. Lampwright does not scan the private directory of a harness outside
this table unless a local Adapter that you load with `--adapter` declares
the directory as a root. See [Adapter runtime](./docs/adapters.md).

## Antigravity Plugins

To update an existing user Plugin, first verify that its installed files are
clean. In `antigravity-updates.json`, associate the Plugin with a local
directory or public GitHub repository and the clean `treeHash` from
`lampwright scan --json`. Lampwright records the new hash after a verified
replacement, so you only need to set the baseline once for that association.

To review the same Plugin across Claude Code, Codex, and Antigravity,
associate the Antigravity copy with the exact marketplace entry. Press `u`
on the Plugin row for a combined review. To update only Antigravity, expand
the row and press `u` on that copy. See the
[setup examples for pstack and Matt Pocock’s Skills](./docs/update.md#antigravity-plugins).

## How Lampwright compares

| Need | Lampwright | `asm` | `skills` | `skill-cli` |
| --- | --- | --- | --- | --- |
| Install a Skill | From a Catalog through Vercel’s `skills` CLI | Yes | Yes | Yes |
| Search a public registry | No | Yes | Yes | Yes |
| Disable a Skill and keep it installed | Yes, native control or Disabled Storage | Yes, renames `SKILL.md` | No command | Yes, in its own store |
| Disable or enable a complete Plugin | Yes | No | Not described | Not applicable |
| Removal that you can undo | Filesystem removals sent to Quarantine can be restored for 30 days by default. A Managed Removal has no undo. | Not described | Not described | Not described |
| Complete plan before each change | Yes, `--dry-run` | Some commands | Experimental commands | Not described |
| Protection for tracked Git files and System Skills | Yes, for each path that Lampwright or a trusted Owner declares | Not described | Not described | Not applicable |
| Token cost reports and security scans | No | Yes | Partner risk ratings before an installation from a public GitHub source | Not described |

You can use `skills` to find a Skill, then use Lampwright to manage
the installation or transfer it to another machine. The
[complete comparison](./docs/comparison.md) lists the features, sources
and review date.

## Run Lampwright

The primary interface is an interactive terminal Inventory. To run the
published 0.8.1 release, use this command.

```console
npx lampwright@0.8.1
```

This command downloads the package to npm's cache. Lampwright does not install
itself globally or add a dependency to the current project.

![Lampwright Inventory terminal interface](./docs/assets/tui-inventory.png)

The header shows the three views, which are Inventory, Disabled, and Trash, and
the selection status. The row below the header shows the keys that apply in the
current context. Press `?` for the complete key reference and `ctrl+p` for the
theme picker.

## Transfer a Catalog between machines

Catalog transfer is available in this source tree. The published 0.8.1
release predates these commands. In the checkout, run `npm ci`. Then run
`npm run build`. Repeat these steps on the other machine.

In the workspace you want to use, start the built CLI with Node. Replace
the quoted path with the absolute path to `dist/cli.js` in your checkout.
Use a Windows drive path on Windows.

```console
node "/absolute/path/to/lampwright/dist/cli.js"
node "/absolute/path/to/lampwright/dist/cli.js" import team.yaml
```

1. In Inventory or Disabled, check the items you want to share.
2. Press Ctrl+E to review the selection. To export everything eligible,
   press `a` for All.
3. Save the YAML file. Copy it to the destination machine.
4. In the destination workspace, use the second command to open the file.
5. Check the assignments you want to install. Press Enter to review the
   sources, readers, permissions and changes.

The Catalog records user and project assignments, including `universal`
and named Skill targets. It omits enabled state and installed files.
Import skips matching copies and unavailable agents. You can repeat the
import after you add an agent. Lampwright leaves unrelated items alone.

[Catalog transfer](./docs/catalog.md) covers the supported routes for
Vercel-managed Skills and Plugins for Claude Code, Codex and Antigravity.
Each Plugin includes its owned Skills. Catalog support is narrower than
Inventory discovery.

## Themes

The default theme, `terminal`, uses the 16 colors of your terminal, so
Lampwright follows a light or a dark terminal theme. The second built-in theme,
`nightfall`, uses fixed colors for a dark background.

To add a custom theme, put a TOML file in the `themes` directory of the
Lampwright configuration directory. That directory is `~/.config/lampwright`
on macOS and Linux unless `XDG_CONFIG_HOME` is set, and `%APPDATA%\lampwright`
on Windows.

```toml
# ~/.config/lampwright/themes/ocean.toml
name = "ocean"
extends = "terminal"

[styles]
title = "#3399ff bold"
focus = "white on #484e5b bold"
muted = "dim"
```

A theme file sets a style for some or all of the 11 roles, and each other role
takes its style from the theme that `extends` names. Press `ctrl+p` to open
the theme picker, which lists the built-in themes and then your custom themes.
The picker shows the real screen with the highlighted theme, and Enter saves
the selection. You can also name a theme with `--theme <name>` or with the
`LAMPWRIGHT_THEME` environment variable. See
[Theme and color](./docs/tui.md#theme-and-color) for the roles, the color
formats, and the rules for a theme file that is not valid.

## Safety model

Lampwright rebuilds Inventory from live, bounded evidence on every run. It
attributes ownership before it creates a plan. It prefers the Owner's supported
Managed Removal and never silently substitutes a filesystem fallback. A
separately confirmed Brute-force Removal moves artifacts into Quarantine.

Lampwright protects System Skills and non-ignored Git files even with
`--force`. A native Update can replace a verified
[Codex marketplace checkout](./docs/adr/0018-allow-codex-to-refresh-its-marketplace-checkout.md)
or [Antigravity user Plugin clone](./docs/adr/0019-allow-antigravity-to-refresh-verified-plugin-clones.md).
Local changes block replacement.

For a [shared local marketplace](./docs/update.md#share-a-local-marketplace-across-agents),
Codex can also update or remove one [verified Plugin clone](./docs/adr/0020-direct-codex-plugins.md).
Both actions require your approval for a network check against the public
repository. Local changes or unpublished Git data block both actions.
A disabled Plugin blocks Update because Codex would enable it. None of
these exceptions apply to availability changes.

Matching names and hashes do not merge Skill identities. Ordinary
remove-all excludes Plugins. Lampwright cannot disable Plugin-owned Skills
individually. When a harness exposes a safe native control, Lampwright can
disable or enable the complete Plugin and keep its files installed.

Read-only scans, TUI browsing, and dry runs create no persistent state. A theme
that you confirm in the theme picker is the one preference that Lampwright
saves. Lampwright has no telemetry. It keeps Inventory, local paths and
search queries on your machine.

Catalog previews stay offline. With your approval, Lampwright can contact
GitHub to check a declared source. A native installation can also download
content. Review the [approval steps](./docs/catalog.md#review-versions-across-agents)
before you allow a lookup, activation, package download or upgrade.

## Interfaces

```console
lampwright                  # interactive terminal UI
lampwright --theme <name>   # interactive terminal UI with one theme
lampwright scan             # print the live Inventory
lampwright export --all --scope user --out team.yaml --dry-run
lampwright import team.yaml # select assignments in the Catalog browser
lampwright import team.yaml --all --workspace . --dry-run --json
lampwright add-agent <target> antigravity-cli --dry-run  # preview the agent link
lampwright update <target>  # ask the current Owner to update one target
lampwright disable <target> # natively disable or safely suspend targets
lampwright enable <target>  # enable native or Disabled Storage targets
lampwright remove <target>  # review and remove selected target(s)
lampwright restore <entry>  # restore a Quarantine entry
lampwright purge <entry>    # permanently delete Quarantine entries
```

See [Reversible Skill availability](./docs/availability.md) for Native versus
Suspended state, safe recovery, reports, and platform behavior.
See [Targeted Owner Update](./docs/update.md) for Update authority,
verification, and the no-rollback model.

Use `lampwright --help` for selectors, approvals, JSON output, dry-run, and
stable exit statuses. See the [terminal UI](./docs/tui.md) and
[non-interactive CLI](./docs/cli.md) guides for the complete behavior.
See [Theme and color](./docs/tui.md#theme-and-color) for the built-in themes,
the format of a theme file, and the order in which Lampwright selects a theme.

## Documentation

- [Catalog export and import](./docs/catalog.md)
- [Product specification](./docs/spec.md)
- [Domain language](./CONTEXT.md)
- [Module design](./docs/module-design.md)
- [Core model](./docs/model.md)
- [Reversible Skill availability](./docs/availability.md)
- [Targeted Owner Update](./docs/update.md)
- [Inventory scanning](./docs/inventory.md)
- [Adapter runtime](./docs/adapters.md)
- [Removal planning](./docs/planning.md)
- [Execution and fallback](./docs/execution.md)
- [Lampwright and similar tools](./docs/comparison.md)
- [Terminal UI](./docs/tui.md)
- [Non-interactive CLI](./docs/cli.md)
- [0.8.1 release notes](./docs/releases/0.8.1.md)
- [Release readiness](./docs/release.md)
- [Product ideas](./docs/ideas.md) — unapproved directions under consideration
- [Architectural decisions](./docs/adr/)
- [Contributing](./CONTRIBUTING.md) and [security policy](./SECURITY.md)

## Development

Use Node.js 20 or newer. During development, run `npm run test:affected`
or choose a [test suite](./docs/testing.md). For full validation, run the
commands below.

```console
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
```

After building:

```console
npx --no-install lampwright
npx --no-install lampwright --help
npx --no-install lampwright --version
```

CI runs affected tests and end-to-end workflows on routine pull requests.
Integration, main and release checks use the full suite. The CI matrix covers
Node 20, 22 and 24 across macOS, Linux and Windows.

Release preparation never authorizes npm publication,
a Git tag, or a GitHub release. Follow the manual checklist in
[`docs/release.md`](./docs/release.md).

## License

MIT
