import { helpLayout } from "./help.js";
import { agentPickerLayout } from "./agent-picker.js";
import { emitKeypressEvents } from "node:readline";
import type { Interface as ReadlineInterface, Key } from "node:readline";
import { createInterface } from "node:readline/promises";

import {
  layout,
  panes,
  nextPane,
  paneBounds,
  type PaneGrid,
} from "./browse.js";
import { searchLayout } from "./search.js";
import { browseTabHitboxes, renderTui, resizeOnlyViewport } from "./render.js";
import {
  createTuiTheme,
  terminalThemeDefinition,
  detectTuiColorMode,
  plainTuiTheme,
  type TuiTheme,
} from "./theme.js";
import type { TuiThemeDefinition } from "./theme.js";
import type { TuiAction, TuiState, TuiTerminal, TuiViewport } from "./types.js";

/**
 * The alternate screen, then click, drag, and SGR coordinate reporting.
 *
 * The alternate screen is not decoration: on the normal buffer a terminal
 * treats the wheel as its own scrollback and never forwards it, so the pane
 * cannot scroll however the app is configured. Leaving it also restores
 * whatever was on screen before, instead of burying it.
 */
const SCREEN_ON = "\u001B[?1049h";
const SCREEN_OFF = "\u001B[?1049l";
const MOUSE_ON = "\u001B[?1000h\u001B[?1002h\u001B[?1006h";
const MOUSE_OFF = "\u001B[?1006l\u001B[?1002l\u001B[?1000l";
const SGR_MOUSE = new RegExp(
  `${String.fromCharCode(27)}\\[<(\\d+);(\\d+);(\\d+)([Mm])`,
  "u",
);
const SGR_MOUSE_INCOMPLETE = new RegExp(
  `${String.fromCharCode(27)}\\[<\\d*(?:;\\d*(?:;\\d*)?)?$`,
  "u",
);
const DOUBLE_CLICK_MS = 400;

interface MouseReport {
  readonly button: number;
  readonly column: number;
  readonly row: number;
  readonly pressed: boolean;
}

interface PointerRow {
  readonly pane: "sections" | "entries";
  readonly index: number;
}

type PointerPane = PointerRow["pane"] | "detail";
type DragTarget = false | "panes" | "detail";

export function parseMouseReport(sequence: string): MouseReport | null {
  const match = SGR_MOUSE.exec(sequence);
  if (match === null) return null;
  return {
    button: Number(match[1]),
    column: Number(match[2]),
    row: Number(match[3]),
    pressed: match[4] === "M",
  };
}

/**
 * Every mouse report in one read.
 *
 * Reports must be taken from the raw stream, not from keypress events: Node's
 * readline splits `ESC[<0;12;7M` into eight separate keypresses, so no single
 * event ever carries a whole report, and the leftover digits would be typed
 * into the filter. A wheel spin also delivers several reports at once.
 */
export function parseMouseReports(chunk: string): readonly MouseReport[] {
  const pattern = new RegExp(SGR_MOUSE.source, "gu");
  return [...chunk.matchAll(pattern)].map((match) => ({
    button: Number(match[1]),
    column: Number(match[2]),
    row: Number(match[3]),
    pressed: match[4] === "M",
  }));
}

/** Frames SGR reports when terminal data events split them arbitrarily. */
export class MouseReportFramer {
  private buffer = "";

  push(chunk: string): readonly MouseReport[] {
    const input = this.buffer + chunk;
    const pattern = new RegExp(SGR_MOUSE.source, "gu");
    const reports: MouseReport[] = [];
    let end = 0;
    for (const match of input.matchAll(pattern)) {
      reports.push({
        button: Number(match[1]),
        column: Number(match[2]),
        row: Number(match[3]),
        pressed: match[4] === "M",
      });
      end = (match.index ?? 0) + match[0].length;
    }
    const tail = input.slice(end);
    this.buffer = pendingSgrPrefix(tail) ? tail : "";
    return reports;
  }

  get pending(): boolean {
    return this.buffer.length > 0;
  }
}

function pendingSgrPrefix(value: string): boolean {
  const prefix = `${String.fromCharCode(27)}[<`;
  // Do not hold Esc or an ordinary CSI sequence: raw-terminal cancellation
  // must remain responsive. Once the SGR sentinel is complete, retain only a
  // syntactically possible unfinished report.
  return value.startsWith(prefix) && SGR_MOUSE_INCOMPLETE.test(value);
}

/**
 * Maps a pointer report onto the browse grid.
 *
 * Bit 6 marks a wheel report and bit 0 its direction; bit 5 marks motion.
 * Testing the bits rather than the whole code keeps this working when a
 * modifier is held. Motion is ignored unless a divider drag is in progress,
 * because otherwise every twitch of the pointer re-selects the row beneath it.
 */
