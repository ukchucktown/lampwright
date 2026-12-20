import { antigravityDetail, inventoryAgentLabels } from "./agent-label.js";
import { wrapTerminalLine } from "./text.js";
import type {
  TuiBrowseModel,
  TuiEntry,
  TuiLayout,
  TuiPaneView,
  TuiSection,
  TuiViewport,
} from "./types.js";

/**
 * Pane navigation over the section projection.
 *
 * The layout is fixed: panes never grow to fit their contents. Each owns a
 * viewport that scrolls under a stationary frame, so the detail area below
 * never moves. Every function here is pure; the terminal calls in and nothing
 * flows back out.
 */

/**
 * Five drawn rows — the header, the key hints, two rules, and the notice
 * line — plus one row left unused. A frame that fills the terminal exactly
 * scrolls it by one on the final newline, which reads as the panes drifting.
 */
const HEADER_ROWS = 2;
const FRAME_ROWS = 4;
const MIN_PANE_ROWS = 3;
const MIN_DETAIL_ROWS = 3;
const SCROLL_MARGIN = 1;

export function createBrowseModel(
  sections: readonly TuiSection[],
  viewport: TuiViewport,
): TuiBrowseModel {
  return settle({
    sections,
    viewport,
    focus: "sections",
    sectionIndex: 0,
    entryIndex: 0,
    sectionScroll: 0,
    entryScroll: 0,
    detailScroll: 0,
    leftPercent: sections.some((section) => section.updateTarget) ? 25 : 32,
    detailRows: 6,
    query: "",
    selected: new Set(),
    notice: null,
  });
}

export function layout(
  model: Pick<TuiBrowseModel, "viewport" | "detailRows" | "leftPercent">,
  headerRows = HEADER_ROWS,
): TuiLayout {
  const rows = dimension(model.viewport.rows);
  const columns = dimension(model.viewport.columns);
  const availableRows = Math.max(0, rows - headerRows - FRAME_ROWS);
  const reservedPaneRows = Math.min(MIN_PANE_ROWS, availableRows);
  const detailRows = Math.min(
    Math.max(MIN_DETAIL_ROWS, model.detailRows),
    Math.max(0, availableRows - reservedPaneRows),
  );
  const paneRows = Math.max(0, availableRows - detailRows);
  const usable = Math.max(0, columns - 1);
  const maximumLeft = Math.max(0, usable - 2);
  const leftWidth = Math.min(
    maximumLeft,
    Math.max(
      maximumLeft === 0 ? 0 : 1,
      Math.round((columns * clampPercent(model.leftPercent)) / 100),
    ),
  );
  return {
    rows,
    columns,
    headerRows,
    usable,
    paneRows,
    entryRows: Math.max(1, paneRows - 1),
    detailRows,
    leftWidth,
    rightWidth: Math.max(0, usable - leftWidth - 2),
  };
}

/** Inventory draws both rules; compact Help can spend those rows on content. */
export interface PaneGrid extends TuiLayout {
  readonly hideTopRule?: boolean;
  readonly hideDetailRule?: boolean;
}

/** One-based terminal coordinates shared by list clicks, wheel input and divider dragging. */
export function paneBounds(grid: PaneGrid) {
  const firstListRow = grid.headerRows + (grid.hideTopRule ? 0 : 1) + 1;
  const afterLists = firstListRow + grid.paneRows;
  return {
    firstListRow,
    afterLists,
    firstDetailRow: afterLists + (grid.hideDetailRule ? 0 : 1),
  };
}

type Pane = TuiBrowseModel["focus"];

export function nextPane(focus: Pane, reverse = false): Pane {
  const panes = ["sections", "entries", "detail"] as const;
  return panes[(panes.indexOf(focus) + (reverse ? 2 : 1)) % panes.length]!;
}

