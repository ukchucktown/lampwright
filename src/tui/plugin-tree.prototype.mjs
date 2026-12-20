// Read-only review for #274. After npm run build, run
// node src/tui/plugin-tree.prototype.mjs [1|2|3] in a terminal.
import { homedir } from "node:os";
import { emitKeypressEvents } from "node:readline";
import process, { stdin, stdout } from "node:process";
import { terminalText } from "../../dist/terminal-text.js";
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
  panes,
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
const count = (n, noun = "skill") => n + " " + noun + (n === 1 ? "" : "s");
const agents = (row) =>
  inventoryAgentLabels(row.exposedTo, "compact").join(", ");
const checked = new Set();
const open = new Set();
let variant = ["1", "2", "3"].includes(process.argv[2]) ? process.argv[2] : "3";
let indicators = variant === "2";
const arrow = (row) =>
  !indicators || !(row.expandable || row.branch)
    ? ""
    : open.has(row.key)
      ? "▼ "
      : "▶ ";

// The native projection puts each copy immediately before its owned Skills.
// Keep the full membership for counts and preview selection even when hidden.
function group(section) {
  const marketplace = section.key.startsWith("marketplace:");
  const plugins = [];
  const standalone = [];
  for (const row of section.entries) {
    if (row.rowKind === "plugin-skill")
      plugins.at(-1).copies.at(-1).skills.push(row);
    else if (row.expandable) plugins.push({ row, copies: [] });
    else if (row.rowKind === "plugin") {
      const copy = { row, skills: [] };
      if (marketplace) plugins.at(-1).copies.push(copy);
      else plugins.push({ row, copies: [copy] });
    } else
      standalone.push({ ...row, keys: section.selectable ? [row.key] : [] });
  }
  for (const plugin of plugins) {
    plugin.keys = section.selectable ? plugin.copies.map((c) => c.row.key) : [];
    plugin.total = new Set(
      plugin.copies.flatMap((c) => c.skills.map((s) => s.name)),
    ).size;
  }
  const total = plugins.reduce((sum, p) => sum + p.total, standalone.length);
  const summary = plugins.length
    ? count(plugins.length, "plugin") + " · " + count(total)
    : count(total);
  const keys = [...plugins, ...standalone].flatMap((item) => item.keys);
  return { ...section, marketplace, plugins, standalone, summary, keys };
}
const groups = createTuiSections(inventory).map(group);
if (!groups.length) throw Error("No Skills or Plugins to preview.");
const shortName = (row) => row.name.split("@")[0] || row.name;
const initial =
  groups.find(
    (s) =>
      s.plugins.some((p) => shortName(p.row) === "pstack") && s.marketplace,
  ) ??
  groups.find((s) => s.marketplace) ??
  groups[0];
const parent =
  initial.plugins.find((p) => shortName(p.row) === "pstack") ??
  initial.plugins[0];
if (parent) open.add(parent.row.key);