export function mouseAction(
  state: TuiState,
  report: MouseReport,
  context: { dragging: DragTarget; doubleClick: boolean },
): TuiAction {
  if (resizeOnlyViewport(state)) return { kind: "noop" };
  if (state.screen === "help") {
    const { grid, visible, sections, keys } = helpLayout(state);
    if (!visible) return { kind: "noop" };
    const row = report.row - paneBounds(grid).firstListRow;
    const pane = gridPointerPane(grid, report);
    if ((report.button & 64) !== 0)
      return pane
        ? { kind: "move-pane", pane, delta: (report.button & 1) === 0 ? -1 : 1 }
        : { kind: "noop" };
    if (!report.pressed || (report.button & 3) !== 0) return { kind: "noop" };
    const resize = paneResizeAction(grid, report, context.dragging);
    if (resize) return resize;
    if ((report.button & 32) !== 0 || !pane) return { kind: "noop" };
    if (pane === "detail") return { kind: "focus", pane };
    if (pane === "sections")
      return row >= 0 && row < sections.items.length
        ? { kind: "point-section", index: sections.offset + row }
        : { kind: "noop" };
    const item = keys.items[row - 1]; // The first row is the section summary.
    return item ? { kind: "point-entry", index: item.index } : { kind: "noop" };
  }
  if (
    state.screen === "search" ||
    (state.screen === "add-agent" && state.stage === "selection")
  ) {
    const hit = searchPointer(state, report);
    if (!hit) return { kind: "noop" };
    if ((report.button & 64) !== 0)
      return { kind: "move", delta: (report.button & 1) === 0 ? -1 : 1 };
    if (!report.pressed || (report.button & 35) !== 0 || hit.index === null)
      return { kind: "noop" };
    if (state.screen === "add-agent") {
      if (hit.checkbox && context.doubleClick) return { kind: "noop" };
      if (hit.checkbox || context.doubleClick)
        return { kind: "point-agent", index: hit.index };
    } else if (context.doubleClick)
      return { kind: "point-toggle", pane: "entries", index: hit.index };
    return { kind: "point-search-result", index: hit.index };
  }
  if (
    state.screen === "catalog-review" ||
    state.screen === "catalog-export" ||
    state.screen === "plan" ||
    state.screen === "report" ||
    state.screen === "add-agent-installation" ||
    (state.screen === "add-agent" &&
      (state.stage === "review" || state.stage === "result")) ||
    state.screen === "availability-plan" ||
    state.screen === "availability-report" ||
    state.screen === "update-plan" ||
    state.screen === "update-report"
  )
    return (report.button & 64) !== 0
      ? { kind: "move", delta: (report.button & 1) === 0 ? -1 : 1 }
      : { kind: "noop" };
  if (state.screen === "trash-review")
    return (report.button & 64) !== 0
      ? { kind: "move", delta: (report.button & 1) === 0 ? -1 : 1 }
      : { kind: "noop" };
  if (state.screen === "trash-report")
    return (report.button & 64) !== 0
      ? { kind: "move", delta: (report.button & 1) === 0 ? -1 : 1 }
      : { kind: "noop" };
  if (state.screen !== "browse") return { kind: "noop" };
  if (
    !state.model.catalog &&
    report.pressed &&
    report.row === 1 &&
    (report.button & 3) === 0
  ) {
    const tabs = browseTabHitboxes(state);
    if (inColumns(report.column, tabs.inventory))
      return { kind: "switch-view", view: "inventory" };
    if (inColumns(report.column, tabs.disabled))
      return { kind: "switch-view", view: "disabled" };
    if (inColumns(report.column, tabs.trash))
      return { kind: "switch-view", view: "trash" };
  }
  const grid = layout(state.model);
  if ((report.button & 64) !== 0) {
    const pane = pointerPane(state, report);
    if (pane === null) return { kind: "noop" };
    return {
      kind: "move-pane",
      pane,
      delta: (report.button & 1) === 0 ? -1 : 1,
    };
  }

  if (!report.pressed) return { kind: "noop" };
  if ((report.button & 3) !== 0) return { kind: "noop" };

  const resize = paneResizeAction(grid, report, context.dragging);
  if (resize) return resize;

  if ((report.button & 32) !== 0) return { kind: "noop" };

  if (pointerPane(state, report) === "detail")
    return { kind: "focus", pane: "detail" };

  const target = pointedRow(state, report);
  if (target === null) return { kind: "noop" };
  if (context.doubleClick)
    return state.view === "trash"
      ? target.pane === "entries"
        ? { kind: "select" }
        : { kind: "noop" }
      : { kind: "point-toggle", ...target };
  return target.pane === "sections"
    ? { kind: "point-section", index: target.index }
    : { kind: "point-entry", index: target.index };
}

function searchPointer(
  state:
    | Extract<TuiState, { screen: "search" }>
    | Extract<TuiState, { screen: "add-agent"; stage: "selection" }>,
  report: MouseReport,
) {
  const grid = searchLayout(
    state.screen === "search"
      ? state.model.viewport
      : state.browse.model.viewport,
  );
  const row = report.row - grid.resultStartRow;
  if (
    grid.compact ||
    report.column < 2 ||
    report.column > grid.leftWidth + 1 ||
    row < 0 ||
    row >= grid.resultRows
  )
    return null;
  const data =
    state.screen === "search" ? state.model : agentPickerLayout(state);
  const count = "results" in data ? data.results.length : data.matches.length;
  const scroll = data.scroll;
  return {
    index: scroll + row >= count ? null : scroll + row,
    checkbox: report.column <= 4,
  };
}

