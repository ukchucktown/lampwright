// Read-only review for #274. After npm run build, run
// node src/tui/plugin-tree.prototype.mjs [1|2|3] in a terminal.
import { homedir } from "node:os";
import { emitKeypressEvents } from "node:readline";
import process, { stdin, stdout } from "node:process";
import { runCli } from "../../dist/cli.js";
import {
  createThemePreferences,
  lampwrightConfigDirectory,
} from "../../dist/preferences/index.js";
import {
  createBrowseModel,
  currentEntries,
  currentEntry,
  layout,
  nextPane,
  reduceBrowse,
} from "../../dist/tui/browse.js";
import { createTuiSections } from "../../dist/tui/sections.js";
import { inventoryAgentLabels } from "../../dist/tui/agent-label.js";
import { renderBrowseLines } from "../../dist/tui/render.js";
import {
  createTuiTheme,
  detectTuiColorMode,
  styleTui,
  terminalThemeDefinition,
} from "../../dist/tui/theme.js";

if (!stdin.isTTY || !stdout.isTTY)
  throw Error("Open this preview in a terminal.");
const { exitCode, output: inventory } = await runCli(["scan", "--json"]);
if (exitCode) throw Error(inventory.message);
const context = { platform: process.platform, environment: process.env };
const prefs = createThemePreferences({
  configDirectory: lampwrightConfigDirectory({
    ...context,
    homeDirectory: homedir(),
  }),
});
const saved = process.env.LAMPWRIGHT_THEME || (await prefs.selected());
const theme = createTuiTheme(
  (await prefs.list()).find((t) => t.name === saved)?.theme ??
    terminalThemeDefinition,
  detectTuiColorMode({ ...context, isTTY: true }),
);
const paint = (role, text) => styleTui(theme, role, text);
const count = (n) => n + " Skill" + (n === 1 ? "" : "s");
const agents = (row) =>
  inventoryAgentLabels(row.exposedTo, "compact").join(" ");

// Each copy precedes its owned Skills in the existing marketplace projection.
function group(section) {
  const plugins = [];
  for (const row of section.entries) {
    if (row.expandable) plugins.push({ row, copies: [] });
    else if (row.rowKind === "plugin-skill")
      plugins.at(-1).copies.at(-1).skills.push(row);
    else plugins.at(-1).copies.push({ row, skills: [] });
  }
  return { ...section, selectable: false, plugins };
}
const markets = createTuiSections(inventory)
  .filter((s) => s.key.startsWith("marketplace:"))
  .map(group);
if (!markets.length)
  throw Error("No installed marketplace Plugins to preview.");
let variant = ["1", "2", "3"].includes(process.argv[2]) ? process.argv[2] : "1";
const open = new Set();
const arrow = (row) => (variant === "1" ? "" : open.has(row.key) ? "▼ " : "▶ ");
function rows({ row, copies }, width) {
  const sizes = [...new Set(copies.map((c) => c.skills.length))].sort(
    (a, b) => a - b,
  );
  const same =
    new Set(
      copies.map((c) => JSON.stringify(c.skills.map((s) => s.name).sort())),
    ).size === 1;
  const summary =
    sizes.length === 1 ? count(sizes[0]) : sizes.join("/") + " Skills";
  const details = copies
    .map((c) => agents(c.row) + " · " + count(c.skills.length))
    .join("   ");
  const name = row.name.split("@")[0] || row.name;
  const room = Math.max(2, width - 8 - arrow(row).length - summary.length);
  const result = [
    {
      ...row,
      rowName:
        arrow(row) +
        (name.length > room ? name.slice(0, room - 1) + "…" : name) +
        " · " +
        summary +
        (same ? "" : " (varies)") +
        " · " +
        agents(row),
      description: (same ? "" : "Skill names differ across copies. ") + details,
    },
  ];
  if (!open.has(row.key)) return result;
  for (const { row: copy, skills } of copies) {
    const branch = variant === "3" && skills.length > 0;
    result.push({
      ...copy,
      branch,
      rowName:
        "  " +
        (branch ? arrow(copy) : "") +
        agents(copy) +
        " · " +
        count(skills.length) +
        " · " +
        copy.name.split(" · ").slice(1).join(" · "),
      description:
        "Installed copy of " + row.name + " · " + count(skills.length),
      showNoteInRow: false,
    });
    if (!branch || open.has(copy.key)) {
      for (const skill of skills)
        result.push({
          ...skill,
          rowKind: "leaf",
          rowName:
            "    " + (skill.treeBranch === "last" ? "└─ " : "├─ ") + skill.name,
          note: agents(copy) + " · owned Skill · view only",
          copyKey: copy.key,
          parentKey: branch ? copy.key : row.key,
        });
    }
  }
  return result;
}
const sections = (width) =>
  markets.map((s) => ({
    ...s,
    entries: s.plugins.flatMap((plugin) => rows(plugin, width)),
  }));
