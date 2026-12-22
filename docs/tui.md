# Terminal UI

Running `lampwright` with no arguments opens the interactive inventory. The
terminal UI is a thin presentation layer over Inventory, Planning, Execution,
and Disabled Storage. Browsing reads immutable Inventory/Disabled values.
Reviews request complete Removal, Availability, or Update Plans. Confirmation
passes the exact action approval requirements to Execution.

## Catalog browser

In an interactive terminal, `lampwright import team.yaml` opens the
[Catalog browser](./catalog.md#interactive-import). It uses the same panes,
navigation, themes and search as Inventory. The Catalog supplies the rows.
Local Inventory supplies only the installation evidence.

Space toggles eligible assignments. Ctrl+A selects every eligible assignment
and Ctrl+U clears all checks, even in search. Enter with checks opens a
review of the selected assignments. Use `u` to accept a proposed upgrade
or `n` to skip the item. On an installed Plugin assignment, `r` requests a
[same-source refresh](./catalog.md#pins-and-replacement). Press `t` in the browser to adjust a
Skill’s targets for this run. Esc returns from review without approval.
The [import controls](./catalog.md#interactive-import) separate network and
package trust decisions from final confirmation. Plugins also
require explicit activation approval. Local management actions and
view switching remain available only in the regular Inventory session.

## Layout

The accepted [Session setup extension](./session-setup.md#tui-integration)
adds a `Skills & plugins | Session setup` area row. The layout below remains
the Skills & plugins contract. Setup delivery adds a harness list, typed
capability rows, and Inventory/Disabled views through the same pane components.
It preserves the current theme and lifecycle selection behavior.

`ctrl+o` changes areas and `ctrl+t` changes views within an area. Each setup
harness and view owns its selection and position. Setup `d` and `e` open native
availability reviews. Enter never invokes removal in that area. The linked
design defines the exact key behavior, source warnings, scope review, owner
routes, wireframe, and report refresh requirements.

The header provides `Inventory | Disabled (N) | Trash (N)`. `ctrl+t` cycles the
three views and each header label is clickable. Each view retains its own
cursor, panes, scrolling, search, and additive selection through search,
review, report, resize, and tab round-trips.
Embedding hosts receive the actual final report type. Removal completion returns
an `ExecutionReport`. Disable or Enable completion returns an
`AvailabilityReport`. Update completion returns an `UpdateReport`.

Inventory omits an ordinary Skill only when every Harness Exposure represented
by its Installation is disabled; partially disabled Skills remain visible.
Press `d` to review disabling selected Inventory rows. Disabled shows one row
for every native-disabled Harness Exposure and one row for every Suspended
Disabled entry, without merging identities. Selecting a native row may enable
all disabled harnesses for that Installation; the row and review say so.
Selecting one Suspended row restores its complete stored artifact set and may
cover all recorded Installation targets. Press `e` to review enabling selected
rows.
For an enabled custom Plugin, focus the installed copy in Inventory. In a
marketplace section, press Enter on the Plugin row to reveal its copies.
On an enabled copy, `d` reviews Native Disable and Enter reviews removal.
If the marketplace row includes a disabled copy, `u` still opens Update
review for that copy. Inventory offers neither removal nor Disable for
the disabled copy. A disabled Plugin appears once in Disabled. Press `e` to review Enable. Its
child Skill rows remain read-only in both views. Runtime-default,
unsupported, unresolved, managed-policy, and protected Plugins cannot be
disabled or enabled. System Skills remain protected in every view.
The same name-only regular-expression search is available in Disabled; results
come only from its per-exposure and per-entry projection, and applying or
cancelling search restores that view's independent position and selection.

Press `u` in Inventory or Disabled to review Update for exactly one staged
target. With no staged target, `u` uses the focused row. A fully staged Group is
one complete target. Planning must prove that Update preserves a Native Disable
target's availability state. A Suspended entry directs the operator to Enable
it first. Plugin-owned Skills and System Skills remain read-only.
Update adds no Updates view, remote check, or update-available badge.

Availability review distinguishes **Native** configuration control from
**Suspended** filesystem storage, names affected harnesses, and presents every
distinct block before confirmation. Repeated identical blocks are condensed in
the ordinary review while technical details retain each affected target.
Suspended Disable moves the complete declared artifact set to non-expiring
Disabled Storage, never Trash; Enable restores every exact original path without
overwrite. A Manager-owned review states that Manager records remain unchanged
and warns that running the Manager can recreate displaced paths. Execution and
final verification use injected Availability module interfaces. Details,
paging, wheel scrolling, and resize clamping match Removal review/report
behavior. Disabled has no expiry, purge, or Trash action.

Trash browsing and previews are read-only presentations backed by
Quarantine; a `y`-confirmed restore or purge mutates only through Quarantine's
safety checks. Trash groups only entries with persisted approved-plan
provenance, while legacy entries remain individually accessible. Its sections
are Recoverable, Past retention date, and Needs attention. Details preserve
names, Brute-force Removal method, locations, timestamps, retention, item count,
and restore readiness.

Enter opens a non-mutating restore review and `p` opens permanent-purge review.
Both preview every item; a known conflict blocks the whole restore and `y` is
the mutation boundary. A race can report an honest partial result but never
overwrites an occupied path, bypasses Git protection, or ignores integrity.
Purge is explicitly irreversible. Managed removals do not enter Trash because
their content is not recoverable by Lampwright.

Two navigation panes sit over a read-only detail pane in a fixed grid. The left
pane lists sections, the right lists the entries of the focused section, and
the pane below shows the focused entry. Each pane owns an independent viewport
that scrolls under a stationary frame, so long detail content remains reachable
without moving the rest of the interface.

Global search temporarily replaces that grid with a flat matching-Skill list
on the left and a read-only preview on the right. The preview carries the
focused Skill's description, category, Owner, agent exposure, and paths. Closing
search restores the exact inventory position and pane focus that opened it.
The application title and action hints remain in the header. Directly beneath
them, a bordered `> ` prompt row begins the search surface above the
results/preview split and shows the active regular expression in the theme's
active-input color. Match status follows the panes, so typed input cannot be
mistaken for header status or help text.

When pane content overflows, the right edge of the pane draws a thin, non-bold
cyan thumb for the visible part. The scrollbar has no track, and the panes have
no right border, so the thumb is the only mark in that column. The status row remains blank unless the
TUI has an operator-facing notice; internal focus, index, and visible-range
counters are never shown. Moving to another entry resets detail scrolling to
the top. Resizing the window or detail pane clamps the range to the content, so
an old offset can never leave the pane blank.

Two rules keep the frame still, and both are covered by tests. Every line is
clipped one column short of the terminal width, because writing into the last
cell makes an auto-margin terminal wrap and silently add a row. And text is
fitted before it is styled, because fitting strips escape codes when it
truncates, which would otherwise leave the same column dim on one row and plain
on the next.

## Theme and color

A theme gives a style to each of 11 roles: `title`, `active`, `muted`, `border`,
`focus`, `selected`, `success`, `info`, `warning`, `error`, and `path`. The
application never paints a base background, so terminal transparency and blur
remain owned by the terminal.

Lampwright has two built-in themes:

- `terminal` is the default. It uses the 16 ANSI palette colors, the default
  foreground and background, and the attributes bold, dim, and reverse. It
  sends no 24-bit color and no 256-color code, so the theme of the terminal
  controls each color on a light or a dark background. It does not use
  `bright-black`, because some terminal themes give that color the value of the
  background.
- `nightfall` follows the restrained Subliminal Nightfall palette used by
  Ghostty, Yazi, and tmux. It uses fixed hexadecimal colors that were selected
  for a dark background.

### Theme files

A custom theme is a TOML file in the `themes` directory of the Lampwright
configuration directory. That directory is `$XDG_CONFIG_HOME/lampwright` when
`XDG_CONFIG_HOME` is set, `%APPDATA%\lampwright` on Windows, and
`~/.config/lampwright` in all other conditions. A theme file is data only.

```toml
name = "ocean"
extends = "terminal"

[styles]
title = "#3399ff bold"
focus = "white on #484e5b bold"
error = "bright-red"
muted = "dim"
```

- `name` is optional. A file with no `name` takes the name of the file without
  `.toml`. A name uses letters, digits, dots, hyphens, and underscores.
- `extends` is optional and names a built-in theme. The default is `terminal`.
  A role that the file does not define takes its style from that theme.
- Each key of `[styles]` is a role. The value is a style string with the form
  `<foreground> [on <background>] [attributes]`. Each part is optional.
- A color is a hexadecimal color (`#rrggbb`), an ANSI color name, an ANSI index
  from `0` to `255`, or `default`. The ANSI color names are `black`, `red`,
  `green`, `yellow`, `blue`, `magenta`, `cyan`, and `white`, each with an
  optional `bright-` prefix.
- The attributes are `bold`, `dim`, `italic`, `underline`, and `reverse`.

Only a hexadecimal color does not use the palette of the terminal. On a
terminal with 256 colors or 16 colors, Lampwright sends the nearest palette
color for a hexadecimal color.

A theme file that is not valid does not stop the terminal UI. The theme picker
lists the file with the reason. A file is not valid when it is larger than
64 KB, is not valid TOML, has a setting other than `name`, `extends`, and
`styles`, names a role that does not exist, or has a style string that
Lampwright cannot read. Lampwright reads the files in name order. When two
themes have the same name, or a custom theme has the name of a built-in theme,
the first theme keeps the name and the picker lists the other file as not
usable.

### Modal frames

The theme picker and the Add agents Installation choice use `modalSurface` to choose a frame or a
full pane with space reserved for the title and footer. On a frame,
`overlayPanel` places the muted title and footer hint two spaces inside the
side borders. It adds a blank row above and below the body when both rows
fit below the Inventory header and key hints.
Use `modalFrame` to locate framed content for pointer input.

### Theme picker

`ctrl+p` in a browse view opens the theme picker. The key reference lists this
key. The picker is a panel over the middle of the browse view. It lists the
built-in themes and then the custom themes. The terminal UI draws the browse
view behind the panel with the highlighted theme, so a move to another row is a
live preview of the real screen. When the terminal is too small for the panel,
the picker fills the screen.

- Up and down move the highlight. PgUp and PgDn move by a page.
- Enter applies the highlighted theme and saves the selection.
- Escape closes the picker and restores the previous theme.
- `q` exits Lampwright.

A theme that is not usable keeps the previous theme on the screen and shows the
reason. Enter on that theme saves nothing. When Lampwright cannot save a
selection, the theme applies to the session and a notice gives the cause.

### Selection order

Lampwright takes the start theme from the first source that names one:

1. The `--theme <name>` option. An unknown name or a theme that is not usable
   stops Lampwright with exit code 2 and a list of the available themes.
2. The `LAMPWRIGHT_THEME` environment variable.
3. The `theme` value of `config.toml` in the configuration directory, which the
   picker saves.
4. The `terminal` theme.

When the environment variable or the saved selection names a theme that is not
available, Lampwright uses `terminal` and shows a notice.

Lampwright changes only the top-level `theme` line of `config.toml`. It keeps
all other lines and the line endings, and it writes through a symbolic link.

The browse views use two rows above the panes. The first row is the header:
the title, the three views, and the selection status. The active view is in the
selected style and the other views are muted. The status is at the right edge:
`nothing selected`, the number of selected rows, or `read-only recovery` in
Trash. A narrow terminal shows a shorter status, and it never shows a clipped
status.

The second row shows the key hints that apply in the current context. Each key
is in the title style and its description is muted. The view, the focused pane,
and the selection decide the hints:

- Inventory: `space select`, `ctrl+e export`, `+ add agent` for an eligible Skill row,
  `enter remove`, `u update`, `d disable`, `/ search`, and `ctrl+u clear`.
- Disabled: `space select`, `ctrl+e export`, `e enable`, `u update`, `/ search`, and
  `ctrl+u clear`.
- Trash: `enter restore`, `p purge`, and `esc inventory`.
- A focused detail pane: `↑↓ scroll`, `PgUp PgDn page`, and `tab pane`.
- A focused row that no plan can contain: `/ search` and `tab pane`.

The header counts each checked marketplace copy, even when its branch is closed. A review counts only the rows that apply to the action. Inventory shows the Add
agent hint when the focused or selected row offers Add agent. `u update` stays in the row
when two or more rows are selected. Update accepts one target, and the terminal
UI shows a notice when the user presses `u` with more.

`? help` and `q quit` stay at the right edge of the hint row. From 100 columns,
`ctrl+t view` joins them. The right group depends on the width only, so it does
not move when the selection changes. A hint that does not fit leaves the row
whole, from the end of the list, so the row never shows a clipped key.
Inventory and Disabled keep the complete `u update` hint down to the minimum
browse width of nine columns whenever Update can apply.

The last line of the frame shows a notice when there is one, and is empty in
all other conditions. No hint is below the detail pane, so the scroll mark of
the detail pane ends at an empty line. A selection or a cleared selection gives no notice, because the
checkboxes and the header status show the result.

### Help

Press `?` in Inventory, Disabled, or Trash to open Help for that view.
The left pane lists the current view, `Move and select`, and `App`.
Highlight a section to see its name at the top of the right pane. The
summary includes the key count when it fits. Each list entry pairs a key or
chord with its action. Actions align in a column when space permits.
On narrow screens the action wraps below the key. Keys use the terminal’s
normal text color, and actions use the muted theme style. Only the focused
list highlights its current row. A shortcut’s highlight covers its wrapped action. The bottom
pane shows the key, its action, a short explanation and any mouse gesture
that has the same effect.

Use Up and Down to select a section or shortcut, or to scroll a detail line.
Page Up and Page Down move one page. Tab cycles through the sections, keys and detail. Shift+Tab
cycles in reverse. A click on a key or its action selects the same shortcut.
The wheel navigates the pane under the pointer. The dividers start in the
same positions as in Inventory. Drag a divider or use Shift with the arrow keys to resize the Help
panes.

In a wide, short terminal, Help uses the top border row for content when
it needs the space. A single detail row shows the explanation and mouse
gesture together when they fit. Otherwise the explanation comes first.
Scroll the detail pane to read the remaining lines. The close hint stays visible. If one more row is
needed, Help also omits the horizontal divider.

In a narrow terminal, the lists stay side by side above the detail pane.
Section names use shorter labels when necessary. When an action is taller
than the key pane, Page Down and Page Up show its remaining lines. Enter or
Right moves focus from sections to keys, or from keys to detail. Left moves focus back.
At the minimum height the section summary carries the Escape hint. If the
terminal cannot show a section label, a complete chord and a detail row,
Help asks you to resize. Escape still closes Help.

Help is read-only. Press Escape, `?`, or `q` to return to the same
browse view with its focus and checked rows.

Escape is the first byte of each arrow key and each function key, so the
terminal waits for the rest of a key sequence before it reports a lone Escape.
The wait is 50 ms. The default of Node.js is 500 ms, which made Escape slower
than each other key.

A key chord uses a plus sign, for example `ctrl+t` and `shift+←→`. Two keys for
one effect have a space between them, for example `PgUp PgDn`.

Colors are semantic decoration, not state. Checkboxes, focus position, labels,
and words such as `protected`, `broken`, and `failed` preserve the same meaning
when color is unavailable. Raw terminals select true color, 256-color ANSI, or
16-color ANSI from their advertised capabilities. `NO_COLOR`, `TERM=dumb`, and
non-TTY line output give monochrome output with each theme. No shell command, terminal probe,
or platform-specific executable is required.

Up and down move the highlighted row in a navigation pane or scroll a focused
detail pane. Page Up and Page Down step exactly one active viewport. Tab and
Shift-Tab cycle through sections, entries, and detail. Press Right to enter
the list from a section. On a marketplace Plugin or its copy with Skills,
press Right to open the branch. Press Right again to move to its first child. Press Left
to close an open branch. From a closed branch or a Skill in this tree, press Left to
return to the parent. From a top-level row with no open branch, press Left
to return to the sections. Shift with left or right
moves the vertical pane split, and Shift with up or down changes the detail
height.

A single click focuses a navigation row or the detail pane. A double-click
on a marketplace Plugin opens or closes its list of copies. On other
navigation rows, a double-click toggles selection like Space. The detail
pane remains read-only. The wheel focuses the pane under the
pointer and moves or scrolls only that pane. Dragging the vertical divider
resizes the navigation panes, while dragging the horizontal divider resizes
detail. Pointer motion alone does nothing unless a divider drag is active.
Terminal resize events update the viewport immediately, including while a plan
or report is open. Every terminal or pane-size change redraws the complete
frame from the new dimensions. If the window becomes too small for the grid,
the UI draws only a clipped resize prompt until the grid fits again; it never
draws beyond the real terminal or relies on wrapping to hide stale content.
The interactive terminal runs on the alternate screen. That is not decoration:
on the normal buffer a terminal treats the wheel as its own scrollback and never
forwards it, so a pane could not scroll however the application asked. Leaving
also restores whatever was on screen before. Pointer reporting is enabled only
for the raw terminal and is turned off again on exit, alongside the screen, so a
terminal is never left in mouse mode.

Reports are read from the raw input stream rather than from keypress events,
because Node's readline splits one report into eight separate keypresses; no
single event carries a whole report, and the leftover digits would otherwise be
typed into the filter. Motion is ignored unless a divider drag is in progress, since
otherwise every twitch of the pointer would re-select the row beneath it. SGR
reports are framed across raw-stream chunk boundaries after the complete SGR
sentinel (`ESC[<`) identifies mouse input, so split report data remains one
pointer action and its fragments do not become filter input. Incomplete or
malformed escape sequences remain ordinary keyboard input.

## Add an agent

In Inventory, press `+` on a Vercel-managed Skill. If you selected a row with
Space, Add agent uses that row even after you move the cursor. Select one
Skill at a time. If its row contains several eligible Installations, choose
one by Scope and path. The agent picker opens directly for a single eligible
Installation.

Agent selection uses the same full-pane search surface as global Skill search.
The result list shows agents that can receive the Skill. It omits agents whose
current destination contains the canonical Skill, a link to it, or a verified
Manager-owned copy. As in global search, the `> ` prompt uses the title role,
the empty hint uses the muted role, and typed text uses the active role.
The selected role marks the checked count and checked rows outside the focus.
The focused row keeps its focus style. Type an agent name to filter the list.
The terminal shows `claude` for the `claude-code` agent ID. The agent picker
accepts either name, and the CLI uses `claude-code`.
For Antigravity CLI, type `agy`. If it already has the Skill, the picker explains why the
search has no selectable row. When a search matches both kinds of agent, the
counts distinguish agents to add from agents that already have the Skill.
Use the arrows or Page Up and Page Down to move through the results. A click
on an agent name focuses its row and shows its destination in the preview.
Space, a double-click on the name, or a click on the checkbox toggles selection.
Narrow panes give the result list the full width. A selection stays
checked when another search hides it. Ctrl+U clears the search and keeps the
checked agents. If all supported agents have the Skill, the picker shows that
result and offers Esc to return.

Press Enter to review the checked agents. If none are checked, Enter reviews
the highlighted agent. The review uses the full-screen layout of the removal,
Update, and Disable reviews. Its title names the Skill. The review shows the Scope,
the source, each distinct destination, and every agent that shares it.

Press `y` to confirm all destinations. If the plan has a block, the review
shows the reason and ignores confirmation. Use the Up and Down arrows or
Page Up and Page Down to scroll. Esc or `n` returns to the picker with the
search and checked agents. Press `q` in the review to quit. Esc in the picker
closes it without a write.

Lampwright checks the complete selection before it creates any link. After
confirmation, a full-screen progress view stays until verification finishes.
The result screen gives each destination and its result. Links that succeeded
remain in place when another write or verification fails. Esc or Enter on the
result screen refreshes Inventory.

## Sections

Sections come from declared evidence, never from a name or a path:

- One section per Installation Group, labelled with its source.
- `No shared source` for Skills no Owner records together, including an
  Installation that belongs to no Logical Skill.
  Identical copies of one Skill in this section show as one row. Two rows are
  identical copies when the identity hints of the Inventory give them both the
  same normalized name and the same content hash. The row lists the agents and
  the paths of all copies, as each other row does. Removal,
  Disable, and Enable from the row use one target for each copy, and the review
  screen lists each copy. Update is not available from a combined row, because
  Update accepts one target. The Inventory does not merge the copies. When the
  content of one copy changes, that copy shows as a separate row again. A
  Plugin-owned Skill, a System Skill, and a Skill in an Installation Group never
  join a combined row.
- One section per identified marketplace with custom Plugins. With nothing
  staged, press `u` on the section to review Update for the marketplace. Each
  Plugin row lists the agents that have it. Press `u` on that row to review
  Update across those agents. Enter opens or closes the list of installed
  copies. Each copy shows its version. The detail pane shows the Scope,
  availability, Skill count and resource count. For Antigravity, it also shows
  the source and checkout path. Each copy has its own branch for Skills.
  If a Codex upgrade can affect other Plugins, the review names them before
  confirmation. Press `d` to
  inspect the Owner record hash and the verification checks for each copy.
- `Plugins` lists visible custom Plugin boundaries without an identified
  marketplace. An installed copy shows its owned Skills and resources. On an
  enabled copy, Enter reviews removal, `d` reviews Native Disable, and `u`
  reviews Update. Skill rows under a Plugin are read-only. Focus one to see
  its description and paths.
- `System skills`, present but not selectable. The section lists the Skills
  that an agent runtime supplies and the Skills that the account service of an
  agent supplies. For a Claude synced Skill, the owner shows `account sync` and
  the source that the synced manifest declares. Its rows draw no checkbox,
  because offering one would invite a click that can only be refused.
- `System plugins` lists runtime-default Plugins, even if Inventory identifies
  their marketplace. The read-only rows show the Plugin version, agents,
  owned Skills, and known resources. Focus a Plugin to see its availability
  and any recorded marketplace and Scope. In Disabled, the section lists only
  disabled runtime-default Plugins.

The Inventory header shows the section name and totals. Each Plugin
contributes one Skill per distinct name across all its copies. If two
Plugins supply a Skill with the same name, each Plugin contributes one.
The detail pane identifies the names that a copy lacks. Expansion and
selection leave the totals intact.

A comma and a space separate the agents on each Skill or Plugin row.
The agent column starts two spaces after the longest name in the section.
Each marketplace Plugin has its own version column, two spaces after its longest
agent label. Narrow panes can shorten labels. Focus a row to see its
full details and paths.

Inventory shows `agy` once for the Antigravity App, the CLI, or both.
This label applies to Skill rows, Plugin rows, marketplace rows, and
each copy that you expand. The detail pane identifies the recorded
agents as `Antigravity App`, `Antigravity CLI`, or `Antigravity App + CLI`.
If the agents have different availability states, the detail pane shows
the state of each agent. Action reviews retain the individual agent IDs.

On a Skill row, `universal` also covers `junie` and `pi`. Without
`universal`, the row lists Junie and Pi separately.

The detail pane lists every recorded path, and the Add agent review lists
every affected agent.

## Search and selection

Pressing `/` or typing from the inventory opens global search. Its raw input is
a case-insensitive regular expression matched against Skill names only; regex
delimiters are not required. For example, `^react`, `typescript|camunda`, and
`(test|spec)$` are valid. Invalid expressions show an explanation and cannot be
applied. Expressions that match empty text are also refused because they would
match every Skill: `^c` or `^c.*`, not `^c*`, means a name beginning with `c`.

Search is intentionally name-only so anchors retain their ordinary meaning.
Category, Owner, agent exposure, path, and description remain visible in the
preview but cannot make an unrelated Skill appear. Explicit field syntax such
as `category:` and `agent:` is deferred for later prototyping.

Up and down move through matches. Space stages the focused removable Skill and
Ctrl+A stages every visible removable match. System Skills stay visible without
a selectable marker. Enter adds the staged Skills to the existing inventory
selection and returns to the exact inventory position that opened search;
another `/` starts another additive search. Escape cancels search and discards
its staging without changing the inventory selection. Ctrl+U clears the regex
while preserving staging. From the inventory, Ctrl+U clears the complete
selection.

`space` on an entry selects it. `space` on a section takes or clears the whole
section, so a bundle of twenty-two is one keystroke; the left pane shows `[ ]`,
`[-]`, or `[x]` for none, some, or all taken. Selection spans sections, so
Skills from several bundles can be reviewed together.

A check on a marketplace section or Plugin selects that scope for Update
and Catalog export. It grants no removal or Disable authority. The checks on its eligible copies remain visible when you reopen the
branch. The footer counts all copies that you checked for Update only.
If you clear one copy, the remaining checks still apply to Update and export.
Press Ctrl+U to clear all checks. To select a copy for removal or Disable,
press Space on the unchecked copy itself. Checks on individual copies
never expand the action to a whole Plugin or marketplace.

Selection resolves to Removal Targets through the same rule the command line
uses. A fully selected Group collapses into one `source-group` target rather
than a list of its members; a partial selection stays a list of Logical Skill
targets. Each custom Plugin copy resolves to its complete Plugin boundary.
Its detail and review name the owned Skills and other known resources that
removal affects. Its indented Skill rows are for inspection and never select
the whole Plugin. On an enabled copy, `d` reviews Availability and `u` reviews
Update. Enter reviews Removal on the copy and expands or collapses its
marketplace Plugin row. Runtime-default Plugin and System Skill rows remain
visible but have no mutable target. With nothing selected, `enter` reviews
the removable row under the cursor and does nothing on an informational row.

`q` exits the TUI immediately from every screen except search, where it is valid
regex input; Ctrl+C remains an alternate exit everywhere. In the inventory,
`esc` unwinds pane focus and then selection before leaving, so a stray keypress
cannot discard a selection.

If a review cannot show a body row, Lampwright displays a resize prompt and
retains the plan. Enlarge the terminal and confirm the visible review to
execute it. This applies to removal, Disable, Enable, Update, Add agents, and
Trash. The same rule keeps a hidden picker from changing a selection or
saving a theme. Escape goes back and `q` quits. Input received while the
controls are hidden cannot confirm the operation after a resize.

## Plans, fallback, and reports

The review screen leads with the decision a person must make: what is selected,
whether removal is ready or blocked, what will happen, whether files remain
recoverable, and how the result will be checked. Actions use capability names
and readable sub-lines for methods, paths, and recovery behavior. Repeated
actions that use the same removal method and Owner are shown once with an
affected-capability count. Repeated verification types are likewise condensed
into counted outcomes. Empty warning and block sections are omitted. Safety
warnings and blocks remain prominent and use plain explanations;
package-download consent still shows the exact pinned package, runner, and
adapter identity.

`d` toggles technical details containing exact targets, action and verification
identifiers, commands, hashes, and approval records. Up and down, Page Up and
Page Down, and the mouse wheel scroll an overflowing review while its action
row remains visible. The status row reports the visible range. A blocked plan
cannot be confirmed. `f` asks Planning for a force plan only when every reported
block is marked overridable; force cannot override Git, System Skill,
filesystem, adapter-trust, Plugin-boundary, or unavailable-managed-removal
blocks.

Pressing `y` on an unblocked plan is the mutation boundary. Package trust is
shown as an exact runner/package/version/adapter-hash tuple before this
confirmation. It immediately opens a non-interactive execution screen naming
the selected capability or selection and its approved target and action counts.
That screen explains that the approved removal, verification, and final
inventory scan are running; it intentionally shows no percentage or per-action
progress because Execution returns a final report rather than progress events.
A managed-removal failure is reported without running a
filesystem fallback. If Execution returns fallback plans, `f` opens one as a
new brute-force review and a second `y` is required. That plan uses Quarantine
for filesystem removal. The final screen leads with `Completed`, `Completed
with concerns`, `Could not complete`, or `Blocked`. It uses capability and
category names from the saved Inventory, condenses successful outcomes into
counts, and expands only actionable concerns. `d` exposes exact identifiers
and raw errors. Its body scrolls with Up/Down, Page Up/Page Down, or the wheel;
the status/action footer remains visible and gives the visible range. Resizing
clamps that viewport. Left/Right selects an offered fallback, while vertical
scrolling never changes that selection.

On each report screen, Escape reads the Inventory again and returns to the
Inventory view, and `q` exits Lampwright. After a Removal, the terminal UI also
reads the Disabled entries and the Trash again, so the Trash count includes the
new operation. The terminal UI never shows the Inventory from before a
mutation: when the new scan fails, it exits and returns the report.

### Technical report reference

The review, execution-feedback, and final-report screens describe the same
execution model at different times. A **target** is the requested capability,
source group, or Plugin boundary. An **action** is an approved managed removal,
recoverable quarantine, or record cleanup. A **verification check** tests the
promised post-removal condition. Review shows their planned forms;
execution-feedback intentionally shows only approved target/action counts
because Execution returns one final report; that report gives their results.

Technical details expose the `planId`, the source `inventoryId`, and the
`finalInventoryId` when the final scan succeeds. The report and every action
carry `startedAt`/`completedAt` timestamps; they are for audit correlation, not
progress. Target statuses are `removed`, `unchanged`, `partially-removed`,
`unresolved`, `failed`, and `blocked`; action statuses are `succeeded`,
`unchanged`, `failed`, `blocked`, and `skipped`; verification statuses are
`passed`, `failed`, and `skipped`. Raw target/action/check IDs, error codes,
messages, and rescan errors are technical-detail material.

A fallback plan is a new complete brute-force plan from the final Inventory.
It is offered for separate review only and never runs automatically: select it,
open it with `f`, then confirm it independently. It has its own targets,
actions, verification checks, identifiers, and approval boundary.

### Update review and report

Update review leads with the selected target, warnings, and verification
results. The screen uses one title, `Lampwright - Update <skill>`. All section
headings use the cyan title color. Warning bodies use the gold warning color,
and block text uses the error color. The default view shows the source and the
skills that the update will change. It does not show internal scope, command,
network, or trust details. Each repeated warning appears once with its count
and consequence. Each distinct block remains prominent.

The review explains when the update contacts a remote service. Before the
update, the review names the exact runner and package and asks for permission
to run them. Verification says that the same skills stay installed and that
each app keeps its prior on/off setting. The review also warns that Lampwright
cannot undo the update for the user. Press `d` to see exact targets, selectors,
revisions, hashes, effects, paths, approvals, commands, action IDs, and check
IDs. The body supports paging, wheel scrolling, and resize clamping. The footer
uses cyan keys for `y`, `d`, `Esc`, and `q`. It uses muted text for descriptions
and separators, and it keeps those key colors when the footer is shortened for
a narrow terminal.

The Update result uses one title, one summary (`<skill>: N updated, M
unchanged`), and one segmented footer, with one blank line between each block. A
non-success result adds the target status, such as `partially updated`,
`blocked`, `failed`, or `unresolved`. The default result hides target blocks,
scan messages, verification counts, and action/check messages. Press `d` to see
them. When you leave an Update result, Lampwright rescans Inventory and opens a
fresh Inventory view in the same state as startup: an empty selection and no
notice.

Update Execution offers no Removal or brute-force fallback. You cannot confirm
a blocked plan.

Pressing `y` grants the approval requirements shown for Update actions, except
Adapter trust. Adapter trust must already exist before execution. Pressing `y`
never grants Adapter trust.
The executing screen remains non-interactive until the shared Execution module
returns an `UpdateReport`.

The report shows every target and its status: `updated`, `unchanged`,
`partially-updated`, `blocked`, `failed`, or `unresolved`. An `unchanged` result
means only that local verification found no proven change. It does not mean that
the target is up-to-date with a remote source. For a target with multiple
Installations, an all-success report states how many updated and how many were
unchanged. A mix of changed and unchanged Installations remains a successful
`updated` result. Press Escape to run a fresh Inventory scan and read Disabled
Storage. Lampwright then returns to Inventory and shows the saved target label
with its result. The refresh preserves the other view snapshots.

## Limited terminals

When raw terminal controls are unavailable, the same UI uses line-oriented
commands. In the inventory, use `search <regex>`, `up`, `down`, `in`, `out`,
`detail`, `pageup`, `pagedown`, `grow-detail`, `shrink-detail`, `take`, `clear`,
`disable`, `update`, `disabled`, `trash`, `theme`, `help`, and `quit`. In Disabled, `enable` opens
review. `update` opens Update review in Inventory or Disabled. The `inventory`
and `trash` commands switch peer views. Navigation, selection, and
`search <regex>` match Inventory. Search accepts a regex, `up`, `down`, `take`,
`all`, `clear`, `done`, and `cancel`. Removal and Availability plan screens
accept `yes`, `no`, `details`, `up`, `down`, `pageup`, `pagedown`, `force`, and
`quit` (`force` has no effect where the plan does not permit it). Update plan
screens accept the same commands, but `force` has no effect. Report screens
accept `up`, `down`, `pageup`, `pagedown`, `details`, `back`, and `quit`. The
`back` command reads the Inventory again and then returns to the Inventory
view. Removal reports add `previous`, `next`, and `fallback`. The theme picker accepts
`up`, `down`, `select`, `back`, and `quit`. In Help, `up`, `down`, `pageup`, and
`pagedown` navigate the focused pane. Use `in` or Enter to focus a section’s keys
or a key’s detail. Use `out` to focus the previous list. The `back` command closes Help and `quit` exits Lampwright. End-of-input cancels safely.
After `yes`, the line-oriented interface also renders the non-interactive
execution screen until the final report or error is ready.

Read-only scanning, searching, expanding, cancellation, plan review, and a
preview in the theme picker create no files or persistent state. A confirmed
theme writes the `theme` value of the configuration file. The terminal UI does not scan paths, infer
ownership, invoke a manager, or mutate the filesystem itself.

## Embedding interface

`runTui(dependencies, terminal?)` is exported for alternate presentation hosts
and interaction tests. `TuiDependencies` requires Removal `scan`, `plan`, and
`execute` functions and optionally accepts Availability `listDisabled`,
`enableEntries`, `previewEnable`, `planAvailability`, and `executeAvailability`
functions. When a host supplies `previewEnable`, an Enable review passes the
previews to `planAvailability` as a fourth argument. When the host also
supplies `enableEntries`, the review previews the selected entries only. These use the public
Inventory, DisabledEntry, Removal/Availability Plan, ApprovalRequirement,
ExecutionReport, and AvailabilityReport values. Optional `planUpdate` and
`executeUpdate` functions use the public Update Plan and Update Report values.
`TuiTerminal` consumes
rendered state through `render`, supplies semantic `TuiAction` values through
`readAction`, and is always closed when the session ends.

For hosts that render Inventory rows, `TuiEntry.rowKind` distinguishes
a marketplace Plugin (`marketplace-plugin`) from its installed copies
(`plugin-copy`). A copy has a `parentKey`, a version, a scope and a status.
The `plugin` and `plugin-skill` values still identify ordinary Plugin
boundaries and owned Skills. A Skill under a copy has the copy's key as
its `parentKey`.

Keep `TuiBrowseModel.selected` as a `ReadonlySet<string>` of opaque keys.
Use the controller to change the selection. The controller distinguishes
explicit removal and availability targets from Update-only checks.

`renderTui(state, theme?)` and `renderBrowseLines(state, theme?)` accept a
declarative `TuiTheme`. `createNodeTuiTerminal(input?, output?, options?)`
accepts an explicit theme for embedding; otherwise it binds the `terminal`
theme to the color mode of the output terminal and environment.

A `TuiThemeDefinition` is a theme name and a style for each role. It has no
color mode. `createTuiTheme(definition, mode)` binds a definition to a color
mode and returns a `TuiTheme`. `builtInTuiThemes`, `terminalThemeDefinition`,
`nightfallThemeDefinition`, `terminalTheme`, `nightfallTheme`, `plainTuiTheme`,
`createNightfallTheme(mode)`, `parseTuiStyle(value)`, `isTuiColor(value)`, and
`TUI_STYLE_ROLES` are exported with the theme types.

An embedding host supplies `themes` in `TuiDependencies` to offer the theme
picker: `current` is the start theme, `list` returns the choices, and `select`
saves a confirmed choice. A host that supplies no `themes` value shows a notice
in place of the picker. A `TuiTerminal` can implement `setTheme(definition)`.
`runTui` calls it before each draw with the applied theme or, while the picker
is open, with the highlighted theme.

`createThemePreferences({ configDirectory })` reads the theme files and the
saved selection, and `lampwrightConfigDirectory(input)` resolves the
configuration directory. `parseThemeDocument(text, fallbackName)` parses one
theme file.