function inColumns(column: number, range: readonly [number, number]): boolean {
  return column >= range[0] && column <= range[1];
}

function paneResizeAction(
  grid: PaneGrid,
  report: MouseReport,
  dragging: DragTarget,
): TuiAction | null {
  const { leftWidth, columns, rows } = grid;
  const { firstListRow, afterLists } = paneBounds(grid);

  if (
    !grid.hideDetailRule &&
    (dragging === "detail" || report.row === afterLists)
  )
    return {
      kind: "set-detail-rows",
      rows: rows - report.row - 2,
    };

  if (
    dragging === "panes" ||
    (report.column === leftWidth + 1 &&
      report.row >= firstListRow &&
      report.row < afterLists)
  )
    return {
      kind: "set-left-percent",
      percent: Math.round((report.column / columns) * 100),
    };

  return null;
}

function pointerPane(state: TuiState, report: MouseReport): PointerPane | null {
  if (state.screen !== "browse") return null;
  return gridPointerPane(layout(state.model), report);
}

function gridPointerPane(
  grid: PaneGrid,
  report: MouseReport,
): PointerPane | null {
  const { paneRows, detailRows, leftWidth, usable } = grid;
  const { firstListRow, firstDetailRow } = paneBounds(grid);
  const paneRow = report.row - firstListRow;
  if (paneRow >= 0 && paneRow < paneRows) {
    if (report.column >= 1 && report.column <= leftWidth) return "sections";
    if (report.column > leftWidth + 1 && report.column <= usable)
      return "entries";
    return null;
  }
  const detailRow = report.row - firstDetailRow;
  if (
    detailRow >= 0 &&
    detailRow < detailRows &&
    report.column >= 1 &&
    report.column <= usable
  )
    return "detail";
  return null;
}

function pointedRow(state: TuiState, report: MouseReport): PointerRow | null {
  if (state.screen !== "browse") return null;
  const pane = pointerPane(state, report);
  if (pane === null || pane === "detail") return null;
  const paneRow = report.row - layout(state.model).headerRows - 2;
  const view = panes(state.model);
  if (pane === "sections") {
    const index = view.sections.offset + paneRow;
    return index < view.sections.total ? { pane, index } : null;
  }
  if (paneRow === 0) return null; // section header row
  const index = view.entries.offset + paneRow - 1;
  return index < view.entries.total ? { pane, index } : null;
}

/** How long a lone Escape waits for the rest of a key sequence. */
const ESCAPE_KEY_WAIT_MS = 50;

type TerminalInput = NodeJS.ReadStream;
type TerminalOutput = NodeJS.WriteStream;

export interface NodeTuiTerminalOptions {
  readonly theme?: TuiTheme;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly platform?: string;
}

export function createNodeTuiTerminal(
  input: TerminalInput = process.stdin,
  output: TerminalOutput = process.stdout,
  options: NodeTuiTerminalOptions = {},
): TuiTerminal {
  return input.isTTY && output.isTTY
    ? new RawTuiTerminal(
        input,
        output,
        options.theme ??
          createTuiTheme(
            terminalThemeDefinition,
            detectTuiColorMode({
              isTTY: true,
              platform: options.platform ?? process.platform,
              environment: options.environment ?? process.env,
            }),
          ),
      )
    : new LineTuiTerminal(input, output);
}