function rows({ row, copies, total, keys }, marketplace) {
  const names = new Set(copies.flatMap((c) => c.skills.map((s) => s.name)));
  const details = copies.map((c) => {
    const owned = new Set(c.skills.map((s) => s.name));
    const missing = [...names].filter((name) => !owned.has(name));
    return (
      agents(c.row) +
      " · " +
      count(owned.size) +
      (missing.length ? " (missing " + missing.join(", ") + ")" : "")
    );
  });
  const same = copies.every(
    (c) => new Set(c.skills.map((s) => s.name)).size === total,
  );
  const result = [
    {
      ...row,
      keys,
      expandable: marketplace || total > 0,
      label: marketplace ? shortName(row) : row.name,
      detailName: marketplace ? shortName(row) : row.detailName,
      summary: count(total) + (same ? "" : " (varies)"),
      suffix:
        marketplace && copies.length > 1
          ? "All " + count(copies.length, "agent")
          : agents(row),
      description: marketplace
        ? same
          ? inventoryAgentLabels(row.exposedTo, "detail").join(", ")
          : "Skill names differ across copies. " + details.join("   ")
        : row.description?.split(" Enter reviews")[0],
    },
  ];
  if (!open.has(row.key)) return result;
  for (const [i, { row: copy, skills }] of copies.entries()) {
    const last = i === copies.length - 1;
    const branch = marketplace && variant === "3" && skills.length > 0;
    if (marketplace)
      result.push({
        ...copy,
        branch,
        keys: [copy.key],
        prefix: last ? "└─ " : "├─ ",
        label: agents(copy),
        suffix: copy.name.split(" · ").slice(1).join(" · "),
        description: "Installed copy of " + row.name,
        note: null,
        owner: "",
      });
    if (!branch || open.has(copy.key))
      for (const skill of skills)
        result.push({
          ...skill,
          keys: [],
          prefix:
            (marketplace ? (last ? "    " : "│   ") : "") +
            (skill.treeBranch === "last" ? "└─ " : "├─ "),
          copyKey: marketplace ? copy.key : null,
          parentKey: branch ? copy.key : row.key,
          note: agents(copy) + " · owned Skill · view only",
        });
  }
  return result;
}
function sections() {
  return groups.map((s) => ({
    ...s,
    entries: [
      ...s.standalone,
      ...s.plugins.flatMap((p) => rows(p, s.marketplace)),
    ],
  }));
}
function selectionKeys() {
  if (model.focus === "sections") return groups[model.sectionIndex].keys;
  return model.focus === "entries" ? (currentEntry(model)?.keys ?? []) : [];
}
function toggle() {
  const keys = selectionKeys();
  const all = keys.every((k) => checked.has(k));
  for (const key of keys)
    if (all) checked.delete(key);
    else checked.add(key);
}
function marker(keys) {
  if (!keys.length) return "";
  const n = keys.filter((k) => checked.has(k)).length;
  return n === 0 ? "[ ] " : n === keys.length ? "[x] " : "[-] ";
}
const viewport = () => ({ rows: stdout.rows, columns: stdout.columns });
let model = createBrowseModel(sections(), viewport());
const apply = (command) => {
  model = reduceBrowse(model, command);
};
const focus = (pane) => apply({ kind: "focus", pane });
apply({ kind: "point-section", index: groups.indexOf(initial) });
apply({
  kind: "point-entry",
  index: Math.max(
    0,
    currentEntries(model).findIndex((r) => r.key === parent?.row.key),
  ),
});
function refresh() {
  const row = currentEntry(model);
  if (variant === "3" && row?.copyKey) open.add(row.copyKey);
  const next = sections();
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
const fit = (text, width) => {
  const chars = [...terminalText(text)];
  return chars.length > width
    ? chars.slice(0, width - 1).join("") + "…"
    : text + " ".repeat(width - chars.length);
};
function rowRole(row, focused, currentSection = false) {
  if (focused) return "focus";
  if (currentSection) return "active";
  return row?.keys.some((key) => checked.has(key)) ? "selected" : null;
}
function cell(text, width, role) {
  text = (role === "focus" && theme.mode === "none" ? ">" : " ") + text;
  const value = fit(terminalText(text), width);
  return role ? paint(role, value) : value;
}
function entryText(row, width) {
  const prefix =
    (row.prefix ? " " + row.prefix : "") + marker(row.keys) + arrow(row);
  let label = row.label ?? row.name;
  if (row.summary) {
    const room = Math.max(2, width - prefix.length - row.summary.length - 4);
    if (label.length > room) label = fit(label, room);
  }
  return [
    prefix + label,
    row.summary,
    row.suffix ?? (row.keys.length ? agents(row) : ""),
  ]
    .filter(Boolean)
    .join(" · ");
}
function drawLists(lines) {
  const { leftWidth, rightWidth, paneRows } = layout(model);
  const view = panes(model);
  const group = groups[model.sectionIndex];
  const header = group.label + " · " + group.summary;
  const { total, height, offset } = view.entries;
  const start = Math.round((offset * height) / total);
  const end = start + Math.max(1, Math.round((height * height) / total));
  for (let i = 0; i < paneRows; i++) {
    const section = view.sections.items[i];
    const active = group.key === section?.key;
    const size = section
      ? String(section.plugins.length + section.standalone.length)
      : "";
    const left = cell(
      section
        ? fit(
            marker(section.keys) + section.label,
            Math.max(1, leftWidth - size.length - 3),
          ) +
            " " +
            size
        : "",
      leftWidth,
      rowRole(section, active && model.focus === "sections", active),
    );
    const row = view.entries.items[i - 1];
    const focused =
      model.focus === "entries" && offset + i - 1 === model.entryIndex;
    const right =
      i === 0
        ? cell(
            header.length < rightWidth ? header : group.summary,
            rightWidth,
            "title",
          )
        : cell(
            row ? entryText(row, rightWidth) : "",
            rightWidth,
            rowRole(row, focused),
          );
    const scroll =
      total > height && i >= start && i < end ? paint("path", "│") : " ";
    lines[i + 3] = left + paint("border", "│") + right + scroll;
  }
}
function selectionCount() {
  const copies = groups
    .filter((g) => g.marketplace)
    .flatMap((g) => g.keys)
    .filter((k) => checked.has(k)).length;
  return copies && copies === checked.size
    ? copies + (copies === 1 ? " copy" : " copies")
    : String(checked.size);
}
function draw() {
  const lines = renderBrowseLines(
    { screen: "browse", view: "inventory", model, inventory },
    theme,
  );
  const width = layout(model).usable;
  if (lines.length >= 4) {
    lines[0] = paint(
      "title",
      (
        "Lampwright   Inventory   ·   Read-only preview   ·   " +
        selectionCount() +
        " checked"
      ).slice(0, width),
    );
    const row = currentEntry(model);
    const hint =
      model.focus === "sections"
        ? "→ list"
        : model.focus === "detail"
          ? "← list"
          : row?.expandable || row?.branch
            ? (open.has(row.key)
                ? "← collapse   → first child"
                : "← " +
                  (row.parentKey ? "parent" : "sections") +
                  "   → expand") + "   Enter toggle"
            : row?.parentKey
              ? "← parent"
              : "← sections";
    const hints = [
      hint,
      ...(selectionKeys().length ? ["Space check"] : []),
      ...(checked.size ? ["Ctrl+U clear"] : []),
      "Tab pane",
      "↑↓ move",
      "PgUp/PgDn page",
      "Shift+arrows resize",
    ];
    while (hints.length > 1 && hints.join("  ").length > width) hints.pop();
    lines[1] = paint("info", hints.join("  ").slice(0, width));
    drawLists(lines);
    const labels =
      width >= 67
        ? ["1 Counts", "2 Indicators", "3 Expand copies"]
        : width >= 54
          ? ["1 Count", "2 Arrows", "3 Copies"]
          : ["1", "2", "3"];
    const actions =
      width >= 54
        ? "  i triangles " + (indicators ? "on" : "off") + "  q quit"
        : width >= 19
          ? "  i " + (indicators ? "on" : "off") + "  q"
          : " i q";
    const pad = Math.max(
      0,
      Math.floor((width - labels.join("  ").length - 2 - actions.length) / 2),
    );
    lines[lines.length - 1] =
      " ".repeat(pad) +
      labels
        .map((s, i) =>
          String(i + 1) === variant ? paint("selected", "[" + s + "]") : s,
        )
        .join("  ") +
      actions;
  }
  stdout.write("\x1b[H" + lines.join("\x1b[K\r\n") + "\x1b[J");
}
function keypress(text, key) {
  const { name, shift, ctrl } = key;
  if (name === "q" || (ctrl && name === "c")) process.exit();
  const delta = ["up", "left", "pageup"].includes(name) ? -1 : 1;
  if (["1", "2", "3"].includes(text)) {
    variant = text;
    indicators = variant === "2";
    refresh();
  } else if (name === "i") indicators = !indicators;
  else if (ctrl && name === "u") checked.clear();
  else if (name === "space") toggle();
  else if (name === "tab") focus(nextPane(model.focus, shift));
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