const viewport = () => ({ rows: stdout.rows, columns: stdout.columns });
let model = createBrowseModel(sections(stdout.columns), viewport());
const apply = (command) => {
  model = reduceBrowse(model, command);
};
const focus = (pane) => apply({ kind: "focus", pane });
apply({
  kind: "point-section",
  index: Math.max(
    0,
    markets.findIndex((m) => m.label.toLowerCase().includes("ukchucktown")),
  ),
});
focus("entries");
function refresh() {
  const row = currentEntry(model);
  if (variant === "3" && row?.copyKey) open.add(row.copyKey);
  const next = sections(layout({ ...model, viewport: viewport() }).rightWidth);
  model = {
    ...model,
    sections: next,
    expandedPluginRows: open,
    entryIndex: next[model.sectionIndex].entries.findIndex(
      (e) => e.key === row?.key,
    ),
  };
  apply({ kind: "viewport", viewport: viewport() });
}
function navigate(name) {
  if (model.focus === "sections") {
    if (name === "right") focus("entries");
    return;
  }
  if (model.focus === "detail") {
    if (name === "left") focus("entries");
    return;
  }
  const row = currentEntry(model);
  if (!row) return;
  const expanded = open.has(row.key);
  const branch = row.expandable || row.branch;
  if (
    branch &&
    (name === "return" ||
      (name === "right" && !expanded) ||
      (name === "left" && expanded))
  ) {
    if (expanded) open.delete(row.key);
    else open.add(row.key);
    refresh();
  } else if (name === "left") {
    if (row.parentKey)
      apply({
        kind: "point-entry",
        index: currentEntries(model).findIndex((e) => e.key === row.parentKey),
      });
    else focus("sections");
  } else if (name === "right" && branch && expanded)
    apply({ kind: "move", delta: 1 });
}
const selectionMarker = new RegExp(
  `((?:^|│)(?:${String.fromCharCode(27)}\\[[\\d;]*m)*) - {2}`,
  "gu",
);
function draw() {
  const lines = renderBrowseLines(
    { screen: "browse", view: "inventory", model, inventory },
    theme,
  );
  const width = layout(model).usable;
  if (lines.length >= 4) {
    lines[0] = paint(
      "title",
      "Lampwright   Marketplace Plugins   ·   Read-only preview".slice(
        0,
        width,
      ),
    );
    const row = currentEntry(model);
    const hint =
      model.focus === "sections"
        ? "→ entries"
        : model.focus === "detail"
          ? "← entries"
          : row?.expandable || row?.branch
            ? (open.has(row.key)
                ? "← collapse   → first child"
                : "← " +
                  (row.parentKey ? "parent" : "sections") +
                  "   → expand") + "   Enter toggle"
            : "← parent";
    const hints = [
      hint,
      "↑↓ move",
      "PgUp/PgDn page",
      "Tab pane",
      "Shift+arrows resize",
    ];
    while (hints.length > 1 && hints.join("  ").length > width) hints.pop();
    lines[1] = paint("info", hints.join("  ").slice(0, width));
    // Hide only the read-only dashes in the two selection columns.
    for (let i = 3; i < 4 + layout(model).entryRows; i++) {
      lines[i] = lines[i].replace(selectionMarker, "$1    ");
    }
    const labels =
      width >= 49
        ? ["1 Counts", "2 Indicators", "3 Expand copies"]
        : width >= 36
          ? ["1 Count", "2 Arrows", "3 Copies"]
          : ["1", "2", "3"];
    const quit = width >= 17 ? "  q quit" : " q";
    const pad = Math.max(
      0,
      Math.floor((width - labels.join("  ").length - 2 - quit.length) / 2),
    );
    lines[lines.length - 1] =
      " ".repeat(pad) +
      labels
        .map((s, i) =>
          String(i + 1) === variant ? paint("selected", "[" + s + "]") : s,
        )
        .join("  ") +
      quit;
  }
  stdout.write("\x1b[H" + lines.join("\x1b[K\r\n") + "\x1b[J");
}
function keypress(text, key) {
  const { name, shift, ctrl } = key;
  if (name === "q" || (ctrl && name === "c")) process.exit();
  const delta = ["up", "left", "pageup"].includes(name) ? -1 : 1;
  if (["1", "2", "3"].includes(text)) {
    variant = text;
    refresh();
  } else if (name === "tab") focus(nextPane(model.focus, shift));
  else if (shift && ["left", "right"].includes(name))
    apply({ kind: "resize-panes", delta: 2 * delta });
  else if (shift && ["up", "down"].includes(name))
    apply({ kind: "resize-detail", delta });
  else if (["up", "down"].includes(name)) apply({ kind: "move", delta });
  else if (["pageup", "pagedown"].includes(name))
    apply({ kind: "page", delta });
  else if (["left", "right", "return"].includes(name)) navigate(name);
  else return;
  if (shift) refresh();
  draw();
}
emitKeypressEvents(stdin);
stdin.setRawMode(true);
process.on("exit", () => {
  stdin.setRawMode(false);
  stdout.write("\x1b[?25h\x1b[?1049l");
});
stdout.write("\x1b[?1049h\x1b[?25l");
stdin.on("keypress", keypress);
stdout.on("resize", () => {
  refresh();
  draw();
});
refresh();
draw();