export function parseLineTuiAction(state: TuiState, line: string): TuiAction {
  const value = line.trim();
  if (resizeOnlyViewport(state)) {
    if (value === "quit" || value === "q") return { kind: "quit" };
    if (["back", "cancel", "no", "n"].includes(value))
      return { kind: "cancel" };
    if (state.screen === "browse" && (value === "help" || value === "?"))
      return { kind: "open-help" };
    return { kind: "noop" };
  }
  if (state.screen === "browse") {
    if (state.model.session && value === "r") return { kind: "import-replace" };
    if (state.model.session && value === "t") return { kind: "edit-targets" };
    if (state.model.catalog && value === "all")
      return { kind: "select-all-eligible" };
    if (value === "") return { kind: "select" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "in" || value === "l" || value === "right")
      return { kind: "tree", direction: "right" };
    if (value === "out" || value === "h" || value === "left")
      return { kind: "tree", direction: "left" };
    if (value === "detail") return { kind: "focus", pane: "detail" };
    if (value === "pageup") return { kind: "page", delta: -1 };
    if (value === "pagedown") return { kind: "page", delta: 1 };
    if (value === "grow-detail") return { kind: "resize-detail", delta: 1 };
    if (value === "shrink-detail") return { kind: "resize-detail", delta: -1 };
    if (value === "take" || value === "space") return { kind: "toggle-select" };
    if (value === "none") return { kind: "clear-selection" };
    if (value === "select" || value === "open" || value === "review")
      return { kind: "select" };
    if (value === "trash") return { kind: "switch-view", view: "trash" };
    if (value === "disabled") return { kind: "switch-view", view: "disabled" };
    if (value === "inventory")
      return { kind: "switch-view", view: "inventory" };
    if (value === "theme") return { kind: "open-theme-picker" };
    if (value === "help" || value === "?") return { kind: "open-help" };
    if (value === "restore") return { kind: "restore-review" };
    if (value === "purge" || value === "p") return { kind: "purge-review" };
    if (value === "clear") return { kind: "clear-selection" };
    if (value === "backspace") return { kind: "delete-query" };
    if (value === "quit" || value === "q") return { kind: "quit" };
    if (state.view === "trash") return { kind: "noop" };
    if (value === "export" || value === "ctrl+e")
      return state.model.catalog ? { kind: "noop" } : { kind: "export-review" };
    if (value === "add-agent" || value === "+") return { kind: "add-agent" };
    if (value === "update" || value === "u") return { kind: "update-review" };
    if (value === "disable" || value === "d")
      return state.view === "inventory"
        ? { kind: "disable-review" }
        : { kind: "noop" };
    if (value === "enable" || value === "e")
      return state.view === "disabled"
        ? { kind: "enable-review" }
        : { kind: "noop" };
    if (value.startsWith("search "))
      return { kind: "append-query", value: value.slice("search ".length) };
    if (value.startsWith("/"))
      return { kind: "append-query", value: value.slice(1) };
    return { kind: "append-query", value };
  }
  if (state.screen === "catalog-review") {
    if (value === "quit" || value === "q") return { kind: "quit" };
    if (value === "cancel" || value === "back") return { kind: "cancel" };
    if (value === "up" || value === "down")
      return { kind: "move", delta: value === "up" ? -1 : 1 };
    if (value === "pageup" || value === "pagedown")
      return { kind: "page", delta: value === "pageup" ? -1 : 1 };
    return value ? importKey(value) : { kind: "select" };
  }
  if (state.screen === "catalog-export") {
    if (value === "cancel" || value === "back") return { kind: "cancel" };
    if (!value) return { kind: "select" };
    if (state.stage === "path") return { kind: "append-query", value: line };
    if (value === "up" || value === "down")
      return { kind: "move", delta: value === "up" ? -1 : 1 };
    if (value === "pageup" || value === "pagedown")
      return { kind: "page", delta: value === "pageup" ? -1 : 1 };
    return exportKey(value);
  }
  if (state.screen === "help") {
    if (value === "up" || value === "down")
      return { kind: "move", delta: value === "up" ? -1 : 1 };
    if (value === "pageup" || value === "pagedown")
      return { kind: "page", delta: value === "pageup" ? -1 : 1 };
    if (value === "in" || value === "right")
      return {
        kind: "focus",
        pane: state.focus === "entries" ? "detail" : "entries",
      };
    if (value === "out" || value === "left")
      return {
        kind: "focus",
        pane: state.focus === "detail" ? "entries" : "sections",
      };
    if (value === "tab")
      return { kind: "focus", pane: nextPane(state.focus ?? "sections") };
    if (value === "quit") return { kind: "quit" };
    if (value === "" || value === "enter" || value === "select")
      return { kind: "select" };
    return ["back", "cancel", "esc", "?", "q"].includes(value)
      ? { kind: "cancel" }
      : { kind: "noop" };
  }
  if (state.screen === "add-agent" && state.stage === "selection") {
    if (value === "" || value === "review" || value === "enter")
      return { kind: "select" };
    if (value === "up" || value === "down")
      return { kind: "move", delta: value === "up" ? -1 : 1 };
    if (value === "pageup" || value === "pagedown")
      return { kind: "page", delta: value === "pageup" ? -1 : 1 };
    if (value === "space" || value === "take") return { kind: "toggle-select" };
    if (value === "clear") return { kind: "clear-query" };
    if (value === "backspace") return { kind: "delete-query" };
    if (value === "back" || value === "cancel") return { kind: "cancel" };
    return {
      kind: "append-query",
      value: value.startsWith("search ") ? value.slice(7) : value,
    };
  }
  if (
    state.screen === "add-agent" &&
    state.stage === "result" &&
    (value === "" || value === "back")
  )
    return { kind: "cancel" };
  if (state.screen === "theme" || state.screen === "add-agent-installation") {
    if (value === "" || value === "select" || value === "use")
      return { kind: "select" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "quit" || value === "q") return { kind: "quit" };
    return value === "back" || value === "cancel"
      ? { kind: "cancel" }
      : { kind: "noop" };
  }
  if (state.screen === "search") {
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "take" || value === "space") return { kind: "toggle-select" };
    if (value === "all") return { kind: "stage-all-search" };
    if (value === "clear") return { kind: "clear-selection" };
    if (value === "done") return { kind: "apply-search" };
    if (value === "cancel") return { kind: "cancel" };
    return { kind: "append-query", value };
  }
  if (
    state.screen === "plan" ||
    (state.screen === "add-agent" &&
      (state.stage === "review" || state.stage === "result")) ||
    state.screen === "availability-plan" ||
    state.screen === "update-plan"
  ) {
    if (value === "details" || value === "d") return { kind: "toggle-details" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "pageup") return { kind: "page", delta: -1 };
    if (value === "pagedown") return { kind: "page", delta: 1 };
    if (value === "yes" || value === "y") return { kind: "confirm" };
    if (value === "force" || value === "f") return { kind: "force" };
    if (value === "quit" || value === "q") return { kind: "quit" };
    if (value === "no" || value === "n" || value === "back")
      return { kind: "cancel" };
    return { kind: "noop" };
  }
  if (
    state.screen === "report" ||
    state.screen === "availability-report" ||
    state.screen === "update-report"
  ) {
    if (value === "details" || value === "d") return { kind: "toggle-details" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "pageup") return { kind: "page", delta: -1 };
    if (value === "pagedown") return { kind: "page", delta: 1 };
    if (state.screen === "report" && (value === "previous" || value === "left"))
      return { kind: "select-fallback", delta: -1 };
    if (state.screen === "report" && (value === "next" || value === "right"))
      return { kind: "select-fallback", delta: 1 };
    if (state.screen === "report" && (value === "fallback" || value === "f"))
      return { kind: "fallback" };
    if (value === "back" || value === "cancel") return { kind: "cancel" };
    if (value === "quit" || value === "q" || value === "done")
      return { kind: "quit" };
    return { kind: "noop" };
  }
  if (state.screen === "trash-review") {
    if (value === "details" || value === "d") return { kind: "toggle-details" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "pageup") return { kind: "page", delta: -1 };
    if (value === "pagedown") return { kind: "page", delta: 1 };
    if (value === "yes" || value === "y") return { kind: "confirm" };
    if (value === "cancel" || value === "back" || value === "no")
      return { kind: "cancel" };
    if (value === "quit" || value === "q") return { kind: "quit" };
    return { kind: "noop" };
  }
  if (state.screen === "trash-report") {
    if (value === "details" || value === "d") return { kind: "toggle-details" };
    if (value === "up" || value === "k") return { kind: "move", delta: -1 };
    if (value === "down" || value === "j") return { kind: "move", delta: 1 };
    if (value === "pageup") return { kind: "page", delta: -1 };
    if (value === "pagedown") return { kind: "page", delta: 1 };
    if (value === "cancel" || value === "back" || value === "done")
      return { kind: "cancel" };
    if (value === "quit" || value === "q") return { kind: "quit" };
    return { kind: "noop" };
  }
  if (state.screen === "error") return { kind: "quit" };
  return { kind: "noop" };
}

