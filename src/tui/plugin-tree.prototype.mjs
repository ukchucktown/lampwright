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
const compact = (row) =>
  inventoryAgentLabels(row.rowAgentLabels ?? row.exposedTo, "compact").join(
    " ",
  );
const checked = new Set();
const open = new Set();
let variant = ["1", "2", "3"].includes(process.argv[2]) ? process.argv[2] : "1";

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
      standalone.push({
        ...row,
        detailName: row.name,
        description: [
          inventoryAgentLabels(row.exposedTo, "detail").join(", "),
          row.description,
        ]
          .filter(Boolean)
          .join(" · "),
        keys: section.selectable ? [row.key] : [],
      });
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
  const top = plugins.length ? plugins.map((p) => p.row) : standalone;
  const common = (values) =>
    values.every((v) => v === values[0]) ? values[0] : null;
  const copies = marketplace
    ? plugins.flatMap((p) =>
        p.copies.map((c) => c.row.name.split(" · ").slice(1)),
      )
    : [];
  const shared = [
    common(top.map(compact)),
    common(copies.map((c) => c[1])),
    common(copies.map((c) => c[2])),
  ];
  return {
    ...section,
    marketplace,
    plugins,
    standalone,
    summary,
    keys,
    shared,
  };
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
      description: marketplace
        ? [
            count(total),
            inventoryAgentLabels(row.exposedTo, "detail").join(", "),
            same
              ? null
              : "Skill names differ across copies. " + details.join("   "),
          ]
            .filter(Boolean)
            .join(" · ")
        : row.description?.split(" Enter reviews")[0],
    },
  ];
  if (!open.has(row.key)) return result;
  for (const [i, { row: copy, skills }] of copies.entries()) {
    const last = i === copies.length - 1;
    const branch = marketplace && skills.length > 0;
    if (marketplace)
      result.push({
        ...copy,
        branch,
        keys: [copy.key],
        prefix: last ? "└─ " : "├─ ",
        label: agents(copy),
        fields: copy.name.split(" · ").slice(1),
        detailName: inventoryAgentLabels(copy.exposedTo, "detail").join(", "),
        description:
          "Installed copy of " +
          row.name +
          " · " +
          copy.name.split(" · ").slice(1).join(" · "),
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
          parentKey: branch ? copy.key : row.key,
          note:
            inventoryAgentLabels(copy.exposedTo, "detail").join(", ") +
            " · owned Skill · view only",
          detailName: skill.name,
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
let model = { ...createBrowseModel(sections(), viewport()), leftPercent: 30 };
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
function columns(group, width) {
  let header = group.label + " · " + group.summary;
  if (header.length > width) header = group.summary;
  const shared = group.shared.map((value, index) => {
    if (variant !== "1" || !value) return false;
    const full = header + " · " + value;
    const compact =
      group.label + "  " + group.summary.replace(" · ", "  ") + "  " + value;
    if (full.length <= width) header = full;
    else if (index === 0 && compact.length <= width) header = compact;
    else return index === 0; // Common agents remain in the detail pane at narrow widths.
    return true;
  });
  const rows = currentEntries(model);
  const prefix = (row) =>
    (row.prefix ? " " + row.prefix : "") + marker(row.keys);
  const name = (row) => prefix(row) + (row.label ?? row.name);
  const data = (row) => {
    if (row.fields)
      return variant === "3"
        ? []
        : row.fields.filter((v, i) => !i || !shared[i]);
    if (row.prefix) return [];
    const exposure = shared[0] || variant === "3" ? "" : compact(row);
    const info =
      variant === "3"
        ? ""
        : (row.rowNote ?? (row.showNoteInRow === false ? "" : row.note));
    return [row.summary, exposure, info].filter(Boolean);
  };
  const widths = (records) =>
    [0, 1, 2].map((_, i) =>
      Math.max(0, ...records.map((r) => data(r)[i]?.length ?? 0)),
    );
  const top = rows.filter((r) => !r.prefix);
  const parents = widths(top);
  const copies = widths(rows.filter((r) => r.fields));
  const maxTail = (lengths) => lengths.reduce((n, x) => n + (x ? x + 2 : 0), 0);
  const preferred = Math.max(
    ...rows.filter((r) => !r.prefix || r.fields).map((r) => name(r).length),
    0,
  );
  const reserve = Math.min(
    Math.max(maxTail(parents), maxTail(copies)),
    Math.floor(width * 0.61),
  );
  const split = Math.min(
    width - Math.max(reserve, group.plugins.length ? 11 : 0),
    Math.max(preferred, Math.floor(width * 0.4)),
  );
  const text = (row) => {
    const fields = data(row);
    if (!fields.length || split < 6) return name(row);
    const sizes = row.fields ? copies : parents;
    return (
      fit(name(row), split) +
      "  " +
      fields
        .map((field, i) =>
          i === fields.length - 1 ? field : fit(field, sizes[i]),
        )
        .join("  ")
    );
  };
  return { header, text };
}
function drawLists(lines) {
  const { leftWidth, rightWidth, paneRows } = layout(model);
  const view = panes(model);
  const group = groups[model.sectionIndex];
  const { header, text } = columns(group, rightWidth - 1);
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
        : cell(row ? text(row) : "", rightWidth, rowRole(row, focused));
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
      width >= 50
        ? ["1 Shared header", "2 Row columns", "3 Details"]
        : width >= 31
          ? ["1 Shared", "2 Rows", "3 Detail"]
          : ["1", "2", "3"];
    const actions = width >= 50 ? "  q quit" : "  q";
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
  } else if (ctrl && name === "u") checked.clear();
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