function dimension(value: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

/**
 * Name-first matching.
 *
 * Descriptions are excluded: they are ordinary English, so a two-letter query
 * matched almost every Skill through words like "can" and "because", which made
 * search useless. A term matches a name as a subsequence, or the section label,
 * agents, or paths as a substring.
 */
export function matches(
  entry: TuiEntry,
  section: TuiSection,
  query: string,
): boolean {
  const trimmed = query.trim().toLocaleLowerCase("en-US");
  if (trimmed === "") return true;
  const name = entry.name.toLocaleLowerCase("en-US");
  const rest = [section.label, ...entry.exposedTo, ...entry.paths]
    .join(" ")
    .toLocaleLowerCase("en-US");
  return trimmed
    .split(/\s+/u)
    .every((term) => subsequence(term, name) || rest.includes(term));
}

export function visibleSections(model: TuiBrowseModel): readonly TuiSection[] {
  return model.sections.map((section) => {
    const searching = model.query.trim() !== "";
    const matching = searching
      ? section.entries.filter((entry) => matches(entry, section, model.query))
      : [];
    const visible = new Set(matching.map((row) => row.key));
    if (searching) {
      for (const entry of [...section.entries].reverse())
        if (entry.parentKey && visible.has(entry.key))
          visible.add(entry.parentKey);
    }
    return {
      ...section,
      entries: section.entries.filter((entry) => {
        if (searching) return visible.has(entry.key);
        if (
          entry.parentKey &&
          (!visible.has(entry.parentKey) ||
            !model.expandedPluginRows?.has(entry.parentKey))
        )
          return false;
        visible.add(entry.key);
        return true;
      }),
    };
  });
}

export function currentSection(model: TuiBrowseModel): TuiSection | null {
  const sections = visibleSections(model);
  return sections[Math.min(model.sectionIndex, sections.length - 1)] ?? null;
}

export function currentEntries(model: TuiBrowseModel): readonly TuiEntry[] {
  return currentSection(model)?.entries ?? [];
}

export function currentEntry(model: TuiBrowseModel): TuiEntry | null {
  const entries = currentEntries(model);
  return entries[Math.min(model.entryIndex, entries.length - 1)] ?? null;
}

/** Expand or collapse the installed copies under a marketplace Plugin row. */
export function togglePluginRow(model: TuiBrowseModel): TuiBrowseModel {
  const entry = currentEntry(model);
  if (!entry?.expandable) return model;
  const expandedPluginRows = new Set(model.expandedPluginRows);
  if (expandedPluginRows.has(entry.key)) expandedPluginRows.delete(entry.key);
  else expandedPluginRows.add(entry.key);
  return settle({ ...model, focus: "entries", expandedPluginRows });
}

export interface TuiDetailLine {
  readonly kind: "heading" | "description" | "blank" | "path";
  readonly text: string;
}

/** The complete, wrapped detail projection before its viewport is applied. */
export function detailLines(model: TuiBrowseModel): readonly TuiDetailLine[] {
  const entry = currentEntry(model);
  if (entry === null) return [];
  const heading = `${entry.detailName ?? entry.name}   ${entry.owner}${entry.note === null ? "" : ` · ${entry.note}`}`;
  const hasAntigravity = antigravityDetail(entry.exposedTo) !== null;
  const lines: TuiDetailLine[] = wrapTerminalLine(
    heading,
    layout(model).usable - 1,
    "words",
  ).map((text) => ({ kind: "heading", text }));
  if (
    !entry.detailName &&
    entry.exposedTo.length &&
    (hasAntigravity || entry.rowKind !== "plugin")
  ) {
    const agents = inventoryAgentLabels(entry.exposedTo, "detail").join(", ");
    for (const text of wrapTerminalLine(
      "  " + agents,
      layout(model).usable - 1,
      "words",
    ))
      lines.push({ kind: "description", text });
  }
  // Two columns indent detail text and one carries its scrollbar.
  for (const line of wrap(entry.description ?? "", layout(model).usable - 3))
    lines.push({ kind: "description", text: `  ${line}` });
  if (entry.paths.length > 0) lines.push({ kind: "blank", text: "" });
  for (const path of entry.paths)
    lines.push({ kind: "path", text: `  ${path}` });
  return lines;
}

export function detailPane(model: TuiBrowseModel): TuiPaneView<TuiDetailLine> {
  const lines = detailLines(model);
  const height = layout(model).detailRows;
  const offset = Math.min(
    Math.max(0, model.detailScroll),
    Math.max(0, lines.length - height),
  );
  return {
    items: lines.slice(offset, offset + height),
    offset,
    total: lines.length,
    height,
  };
}

export function panes(model: TuiBrowseModel): {
  readonly sections: TuiPaneView<TuiSection>;
  readonly entries: TuiPaneView<TuiEntry>;
} {
  const { paneRows, entryRows } = layout(model);
  const sections = visibleSections(model);
  const entries = currentEntries(model);
  return {
    sections: {
      items: sections.slice(
        model.sectionScroll,
        model.sectionScroll + paneRows,
      ),
      offset: model.sectionScroll,
      total: sections.length,
      height: paneRows,
    },
    entries: {
      items: entries.slice(model.entryScroll, model.entryScroll + entryRows),
      offset: model.entryScroll,
      total: entries.length,
      height: entryRows,
    },
  };
}

/** The exposure every entry in a section shares, or null when they differ. */
export function sharedExposure(section: TuiSection): string | null {
  const first = section.entries[0];
  if (first === undefined) return null;
  const key = first.exposedTo.join(" ");
  return section.entries.every((entry) => entry.exposedTo.join(" ") === key)
    ? key
    : null;
}

/** The path count every entry shares, or null when they differ. */
export function sharedPathCount(section: TuiSection): number | null {
  const first = section.entries[0];
  if (first === undefined) return null;
  const count = first.paths.length;
  return section.entries.every((entry) => entry.paths.length === count)
    ? count
    : null;
}

export function selectionSummary(
  model: TuiBrowseModel,
): readonly { readonly label: string; readonly count: number }[] {
  return model.sections
    .map((section) => ({
      label: section.label,
      count: section.entries.filter((entry) => model.selected.has(entry.key))
        .length,
    }))
    .filter((entry) => entry.count > 0);
}

export type TuiBrowseCommand =
  | { readonly kind: "viewport"; readonly viewport: TuiViewport }
  | {
      readonly kind: "focus";
      readonly pane: "sections" | "entries" | "detail";
    }
  | { readonly kind: "move"; readonly delta: number }
  | {
      readonly kind: "move-pane";
      readonly pane: "sections" | "entries" | "detail";
      readonly delta: number;
    }
  | { readonly kind: "page"; readonly delta: number }
  | { readonly kind: "tree"; readonly direction: "left" | "right" }
  | { readonly kind: "point-section"; readonly index: number }
  | { readonly kind: "point-entry"; readonly index: number }
  | {
      readonly kind: "point-toggle";
      readonly pane: "sections" | "entries";
      readonly index: number;
    }
  | { readonly kind: "resize-panes"; readonly delta: number }
  | { readonly kind: "set-left-percent"; readonly percent: number }
  | { readonly kind: "resize-detail"; readonly delta: number }
  | { readonly kind: "set-detail-rows"; readonly rows: number }
  | { readonly kind: "type"; readonly value: string }
  | { readonly kind: "backspace" }
  | { readonly kind: "clear-query" }
  | { readonly kind: "toggle-select" }
  | { readonly kind: "clear-selection" };

export function reduceBrowse(
  model: TuiBrowseModel,
  command: TuiBrowseCommand,
): TuiBrowseModel {
  const next: TuiBrowseModel = { ...model, notice: null };
  switch (command.kind) {
    case "viewport":
      return settle({ ...next, viewport: command.viewport });
    case "focus": {
      if (command.pane === "entries" && currentEntries(next).length === 0)
        return { ...next, notice: "That section is empty." };
      return settle({ ...next, focus: command.pane });
    }
    case "move":
      return settle(move(next, command.delta));
    case "move-pane":
      return settle(move({ ...next, focus: command.pane }, command.delta));
    case "page":
      return settle(
        move(
          next,
          command.delta *
            (next.focus === "sections"
              ? layout(next).paneRows
              : next.focus === "entries"
                ? layout(next).entryRows
                : layout(next).detailRows),
        ),
      );
    case "tree": {
      const row = currentEntry(next);
      if (next.focus !== "entries" || !row) return next;
      const right = command.direction === "right";
      const expanded = next.expandedPluginRows?.has(row.key) ?? false;
      if (row.expandable && expanded !== right) return togglePluginRow(next);
      if (!right && !row.parentKey) return { ...next, focus: "sections" };
      const index = currentEntries(next).findIndex((item) =>
        right ? item.parentKey === row.key : item.key === row.parentKey,
      );
      return index < 0
        ? next
        : settle({ ...next, entryIndex: index, detailScroll: 0 });
    }
    case "point-section":
      return settle({
        ...next,
        focus: "sections",
        sectionIndex: command.index,
        entryIndex: 0,
        entryScroll: 0,
        detailScroll: 0,
      });
    case "point-entry":
      return settle({
        ...next,
        focus: "entries",
        entryIndex: command.index,
        detailScroll: 0,
      });
    case "point-toggle": {
      const pointed = settle(
        command.pane === "sections"
          ? {
              ...next,
              focus: "sections",
              sectionIndex: command.index,
              entryIndex: 0,
              entryScroll: 0,
              detailScroll: 0,
            }
          : {
              ...next,
              focus: "entries",
              entryIndex: command.index,
              detailScroll: 0,
            },
      );
      return command.pane === "entries" && currentEntry(pointed)?.copyKeys
        ? togglePluginRow(pointed)
        : toggleSelect(pointed);
    }
    case "resize-panes":
      return settle({
        ...next,
        leftPercent: clampPercent(next.leftPercent + command.delta),
      });
    case "set-left-percent":
      return settle({ ...next, leftPercent: clampPercent(command.percent) });
    case "resize-detail":
      return settle({
        ...next,
        detailRows: clampDetailRows(next, next.detailRows + command.delta),
      });
    case "set-detail-rows":
      return settle({
        ...next,
        detailRows: clampDetailRows(next, command.rows),
      });
    case "type":
      return settle({
        ...next,
        query: `${next.query}${command.value}`,
        entryIndex: 0,
        entryScroll: 0,
        detailScroll: 0,
      });
    case "backspace":
      return settle({
        ...next,
        query: [...next.query].slice(0, -1).join(""),
        entryIndex: 0,
        entryScroll: 0,
        detailScroll: 0,
      });
    case "clear-query":
      return settle({
        ...next,
        query: "",
        entryIndex: 0,
        entryScroll: 0,
        detailScroll: 0,
      });
    case "toggle-select":
      return toggleSelect(next);
    case "clear-selection":
      return {
        ...next,
        selected: new Set(),
        updateOnlyCopies: new Set(),
        selectedMarketplaces: new Set(),
      };
  }
}

function move(model: TuiBrowseModel, delta: number): TuiBrowseModel {
  if (model.focus === "detail")
    return {
      ...model,
      detailScroll: Math.max(0, model.detailScroll + delta),
    };
  if (model.focus === "sections")
    return {
      ...model,
      sectionIndex: step(
        model.sectionIndex,
        visibleSections(model).length,
        delta,
      ),
      entryIndex: 0,
      entryScroll: 0,
      detailScroll: 0,
    };
  return {
    ...model,
    entryIndex: step(model.entryIndex, currentEntries(model).length, delta),
    detailScroll: 0,
  };
}

/** A visual check can come from an Update selection or explicit copy targets. */
export function checkState(row: TuiEntry, selected: ReadonlySet<string>) {
  if (selected.has(row.key)) return "all";
  if (
    row.rowKind === "plugin" &&
    row.parentKey &&
    row.target &&
    selected.has(row.parentKey)
  )
    return "all";
  const keys = row.copyKeys ?? [];
  const taken = keys.filter((key) => selected.has(key)).length;
  return !taken ? "none" : taken === keys.length ? "all" : "some";
}

export function selectableRows(section: TuiSection) {
  return section.entries.filter(
    (entry) => !entry.parentKey && (entry.selectable ?? entry.target !== null),
  );
}
function toggleSelect(model: TuiBrowseModel): TuiBrowseModel {
  if (model.focus === "detail") return model;
  const section = currentSection(model);
  if (!section) return model;
  if (!section.selectable)
    return { ...model, notice: section.label + " cannot be removed here." };
  const row = currentEntry(model);
  const rows =
    model.focus === "sections"
      ? selectableRows(section)
      : row && (row.selectable ?? row.target !== null)
        ? [row]
        : [];
  if (!rows.length) return model;
  const selected = new Set(model.selected);
  const updateOnlyCopies = new Set(model.updateOnlyCopies);
  const clear = rows.every((item) => checkState(item, selected) === "all");
  const selectedMarketplaces = new Set(model.selectedMarketplaces);
  if (section.updateTarget) {
    if (model.focus === "sections" && !clear)
      selectedMarketplaces.add(section.key);
    else selectedMarketplaces.delete(section.key);
  }
  for (const item of rows) {
    // Split a checked Update scope without granting removal or disable authority.
    if (item.parentKey && selected.delete(item.parentKey)) {
      const parent = section.entries.find((e) => e.key === item.parentKey);
      for (const key of parent?.copyKeys ?? []) {
        selected.add(key);
        updateOnlyCopies.add(key);
      }
    }
    for (const key of item.copyKeys ?? []) {
      selected.delete(key);
      updateOnlyCopies.delete(key);
    }
    updateOnlyCopies.delete(item.key);
    if (clear) selected.delete(item.key);
    else selected.add(item.key);
  }
  return {
    ...model,
    selected,
    updateOnlyCopies,
    selectedMarketplaces,
    notice: null,
  };
}

/** Clamps indices to current contents, then brings both viewports into range. */
function settle(model: TuiBrowseModel): TuiBrowseModel {
  const { paneRows, entryRows, detailRows } = layout(model);
  const sections = visibleSections(model);
  const sectionIndex = clampIndex(model.sectionIndex, sections.length);
  const entries = sections[sectionIndex]?.entries ?? [];
  const entryIndex = clampIndex(model.entryIndex, entries.length);
  const indexed = {
    ...model,
    sectionIndex,
    entryIndex,
    focus: entries.length === 0 ? "sections" : model.focus,
    sectionScroll: scrollFor(
      model.sectionScroll,
      sectionIndex,
      paneRows,
      sections.length,
    ),
    entryScroll: scrollFor(
      model.entryScroll,
      entryIndex,
      entryRows,
      entries.length,
    ),
  };
  return {
    ...indexed,
    detailScroll: Math.min(
      Math.max(0, indexed.detailScroll),
      Math.max(0, detailLines(indexed).length - detailRows),
    ),
  };
}

/** Keeps the cursor inside its viewport without recentring on every step. */
export function scrollFor(
  offset: number,
  index: number,
  height: number,
  length: number,
): number {
  if (length <= height) return 0;
  const margin = height > 2 * SCROLL_MARGIN + 1 ? SCROLL_MARGIN : 0;
  const low = Math.max(0, index - margin);
  const high = Math.min(length - 1, index + margin);
  let next = offset;
  if (low < next) next = low;
  if (high > next + height - 1) next = high - height + 1;
  return Math.min(Math.max(0, next), Math.max(0, length - height));
}

function subsequence(needle: string, haystack: string): boolean {
  if (needle.length === 0) return true;
  let index = 0;
  for (const character of haystack) {
    if (character === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

export function clampPercent(percent: number): number {
  return Math.min(55, Math.max(18, percent));
}

export function clampDetailRows(
  model: Pick<TuiBrowseModel, "viewport">,
  rows: number,
  headerRows = HEADER_ROWS,
): number {
  const availableRows = Math.max(
    0,
    dimension(model.viewport.rows) - headerRows - FRAME_ROWS,
  );
  const maximum = Math.max(MIN_DETAIL_ROWS, availableRows - MIN_PANE_ROWS);
  return Math.min(maximum, Math.max(MIN_DETAIL_ROWS, rows));
}

function step(index: number, length: number, delta: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(index + delta, 0), length - 1);
}

function clampIndex(index: number, length: number): number {
  return length === 0 ? 0 : Math.min(Math.max(index, 0), length - 1);
}

/** Greedy word wrap, so a long description reads instead of being cut off. */
function wrap(text: string, width: number): readonly string[] {
  if (text === "" || width <= 0) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}