class RawTuiTerminal implements TuiTerminal {
  private dragging: DragTarget = false;
  private ignoringKeys = false;
  private lastClick = { target: "", at: 0 };
  private readonly mouse: MouseReport[] = [];
  private readonly mouseFramer = new MouseReportFramer();
  private pending: {
    readonly text: string;
    readonly key: Key;
    readonly safeAction?: TuiAction;
  }[] = [];
  private lastDrawn: TuiState | null = null;
  private awaitingVisibleFrame = false;
  private resized: TuiViewport | null = null;
  private waiter: (() => void) | null = null;
  private readonly onKeypress = (text: string, key: Key): void => {
    if (
      this.lastDrawn?.screen === "catalog-review" &&
      this.lastDrawn.stage === "executing"
    ) {
      if (
        key.name === "escape" ||
        (key.ctrl && key.name === "c") ||
        text === "q"
      )
        this.lastDrawn.cancel.abort();
      return;
    }
    if (this.ignoringKeys) return;
    const safeAction =
      this.awaitingVisibleFrame && this.lastDrawn
        ? hiddenKey(this.lastDrawn, text, key)
        : undefined;
    if (safeAction?.kind === "noop") return;
    this.pending.push(safeAction ? { text, key, safeAction } : { text, key });
    this.wake();
  };
  private readonly onResize = (): void => {
    this.resized = viewportOf(this.output);
    if (this.lastDrawn && resizeOnlyViewport(this.lastDrawn, this.resized)) {
      this.hideInput(this.lastDrawn);
    }
    this.wake();
  };

  private hideInput(state: TuiState): void {
    // Resizes can coalesce before readAction runs. An older confirmation
    // must never replay against the next visible frame.
    this.awaitingVisibleFrame = true;
    this.pending = this.pending.flatMap((input) => {
      const safeAction =
        input.safeAction ?? hiddenKey(state, input.text, input.key);
      return safeAction.kind === "noop" ? [] : [{ ...input, safeAction }];
    });
    this.mouse.length = 0;
    this.dragging = false;
    this.lastClick = { target: "", at: 0 };
  }

  private wake(): void {
    const waiter = this.waiter;
    if (waiter === null) return;
    this.waiter = null;
    waiter();
  }

  constructor(
    private readonly input: TerminalInput,
    private readonly output: TerminalOutput,
    private theme: TuiTheme,
  ) {
    // Registered before readline attaches its own reader, so a chunk carrying
    // mouse reports is claimed here and the keypresses readline shreds it into
    // are ignored rather than typed into the filter.
    input.on("data", this.onData);
    // A lone Escape is also the first byte of every arrow and function key, so
    // readline waits before it reports one. Its default wait is 500 ms, which
    // makes Escape feel slow beside every other key. A complete key sequence
    // arrives in one read, so a short wait is enough to tell the two apart.
    emitKeypressEvents(input, {
      escapeCodeTimeout: ESCAPE_KEY_WAIT_MS,
    } as unknown as ReadlineInterface);
    input.on("keypress", this.onKeypress);
    output.on("resize", this.onResize);
    input.setRawMode(true);
    input.resume();
    output.write(`${SCREEN_ON}\u001B[?25l${MOUSE_ON}`);
  }

  private readonly onData = (chunk: Buffer | string): void => {
    const wasPending = this.mouseFramer.pending;
    const reports = this.mouseFramer.push(chunk.toString("utf8"));
    if (reports.length === 0 && !this.mouseFramer.pending) {
      // A continuation proved the held prefix was not mouse input. Release it
      // before readline emits keypresses for this same data event.
      if (wasPending) this.ignoringKeys = false;
      return;
    }
    this.ignoringKeys = true;
    queueMicrotask(() => {
      if (!this.mouseFramer.pending) this.ignoringKeys = false;
    });
    if (!this.awaitingVisibleFrame)
      for (const report of reports) this.mouse.push(report);
    this.wake();
  };

  setTheme(theme: TuiThemeDefinition): void {
    // The color capability belongs to this terminal, not to the theme.
    this.theme = createTuiTheme(theme, this.theme.mode);
  }

  render(state: TuiState): void {
    // Typeahead from the path field must not approve a file the user has not seen.
    if (
      state.screen === "catalog-export" &&
      state.stage === "confirm" &&
      (this.lastDrawn?.screen !== "catalog-export" ||
        this.lastDrawn.stage !== "confirm")
    )
      this.hideInput(state);
    if (
      state.screen === "catalog-review" &&
      (this.lastDrawn?.screen !== "catalog-review" ||
        this.lastDrawn.stage !== state.stage ||
        (state.stage === "review" &&
          this.lastDrawn.stage === "review" &&
          (state.pending.length !== this.lastDrawn.pending.length ||
            state.approved !== this.lastDrawn.approved ||
            state.activated !== this.lastDrawn.activated ||
            state.trusted !== this.lastDrawn.trusted)))
    )
      this.hideInput(state);
    this.lastDrawn = state;
    if (
      resizeOnlyViewport(state) ||
      (this.resized && resizeOnlyViewport(state, this.resized))
    )
      this.hideInput(state);
    else this.awaitingVisibleFrame = false;
    this.output.write(`\u001B[2J\u001B[H${renderTui(state, this.theme)}`);
  }

  async readAction(state: TuiState): Promise<TuiAction> {
    for (;;) {
      const resized = this.resized;
      if (resized !== null) {
        this.resized = null;
        return { kind: "viewport", viewport: resized };
      }

      const report = this.mouse.shift();
      if (report !== undefined) {
        const doubleClick = this.registerClick(state, report);
        const action = mouseAction(state, report, {
          dragging: this.dragging,
          doubleClick,
        });
        this.dragging = !report.pressed
          ? false
          : action.kind === "set-left-percent"
            ? "panes"
            : action.kind === "set-detail-rows"
              ? "detail"
              : false;
        if (action.kind !== "noop") return action;
        continue;
      }

      const next = this.pending.shift();
      if (next !== undefined) {
        this.dragging = false;
        return next.safeAction ?? parseRawTuiAction(state, next.text, next.key);
      }

      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
  }

  /** A second primary-button press on the same pane row shortly after the first. */
  private registerClick(state: TuiState, report: MouseReport): boolean {
    if (
      !report.pressed ||
      (report.button & 96) !== 0 ||
      (report.button & 3) !== 0
    )
      return false;
    const selection =
      state.screen === "search" ||
      (state.screen === "add-agent" && state.stage === "selection")
        ? searchPointer(state, report)
        : null;
    const pointed = pointedRow(state, report);
    const target =
      selection?.index != null
        ? `${state.screen}:${selection.index}${state.screen === "add-agent" && selection.checkbox ? ":box" : ""}`
        : pointed
          ? `${pointed.pane}:${pointed.index}`
          : null;
    if (target === null) return false;
    const now = Date.now();
    const repeat =
      target === this.lastClick.target &&
      now - this.lastClick.at < DOUBLE_CLICK_MS;
    this.lastClick = { target, at: repeat ? 0 : now };
    return repeat;
  }

  close(): void {
    this.output.off("resize", this.onResize);
    this.input.off("keypress", this.onKeypress);
    this.input.setRawMode(false);
    this.input.pause();
    this.input.off("data", this.onData);
    this.output.write(`${MOUSE_OFF}\u001B[?25h${SCREEN_OFF}`);
  }
}

class LineTuiTerminal implements TuiTerminal {
  private readonly lines;

  constructor(
    input: TerminalInput,
    private readonly output: TerminalOutput,
  ) {
    this.lines = createInterface({ input, output, terminal: false });
  }

  render(state: TuiState): void {
    this.output.write(`${renderTui(state, plainTuiTheme)}\n`);
  }

  async readAction(state: TuiState): Promise<TuiAction> {
    try {
      return parseLineTuiAction(state, await this.lines.question("> "));
    } catch {
      return { kind: "quit" };
    }
  }

  close(): void {
    this.lines.close();
  }
}

function hiddenKey(state: TuiState, text: string, key: Key): TuiAction {
  if ((key.ctrl && key.name === "c") || text === "q") return { kind: "quit" };
  if (key.name === "escape" || text === "n") return { kind: "cancel" };
  if (state.screen === "browse" && text === "?") return { kind: "open-help" };
  return { kind: "noop" };
}

function paneResizeKey(key: Key): TuiAction | null {
  if (key.name === "right" && key.shift)
    return { kind: "resize-panes", delta: 2 };
  if (key.name === "left" && key.shift)
    return { kind: "resize-panes", delta: -2 };
  if (key.name === "up" && key.shift)
    return { kind: "resize-detail", delta: -1 };
  if (key.name === "down" && key.shift)
    return { kind: "resize-detail", delta: 1 };
  return null;
}

function importKey(text: string): TuiAction {
  if (text === "u") return { kind: "import-upgrade" };
  if (text === "r") return { kind: "import-replace" };
  if (text === "n") return { kind: "import-decline" };
  if (/^[1-4]$/.test(text))
    return { kind: "import-target", index: Number(text) - 1 };
  if (text === "s") return { kind: "import-scope" };
  if (text === "a") return { kind: "import-activate" };
  if (text === "l") return { kind: "import-lookup" };
  if (text === "p") return { kind: "import-trust" };
  if (text === "y") return { kind: "confirm" };
  return { kind: "noop" };
}
function exportKey(text: string): TuiAction {
  switch (text) {
    case "a":
      return { kind: "export-mode" };
    case "s":
      return { kind: "export-scope" };
    case "y":
      return { kind: "confirm" };
    case "r":
      return { kind: "export-replace" };
    case "q":
      return { kind: "quit" };
    default:
      return { kind: "noop" };
  }
}

/** Maps a decoded raw-terminal key into a semantic action. */
export function parseRawTuiAction(
  state: TuiState,
  text: string,
  key: Key,
): TuiAction {
  if (resizeOnlyViewport(state)) return hiddenKey(state, text, key);
  if (key.ctrl && key.name === "c") return { kind: "quit" };
  if (state.screen === "catalog-review") {
    if (key.name === "escape") return { kind: "cancel" };
    if (text === "q") return { kind: "quit" };
    if (key.name === "up" || key.name === "down")
      return { kind: "move", delta: key.name === "up" ? -1 : 1 };
    if (key.name === "pageup" || key.name === "pagedown")
      return { kind: "page", delta: key.name === "pageup" ? -1 : 1 };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    return importKey(text);
  }
  if (state.screen === "catalog-export") {
    if (key.name === "escape") return { kind: "cancel" };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    if (state.stage === "path") {
      if (key.name === "backspace") return { kind: "delete-query" };
      if (key.ctrl && key.name === "u") return { kind: "clear-query" };
      return !key.ctrl && !key.meta && text
        ? { kind: "append-query", value: text }
        : { kind: "noop" };
    }
    if (key.name === "up" || key.name === "down")
      return { kind: "move", delta: key.name === "up" ? -1 : 1 };
    if (key.name === "pageup" || key.name === "pagedown")
      return { kind: "page", delta: key.name === "pageup" ? -1 : 1 };
    return exportKey(text);
  }
  if (state.screen === "help") {
    const resize = paneResizeKey(key);
    if (resize) return resize;
    if (key.name === "up" || key.name === "down")
      return { kind: "move", delta: key.name === "up" ? -1 : 1 };
    if (key.name === "pageup" || key.name === "pagedown")
      return { kind: "page", delta: key.name === "pageup" ? -1 : 1 };
    if (key.name === "left")
      return {
        kind: "focus",
        pane: state.focus === "detail" ? "entries" : "sections",
      };
    if (key.name === "right")
      return {
        kind: "focus",
        pane: state.focus === "entries" ? "detail" : "entries",
      };
    if (key.name === "tab")
      return {
        kind: "focus",
        pane: nextPane(state.focus ?? "sections", key.shift),
      };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    return key.name === "escape" || text === "?" || text === "q"
      ? { kind: "cancel" }
      : { kind: "noop" };
  }
  if (
    state.screen !== "search" &&
    !(state.screen === "add-agent" && state.stage === "selection") &&
    !key.ctrl &&
    !key.meta &&
    text === "q"
  )
    return { kind: "quit" };
  if (key.name === "up" && !key.shift) return { kind: "move", delta: -1 };
  if (key.name === "down" && !key.shift) return { kind: "move", delta: 1 };
  if (state.screen === "browse") {
    if (key.name === "escape") return { kind: "cancel" };
    if (state.model.session && text === "r" && !key.ctrl)
      return { kind: "import-replace" };
    if (state.model.session && text === "t" && !key.ctrl)
      return { kind: "edit-targets" };
    if (state.model.catalog && key.ctrl && key.name === "a")
      return { kind: "select-all-eligible" };
    if (
      state.model.catalog &&
      key.ctrl &&
      (key.name === "t" || key.name === "e")
    )
      return { kind: "noop" };
    if (key.ctrl && key.name === "e" && state.view !== "trash")
      return { kind: "export-review" };
    if (key.ctrl && key.name === "p") return { kind: "open-theme-picker" };
    if (key.ctrl && key.name === "t")
      return {
        kind: "switch-view",
        view:
          state.view === "inventory" || state.view === undefined
            ? "disabled"
            : state.view === "disabled"
              ? "trash"
              : "inventory",
      };
    if (text === "p" && state.view === "trash") return { kind: "purge-review" };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    const resize = paneResizeKey(key);
    if (resize) return resize;
    if (key.name === "tab")
      return { kind: "focus", pane: nextPane(state.model.focus, key.shift) };
    if (key.name === "right" || key.name === "left")
      return { kind: "tree", direction: key.name };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    if (key.name === "space" || text === " ")
      return state.view === "trash"
        ? { kind: "noop" }
        : { kind: "toggle-select" };
    if (key.ctrl && key.name === "a") return { kind: "clear-selection" };
    if (key.name === "backspace") return { kind: "delete-query" };
    if (key.ctrl && key.name === "u") return { kind: "clear-selection" };
    if (text === "/") return { kind: "open-search" };
    if (text === "?") return { kind: "open-help" };
    if (state.view === "trash") return { kind: "noop" };
    if (text === "+") return { kind: "add-agent" };
    if (text === "u") return { kind: "update-review" };
    if (text === "d")
      return state.view === "inventory"
        ? { kind: "disable-review" }
        : { kind: "noop" };
    if (text === "e")
      return state.view === "disabled"
        ? { kind: "enable-review" }
        : { kind: "noop" };
    if (!key.ctrl && !key.meta && text.length > 0)
      return { kind: "append-query", value: text };
    return { kind: "noop" };
  }
  if (state.screen === "add-agent" && state.stage === "selection") {
    if (key.name === "escape") return { kind: "cancel" };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    if (key.name === "pageup" || key.name === "pagedown")
      return { kind: "page", delta: key.name === "pageup" ? -1 : 1 };
    if (key.name === "space" || text === " ") return { kind: "toggle-select" };
    if (key.name === "backspace") return { kind: "delete-query" };
    if (key.ctrl && key.name === "u") return { kind: "clear-query" };
    if (!key.ctrl && !key.meta && text)
      return { kind: "append-query", value: text };
    return { kind: "noop" };
  }
  if (
    state.screen === "add-agent" &&
    state.stage === "result" &&
    (key.name === "return" || key.name === "enter")
  )
    return { kind: "cancel" };
  if (state.screen === "theme" || state.screen === "add-agent-installation") {
    if (key.name === "escape") return { kind: "cancel" };
    if (key.name === "return" || key.name === "enter")
      return { kind: "select" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    return { kind: "noop" };
  }
  if (state.screen === "search") {
    if (key.name === "escape") return { kind: "cancel" };
    if (key.name === "return" || key.name === "enter")
      return { kind: "apply-search" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    if (key.name === "space" || text === " ") return { kind: "toggle-select" };
    if (key.ctrl && key.name === "a") return { kind: "stage-all-search" };
    if (key.ctrl && key.name === "u") return { kind: "clear-selection" };
    if (key.name === "backspace") return { kind: "delete-query" };
    if (!key.ctrl && !key.meta && text.length > 0)
      return { kind: "append-query", value: text };
    return { kind: "noop" };
  }
  if (
    state.screen === "plan" ||
    (state.screen === "add-agent" &&
      (state.stage === "review" || state.stage === "result")) ||
    state.screen === "availability-plan" ||
    state.screen === "update-plan"
  ) {
    if (key.name === "escape" || text === "n") return { kind: "cancel" };
    if (text === "d") return { kind: "toggle-details" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    if (text === "y") return { kind: "confirm" };
    if (text === "f") return { kind: "force" };
    return { kind: "noop" };
  }
  if (
    state.screen === "report" ||
    state.screen === "availability-report" ||
    state.screen === "update-report"
  ) {
    // Escape returns to a fresh Inventory from each report; `q` exits.
    if (key.name === "escape") return { kind: "cancel" };
    if (text === "q") return { kind: "quit" };
    if (text === "d") return { kind: "toggle-details" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    if (state.screen === "report" && key.name === "left")
      return { kind: "select-fallback", delta: -1 };
    if (state.screen === "report" && key.name === "right")
      return { kind: "select-fallback", delta: 1 };
    if (state.screen === "report" && text === "f") return { kind: "fallback" };
    return { kind: "noop" };
  }
  if (state.screen === "trash-review") {
    if (key.name === "escape") return { kind: "cancel" };
    if (text === "d") return { kind: "toggle-details" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    if (text === "y") return { kind: "confirm" };
    return { kind: "noop" };
  }
  if (state.screen === "trash-report") {
    if (key.name === "escape") return { kind: "cancel" };
    if (text === "d") return { kind: "toggle-details" };
    if (key.name === "pageup") return { kind: "page", delta: -1 };
    if (key.name === "pagedown") return { kind: "page", delta: 1 };
    return { kind: "noop" };
  }
  if (state.screen === "error") return { kind: "quit" };
  return { kind: "noop" };
}

function viewportOf(output: TerminalOutput): TuiViewport {
  return {
    rows: positiveDimension(output.rows, 30),
    columns: positiveDimension(output.columns, 100),
  };
}

function positiveDimension(
  value: number | undefined,
  fallback: number,
): number {
  return value === undefined || !Number.isFinite(value) || value < 1
    ? fallback
    : Math.floor(value);
}
