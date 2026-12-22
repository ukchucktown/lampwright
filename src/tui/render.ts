import { importControls } from "./catalog-browser.js";
import { exportLines, type TuiExportState } from "./catalog-export.js";
import {
  describeTarget as describeUpdateTarget,
  describeOwner,
  describeSource,
  describeRevision as describeUpdateRevision,
  updateCounts,
} from "../display.js";
import {
  selection,
  checkState,
  rootRows,
  selectable as canSelect,
  isMarketplace,
  isPlugin,
} from "./selection.js";
import { browseActions } from "./browse-actions.js";
import { terminalText } from "../terminal-text.js";
import {
  reviewBodyFits,
  reviewOffset,
  scrollMetricsFor,
  type ReviewState,
  type ReviewMetrics,
} from "./review-scroll.js";
import { helpLayout, helpSectionLabel } from "./help.js";
import { wrapTerminalLine as wrapPlanLine } from "./text.js";
import {
  modalContentWidth,
  modalFrame,
  modalInset,
  modalSurface,
  fullPaneSize,
} from "./overlay.js";
import { reviewedCommands } from "../update/marketplace.js";
import {
  agentLabel,
  antigravityDetail,
  inventoryAgentLabels,
} from "./agent-label.js";
import {
  agentPickerLabel,
  agentPickerLayout,
  addAgentResultMessage,
} from "./agent-picker.js";
import type {
  ApprovalRequirement,
  ExecutableCommand,
  ManagedRemovalInvocation,
  PlanBlock,
  PlanWarning,
  RemovalAction,
  RemovalTarget,
  RemovalPlan,
  VerificationCheck,
} from "../model/types.js";
import type {
  UpdateAction,
  UpdateBlock,
  UpdateWarning,
} from "../update/types.js";
import {
  currentSection,
  currentEntry,
  detailPane,
  type PaneGrid,
  layout,
  panes,
  sharedPathCount,
} from "./browse.js";
import { searchLayout, type TuiSearchLayout } from "./search.js";
import {
  terminalTheme,
  plainTuiTheme,
  styleTui,
  type TuiStyleRole,
  type TuiTheme,
} from "./theme.js";
import type {
  TuiBrowseState,
  TuiAddAgentState,
  TuiAddAgentInstallationState,
  TuiAvailabilityPlanState,
  TuiAvailabilityReportState,
  TuiExecutingState,
  TuiEntry,
  TuiPaneView,
  TuiPlanState,
  TuiReportState,
  TuiSearchState,
  TuiSection,
  TuiState,
  TuiUpdatePlanState,
  TuiUpdateReportState,
} from "./types.js";

type Viewport = TuiBrowseState["model"]["viewport"];

function compactReview(viewport: Viewport): boolean {
  return viewport.rows < 7 || viewport.columns < 20;
}

function compactBrowse(grid: ReturnType<typeof layout>) {
  return grid.paneRows < 2 || grid.columns < 9;
}

/** The same decision guards drawing, terminal input and direct controller actions. */
export function resizeOnlyViewport(
  state: TuiState,
  override?: Viewport,
): Viewport | null {
  if (state.screen === "browse") {
    const viewport = override ?? state.model.viewport;
    return compactBrowse(
      layout(override ? { ...state.model, viewport } : state.model),
    )
      ? viewport
      : null;
  }
  if (state.screen === "search") {
    const viewport = override ?? state.model.viewport;
    return searchLayout(viewport).compact ? viewport : null;
  }
  if (!("browse" in state)) return null;
  const viewport = override ?? state.browse.model.viewport;
  switch (state.screen) {
    case "catalog-review":
      return compactReview(viewport) ||
        !reviewBodyFits(
          viewport,
          wrapPlanLine(importControls(state), viewport.columns - 1, "words")
            .length,
        )
        ? viewport
        : null;
    case "catalog-export":
      return compactReview(viewport) ||
        !reviewBodyFits(
          viewport,
          exportControls(state, viewport.columns - 1).length +
            (state.stage === "path" ? 1 : 0),
        )
        ? viewport
        : null;
    case "add-agent": {
      if (state.stage === "execution") return null;
      if (state.stage === "selection")
        return searchLayout(viewport).compact ? viewport : null;
      if (compactReview(viewport)) return viewport;
      const footer = agentReviewFooterLines(state, createPaint(plainTuiTheme));
      return reviewBodyFits(viewport, footer.length) ? null : viewport;
    }
    case "add-agent-installation":
      return viewport.rows < 6 || viewport.columns < 18 ? viewport : null;
    case "theme": {
      const { width, bodyRows } = fullPaneSize(viewport);
      return bodyRows < 1 || width < "enter use · esc".length ? viewport : null;
    }
    case "trash-review": {
      const footer = trashReviewFooterLines(state, createPaint(plainTuiTheme));
      return viewport.columns < 20 || !reviewBodyFits(viewport, footer.length)
        ? viewport
        : null;
    }
    case "trash-report": {
      const footer = trashReportFooterLines(state, createPaint(plainTuiTheme));
      return viewport.columns < 20 || !reviewBodyFits(viewport, footer.length)
        ? viewport
        : null;
    }
    case "availability-plan":
    case "update-plan":
    case "availability-report":
    case "update-report":
      return compactReview(viewport) ? viewport : null;
    case "plan": {
      if (compactReview(viewport)) return viewport;
      const footer = planFooterLines(
        state,
        createPaint(plainTuiTheme),
        viewport.columns,
      );
      return reviewBodyFits(viewport, footer.length) ? null : viewport;
    }
    case "report":
      if (compactReview(viewport)) return viewport;
      return reviewBodyFits(
        viewport,
        reportFooterLines(state, createPaint(plainTuiTheme)).length,
      )
        ? null
        : viewport;
    default:
      return null;
  }
}

export function renderTui(
  state: TuiState,
  theme: TuiTheme = terminalTheme,
): string {
  const style = createPaint(theme);
  const hidden = resizeOnlyViewport(state);
  if (hidden) return renderResizeNotice(hidden, style);
  if (state.screen === "loading")
    return `${style.title("Lampwright")}\n\n${style.info("Scanning known skill roots…")}\n`;
  if (state.screen === "error")
    return `${style.title("Lampwright")}\n\n${style.error(`Unable to continue: ${state.message}`)}\n\n${style.muted("Press q or ctrl+c to exit.")}\n`;
  if (state.screen === "done") return "";
  if (state.screen === "browse") return renderBrowse(state, theme);
  if (state.screen === "search") return renderSearch(state, theme);
  if (state.screen === "add-agent-installation")
    return renderAddAgentInstallation(state, theme);
  if (state.screen === "add-agent") return renderAddAgent(state, theme);
  if (state.screen === "theme") return renderThemePicker(state, theme);
  if (state.screen === "help") return renderHelp(state, theme);
  if (state.screen === "executing") return renderExecuting(state, style);
  if (state.screen === "availability-executing")
    return renderAvailabilityExecuting(state, style);
  if (state.screen === "update-executing")
    return renderUpdateExecuting(state, style);
  if (state.screen === "trash-executing")
    return `${style.title("Lampwright — Trash")}\n\n${style.info(`${state.kind === "restore" ? "Restoring" : "Permanently purging"} ${state.operation.displayNames.join(", ")}…`)}\n`;
  return renderReview(state, style);
}

/** A styled line as cells, so one layer can be drawn on top of another. */
interface StyledCell {
  readonly text: string;
  /** The active SGR sequence, or "" for unstyled text. */
  readonly style: string;
}

const escapeCharacter = String.fromCharCode(27);
const sgrPattern = new RegExp(`${escapeCharacter}\\[([0-9;]*)m`, "uy");

function styledCells(line: string): readonly StyledCell[] {
  const cells: StyledCell[] = [];
  let style = "";
  let index = 0;
  while (index < line.length) {
    sgrPattern.lastIndex = index;
    const sequence = sgrPattern.exec(line);
    if (sequence !== null) {
      style = sequence[1] === "0" || sequence[1] === "" ? "" : sequence[0];
      index = sgrPattern.lastIndex;
      continue;
    }
    const text = String.fromCodePoint(line.codePointAt(index)!);
    cells.push({ text, style });
    index += text.length;
  }
  return cells;
}

function joinStyledCells(cells: readonly StyledCell[]): string {
  let out = "";
  let style = "";
  for (const cell of cells) {
    if (cell.style !== style) {
      if (style !== "") out += `${escapeCharacter}[0m`;
      out += cell.style;
      style = cell.style;
    }
    out += cell.text;
  }
  return style === "" ? out : `${out}${escapeCharacter}[0m`;
}

/** Paint the same frame around each modal's own body and backdrop. */
function overlayPanel(
  backdrop: readonly string[],
  viewport: TuiBrowseState["model"]["viewport"],
  title: string,
  body: readonly string[],
  hint: string,
  inner: number,
  style: TuiPaint,
): readonly string[] | null {
  const frame = modalFrame(viewport, inner, body.length);
  if (!frame) return null;
  const rule = (label: string, top: boolean): string => {
    const clipped = fit(
      stripAnsi(label).replace(/\p{Cc}/gu, " "),
      inner,
    ).trimEnd();
    const text = clipped ? modalInset + clipped + modalInset : "";
    const fill = style.border(
      "─".repeat(frame.width - 2 - visibleLength(text)),
    );
    return top
      ? style.border("┌") + style.muted(text) + fill + style.border("┐")
      : style.border("└") + fill + style.muted(text) + style.border("┘");
  };
  const paddingRows = Array<string>(frame.verticalInset).fill("");
  const panel = [
    rule(title, true),
    ...[...paddingRows, ...body, ...paddingRows].map(
      (line) =>
        style.border("│") +
        modalInset +
        fit(line, inner) +
        modalInset +
        style.border("│"),
    ),
    rule(hint, false),
  ];
  const lines = Array.from({ length: viewport.rows - 1 }, (_, row) =>
    fit(backdrop[row] ?? "", viewport.columns - 1),
  );
  for (const [index, panelLine] of panel.entries()) {
    const row = frame.top + index;
    const base = styledCells(lines[row]!);
    lines[row] = joinStyledCells([
      ...base.slice(0, frame.left),
      ...styledCells(panelLine),
      ...base.slice(frame.left + frame.width),
    ]);
  }
  return lines;
}

/**
 * Recedes a frame behind a panel: every cell, styled or plain, becomes dim, so
 * the panel is the one thing at full strength. Monochrome output stays as is.
 */
function dimFrame(
  frame: readonly string[],
  theme: TuiTheme,
): readonly string[] {
  if (theme.mode === "none") return frame;
  const dim = `${escapeCharacter}[2m`;
  return frame.map((line) =>
    joinStyledCells(
      styledCells(line).map((cell) => ({ text: cell.text, style: dim })),
    ),
  );
}

function browseFrame(
  browse: Extract<TuiState, { screen: "help" }>["browse"],
  theme: TuiTheme,
): readonly string[] {
  return renderBrowseLines(
    { screen: "browse", ...browse, model: { ...browse.model, notice: null } },
    theme,
  );
}

function fullPaneLines(
  title: string,
  body: readonly string[],
  hint: string,
  viewport: TuiBrowseState["model"]["viewport"],
  style: TuiPaint,
): readonly string[] {
  const { rows: height, width, bodyRows } = fullPaneSize(viewport);
  if (height < 2) return height ? [style.muted(fit(hint, width))] : [];
  const rows = Array.from({ length: bodyRows }, (_, index) =>
    fit(body[index] ?? "", width),
  );
  return [
    style.title(fit(title, width)),
    ...rows,
    style.muted(fit(hint, width)),
  ];
}

function renderHelp(
  state: Extract<TuiState, { screen: "help" }>,
  theme: TuiTheme,
): string {
  const {
    grid,
    visible,
    footerRows,
    focus,
    sections,
    current,
    sectionIndex,
    keys,
    keyIndex,
    keyCount,
    detail,
  } = helpLayout(state);
  const style = createPaint(theme);
  if (!visible) {
    const rows = Math.max(0, grid.rows - 1);
    if (!rows) return "";
    const message =
      rows === 1
        ? "Esc · Resize"
        : grid.usable >= "Resize terminal".length
          ? "Resize terminal"
          : "Resize";
    return (
      [
        style.muted(fit(message, grid.usable)),
        style.muted(fit("Esc close", grid.usable)),
      ]
        .slice(0, rows)
        .join("\n") + "\n"
    );
  }
  const sectionRow = (row: number) => {
    const item = sections.items[row];
    const text = fit(
      item ? helpSectionLabel(item.label, grid.leftWidth) : "",
      grid.leftWidth,
    );
    return focus === "sections" &&
      item &&
      sections.offset + row === sectionIndex
      ? style.focus(text)
      : text;
  };
  const keyRow = (row: number) => {
    const item = keys.items[row];
    if (!item) return fit("", grid.rightWidth);
    if (focus === "entries" && item.index === keyIndex)
      return style.focus(fit(item.key + item.definition, grid.rightWidth));
    return fit(item.key + style.muted(item.definition), grid.rightWidth);
  };
  const summaryWidth = grid.rightWidth - (footerRows ? 0 : " Esc".length);
  const label = helpSectionLabel(current.label, summaryWidth);
  const count = " · " + keyCount;
  const heading =
    style.title(label) +
    (label.length + count.length <= summaryWidth ? style.muted(count) : "") +
    (footerRows ? "" : style.muted(" Esc"));
  const detailRow = (row: number) => {
    const line = detail.items[row];
    return line ? (line.role ? style[line.role] : plain)(line.text) : "";
  };
  const pane = focus === "entries" ? "keys" : focus;
  const next =
    focus === "sections"
      ? "→ keys"
      : focus === "entries"
        ? "Enter detail"
        : "← keys";
  const hints = [
    `↑↓ ${pane} · PgUp/PgDn page · tab pane · ${next} · esc close`,
    `${next} · tab pane · esc close`,
    ...(focus === "entries"
      ? ["← sections · → detail · esc close", "←/→ panes · esc"]
      : []),
    `${next} · esc close`,
    `${next}  esc`,
    "esc close",
    "esc",
  ];
  const hint = style.muted(
    fit(hints.find((text) => text.length <= grid.usable) ?? "esc", grid.usable),
  );
  const lines = renderPaneRows(
    grid,
    style,
    focus,
    keys,
    detail,
    sectionRow,
    (row) => (row === 0 ? fit(heading, grid.rightWidth) : keyRow(row - 1)),
    detailRow,
  );
  return (footerRows ? [...lines, hint] : lines).join("\n") + "\n";
}

type TuiAgentReviewState = Extract<
  TuiAddAgentState,
  { stage: "result" | "review" }
>;

function agentReviewBodyLines(
  state: TuiAgentReviewState,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const wrap = (text: string, paint: (text: string) => string) =>
    wrapPlanLine(text, width).map(paint);
  const stageTitle =
    state.stage === "result" ? "Add agent results" : "Add agents review";
  const lines: string[] = [
    ...wrap(
      `Lampwright - ${stageTitle} · ${state.installation.skill.name}`,
      style.title,
    ),
    "",
  ];
  if (state.stage === "result") {
    const { report } = state;
    const paint = resultPaint(report.status, style);
    lines.push(...wrap(report.message, paint));
    for (const result of report.results) {
      const resultPaint =
        result.status === "added" || result.status === "unchanged"
          ? style.success
          : style.error;
      lines.push(
        "",
        ...wrap(
          `${result.status} · ${result.agents.map(agentLabel).join(", ")}`,
          resultPaint,
        ),
        ...(result.destination ? wrap(result.destination, plain) : []),
        ...wrap(
          addAgentResultMessage(state.installation.skill.name, result),
          style.muted,
        ),
      );
    }
    return lines;
  }
  const scope = state.installation.scope;
  lines.push(
    ...wrap(
      `Selected: ${state.plan.selectedAgents.map(agentLabel).join(", ")}`,
      plain,
    ),
    ...wrap(
      `Scope: ${scope.kind === "workspace" ? scope.workspacePath : scope.kind}`,
      plain,
    ),
    ...wrap(`Source: ${state.installation.location.path}`, plain),
  );
  if (state.plan.block)
    lines.push(...wrap(`Blocked: ${state.plan.block}`, style.error));
  for (const item of state.plan.destinations)
    lines.push(
      "",
      ...wrap(
        `${item.action === "link" ? "Create link" : item.action} · ${item.agents.map(agentLabel).join(", ") || agentLabel(item.agent)}`,
        item.action === "blocked" ? style.error : plain,
      ),
      ...wrap(item.destination ?? "Destination unavailable", plain),
      ...item.directories.flatMap((path) =>
        wrap(`Create directory: ${path}`, style.muted),
      ),
      ...(item.reason ? wrap(item.reason, style.muted) : []),
    );
  return lines;
}

function agentReviewFooterLines(
  state: TuiAgentReviewState,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const choose = (
    variants: readonly (readonly (readonly [key: string, label: string])[])[],
  ) => {
    const plainText = (parts: readonly (readonly [string, string])[]) =>
      parts.map(([key, label]) => key + " " + label).join(" · ");
    const fitting =
      variants.find((parts) => plainText(parts).length <= width) ??
      variants.at(-1)!;
    return keyHints(fitting, width, style);
  };
  if (state.stage === "result")
    return [
      choose([
        [
          ["Esc", "refreshes Inventory"],
          ["q", "quits"],
        ],
        [["Esc", "refreshes Inventory"]],
        [["Esc", "Inventory"]],
      ]),
    ];
  if (state.plan.block)
    return [
      choose([
        [
          ["Esc", "back"],
          ["q", "quit"],
        ],
      ]),
    ];
  return [
    choose([
      [
        ["y", "confirm"],
        ["Esc", "back"],
        ["q", "quit"],
      ],
      [
        ["y", "confirm"],
        ["Esc", "back"],
      ],
      [
        ["y", "yes"],
        ["Esc", "back"],
      ],
    ]),
  ];
}

function renderAddAgent(state: TuiAddAgentState, theme: TuiTheme): string {
  const style = createPaint(theme);
  if (state.stage === "selection") return renderAgentSearch(state, style);
  if (state.stage === "execution") {
    const viewport = state.browse.model.viewport;
    const width = Math.max(1, viewport.columns - 1);
    return `${[
      ...styledRow(
        width,
        style.title,
        `Lampwright - Adding agents · ${state.installation.skill.name}`,
      ),
      "",
      ...styledRow(width, style.info, "Applying and verifying agent links…"),
      ...styledRow(
        width,
        style.muted,
        "The final Inventory scan and verification must finish before results appear.",
      ),
    ]
      .slice(0, Math.max(0, viewport.rows - 1))
      .map((line) => fit(line, width))
      .join("\n")}\n`;
  }
  return renderReview(state, style);
}

function renderAddAgentInstallation(
  state: TuiAddAgentInstallationState,
  theme: TuiTheme,
): string {
  const style = createPaint(theme);
  const viewport = state.browse.model.viewport;
  const options = (width: number) =>
    state.installations.map((item, index) => {
      const focused = index === state.index;
      return wrapPlanLine(
        `${focused ? "›" : " "} ${item.scope.kind}  ${item.location.path}`,
        width,
      ).map((line) =>
        focused ? style.focus(fit(line, width)) : fit(line, width),
      );
    });
  const initialWidth = modalContentWidth(viewport, 70);
  const preferred = options(initialWidth);
  const count = preferred.reduce((n, block) => n + block.length, 0);
  const surface = modalSurface(viewport, 70, Math.min(18, count));
  const inner = surface.width;
  const height = Math.max(1, surface.bodyRows);
  const blocks = surface.kind === "pane" ? options(inner) : preferred;
  const lines = blocks.flat();
  const focusedLine = blocks
    .slice(0, state.index)
    .reduce((sum, block) => sum + block.length, 0);
  const offset = Math.max(
    0,
    Math.min(
      lines.length - height,
      focusedLine -
        Math.max(
          0,
          Math.floor((height - (blocks[state.index]?.length ?? 1)) / 2),
        ),
    ),
  );
  const title = `Choose an Installation — ${state.installations[state.index]!.skill.name}`;
  const hint =
    [
      "↑↓ choose Installation · enter choose agent · esc cancel",
      "enter choose agent · esc cancel",
      "enter use · esc back",
      "enter · esc",
    ].find((label) => label.length <= inner) ?? "esc";
  const body = lines.slice(offset, offset + height);
  const frame =
    surface.kind === "overlay"
      ? overlayPanel(
          dimFrame(browseFrame(state.browse, theme), theme),
          viewport,
          title,
          body,
          hint,
          inner,
          style,
        )!
      : fullPaneLines(title, body, hint, viewport, style);
  return frame.join("\n") + "\n";
}

/**
 * The picker floats over the browse view, which is drawn with the highlighted
 * theme: the view itself is the preview. A theme with a problem keeps the
 * previous theme and names the cause.
 */
function renderThemePicker(
  state: Extract<TuiState, { screen: "theme" }>,
  theme: TuiTheme,
): string {
  const style = createPaint(theme);
  const viewport = state.browse.model.viewport;
  const choice = state.choices[state.index];
  const label = (item: (typeof state.choices)[number]): string =>
    `${item.name}${item.source === "custom" ? "  custom" : ""}${item.problem === null ? "" : "  not usable"}`;
  const preferredWidth = Math.max(
    48,
    ...state.choices.map((item) => [...label(item)].length + 2),
    [...(state.notice ?? choice?.problem ?? "")].length,
  );
  const preferredListRows = Math.max(1, Math.min(18, state.choices.length));
  const surface = modalSurface(viewport, preferredWidth, preferredListRows + 2);
  const inner = surface.width;
  const listRows =
    surface.kind === "overlay"
      ? preferredListRows
      : Math.max(1, Math.min(state.choices.length, surface.bodyRows - 1));
  const offset = Math.min(
    Math.max(0, state.index - Math.floor(listRows / 2)),
    Math.max(0, state.choices.length - listRows),
  );
  const rows = state.choices
    .slice(offset, offset + listRows)
    .map((item, position) => {
      const index = offset + position;
      const text = fit(
        `${index === state.index ? "›" : " "} ${label(item)}`,
        inner,
      );
      return index === state.index
        ? style.focus(text)
        : item.problem === null
          ? text
          : style.muted(text);
    });
  const message =
    state.notice !== null
      ? style.warning(fit(state.notice, inner))
      : choice === undefined
        ? ""
        : choice.problem !== null
          ? style.error(fit(choice.problem, inner))
          : style.muted(
              fit(
                choice.source === "built-in"
                  ? "Built-in theme"
                  : (choice.path ?? choice.name),
                inner,
              ),
            );
  const body = [
    ...rows,
    ...(message
      ? [...(surface.kind === "overlay" && rows.length ? [""] : []), message]
      : []),
  ];
  if (!body.length) body.push(style.muted("No themes available."));
  const hint =
    [
      "↑↓ preview · enter use and save · esc cancel",
      "enter use · esc cancel",
      "enter use · esc",
      "esc cancel",
    ].find((text) => text.length <= inner) ?? "esc";
  const lines =
    surface.kind === "overlay"
      ? overlayPanel(
          browseFrame(state.browse, theme),
          viewport,
          "Theme",
          body,
          hint,
          inner,
          style,
        )!
      : fullPaneLines("Theme", body, hint, viewport, style);
  return `${lines.join("\n")}\n`;
}

function exportControls(state: TuiExportState, width: number) {
  const action =
    state.stage === "path"
      ? "Enter review"
      : state.stage === "confirm"
        ? state.preview.approvalId
          ? "r replace file"
          : "y save file"
        : "a " +
          (state.request.select === "all" ? "Checked" : "All") +
          " · s scope" +
          (state.preview.yaml ? " · Enter path" : "");
  return wrapPlanLine(action + " · Esc cancel", width, "words");
}

function exportReview(state: TuiExportState, style: TuiPaint) {
  const width = state.browse.model.viewport.columns - 1;
  const { stage, preview } = state;
  const lines =
    stage === "path"
      ? ["Export Catalog", "Enter the YAML file path."]
      : exportLines(state);
  if (stage === "confirm")
    lines.unshift(
      preview.approvalId ? "Replace existing file?" : "Save Catalog?",
      terminalText(preview.output.path),
      "",
    );
  if (state.notice) lines.splice(1, 0, state.notice);
  const body = lines.flatMap((line, i) =>
    wrapPlanLine(line, width).map(
      i === 0 ? style.title : line === state.notice ? style.error : style.info,
    ),
  );
  const footer = exportControls(state, width).map(style.muted);
  if (stage === "path")
    footer.unshift(style.title([...(state.path + "▏")].slice(-width).join("")));
  return { body, footer, label: "export" };
}

/** Only content and range labels vary between the review and result screens. */
function reviewContent(state: ReviewState, style: TuiPaint) {
  switch (state.screen) {
    case "catalog-review":
      return {
        body: state.lines.flatMap((line, i) =>
          wrapPlanLine(line, state.browse.model.viewport.columns - 1).map(
            i === 0 ? style.title : plain,
          ),
        ),
        footer: wrapPlanLine(
          importControls(state),
          state.browse.model.viewport.columns - 1,
          "words",
        ).map(style.muted),
        label: state.stage,
      };
    case "catalog-export":
      return exportReview(state, style);
    case "plan":
      return {
        body: planBodyLines(state, style),
        footer: planFooterLines(state, style),
        label: "review",
      };
    case "report":
      return {
        body: reportBodyLines(state, style),
        footer: reportFooterLines(state, style),
        label: "report",
      };
    case "trash-review":
      return {
        body: trashReviewBodyLines(state, style),
        footer: trashReviewFooterLines(state, style),
        label: "review",
      };
    case "trash-report":
      return {
        body: trashReportBodyLines(state, style),
        footer: trashReportFooterLines(state, style),
        label: "result",
      };
    case "add-agent":
      return {
        body: agentReviewBodyLines(state, style),
        footer: agentReviewFooterLines(state, style),
        label: state.stage === "result" ? "result" : "review",
      };
    case "availability-plan":
      return {
        body: availabilityPlanBodyLines(state, style),
        footer: availabilityPlanFooterLines(state, style),
        label: "review",
      };
    case "availability-report":
      return {
        body: availabilityReportBodyLines(state, style),
        footer: [
          style.muted(
            "d technical details · Esc returns to the previous view · q quits",
          ),
        ],
        label: "report",
      };
    case "update-plan":
      return {
        body: updatePlanBodyLines(state, style),
        footer: updateFooter(state, style),
        label: "review",
      };
    case "update-report":
      return {
        body: updateReportBodyLines(state, style),
        footer: updateFooter(state, style),
        label: "report",
      };
  }
}

export function reviewScrollMetrics(state: ReviewState): ReviewMetrics {
  if (resizeOnlyViewport(state)) return { pageRows: 0, maximumOffset: 0 };
  const { body, footer } = reviewContent(state, createPaint(plainTuiTheme));
  return scrollMetricsFor(
    state.browse.model.viewport,
    body.length,
    footer.length,
  );
}

function renderReview(state: ReviewState, style: TuiPaint): string {
  const { body, footer, label } = reviewContent(state, style);
  const viewport = state.browse.model.viewport;
  const metrics = scrollMetricsFor(viewport, body.length, footer.length);
  const offset = reviewOffset(state.scrollOffset, metrics);
  const visible = body.slice(offset, offset + metrics.pageRows);
  if (metrics.maximumOffset) {
    const range = `${label} ${String(offset + 1)}-${String(offset + visible.length)}/${String(body.length)}  ↑↓ PgUp PgDn scroll`;
    visible.push(
      state.screen === "plan" || state.screen === "report"
        ? style.muted(range)
        : range,
    );
  }
  return (
    [...visible, ...footer]
      .slice(0, Math.max(0, viewport.rows - 1))
      .map((line) => fit(line, viewport.columns - 1))
      .join("\n") + "\n"
  );
}

function trashReviewBodyLines(
  state: Extract<TuiState, { screen: "trash-review" }>,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const entries = new Map(
    state.operation.entries.map((entry) => [entry.id, entry]),
  );
  const restore =
    state.kind === "restore"
      ? (state.preview as import("../quarantine/types.js").RestoreOperationPreview)
      : null;
  const lines = [
    style.title(
      `Lampwright — ${state.kind === "restore" ? "Restore review" : "Permanent purge review"}`,
    ),
    "",
    ...styledRow(width, style.active, state.operation.displayNames.join(", ")),
    ...wrapPlanLine(
      `${String(state.operation.entries.length)} item(s) · expires ${state.operation.expiresAt}`,
      width,
    ),
    state.kind === "purge"
      ? style.warning("Permanent purge cannot be undone.")
      : restore?.status === "blocked"
        ? style.error("Known conflicts block this whole restore.")
        : style.success(
            "Every item will be restored without overwriting destinations.",
          ),
    "",
    ...state.preview.entries.flatMap((preview) => {
      const entry = entries.get(preview.entryId);
      const location =
        entry?.originalLocation.path ?? "an unavailable original location";
      if (preview.status === "would-restore")
        return styledRow(width, style.success, `✓ Restore ${location}`);
      if (preview.status === "would-purge")
        return styledRow(
          width,
          style.warning,
          `! Permanently delete recoverable content from ${location}`,
        );
      return styledRow(
        width,
        style.error,
        `! ${location}: ${preview.reason.replaceAll("-", " ")}`,
      );
    }),
  ];
  if (state.technicalDetails)
    lines.push(
      "",
      ...styledRow(width, style.muted, `Operation ID: ${state.operation.id}`),
      ...state.preview.entries.flatMap((preview) =>
        styledRow(width, style.muted, `Entry ID: ${preview.entryId}`),
      ),
    );
  return lines;
}

function trashReviewFooterLines(
  state: Extract<TuiState, { screen: "trash-review" }>,
  style: TuiPaint,
): readonly string[] {
  const blocked =
    state.kind === "restore" &&
    (state.preview as import("../quarantine/types.js").RestoreOperationPreview)
      .status === "blocked";
  return [
    state.message === null
      ? blocked
        ? style.error("Blocked — Esc returns to Trash.")
        : style.muted(
            "y confirm · d technical details · Esc returns to Trash · q quits",
          )
      : style.error(state.message),
  ];
}

function trashReportBodyLines(
  state: Extract<TuiState, { screen: "trash-report" }>,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const entries = new Map(
    state.operation.entries.map((entry) => [entry.id, entry]),
  );
  const status =
    state.kind === "restore"
      ? (
          state.result as import("../quarantine/types.js").RestoreOperationResult
        ).status
      : state.result.entries.every((entry) => entry.status === "purged")
        ? "purged"
        : state.result.entries.some((entry) => entry.status === "purged")
          ? "partial"
          : "blocked";
  const heading =
    state.kind === "restore"
      ? status === "restored"
        ? "Restored"
        : status === "partial"
          ? "Restored with concerns"
          : "Could not restore"
      : status === "purged"
        ? "Permanently purged"
        : status === "partial"
          ? "Permanently purged with concerns"
          : "Could not permanently purge";
  const lines = [
    style.title("Lampwright — Trash result"),
    "",
    status === "restored" || status === "purged"
      ? style.success(heading)
      : style.warning(heading),
    ...state.result.entries.flatMap((result) => {
      const location =
        entries.get(result.entryId)?.originalLocation.path ??
        "an unavailable original location";
      if (result.status === "restored")
        return styledRow(width, style.success, `✓ Restored ${location}`);
      if (result.status === "purged")
        return styledRow(
          width,
          style.success,
          `✓ Permanently purged ${location}`,
        );
      if (result.status === "not-attempted")
        return styledRow(
          width,
          style.warning,
          `– Did not restore ${location}: ${result.reason.replaceAll("-", " ")}`,
        );
      return styledRow(
        width,
        style.error,
        `! ${location}: ${result.reason.replaceAll("-", " ")}`,
      );
    }),
  ];
  if (state.technicalDetails)
    lines.push(
      "",
      ...styledRow(width, style.muted, `Operation ID: ${state.operation.id}`),
      ...state.result.entries.flatMap((entry) =>
        styledRow(width, style.muted, `Entry ID: ${entry.entryId}`),
      ),
    );
  return lines;
}

function trashReportFooterLines(
  state: Extract<TuiState, { screen: "trash-report" }>,
  style: TuiPaint,
): readonly string[] {
  return [style.muted("d technical details · Esc returns to Trash · q quits")];
}

function suspensionPaths(
  action: Exclude<
    TuiAvailabilityPlanState["plan"]["actions"][number],
    { kind: "native-control" }
  >,
) {
  if (action.kind === "suspended-enable")
    return action.entry.schemaVersion === 1
      ? [action.entry.originalLocation.path]
      : action.entry.artifacts.map((item) => item.originalLocation.path);
  return "artifacts" in action.request
    ? action.request.artifacts.map((item) => item.location.path)
    : [action.request.location.path];
}

function availabilityPlanBodyLines(
  state: TuiAvailabilityPlanState,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const operation = state.plan.intent.operation;
  const lines: string[] = [
    style.title(`Lampwright — Review ${operation}`),
    "",
    style.title(
      `${operation === "disable" ? "Disable" : "Enable"} ${state.label}?`,
    ),
    state.plan.blocks.length === 0
      ? style.success(`READY TO ${operation.toUpperCase()}`)
      : style.error(`CANNOT ${operation.toUpperCase()}`),
    "",
  ];
  const add = (paint: typeof plain, text: string) =>
    lines.push(...wrapPlanLine(text, width).map(paint));

  const ordinaryActionGroups = consecutiveGroups(
    state.plan.actions,
    (action) =>
      action.kind === "suspended-disable"
        ? JSON.stringify(action.request.ownership)
        : null,
  );
  for (const actions of ordinaryActionGroups) {
    const action = actions[0]!;
    if (actions.length > 1 && action.kind === "suspended-disable") {
      const artifactCount = actions.reduce(
        (sum, item) =>
          sum +
          (item.kind === "suspended-disable"
            ? suspensionPaths(item).length
            : 0),
        0,
      );
      add(
        style.active,
        `Suspended: move ${String(actions.length)} selected Skills (${String(artifactCount)} artifacts) to non-expiring Disabled Storage as separate recoverable operations.`,
      );
      if (action.request.ownership.kind === "manager")
        add(
          style.warning,
          "Manager records remain unchanged. Running the Manager may recreate displaced artifacts and block Enable until those conflicts are resolved.",
        );
      continue;
    }
    if (action.kind === "native-control") {
      const harnesses = [
        ...new Set(action.effects.map((effect) => effect.harnessId)),
      ].sort();
      const pluginEffects = action.effects.filter(
        (effect) => "pluginBoundaryId" in effect,
      );
      if (pluginEffects.length > 0) {
        const boundaryIds = new Set(
          pluginEffects.map((effect) => effect.pluginBoundaryId),
        );
        const plugins = state.browse.inventory.plugins.filter((plugin) =>
          boundaryIds.has(plugin.id),
        );
        const ownedSkills = new Set(
          plugins.flatMap((plugin) =>
            plugin.installationIds.flatMap((id) => {
              const installation = state.browse.inventory.installations.find(
                (candidate) => candidate.id === id,
              );
              return installation === undefined
                ? []
                : [installation.skill.name];
            }),
          ),
        );
        const resources = plugins.reduce(
          (total, plugin) => total + plugin.resources.length,
          0,
        );
        add(
          style.active,
          `Native Plugin: ${operation} ${plugins.map((plugin) => plugin.pluginId).join(", ")} in ${harnesses.map(agentLabel).join(", ")} by changing harness configuration. ${String(ownedSkills.size)} owned Skill${ownedSkills.size === 1 ? "" : "s"} and ${String(resources)} other known resource${resources === 1 ? "" : "s"} remain installed and change availability together.`,
        );
        for (const check of state.plan.verificationChecks) {
          if (
            check.kind === "plugin-state" &&
            check.bundle &&
            check.actionId === action.id
          )
            add(
              style.muted,
              terminalText(
                check.bundle.scope +
                  " · " +
                  check.bundle.root +
                  " · " +
                  check.bundle.resources.join(", "),
              ),
            );
        }
        if (pluginEffects.length === action.effects.length) continue;
      }
      const skills = [
        ...new Set(
          action.effects.flatMap((effect) =>
            "installationId" in effect
              ? [
                  state.browse.inventory.installations.find(
                    (installation) => installation.id === effect.installationId,
                  )?.skill.name ?? effect.installationId,
                ]
              : [],
          ),
        ),
      ].sort();
      add(
        style.active,
        `Native: ${operation === "disable" ? "hide" : "show"} ${skills.join(", ")} ${operation === "disable" ? "from" : "in"} ${harnesses.map(agentLabel).join(", ")} by changing harness configuration; the Skill remains installed.`,
      );
    } else if (action.kind === "suspended-disable") {
      const paths = suspensionPaths(action);
      const manager = action.request.ownership.kind === "manager";
      add(
        style.active,
        `Suspended: move ${action.request.operation.displayNames.join(", ")} (${String(paths.length)} artifact${paths.length === 1 ? "" : "s"}) to non-expiring Disabled Storage. It does not enter Trash and can be restored to ${paths.join(", ")}.`,
      );
      if (manager)
        add(
          style.warning,
          "Manager records remain unchanged. Running the Manager may recreate a displaced artifact and block Enable until that conflict is resolved.",
        );
    } else {
      const paths = suspensionPaths(action);
      add(
        style.active,
        `Suspended: restore ${action.entry.operation.displayNames.join(", ")} from Disabled Storage to ${String(paths.length)} exact original path${paths.length === 1 ? "" : "s"} without overwriting anything. This enables ${[...new Set(action.entry.harnessExposures.map((x) => x.harnessId))].sort().map(agentLabel).join(", ") || "its recorded harnesses"}.`,
      );
    }
  }

  const reasonFor = (block: (typeof state.plan.blocks)[number]) =>
    "reason" in block ? block.reason : block.dependency.reason;
  for (const group of groupValues(
    state.plan.blocks,
    (block) => block.kind + "\u0000" + reasonFor(block),
  )) {
    const first = group[0];
    add(
      style.error,
      `Blocked (${first.kind}, ${countLabel(group.length, "block occurrence")}): ${reasonFor(first)}`,
    );
  }
  for (const warning of state.plan.warnings)
    add(style.warning, `Warning: ${warning.reference.evidence}`);
  if (state.technicalDetails) {
    const technical = (value: string): void => {
      add(style.muted, value);
    };
    lines.push("");
    technical(`Plan ID: ${state.plan.id}`);
    technical(`Inventory ID: ${state.plan.inventoryId}`);
    technical(`Created: ${state.plan.createdAt}`);
    for (const target of state.plan.targets)
      technical(`Target: ${JSON.stringify(target)}`);
    for (const id of state.plan.disabledEntryIds)
      technical(`Disabled entry ID: ${id}`);
    for (const block of state.plan.blocks)
      technical(`Block ${block.kind}: ${JSON.stringify(block)}`);
    for (const action of state.plan.actions) {
      technical(`Action ${action.id}: ${action.kind}`);
      technical(`  Targets: ${JSON.stringify(action.targets)}`);
      technical(`  Depends on: ${action.dependsOn.join(", ") || "none"}`);
      technical(`  Approvals: ${JSON.stringify(action.approvals)}`);
      if (action.kind === "native-control") {
        for (const effect of action.effects)
          technical(
            `  Effect: ${"installationId" in effect ? effect.installationId : effect.pluginBoundaryId} · ${effect.harnessId} · ${effect.operation}`,
          );
        for (const mutation of action.mutations)
          technical(
            `  Config: ${mutation.path} · ${mutation.format} · ${mutation.documentScope} · preimage ${mutation.expectedPreimageHash?.digest ?? "absent"}`,
          );
      } else {
        const restoring = action.kind === "suspended-enable";
        if (restoring) technical("  Disabled entry ID: " + action.entry.id);
        for (const path of suspensionPaths(action))
          technical(
            (restoring ? "  Stored path: " : "  Original path: ") + path,
          );
      }
    }
    for (const check of state.plan.verificationChecks) {
      technical(`Check ${check.id}: ${check.kind}`);
      technical(`  Target: ${JSON.stringify(check.target)}`);
      technical(`  Action: ${check.actionId ?? "none"}`);
    }
  }
  return lines;
}

function availabilityPlanFooterLines(
  state: TuiAvailabilityPlanState,
  style: TuiPaint,
): readonly string[] {
  if (state.plan.blocks.some((block) => !block.overridable))
    return [style.error("Blocked — Esc returns without changing anything.")];
  if (state.plan.blocks.length > 0)
    return [
      style.muted(
        "f force dependency risks · d technical details · Esc back · q quit",
      ),
    ];
  return [style.muted("y confirm · d technical details · Esc back · q quit")];
}

export function availabilityPlanScrollMetrics(
  state: TuiAvailabilityPlanState,
): ReviewMetrics {
  return reviewScrollMetrics(state);
}

function renderAvailabilityExecuting(
  state: Extract<TuiState, { screen: "availability-executing" }>,
  style: TuiPaint,
): string {
  const verb =
    state.plan.intent.operation === "disable" ? "Disabling" : "Enabling";
  return `${style.title(`Lampwright — ${verb}`)}\n\n${style.info(`${verb} ${state.label}…`)}\n${style.muted(`${String(state.plan.targets.length)} approved target(s) · ${String(state.plan.actions.length)} approved action(s)`)}\n${style.muted("The final scan and verification must finish before results appear.")}\n`;
}

function availabilityReportBodyLines(
  state: TuiAvailabilityReportState,
  style: TuiPaint,
): readonly string[] {
  const width = reviewWidth(state);
  const lines: string[] = [
    style.title("Lampwright — Availability result"),
    "",
    state.report.status === "succeeded"
      ? style.success(`${state.label}: completed`)
      : state.report.status === "partial"
        ? style.warning(`${state.label}: completed only in part`)
        : style.error(`${state.label}: ${state.report.status}`),
    "",
  ];
  const add = (paint: typeof plain, text: string) =>
    lines.push(...wrapPlanLine(text, width).map(paint));

  for (const result of state.report.targetResults)
    lines.push(
      ...wrapPlanLine(
        `${result.status === "enabled" || result.status === "disabled" ? "✓" : "!"} ${availabilityTargetLabel(state, result.target)}: ${result.status}${result.reason === null ? "" : ` — ${result.reason}`}`,
        width,
      ).map(
        result.status === "enabled" || result.status === "disabled"
          ? style.success
          : style.warning,
      ),
    );
  for (const result of state.report.actionResults) {
    if (result.status !== "failed") continue;
    add(style.error, `Action failed: ${result.error.message}`);
  }
  for (const result of state.report.verificationResults) {
    if (result.status !== "failed") continue;
    add(style.error, `Verification failed: ${result.error.message}`);
  }
  if (state.technicalDetails) {
    const technical = (value: string): void => {
      add(style.muted, value);
    };
    lines.push(
      "",
      style.muted(`Plan ID: ${state.report.planId}`),
      style.muted(`Inventory ID: ${state.report.inventoryId}`),
      style.muted(
        `Final Inventory ID: ${state.report.finalInventoryId ?? "unavailable"}`,
      ),
      style.muted(`Started: ${state.report.startedAt}`),
      style.muted(`Completed: ${state.report.completedAt}`),
    );
    for (const result of state.report.actionResults) {
      technical(`Action ${result.actionId}: ${result.status}`);
      if (result.status === "failed")
        technical(
          `Raw error ${result.error.code}: ${result.error.message} ${JSON.stringify(result.error.details)}`,
        );
    }
    for (const result of state.report.verificationResults) {
      technical(`Check ${result.checkId}: ${result.status}`);
      if (result.status === "failed")
        technical(
          `Raw error ${result.error.code}: ${result.error.message} ${JSON.stringify(result.error.details)}`,
        );
    }
    if (state.report.rescanError !== null)
      technical(
        `Rescan error ${state.report.rescanError.code}: ${state.report.rescanError.message} ${JSON.stringify(state.report.rescanError.details)}`,
      );
  }
  return lines;
}

function availabilityTargetLabel(
  state: TuiAvailabilityReportState,
  target: import("../availability/types.js").AvailabilityTarget,
): string {
  if (target.kind === "installation") {
    const installation = state.browse.inventory.installations.find(
      (x) => x.id === target.installationId,
    );
    if (installation === undefined) {
      const stored = state.browse.disabledEntries?.find((entry) =>
        entry.installationIds.includes(target.installationId),
      );
      return stored?.operation.displayNames.join(", ") ?? target.installationId;
    }
    const harnesses = installation.harnessExposures
      .map((exposure) => exposure.harnessId)
      .sort();
    return `${installation.skill.name}${harnesses.length === 0 ? "" : ` (${harnesses.map(agentLabel).join(", ")})`}`;
  }
  if (target.kind === "logical-skill")
    return (
      state.browse.inventory.logicalSkills.find(
        (x) => x.id === target.logicalSkillId,
      )?.skill.name ?? target.logicalSkillId
    );
  if (target.kind === "plugin") {
    const plugin = state.browse.inventory.plugins.find(
      (x) => x.id === target.pluginBoundaryId,
    );
    return plugin === undefined
      ? target.pluginBoundaryId
      : `${plugin.pluginId} (${plugin.exposedTo.map(agentLabel).join(", ")})`;
  }
  return (
    state.browse.inventory.groups.find((x) => x.id === target.groupId)?.label ??
    target.groupId
  );
}

export function availabilityReportScrollMetrics(
  state: TuiAvailabilityReportState,
): ReviewMetrics {
  return reviewScrollMetrics(state);
}

function updatePlanBodyLines(
  state: TuiUpdatePlanState,
  style: TuiPaint,
): readonly string[] {
  const { plan } = state;
  const review = reviewedCommands(plan);
  const width = reviewWidth(state);
  const muted = (...rows: string[]) => styledRow(width, style.muted, ...rows);
  const lines: string[] = [
    style.title(`Lampwright - Update ${state.label}`),
    "",
  ];

  const section = (
    title: string,
    rows: readonly string[],
    paint = style.muted,
  ) => lines.push(...reviewSection(style.title(title), rows, width, paint));
  section(
    "Why Update cannot run",
    groupUpdateBlocks(plan.blocks).map(
      (group) => "! " + describeUpdateBlockGroup(group),
    ),
    style.error,
  );
  section(
    "Review these warnings",
    groupUpdateWarnings(plan.warnings).map(
      (group) => "! " + describeUpdateWarningGroup(group, state),
    ),
    style.warning,
  );
  section(
    "Planned updates",
    groupUpdateActions(plan.actions, plan.warnings).flatMap((group) =>
      updateActionGroupLines(group, state, review),
    ),
  );
  section(
    "Before update",
    displayedApprovals(plan.actions)
      .filter((approval) => approval.kind === "package-trust")
      .map((approval) => "• " + describeUpdateApproval(approval)),
  );
  section(
    "After the update",
    groupUpdateVerificationChecks(plan.verificationChecks).flatMap((group) =>
      updateVerificationGroupLines(group, state, state.technicalDetails),
    ),
  );
  lines.push(
    ...styledRow(
      width,
      style.warning,
      "Lampwright cannot undo this update for you.",
    ),
  );
  if (state.technicalDetails) {
    lines.push(
      "",
      style.title("Exact Update evidence"),
      ...muted(`Plan ID: ${plan.id}`),
      ...muted(`Inventory ID: ${plan.inventoryId}`),
      ...muted(`Target: ${describeUpdateTarget(plan.intent.target)}`),
    );

    section(
      "Exact blocks",
      plan.blocks.map((block) => "• " + JSON.stringify(block)),
    );
    section(
      "Exact warnings",
      plan.warnings.map((warning) => "• " + JSON.stringify(warning)),
    );
    for (const action of plan.actions) {
      const hasPerCopyChecks =
        review.commands.get(action.id)!.copies.length > 0;

      section("Action ID: " + action.id, [
        ...updateActionLines(action),
        ...action.selectedInstallations.flatMap((installation) => [
          `• Selected Installation ID: ${installation.id}`,
          `  Location: ${installation.location.path}`,
          `  Canonical path: ${installation.location.canonicalPath}`,
          `  Artifact type: ${JSON.stringify(installation.location.artifactType)}`,
          `  Strong identity: ${JSON.stringify(installation.strongEvidence)}`,
          `  Lifecycle facts: ${JSON.stringify(installation.lifecycle)}`,
        ]),
        ...(hasPerCopyChecks ? [] : updateEvidenceLines(action)),
      ]);
    }
    for (const check of plan.verificationChecks)
      section("Check ID: " + check.id, [
        `• Action ID: ${check.actionId}`,
        `• Target: ${describeUpdateTarget(check.target)}`,
        `• Installation ID: ${check.installationId ?? "none"}`,
        `• Plugin boundary ID: ${check.pluginBoundaryId ?? "none"}`,
        `• Strong identity: ${JSON.stringify(check.identity)}`,
        `• Source: ${JSON.stringify(check.source)}`,
        `• Ref: ${check.ref ?? "none"}`,
        `• Scope: ${JSON.stringify(check.scope)}`,
        `• Owner: ${JSON.stringify(check.owner)}`,
        `• Current revision: ${check.currentRevision.map(describeUpdateRevision).join(" · ")}`,
        ...describeUpdateAvailabilityExpectation(
          check.availabilityExpectation,
          true,
        ),
        ...(check.pluginMember ? updateEvidenceLines(check.pluginMember) : []),
      ]);
  }
  return lines;
}

interface UpdateActionGroup {
  readonly actions: readonly [UpdateAction, ...UpdateAction[]];
}

interface UpdateWarningGroup {
  readonly warnings: readonly [UpdateWarning, ...UpdateWarning[]];
}

interface UpdateBlockGroup {
  readonly blocks: readonly [UpdateBlock, ...UpdateBlock[]];
}

type UpdateVerificationCheck =
  TuiUpdatePlanState["plan"]["verificationChecks"][number];

interface UpdateVerificationGroup {
  readonly checks: readonly [
    UpdateVerificationCheck,
    ...UpdateVerificationCheck[],
  ];
}

function affectedUpdateInstallationIds(
  actions: readonly UpdateAction[],
): readonly string[] {
  return [
    ...new Set(actions.flatMap((action) => action.affectedInstallationIds)),
  ];
}

function affectedUpdateSkillCount(
  state: TuiUpdatePlanState,
  actions = state.plan.actions,
): number {
  const target = state.plan.intent.target;
  if (target.kind === "plugin") return 1;
  const fromActions = affectedUpdateInstallationIds(actions);
  if (fromActions.length > 0)
    return affectedSkillCountForInstallationIds(state, fromActions);
  if (target.kind === "installation") return 1;
  if (target.kind === "source-group")
    return affectedSkillCountForInstallationIds(
      state,
      state.browse.inventory.groups.find((group) => group.id === target.groupId)
        ?.installationIds ?? [],
    );
  return 1;
}

function affectedSkillCountForInstallationIds(
  state: TuiUpdatePlanState,
  installationIds: readonly string[],
): number {
  const installationToSkill: ReadonlyMap<string, string> = new Map(
    state.browse.inventory.logicalSkills.flatMap((skill) =>
      skill.installationIds.map(
        (installationId) => [installationId, skill.id] as const,
      ),
    ),
  );
  return new Set(installationIds.map((id) => installationToSkill.get(id) ?? id))
    .size;
}

function groupValues<Value>(
  values: readonly Value[],
  keyFor: (value: Value) => string,
): readonly (readonly [Value, ...Value[]])[] {
  const groups = new Map<string, [Value, ...Value[]]>();
  for (const value of values) {
    const key = keyFor(value);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [value]);
    else group.push(value);
  }
  return [...groups.values()];
}

function updateRiskKey(
  action: UpdateAction,
  warnings: readonly UpdateWarning[],
): string {
  const actionWarnings = warnings
    .filter((warning) => updateWarningAppliesToAction(warning, action))
    .map((warning) => describeUpdateWarning(warning))
    .sort();
  return JSON.stringify({
    localChanges: action.operation.localChanges,
    packageDownload: action.operation.packageDownload,
    availability: updateAvailabilityKey(action.availabilityExpectation),
    warnings: actionWarnings,
  });
}

function updateWarningAppliesToAction(
  warning: UpdateWarning,
  action: UpdateAction,
): boolean {
  if ("actionId" in warning) return warning.actionId === action.id;
  if (warning.kind === "local-change-unavailable")
    return (
      warning.installationId === null ||
      action.affectedInstallationIds.includes(warning.installationId)
    );
  if (warning.kind === "hard-dependency")
    return action.affectedInstallationIds.includes(
      warning.dependency.dependentInstallationId,
    );
  if (warning.kind === "soft-reference")
    return (
      warning.reference.referringRecord.kind === "finding" ||
      action.affectedInstallationIds.includes(
        warning.reference.referringRecord.installationId,
      )
    );
  return warning.installationIds.some((id) =>
    action.affectedInstallationIds.includes(id),
  );
}

function updateAvailabilityKey(
  expectation: UpdateAction["availabilityExpectation"],
): Readonly<Record<string, unknown>> {
  return {
    harnessStatuses: expectation.harnessStatuses
      .map(({ harnessId, status }) => ({ harnessId, status }))
      .sort((left, right) =>
        `${left.harnessId}\u0000${left.status}`.localeCompare(
          `${right.harnessId}\u0000${right.status}`,
        ),
      ),
    pluginStatus: expectation.pluginStatus,
  };
}

function updateActionGroupKey(
  action: UpdateAction,
  warnings: readonly UpdateWarning[],
): string {
  const operation = action.operation;
  return JSON.stringify({
    targetKind: action.target.kind,
    pluginBoundary: action.selectedPlugin?.id ?? null,
    owner: operation.owner,
    source: operation.source,
    ref: operation.ref,
    scope: operation.scope,
    invocation: updateInvocationPattern(operation),
    trust: operation.trust,
    approvals: action.approvals.filter(
      (approval) => approval.kind !== "confirmation",
    ),
    network: operation.network,
    risk: updateRiskKey(action, warnings),
  });
}

function groupUpdateActions(
  actions: readonly UpdateAction[],
  warnings: readonly UpdateWarning[],
): readonly UpdateActionGroup[] {
  return groupValues(actions, (action) =>
    updateActionGroupKey(action, warnings),
  ).map((group) => ({ actions: group }));
}

function updateActionGroupLines(
  group: UpdateActionGroup,
  state: TuiUpdatePlanState,
  review: ReturnType<typeof reviewedCommands>,
): readonly string[] {
  const action = group.actions[0];
  const operation = action.operation;
  const members = review.commands.get(action.id)!.copies;
  const staging = operation.antigravity
    ? [
        "  Verify the selected source in a private home before the Owner refreshes this copy.",
        ...(operation.antigravity.checkout
          ? [
              terminalText(
                `  Verify ${operation.antigravity.checkout.head} in the published history of ${operation.antigravity.checkout.branch} before replacing the Git clone.`,
              ),
            ]
          : []),
        ...(operation.antigravity.acquisition
          ? ["  git " + operation.antigravity.acquisition.arguments.join(" ")]
          : []),
      ]
    : [];
  if (members.length)
    return [
      ...staging,
      ...members.map((check) =>
        terminalText(
          `• ${check.pluginId} · ${check.pluginMember.agents.map(agentLabel).join(", ")} · ${describeUpdateScope(check.scope, check.pluginMember.ownerScope)} · ${check.source.id}`,
        ),
      ),
      `  ${describeUpdateInvocation(operation.invocation)}`,
      ...(operation.network.kind === "required"
        ? [`  Network: ${operation.network.reason}`]
        : []),
    ];
  if (operation.antigravity)
    return [
      terminalText(
        `• ${operation.externalId} · Antigravity · user · ${operation.source.id}`,
      ),
      ...staging,
      "  " + describeUpdateInvocation(operation.invocation),
      ...(operation.network.kind === "required"
        ? ["  Network: " + operation.network.reason]
        : []),
    ];
  const skillCount = affectedUpdateSkillCount(state, group.actions);
  return [
    action.target.kind === "plugin"
      ? `• Plugin ${action.target.pluginBoundaryId}`
      : `• ${countLabel(skillCount, "skill")} from ${operation.source.id}`,
  ];
}

function displayedApprovals(
  actions: readonly { approvals: readonly ApprovalRequirement[] }[],
): readonly ApprovalRequirement[] {
  const seen = new Set<string>();
  return actions
    .flatMap((action) => action.approvals)
    .filter((approval) => {
      const key = JSON.stringify(approval);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function updateInvocationPattern(
  operation: UpdateAction["operation"],
): UpdateAction["operation"]["invocation"] {
  const replaceSelector = (argument: string): string =>
    argument === operation.externalId ? "…" : argument;
  const invocation = operation.invocation;
  if (invocation.kind === "direct")
    return {
      ...invocation,
      command: {
        ...invocation.command,
        arguments: invocation.command.arguments.map(replaceSelector),
      },
    };
  return {
    ...invocation,
    packageArguments: invocation.packageArguments.map(replaceSelector),
  };
}

function groupUpdateWarnings(
  warnings: readonly UpdateWarning[],
): readonly UpdateWarningGroup[] {
  return groupValues(warnings, describeUpdateWarning).map((group) => ({
    warnings: group,
  }));
}

function describeUpdateWarningGroup(
  group: UpdateWarningGroup,
  state: TuiUpdatePlanState,
): string {
  const description = describeUpdateWarning(group.warnings[0]);
  if (group.warnings.length === 1) return description;
  const actions = state.plan.actions.filter((action) =>
    group.warnings.some((warning) =>
      updateWarningAppliesToAction(warning, action),
    ),
  );
  const target = group.warnings[0].target;
  const count = affectedUpdateSkillCount(state, actions);
  return `${description} — ${countLabel(count, target.kind === "plugin" ? "plugin" : "skill")}`;
}

function groupUpdateBlocks(
  blocks: readonly UpdateBlock[],
): readonly UpdateBlockGroup[] {
  return groupValues(blocks, (block) =>
    JSON.stringify({ kind: block.kind, reason: block.reason }),
  ).map((group) => ({ blocks: group }));
}

function describeUpdateBlockGroup(group: UpdateBlockGroup): string {
  if (group.blocks.length === 1) return describeUpdateBlock(group.blocks[0]);
  const block = group.blocks[0];
  return `${block.kind}: ${block.reason} — ${countLabel(group.blocks.length, "affected boundary")} (not overridable)`;
}

function groupUpdateVerificationChecks(
  checks: readonly UpdateVerificationCheck[],
): readonly UpdateVerificationGroup[] {
  return groupValues(checks, (check) =>
    JSON.stringify({
      targetKind: check.target.kind,
      pluginBoundaryId: check.pluginBoundaryId,
      source: check.source,
      ref: check.ref,
      scope: check.scope,
      owner: check.owner,
      revisionShape: check.currentRevision.map(updateRevisionShape),
      availability: updateAvailabilityKey(check.availabilityExpectation),
    }),
  ).map((group) => ({ checks: group }));
}

function updateRevisionShape(
  revision: UpdateVerificationCheck["currentRevision"][number],
): Readonly<Record<string, unknown>> {
  if (revision.kind === "content-hash")
    return { kind: revision.kind, algorithm: revision.digest.algorithm };
  return { kind: revision.kind, format: revision.format };
}

function updateVerificationGroupLines(
  group: UpdateVerificationGroup,
  state: TuiUpdatePlanState,
  technicalDetails = false,
): readonly string[] {
  const check = group.checks[0];
  if (!technicalDetails) {
    const hasPlugin = group.checks.some(
      (item) => item.pluginBoundaryId !== null,
    );
    const skillCount = affectedSkillCountForInstallationIds(
      state,
      group.checks.flatMap((item) =>
        item.installationId === null ? [] : [item.installationId],
      ),
    );
    return [
      hasPlugin
        ? "• The plugin stays installed, and it keeps its prior on/off setting."
        : `• The same ${skillCount === 1 ? "skill stays" : `${skillCount} skills stay`} installed, and each app keeps its prior on/off setting.`,
    ];
  }
  if (group.checks.length === 1)
    return [
      `• ${describeUpdateTarget(check.target)} keeps its strong identity, Owner, source, ref, Scope, boundary, and availability.`,
      ...describeUpdateAvailabilityExpectation(check.availabilityExpectation),
    ];
  const installationCount = new Set(
    group.checks.flatMap((item) =>
      item.installationId === null ? [] : [item.installationId],
    ),
  ).size;
  return [
    `• ${countLabel(installationCount, "Installation")} will be verified for strong identity, Owner, source, ref, Scope, boundary, and availability.`,
    ...summarizeUpdateAvailability(group.checks),
  ];
}

function summarizeUpdateAvailability(
  checks: readonly UpdateVerificationCheck[],
): readonly string[] {
  const harnesses = checks.flatMap(
    (check) => check.availabilityExpectation.harnessStatuses,
  );
  const statuses = new Map<string, number>();
  for (const harness of harnesses) {
    const key = `${harness.harnessId}\u0000${harness.status}`;
    statuses.set(key, (statuses.get(key) ?? 0) + 1);
  }
  const lines = [...statuses].map(([key, count]) => {
    const [harnessId, status] = key.split("\u0000");
    return `  ${countLabel(count, `${status ?? "recorded"} ${agentLabel(harnessId ?? "Harness")} exposure`)} must remain unchanged.`;
  });
  const pluginStatuses = [
    ...new Set(
      checks.flatMap((check) =>
        check.availabilityExpectation.pluginStatus === null
          ? []
          : [check.availabilityExpectation.pluginStatus],
      ),
    ),
  ];
  lines.push(
    ...pluginStatuses.map((status) => `  Plugin must remain ${status}.`),
  );
  return lines.length === 0
    ? ["  No Harness or Plugin availability state is recorded."]
    : lines;
}

function updateActionLines(action: UpdateAction): readonly string[] {
  const operation = action.operation;
  const owner = describeOwner(operation.owner);
  const network =
    operation.network.kind === "required"
      ? `required — ${operation.network.reason}`
      : "not required by the reviewed operation";
  const packageUse =
    operation.packageDownload.kind === "possible"
      ? `${operation.packageDownload.packageName}@${operation.packageDownload.packageVersion} may download or use a cache`
      : "none";
  return [
    `• Owner: ${owner}`,
    `• Authority: Adapter ${operation.adapterId} · operation ${operation.operationId} · selector ${operation.externalId}`,
    `• Invocation: ${describeUpdateInvocation(operation.invocation)}`,
    `• Source: ${describeSource(operation.source)}`,
    `• Ref: ${operation.ref ?? "not pinned"}`,
    `• Scope: ${describeUpdateScope(operation.scope, undefined, true)}`,
    "• Current local revision evidence:",
    ...operation.currentRevision.map(
      (revision) => `  - ${describeUpdateRevision(revision)}`,
    ),
    "• Affected lifecycle boundary:",
    ...operation.effects.map(
      (effect) =>
        `  - ${effect.kind} ${effect.path} · ${effect.exists ? "present" : "absent"} · ${describeUpdateProtection(effect.protection)}`,
    ),
    `• Network: ${network}`,
    `• Ephemeral package: ${packageUse}`,
    `• Adapter trust: ${operation.trust.kind === "trusted" ? "trusted" : `blocked ${operation.trust.adapterId}:${operation.trust.contentHash}`}`,
    `• Local changes: ${operation.localChanges.kind}${operation.localChanges.kind === "unavailable" ? ` — ${operation.localChanges.reason}` : ` at ${operation.localChanges.path}`}`,
    "• Required approvals:",
    ...action.approvals.map((approval) => `  - ${describeApproval(approval)}`),
  ];
}

function updateEvidenceLines({
  operation,
  selectedPlugin,
}: Pick<UpdateAction, "operation" | "selectedPlugin">): readonly string[] {
  return [
    ...(selectedPlugin
      ? [`• Selected Plugin boundary: ${JSON.stringify(selectedPlugin)}`]
      : []),
    `• Owner record digest: ${operation.ownerRecordDigest.algorithm}:${operation.ownerRecordDigest.digest}`,
    "• Approved verification evidence:",
    ...operation.verifications.map(
      (verification) => `  - ${describeUpdateVerification(verification)}`,
    ),
  ];
}

function updateFooter(
  state: TuiUpdatePlanState | TuiUpdateReportState,
  style: TuiPaint,
): readonly string[] {
  const plan = state.screen === "update-plan";
  if (plan && state.plan.blocks.length)
    return [style.error("Blocked — Esc returns without changing anything.")];
  const hints: [string, string][] = [
    ["d", detailsLabel(state)],
    ["Esc", plan ? "returns to the previous view" : "refreshes Inventory"],
    ["q", "quits"],
  ];
  if (plan) hints.unshift(["y", "update"]);
  const row = keyHints(hints, reviewWidth(state), style);
  return plan ? [row] : ["", row];
}

function keyHints(
  hints: readonly (readonly [string, string])[],
  width: number,
  style: TuiPaint,
) {
  return fitStyledSegments(
    hints.flatMap(([key, label], index) => [
      { text: key, paint: style.title },
      {
        text:
          (label ? " " + label : "") + (index + 1 < hints.length ? " · " : ""),
        paint: style.muted,
      },
    ]),
    width,
    style.muted,
  );
}

export function updatePlanScrollMetrics(
  state: TuiUpdatePlanState,
): ReviewMetrics {
  return reviewScrollMetrics(state);
}

function renderUpdateExecuting(
  state: Extract<TuiState, { screen: "update-executing" }>,
  style: TuiPaint,
): string {
  return `${style.title("Lampwright — Updating")}\n\n${style.info(`Updating ${state.label}…`)}\n${style.muted(`${String(state.plan.actions.length)} approved Owner action(s)`)}\n${style.muted("The final Inventory scan and verification must finish before results appear.")}\n`;
}

function updateReportBodyLines(
  state: TuiUpdateReportState,
  style: TuiPaint,
): readonly string[] {
  const { report } = state;
  const width = reviewWidth(state);
  const { updated, unchanged } = updateCounts(report.verificationResults);
  const targetStatus =
    report.targetResults.length === 1
      ? report.targetResults[0]!.status.replace(
          "partially-updated",
          "partially updated",
        )
      : report.status;
  const muted = (...rows: string[]) => styledRow(width, style.muted, ...rows);
  const lines: string[] = [
    style.title(`Lampwright - Update ${state.label}`),
    "",
    resultPaint(
      report.status,
      style,
    )(
      `${state.label}: ${String(updated)} updated, ${String(unchanged)} unchanged${report.status === "succeeded" ? "" : ` (${targetStatus})`}`,
    ),
  ];
  for (const copy of report.pluginResults ?? [])
    lines.push(
      ...muted(
        `${copy.pluginId} · ${copy.agents.map(agentLabel).join(", ")} · ${describeUpdateScope(copy.scope, copy.ownerScope)}: ${copy.status}${copy.reason ? " — " + copy.reason : ""}`,
      ),
    );
  if (state.technicalDetails)
    lines.push(
      "",
      style.title("Technical details"),
      ...muted(`Plan ID: ${report.planId}`),
      ...muted(`Inventory ID: ${report.inventoryId}`),
      ...muted(
        `Final Inventory ID: ${report.finalInventoryId ?? "unavailable"}`,
      ),
      ...report.actionResults.flatMap((result) =>
        muted(`Action ${result.actionId}: ${result.status}`),
      ),
      ...report.verificationResults.flatMap((result) =>
        muted(`Check ${result.checkId}: ${result.status}`),
      ),
      ...report.targetResults.flatMap((result) =>
        muted(
          `Target ${describeUpdateTarget(result.target)}: ${result.status}${result.reason === null ? "" : ` — ${result.reason}`}`,
        ),
      ),
      ...report.actionResults.flatMap((result) =>
        "error" in result
          ? styledRow(
              width,
              style.error,
              `Action ${result.actionId} error: ${result.error.message}`,
            )
          : "reason" in result
            ? styledRow(
                width,
                style.warning,
                `Action ${result.actionId} reason: ${result.reason}`,
              )
            : [],
      ),
      ...report.verificationResults.flatMap((result) =>
        result.status === "passed"
          ? []
          : wrapPlanLine(
              `Check ${result.checkId}: ${"error" in result ? result.error.message : result.reason}`,
              width,
            ).map(result.status === "failed" ? style.error : style.warning),
      ),
      report.rescanError === null
        ? style.muted("Final Inventory scan completed.")
        : style.error(
            `Final Inventory scan failed: ${report.rescanError.message}`,
          ),
    );
  return lines;
}

export function updateReportScrollMetrics(
  state: TuiUpdateReportState,
): ReviewMetrics {
  return reviewScrollMetrics(state);
}

function describeUpdateBlock(block: UpdateBlock): string {
  return `${block.kind}${block.path === null ? "" : ` at ${block.path}`}: ${block.reason} (not overridable)`;
}

function describeUpdateWarning(warning: UpdateWarning): string {
  if (warning.kind === "package-download")
    return `Lampwright may download ${warning.packageName}@${warning.packageVersion} before the update.`;
  if (warning.kind === "soft-reference")
    return `Soft reference: ${warning.reference.evidence} — Update does not change the reference, so it can become stale`;
  if (warning.kind === "hard-dependency")
    return `Hard dependency: ${warning.dependency.reason} — Lampwright preserves the required action order`;
  if (warning.kind === "plugin-impact")
    return `Plugin impact: Plugin ${warning.pluginId} and ${String(warning.installationIds.length)} owned Installation(s) can change together`;
  if (warning.kind === "local-change-unavailable")
    return "Lampwright cannot check for edits, so this update may overwrite them.";
  return "This update needs internet access.";
}

function describeUpdateInvocation(
  invocation: UpdateAction["operation"]["invocation"],
): string {
  const directory =
    invocation.workingDirectory.kind === "exact"
      ? ` from ${invocation.workingDirectory.path}`
      : " from an isolated temporary directory";
  if (invocation.kind === "direct")
    return `${describeCommand(invocation.command)}${directory}`;
  const use = invocation.packageExecution;
  return `${use.runner} ${use.packageName}@${use.packageVersion} ${invocation.packageArguments.map(quoteArgument).join(" ")}${directory} · approval ${use.adapterHash}`;
}

function describeUpdateScope(
  scope: UpdateAction["operation"]["scope"],
  ownerScope?: string,
  technical = false,
): string {
  if (scope.kind === "workspace")
    return `${ownerScope ?? "workspace"} ${scope.workspacePath}`;
  if (scope.kind === "agent")
    return `agent ${technical ? scope.agentId : agentLabel(scope.agentId)}`;
  return ownerScope ?? scope.kind;
}

function describeUpdateProtection(
  protection: UpdateAction["operation"]["effects"][number]["protection"],
): string {
  return `Git ${protection.git.kind} · System ${protection.system.kind} · filesystem ${protection.filesystem.kind}`;
}

function describeUpdateVerification(
  verification: UpdateAction["operation"]["verifications"][number],
): string {
  if (verification.kind === "command-succeeds")
    return `command succeeds: ${describeCommand(verification.command)} with exit ${verification.successExitCodes.join(", ")}`;
  if (verification.kind === "owner-state-present")
    return `Owner state present: ${verification.externalId}`;
  if (verification.kind === "record-present")
    return `record present: ${verification.format} ${verification.path} ${verification.recordPointer}`;
  if (verification.kind === "revision-manifest-value")
    return `revision manifest value: ${verification.format} ${String(verification.value)} at ${verification.path} ${verification.recordPointer}`;
  if (verification.kind === "revision-content-hash")
    return `revision content hash at ${verification.path}`;
  return `path present: ${verification.path}`;
}

function describeUpdateAvailabilityExpectation(
  expectation: UpdateAction["availabilityExpectation"],
  technical = false,
): readonly string[] {
  const lines = expectation.harnessStatuses.map(
    (item) =>
      `  Harness ${technical ? item.harnessId : agentLabel(item.harnessId)} for Installation ${item.installationId} must remain ${item.status}.`,
  );
  if (expectation.pluginStatus !== null)
    lines.push(`  Plugin must remain ${expectation.pluginStatus}.`);
  return lines.length === 0
    ? ["  No Harness or Plugin availability state is recorded."]
    : lines;
}

function renderResizeNotice(viewport: Viewport, style: TuiPaint): string {
  const rows = Math.max(0, viewport.rows - 1);
  const width = Math.max(0, viewport.columns - 1);
  const lines = [
    ...(rows >= 3 ? [style.title("Lampwright")] : []),
    style.warning("Resize the terminal"),
    style.muted("Esc back · q quit"),
  ];
  return (
    lines
      .slice(0, rows)
      .map((line) => fit(line, width))
      .join("\n") + "\n"
  );
}

function renderExecuting(state: TuiExecutingState, style: TuiPaint): string {
  const width = Math.max(0, state.browse.model.viewport.columns - 1);
  const rows = Math.max(0, state.browse.model.viewport.rows - 1);
  const lines = [
    { text: "Lampwright — Removing", paint: style.title },
    { text: "", paint: style.muted },
    { text: `Removing ${state.label}`, paint: style.active },
    {
      text: `${countLabel(state.plan.targets.length, "approved target")} · ${countLabel(state.plan.actions.length, "approved action")}`,
      paint: style.muted,
    },
    { text: "", paint: style.muted },
    { text: "The approved removal is running.", paint: style.info },
    {
      text: "Verification and the final inventory scan must finish before results appear.",
      paint: style.muted,
    },
  ];
  return `${lines
    .flatMap(({ text, paint }) =>
      wrapPlanLine(text, Math.max(1, width)).map((line) => ({ line, paint })),
    )
    .slice(0, rows)
    .map(({ line, paint }) => paint(fit(line, width)))
    .join("\n")}\n`;
}

function countLabel(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function searchPrompt(
  query: string,
  hint: string,
  width: number,
  style: TuiPaint,
): string {
  return fitStyledSegments(
    [
      { text: "> ", paint: style.title },
      { text: query || hint, paint: query ? style.active : style.muted },
    ],
    width,
    style.muted,
  );
}

interface SearchSurface {
  readonly title: string;
  readonly context: string;
  readonly selectedCount: number;
  readonly selectionLabel: string;
  readonly hints: readonly (readonly [string, string])[];
  readonly query: string;
  readonly placeholder: string;
  readonly index: number;
  readonly scroll: number;
  readonly result: (
    index: number,
  ) => { label: string; marker: string; selected: boolean } | undefined;
  readonly previewTitle: string | undefined;
  readonly preview: readonly string[];
  readonly status: string;
  readonly warning?: boolean;
}

function renderSearchSurface(
  grid: TuiSearchLayout,
  surface: SearchSurface,
  style: TuiPaint,
): string {
  const { usable, leftWidth: left, rightWidth: right } = grid;
  const out = [
    fitStyledSegments(
      [
        { text: surface.title, paint: style.title },
        { text: surface.context, paint: style.muted },
        {
          text: surface.selectionLabel,
          paint: surface.selectedCount ? style.selected : style.muted,
        },
      ],
      usable,
      style.muted,
    ),
    keyHints(surface.hints, usable, style),
    ...(grid.resultStartRow === 6
      ? [style.border(`┌${"─".repeat(Math.max(0, usable - 2))}┐`)]
      : []),
    `${style.border("│")}${searchPrompt(surface.query, surface.placeholder, usable - 2, style)}${style.border("│")}`,
    style.border(
      `├${"─".repeat(left)}${right ? "┬" + "─".repeat(right) : ""}┤`,
    ),
  ];
  for (let row = 0; row < grid.resultRows; row++) {
    const index = surface.scroll + row;
    const result = surface.result(index);
    const text = fit(result ? `${result.marker} ${result.label}` : "", left);
    const cell =
      result && index === surface.index
        ? style.focus(text)
        : result?.selected
          ? style.selected(text)
          : text;
    const details =
      row === 0 && surface.previewTitle !== undefined
        ? style.active(fit(surface.previewTitle, right))
        : row > 0 && surface.preview[row - 1] !== undefined
          ? style.muted(fit(surface.preview[row - 1]!, right))
          : fit("", right);
    out.push(
      style.border("│") +
        cell +
        (right ? style.border("│") + details : "") +
        style.border("│"),
    );
  }
  out.push(
    style.border(
      `└${"─".repeat(left)}${right ? "┴" + "─".repeat(right) : ""}┘`,
    ),
    (surface.warning ? style.warning : style.muted)(
      fit(surface.status, usable),
    ),
  );
  return out.join("\n");
}

function renderSearch(state: TuiSearchState, theme: TuiTheme): string {
  const { model } = state;
  const catalog = state.browse.model.catalog;
  const grid = searchLayout(model.viewport);
  const focused = model.results[model.index];
  return renderSearchSurface(
    grid,
    {
      title: "Lampwright",
      context: catalog ? " Catalog search  " : " search  ",
      selectedCount: catalog ? model.existing.size : model.staged.size,
      selectionLabel: catalog
        ? model.existing.size + " checked"
        : model.staged.size
          ? `${model.staged.size} staged`
          : "nothing staged",
      hints: [
        ["↑↓", "move"],
        ["space", catalog ? "check" : "stage"],
        ["ctrl+a", "all"],
        ["enter", "done"],
        ["esc", catalog ? "close" : "cancel"],
        ["ctrl+u", "clear"],
        ["ctrl+c", "quit"],
      ],
      query: model.query,
      placeholder: "type a name regex",
      index: model.index,
      scroll: model.scroll,
      result(index) {
        const result = model.results[index];
        if (!result) return undefined;
        const selected = catalog
          ? result.existing
          : model.staged.has(result.entry.key);
        return {
          label: result.entry.name,
          selected,
          marker: !result.selectable
            ? " - "
            : result.existing
              ? "[x]"
              : selected
                ? "[+]"
                : "[ ]",
        };
      },
      previewTitle: focused?.entry.name,
      preview:
        focused && catalog
          ? [
              ...wrapPlanLine(focused.entry.description ?? "", grid.rightWidth),
              ...wrapPlanLine(focused.entry.owner, grid.rightWidth),
            ]
          : focused
            ? [
                `Owner: ${focused.entry.owner}`,
                `Category: ${focused.category}`,
                `Exposure: ${focused.entry.exposedTo.map(agentLabel).join(", ") || "none"}`,
                "",
                ...wrapPlanLine(
                  focused.entry.description ?? "No description.",
                  grid.rightWidth,
                ),
                "",
                ...focused.entry.paths.flatMap((path) =>
                  wrapPlanLine(`Path: ${path}`, grid.rightWidth),
                ),
              ]
            : [],
      status:
        model.matchError ??
        model.notice ??
        (catalog
          ? countLabel(model.results.length, "matching assignment")
          : null) ??
        `matching ${model.results.length} ${model.results.length === 1 ? "Skill" : "Skills"}${model.query === "" ? " · all Skills" : ""} · result=${model.results.length === 0 ? 0 : model.index + 1}/${model.results.length}`,
      warning: model.matchError !== null,
    },
    createPaint(theme),
  );
}

function renderAgentSearch(
  state: Extract<TuiAddAgentState, { stage: "selection" }>,
  style: TuiPaint,
): string {
  const { picker, installation } = state;
  const { matches, installedMatches, emptyMessage, grid, index, scroll } =
    agentPickerLayout(state);
  const focused = matches[index];
  const destination = installation.agentDestinations?.find(
    (item) => focused && item.agents.includes(focused),
  );
  const noAgents = !picker.agents.length && !picker.query.trim();
  const count = installedMatches.length
    ? `${matches.length} to add · ${installedMatches.length} installed`
    : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`;
  const compactEmpty = installedMatches.length
    ? "Already installed"
    : noAgents
      ? "All agents installed"
      : "No matches";
  const status = matches.length
    ? count
    : emptyMessage.length <= grid.usable
      ? emptyMessage
      : compactEmpty;
  const selectionLabel = `${picker.selectedAgents.size} ${grid.usable >= 21 ? "selected" : "sel"}`;
  const context = ` · ${installation.skill.name}  `;
  return renderSearchSurface(
    grid,
    {
      title: "Add agents",
      context:
        "Add agents".length + [...context].length + selectionLabel.length <=
        grid.usable
          ? context
          : " ",
      selectedCount: picker.selectedAgents.size,
      selectionLabel,
      hints: picker.agents.length
        ? grid.usable >= 68
          ? [
              ["↑↓", "move"],
              ["space", "select"],
              ["enter", "review"],
              ["esc", "back"],
              ["ctrl+u", "clear"],
            ]
          : grid.usable >= 38
            ? [
                ["space", "select"],
                ["enter", "review"],
                ["esc", "back"],
              ]
            : [
                ["space", ""],
                ["enter", ""],
                ["esc", ""],
              ]
        : [["esc", "back"]],
      query: picker.query,
      placeholder: "type an agent name",
      index,
      scroll,
      result(row) {
        const agent = matches[row];
        if (!agent) return undefined;
        const selected = picker.selectedAgents.has(agent);
        const label = agentPickerLabel(agent);
        return {
          label: label.length + 4 <= grid.leftWidth ? label : agentLabel(agent),
          selected,
          marker: selected ? "[x]" : "[ ]",
        };
      },
      previewTitle: focused ? agentPickerLabel(focused) : undefined,
      preview: destination
        ? [
            `Skill: ${installation.skill.name}`,
            ...wrapPlanLine(
              `Destination: ${destination.path}`,
              grid.rightWidth,
            ),
            ...wrapPlanLine(
              `Agents: ${destination.agents.map(agentLabel).join(", ")}`,
              grid.rightWidth,
            ),
          ]
        : [],
      status,
    },
    style,
  );
}

/**
 * The browse frame is a fixed grid.
 *
 * Two rules keep it still. Every line is clipped one column short of the
 * width, because writing into the last cell makes an auto-margin terminal wrap
 * and silently add a row. And text is fitted before it is styled, because
 * fitting strips escape codes when it truncates, which would leave the same
 * column dim on one row and plain on the next.
 */
function renderBrowse(state: TuiBrowseState, theme: TuiTheme): string {
  return renderBrowseLines(state, theme).join("\n");
}

/** 1-based columns for pointer handling, derived from the rendered header. */
export function browseTabHitboxes(state: TuiBrowseState): {
  readonly inventory: readonly [number, number];
  readonly disabled: readonly [number, number];
  readonly trash: readonly [number, number];
} {
  const inventoryStart = "Lampwright ".length + 1;
  const inventoryEnd = inventoryStart + "Inventory".length - 1;
  const disabledStart = inventoryEnd + 4;
  const disabledEnd =
    disabledStart + `Disabled (${String(disabledCount(state))})`.length - 1;
  const trashStart = disabledEnd + 4; // " | " separates the labels.
  const trashEnd =
    trashStart + `Trash (${String(state.operations?.size ?? 0)})`.length - 1;
  return {
    inventory: [inventoryStart, inventoryEnd],
    disabled: [disabledStart, disabledEnd],
    trash: [trashStart, trashEnd],
  };
}

export function renderBrowseLines(
  state: TuiBrowseState,
  theme: TuiTheme = terminalTheme,
): readonly string[] {
  const style = createPaint(theme);
  const model = state.model;
  const grid = layout(model);
  const { rows, usable, leftWidth, rightWidth } = grid;
  if (compactBrowse(grid)) return renderCompactBrowse(rows, usable, style);
  const view = panes(model);
  const section = currentSection(model);
  const out: string[] = [];
  const isTrash = state.view === "trash";
  const isDisabled = state.view === "disabled";

  const { checked, hasCopies, updateOnlyCount } = selection(model);
  const selected = checked.size;
  const trashCount = state.operations?.size ?? 0;
  const views = model.catalog
    ? style.title("Lampwright") + " " + style.selected("Catalog")
    : `${style.title("Lampwright")} ${state.view === "inventory" || state.view === undefined ? style.selected("Inventory") : style.muted("Inventory")} ${style.muted("|")} ${isDisabled ? style.selected(`Disabled (${String(disabledCount(state))})`) : style.muted(`Disabled (${String(disabledCount(state))})`)} ${style.muted("|")} ${state.view === "trash" ? style.selected(`Trash (${String(trashCount)})`) : style.muted(`Trash (${String(trashCount)})`)}`;
  // The status sits at the right edge so the views keep their click targets.
  // A narrow terminal gets a shorter status instead of a clipped one.
  const statusRoom = usable - visibleLength(views) - 2;
  const statusText =
    (isTrash
      ? ["read-only recovery", "read-only"]
      : selected > 0
        ? [
            `${String(selected)} ${hasCopies ? "checked" : "selected"}`,
            `${String(selected)} sel`,
          ]
        : ["nothing selected"]
    ).find((text) => text.length <= statusRoom) ?? "";
  const status = (selected > 0 && !isTrash ? style.selected : style.muted)(
    statusText,
  );
  out.push(
    `${views}${" ".repeat(Math.max(0, usable - visibleLength(views) - statusText.length))}${status}`,
  );
  out.push(browseHints(state, view.entries.total, usable, style));
  const detail = detailPane(model);
  const inventory =
    !isTrash && !isDisabled
      ? inventoryRows(
          model,
          view.entries,
          rightWidth,
          style,
          theme.mode === "none",
          checked,
        )
      : null;
  out.push(
    ...renderPaneRows(
      grid,
      style,
      model.focus,
      view.entries,
      detail,
      (row) =>
        sectionCell(
          model,
          view.sections,
          row,
          leftWidth,
          style,
          checked,
          isTrash,
        ),
      inventory ??
        ((row) =>
          entryCell(
            model,
            view.entries,
            section,
            row,
            rightWidth,
            style,
            isTrash,
          )),
      (row) => {
        const line = detail.items[row];
        const paint =
          line?.kind === "heading"
            ? style.active
            : line?.kind === "path"
              ? style.path
              : plain;
        return line ? paint(fit(line.text, Math.max(0, usable - 1))) : "";
      },
    ),
  );
  out.push(
    model.notice === null
      ? updateOnlyCount
        ? style.info(
            fit(
              String(updateOnlyCount) +
                (updateOnlyCount === 1 ? " copy" : " copies") +
                " checked for Update only. Ctrl+U clears all checks.",
              usable,
            ),
          )
        : ""
      : style.info(fit(`! ${model.notice}`, usable)),
  );

  return out.map((line) => fit(line, usable));
}

/** The Inventory list grid: section and entry panes above a full-width detail pane. */
function renderPaneRows(
  grid: PaneGrid,
  style: TuiPaint,
  focus: TuiBrowseState["model"]["focus"],
  entries: TuiPaneView<unknown>,
  detail: TuiPaneView<unknown>,
  sectionRow: (row: number) => string,
  entryRow: (row: number) => string,
  detailRow: (row: number) => string,
): readonly string[] {
  const left = "─".repeat(grid.leftWidth);
  const right = "─".repeat(Math.max(0, grid.usable - grid.leftWidth - 1));
  return [
    ...(grid.hideTopRule ? [] : [style.border(left + "┬" + right)]),
    ...Array.from(
      { length: grid.paneRows },
      (_, row) =>
        sectionRow(row) +
        style.border("│") +
        entryRow(row) +
        scrollMark(entries, row, style),
    ),
    ...(grid.hideDetailRule
      ? []
      : [
          (focus === "detail" ? style.title : style.border)(left + "┴" + right),
        ]),
    ...Array.from(
      { length: grid.detailRows },
      (_, row) =>
        fit(detailRow(row), Math.max(0, grid.usable - 1)) +
        scrollMark(detail, row, style),
    ),
  ];
}

interface KeyHint {
  readonly key: string;
  readonly label: string;
}

/**
 * The actions that apply right now, most useful first. The view, the focused
 * pane, and the selection decide the list; every other key is in the help.
 */
export function browseKeyHints(state: TuiBrowseState): readonly KeyHint[] {
  const model = state.model;
  const selected = model.selected.size;
  if (model.catalog)
    return [
      { key: "space", label: "check" },
      ...(model.session && currentEntry(model)?.rowNote === "installed"
        ? [{ key: "r", label: "replace" }]
        : []),
      ...(model.session ? [{ key: "t", label: "targets" }] : []),
      { key: "ctrl+a", label: "all" },
      { key: "ctrl+u", label: "clear" },
      { key: "enter", label: "review" },
      { key: "/", label: "search" },
      { key: "←→", label: "tree" },
    ];
  if (state.view === "trash")
    return [
      { key: "enter", label: "restore" },
      { key: "p", label: "purge" },
      { key: "esc", label: "inventory" },
    ];
  if (model.focus === "detail")
    return [
      { key: "↑↓", label: "scroll" },
      { key: "PgUp PgDn", label: "page" },
      { key: "tab", label: "pane" },
    ];
  const actions = browseActions(state);
  const hints: KeyHint[] = [];
  const row = currentEntry(model);
  if (
    model.focus === "entries" &&
    row?.rowKind === "plugin-copy" &&
    row?.expandable
  ) {
    const open = model.expandedPluginRows?.has(row.key);
    hints.push(
      open ? { key: "←", label: "collapse" } : { key: "→", label: "skills" },
    );
  }

  if (actions.selectable) hints.push({ key: "space", label: "select" });
  if (model.canExport) hints.push({ key: "ctrl+e", label: "export" });
  if (state.view === "disabled") {
    if (actions.availability.length) hints.push({ key: "e", label: "enable" });
  } else {
    if (actions.agentEntry?.addAgentInstallations?.length)
      hints.push({ key: "+", label: "add agent" });
    if (actions.enter) hints.push({ key: "enter", label: actions.enter });
  }
  if (actions.update.hint) hints.push({ key: "u", label: "update" });
  if (state.view !== "disabled" && actions.availability.length)
    hints.push({ key: "d", label: "disable" });
  hints.push({ key: "/", label: "search" });
  if (actions.selectable || selected)
    hints.push({ key: "ctrl+u", label: "clear" });
  else hints.push({ key: "tab", label: "pane" });
  return hints;
}

const pinnedKeyHints: readonly KeyHint[] = [
  { key: "?", label: "help" },
  { key: "q", label: "quit" },
];

/**
 * The row under the header: context hints on the left, help and quit pinned
 * to the right. A hint that does not fit leaves whole, from the least useful
 * end, so the row never shows a clipped key.
 */
function browseHints(
  state: TuiBrowseState,
  visibleEntries: number,
  width: number,
  style: TuiPaint,
): string {
  const separator = " · ";
  const hintLength = (hint: KeyHint): number =>
    [...hint.key].length + 1 + [...hint.label].length;
  const rowLength = (hints: readonly KeyHint[]): number =>
    hints.reduce((total, hint) => total + hintLength(hint), 0) +
    Math.max(0, hints.length - 1) * separator.length;
  const paint = (hints: readonly KeyHint[]): string =>
    hints
      .map((hint) => `${style.title(hint.key)} ${style.muted(hint.label)}`)
      .join(style.muted(separator));
  const filter =
    state.model.query === ""
      ? ""
      : `filter ${state.model.query} · ${String(visibleEntries)} here`;
  const filterLength = filter === "" ? 0 : [...filter].length + 2;
  const hints = browseKeyHints(state);
  // Update keeps its complete hint down to the minimum width; see docs/tui.md.
  const required = hints.filter((hint) => hint.label === "update");
  // The right group depends on the width alone, so it never moves while the
  // selection changes. The view key leaves first: the views are click targets.
  const pinned: readonly KeyHint[] =
    [
      [{ key: "ctrl+t", label: "view" }, ...pinnedKeyHints],
      pinnedKeyHints,
    ].find(
      (group, index) =>
        (index === 1 || (!state.model.catalog && width >= 100)) &&
        rowLength(group) + 2 + rowLength(required) <= width,
    ) ?? [];
  const room = width - rowLength(pinned) - (pinned.length > 0 ? 2 : 0);
  const kept = new Set<KeyHint>(required);
  for (const hint of hints) {
    if (kept.has(hint)) continue;
    if (filterLength + rowLength([...kept, hint]) > room) break;
    kept.add(hint);
  }
  const left = hints.filter((hint) => kept.has(hint));
  const leftText = `${filter === "" || filterLength > room ? "" : `${style.active(filter)}  `}${paint(left)}`;
  const gap = width - visibleLength(leftText) - rowLength(pinned);
  return `${leftText}${" ".repeat(Math.max(0, gap))}${paint(pinned)}`;
}

function checkbox(enabled: boolean, state: ReturnType<typeof checkState>) {
  return !enabled
    ? " - "
    : state === "all"
      ? "[x]"
      : state === "some"
        ? "[-]"
        : "[ ]";
}

function sectionCell(
  model: TuiBrowseState["model"],
  view: TuiPaneView<TuiSection>,
  row: number,
  width: number,
  style: TuiPaint,
  checked: ReadonlySet<string>,
  isTrash = false,
): string {
  const item = view.items[row];
  if (item === undefined) return " ".repeat(width);
  const index = view.offset + row;
  const focused = index === model.sectionIndex;
  const counted = model.catalog
    ? model.sections[index]!.entries.filter(
        (e) => e.rowKind === "catalog-assignment",
      )
    : rootRows(item);
  const selectable = counted.filter(canSelect);
  const checks = selectable.map((entry) => checkState(entry, checked));
  const taken = checks.filter((value) => value !== "none").length;
  const marker = isTrash
    ? " • "
    : checkbox(
        item.selectable,
        !taken
          ? "none"
          : checks.every((value) => value === "all")
            ? "all"
            : "some",
      );
  const count =
    model.catalog || (taken > 0 && !isMarketplace(item))
      ? `${String(taken)}/${String(selectable.length)}`
      : String(counted.length);
  const text =
    marker +
    " " +
    fit(item.label, width - count.length - 6) +
    " " +
    count +
    " ";
  if (focused && model.focus === "sections")
    return style.focus(fit(text, width));
  if (focused && !taken) return style.active(fit(text, width));
  return taken > 0 ? style.selected(fit(text, width)) : fit(text, width);
}

function inventoryRows(
  model: TuiBrowseState["model"],
  view: TuiPaneView<TuiEntry>,
  width: number,
  style: TuiPaint,
  plainFocus: boolean,
  checked: ReadonlySet<string>,
) {
  const section = model.sections[model.sectionIndex];
  if (!section) return () => " ".repeat(width);
  const roots = rootRows(section);
  const plugins = roots.filter(isPlugin);
  const skillCount = (row: TuiEntry) =>
    row.rowKind === "plugin" || row.rowKind === "marketplace-plugin"
      ? (row.skillCount ?? 0)
      : 1;
  const skills = roots.reduce((sum, row) => sum + skillCount(row), 0);
  const summary = model.catalog
    ? section.detail
    : [
        plugins.length ? countLabel(plugins.length, "plugin") : null,
        countLabel(skills, "skill"),
      ]
        .filter(Boolean)
        .join(" · ");
  const title = section.label + " · " + summary;
  const header = style.title(
    fit(title.length > width ? summary : title, width),
  );
  const exposure = (row: TuiEntry) =>
    inventoryAgentLabels(row.rowAgentLabels ?? row.exposedTo, "compact").join(
      ", ",
    );
  const label = (row: TuiEntry) => row.rowName ?? row.name;
  const gutter = 1;
  const checkboxWidth = "[ ] ".length;
  const copyPrefixWidth = " ├─ [ ] ".length;
  const rowWidth = width - gutter;
  const longest = (values: readonly string[]) =>
    values.reduce((max, v) => Math.max(max, visibleLength(v)), 0);
  const countWidth = longest(
    plugins.map((p) => countLabel(skillCount(p), "skill")),
  );
  const agentWidth = longest(roots.map(exposure));
  const nameAndAgentWidth = rowWidth - 2 - (countWidth ? countWidth + 2 : 0);
  const nameColumnWidth = Math.min(
    longest(roots.map(label)) + checkboxWidth,
    Math.max(12, nameAndAgentWidth - Math.min(agentWidth, 10)),
  );
  const agentColumnWidth = Math.max(
    0,
    Math.min(agentWidth, nameAndAgentWidth - nameColumnWidth),
  );
  // Measure the complete sibling set, including copies hidden by collapse or scrolling.
  const copyWidths = new Map<string, { agent: number; version: number }>();
  for (const row of section.entries) {
    if (row.rowKind !== "plugin-copy" && row.rowKind !== "catalog-assignment")
      continue;
    const widths = copyWidths.get(row.parentKey) ?? { agent: 0, version: 0 };
    widths.agent = Math.max(
      widths.agent,
      visibleLength(label(row)) + copyPrefixWidth,
    );
    if (row.rowKind === "plugin-copy")
      widths.version = Math.max(widths.version, visibleLength(row.version));
    copyWidths.set(row.parentKey, widths);
  }
  function rowText(row: TuiEntry, check: ReturnType<typeof checkState>) {
    const marker = checkbox(canSelect(row), check);
    const branch = row.treeBranch === "last" ? "└─ " : "├─ ";
    if (row.rowKind === "plugin-skill") {
      const stem = !row.parentBranch
        ? " "
        : row.parentBranch === "middle"
          ? " │   "
          : "     ";
      return stem + branch + row.name;
    }
    if (row.rowKind === "catalog-assignment") {
      const name = " " + branch + marker + " " + label(row);
      const length = copyWidths.get(row.parentKey)!.agent;
      return fit(name, length) + "  " + row.rowNote;
    }
    if (row.rowKind === "plugin-copy") {
      const copyLabel = " " + branch + marker + " " + label(row);
      const widths = copyWidths.get(row.parentKey)!;
      const copyLabelWidth = Math.min(
        widths.agent,
        Math.max(12, rowWidth - widths.version - 2),
      );
      const status = row.status !== "enabled" ? " · " + row.status : "";
      return (
        fit(copyLabel, copyLabelWidth) +
        "  " +
        row.version +
        status +
        (row.scope !== "user" ? " · " + row.scope : "")
      );
    }
    const nameWithCheck = marker + " " + label(row);
    const plugin = isPlugin(row);
    const annotation = plugin
      ? countLabel(skillCount(row), "skill")
      : row.showNoteInRow === false
        ? null
        : (row.rowNote ?? row.note);
    if (
      !agentColumnWidth ||
      (plugin && agentColumnWidth < 3 && agentWidth > agentColumnWidth)
    ) {
      if (!annotation) return nameWithCheck;
      if (!plugin)
        return fit(nameWithCheck, nameColumnWidth) + "  " + annotation;
      const nameSpace = rowWidth - countWidth - 2;
      return nameSpace > checkboxWidth + 2
        ? fit(nameWithCheck, nameSpace) + "  " + annotation
        : nameWithCheck;
    }
    const agent = exposure(row);
    if (
      !annotation &&
      (!agent || (agentColumnWidth === 1 && visibleLength(agent) > 1))
    )
      return nameWithCheck;
    return (
      fit(nameWithCheck, nameColumnWidth) +
      "  " +
      (annotation
        ? fit(agent, agentColumnWidth) + "  " + annotation
        : fit(agent, agentColumnWidth).trimEnd())
    );
  }
  return (index: number) => {
    if (index === 0) return header;
    const row = view.items[index - 1];
    if (!row) return " ".repeat(width);
    const focus =
      model.focus === "entries" && view.offset + index - 1 === model.entryIndex;
    const check = checkState(row, checked);
    const paint = focus
      ? style.focus
      : check === "none"
        ? plain
        : style.selected;
    return paint(
      fit((plainFocus && focus ? ">" : " ") + rowText(row, check), width),
    );
  };
}

function entryCell(
  model: TuiBrowseState["model"],
  view: TuiPaneView<TuiEntry>,
  section: TuiSection | null,
  row: number,
  width: number,
  style: TuiPaint,
  isTrash = false,
): string {
  if (width <= 0) return "";
  if (row === 0) {
    if (section === null) return " ".repeat(width);
    const paths = sharedPathCount(section);
    const pluginSkills = section.entries.filter(
      (entry) => entry.rowKind === "plugin-skill",
    ).length;
    const boundaries = section.entries.length - pluginSkills;
    const entrySummary =
      pluginSkills === 0
        ? `${String(section.entries.length)} entries`
        : `${String(boundaries)} ${boundaries === 1 ? "Plugin" : "Plugins"} · ${String(pluginSkills)} Skills`;
    const detail = [
      entrySummary,
      section.detail,
      paths === null || paths <= 1 ? null : `${String(paths)} paths each`,
    ]
      .filter((value): value is string => value !== null)
      .join(" · ");
    const label = Math.min(24, width);
    return `${style.title(fit(section.label, label))}${style.muted(fit(` ${detail}`, width - label))}`;
  }

  const entry = view.items[row - 1];
  if (entry === undefined) return " ".repeat(width);
  const index = view.offset + row - 1;
  const focused = index === model.entryIndex && model.focus === "entries";

  const marker =
    entry.rowKind === "plugin-skill"
      ? "   "
      : isTrash
        ? " • "
        : checkbox(
            section?.selectable !== false && canSelect(entry),
            checkState(entry, model.selected),
          );
  const displayName =
    entry.rowKind === "plugin-skill"
      ? `${entry.treeBranch === "last" ? "└─" : "├─"} ${entry.name}`
      : (entry.rowName ?? entry.name);
  if (width < 11) {
    const compact = fit(`${marker} ${displayName}`, width);
    if (focused) return style.focus(compact);
    return model.selected.has(entry.key) ? style.selected(compact) : compact;
  }
  // Every row names its own agents, so a section whose rows agree reads the
  // same way as one whose rows differ.
  const exposureNote = inventoryAgentLabels(
    entry.rowAgentLabels ?? entry.exposedTo,
    "compact",
  ).join(" ");
  const rowNote =
    entry.showNoteInRow === false ? null : (entry.rowNote ?? entry.note);
  const hasAntigravity = antigravityDetail(entry.exposedTo) !== null;
  const exposure =
    entry.showNoteInRow === false || rowNote?.includes(exposureNote)
      ? null
      : exposureNote;
  const note = (hasAntigravity ? [exposure, rowNote] : [rowNote, exposure])
    .filter(Boolean)
    .join(" · ");
  const nameWidth = note ? Math.max(6, Math.min(44, width - 22)) : width - 5;
  const head = `${marker} ${fit(displayName, nameWidth)} `;
  const tail = fit(note, Math.max(0, width - nameWidth - 5));
  if (focused) return style.focus(fit(head + tail, width));
  const styledHead = model.selected.has(entry.key)
    ? style.selected(fit(head, nameWidth + 5))
    : fit(head, nameWidth + 5);
  return `${styledHead}${style.muted(tail)}`;
}

function disabledCount(state: TuiBrowseState): number {
  if (state.view === "disabled") return disabledRows(state.model.sections);
  const snapshot = state.viewSnapshots?.disabled;
  if (snapshot !== undefined) return disabledRows(snapshot.model.sections);
  const native = state.inventory.installations.reduce(
    (count, installation) =>
      count +
      installation.harnessExposures.filter(
        (exposure) => exposure.status === "disabled",
      ).length,
    0,
  );
  const plugins = state.inventory.plugins.filter(
    (plugin) => plugin.availability.status === "disabled",
  ).length;
  return native + plugins + (state.disabledEntries?.length ?? 0);
}

function disabledRows(sections: readonly TuiSection[]): number {
  const disabled = sections
    .filter((section) => section.key.startsWith("disabled-"))
    .reduce((count, section) => count + section.entries.length, 0);
  const plugins = sections
    .filter(
      (section) =>
        section.key === "plugins" || section.key === "system-plugins",
    )
    .reduce(
      (count, section) =>
        count +
        section.entries.filter((entry) => entry.rowKind === "plugin").length,
      0,
    );
  return disabled + plugins;
}

function renderCompactBrowse(
  rows: number,
  usable: number,
  style: TuiPaint,
): readonly string[] {
  const lines = [
    style.title("Lampwright"),
    style.warning("Resize the terminal"),
    style.muted("q quit"),
  ];
  return lines.slice(0, Math.max(0, rows - 1)).map((line) => fit(line, usable));
}

function scrollMark(
  pane: TuiPaneView<unknown>,
  row: number,
  style: TuiPaint,
): string {
  if (pane.total <= pane.height) return " ";
  const span = Math.max(
    1,
    Math.round((pane.height / pane.total) * pane.height),
  );
  const start = Math.round((pane.offset / pane.total) * pane.height);
  // The thumb alone: a track in the border style reads as a pane border that
  // the thumb then sits beside, and the panes have no right border.
  return row >= start && row < start + span ? style.path("│") : " ";
}

const escape = String.fromCharCode(27);
const ansi = new RegExp(`${escape}\\[[0-9;]*m`, "gu");
const stripAnsi = (value: string): string => value.replace(ansi, "");
const visibleLength = (value: string): number => [...stripAnsi(value)].length;
const plain = (value: string): string => value;

type TuiPaint = Readonly<Record<TuiStyleRole, (value: string) => string>>;

function createPaint(theme: TuiTheme): TuiPaint {
  const paint =
    (role: TuiStyleRole) =>
    (value: string): string =>
      styleTui(theme, role, value);
  return {
    title: paint("title"),
    active: paint("active"),
    muted: paint("muted"),
    border: paint("border"),
    focus: paint("focus"),
    selected: paint("selected"),
    success: paint("success"),
    info: paint("info"),
    warning: paint("warning"),
    error: paint("error"),
    path: paint("path"),
  };
}

function fitStyledSegments(
  segments: readonly {
    readonly text: string;
    readonly paint: (value: string) => string;
  }[],
  width: number,
  paintEllipsis: (value: string) => string,
): string {
  if (width <= 0) return "";
  const length = segments.reduce(
    (total, segment) => total + [...segment.text].length,
    0,
  );
  const truncated = length > width;
  let remaining = truncated ? width - 1 : width;
  let result = "";
  for (const segment of segments) {
    if (remaining <= 0) break;
    const characters = [...segment.text];
    const visible = characters.slice(0, remaining).join("");
    result += segment.paint(visible);
    remaining -= Math.min(characters.length, remaining);
  }
  if (truncated) return result + paintEllipsis("…");
  return result + " ".repeat(remaining);
}

/** Fits to an exact visible width. Styling is applied after, never before. */
function fit(value: string, width: number): string {
  if (width <= 0) return "";
  const length = visibleLength(value);
  if (length === width) return value;
  if (length < width) return value + " ".repeat(width - length);
  return `${[...stripAnsi(value)].slice(0, Math.max(0, width - 1)).join("")}…`;
}

function planBodyLines(state: TuiPlanState, style: TuiPaint): string[] {
  const removalPlan = state.plan;
  const ready = removalPlan.blocks.length === 0;
  const width = reviewWidth(state);
  const lines = [
    style.title("Lampwright — Review removal"),
    "",
    style.title(`Remove ${state.label}?`),
    "",
    !ready
      ? style.error("CANNOT REMOVE")
      : removalPlan.warnings.length > 0
        ? style.warning("REVIEW BEFORE REMOVING")
        : style.success("READY TO REMOVE"),
    ...(ready && removalPlan.warnings.length === 0
      ? [style.muted("No blockers or warnings were found.")]
      : []),
    "",

    ...reviewSection(
      style.error("Why it cannot be removed"),
      removalPlan.blocks.flatMap(describePlainBlock),
      width,
      style.error,
    ),
    ...reviewSection(
      style.warning(
        removalPlan.warnings.length === 1
          ? "Review this warning"
          : "Review these warnings",
      ),
      removalPlan.warnings.flatMap(describePlainWarning),
      width,
      style.warning,
    ),
    ...reviewSection(
      style.title("What will happen"),
      consecutiveGroups(removalPlan.actions, plainActionGroupKey).flatMap(
        (actions, index) => describePlainActions(state, actions, index),
      ),
      width,
    ),
    ...reviewSection(
      style.title("After removal, Lampwright will verify"),
      groupValues(removalPlan.verificationChecks, (item) => item.kind).map(
        (checks) => "  • " + describePlainVerifications(state, checks),
      ),
      width,
    ),
  ];
  if (state.technicalDetails)
    lines.push(...technicalPlanLines(removalPlan, style, width), "");
  return lines;
}

function planFooterLines(
  state: TuiPlanState,
  style: TuiPaint,
  columns = state.browse.model.viewport.columns,
): string[] {
  const removalPlan = state.plan;
  const width = Math.max(1, columns - 1);
  const lines: string[] = [];
  if (removalPlan.blocks.length === 0) {
    const hasManagedRemoval = removalPlan.actions.some(
      (action) => action.kind === "managed-removal",
    );
    const hasRecoverableRemoval = removalPlan.actions.some(
      (action) => action.kind === "quarantine",
    );
    const recoveryMessage =
      removalPlan.intent.mode === "brute-force"
        ? "This is a separate recoverable removal after the managed attempt failed."
        : hasManagedRemoval
          ? "Managed removal is not recoverable by Lampwright and will not enter Trash. A failed managed removal will stop; any brute-force fallback must be reviewed and confirmed separately."
          : hasRecoverableRemoval
            ? "Files are not permanently deleted. They can be restored from Trash."
            : "No filesystem content will be permanently deleted.";
    const recoveryStyle =
      removalPlan.intent.mode === "brute-force" ? style.warning : style.muted;
    lines.push(
      style.success("Nothing has changed yet."),
      ...wrapPlanLine(recoveryMessage, width).map(recoveryStyle),
      ...planControlLines(state, style, "ready", columns),
    );
  } else if (removalPlan.blocks.every((block) => block.overridable)) {
    lines.push(
      style.warning("This plan is blocked and cannot execute as shown."),
      ...planControlLines(state, style, "force", columns),
    );
  } else {
    lines.push(
      style.error(
        "This plan contains a non-overridable block and cannot execute.",
      ),
      ...planControlLines(state, style, "blocked", columns),
    );
  }
  return lines;
}

function planControlLines(
  state: TuiPlanState,
  style: TuiPaint,
  kind: "ready" | "force" | "blocked",
  columns: number,
): readonly string[] {
  const details = detailsLabel(state);
  if (kind === "ready") {
    const first =
      style.title("y") +
      style.muted(" remove   ") +
      style.title("Esc") +
      style.muted(" go back");
    const second =
      style.title("d") +
      style.muted(` ${details}   `) +
      style.title("q") +
      style.muted(" quit");
    return columns < 72
      ? [first, second]
      : [first + style.muted("   ") + second];
  }
  if (kind === "force")
    return [
      style.title("f") + style.muted(" review removal despite these risks"),
      style.title("d") + style.muted(` ${details}`),
      style.title("Esc") +
        style.muted(" go back   ") +
        style.title("q") +
        style.muted(" quit"),
    ];
  return [
    style.title("d") + style.muted(` ${details}`),
    style.title("Esc") +
      style.muted(" return to inventory   ") +
      style.title("q") +
      style.muted(" quit"),
  ];
}

function technicalPlanLines(
  plan: RemovalPlan,
  style: TuiPaint,
  width: number,
): readonly string[] {
  return [
    style.info("Technical details"),
    ...styledRow(width, style.muted, `Plan: ${plan.id}`),
    style.info(`Targets (${plan.targets.length}):`),
    ...wrapPlanLines(indented(plan.targets.map(describeTarget)), width),
    style.info(`Actions (${plan.actions.length}):`),
    ...wrapPlanLines(indented(plan.actions.map(describeAction)), width),
    style.info(`Blocks (${plan.blocks.length}):`),
    ...wrapPlanLines(indented(orNone(plan.blocks.map(describeBlock))), width),
    style.info(`Warnings (${plan.warnings.length}):`),
    ...wrapPlanLines(
      indented(orNone(plan.warnings.map(describeWarning))),
      width,
    ),
    style.info(`Verification (${plan.verificationChecks.length}):`),
    ...wrapPlanLines(
      indented(orNone(plan.verificationChecks.map(describeVerification))),
      width,
    ),
    style.info("Approvals:"),
    ...wrapPlanLines(
      indented(orNone(displayedApprovals(plan.actions).map(describeApproval))),
      width,
    ),
  ];
}

function reviewSection(
  title: string,
  rows: readonly string[],
  width: number,
  paint: typeof plain = plain,
) {
  return rows.length
    ? [title, ...wrapPlanLines(rows, width).map(paint), ""]
    : [];
}

function resultPaint(status: string, style: TuiPaint) {
  return status === "succeeded"
    ? style.success
    : status === "partial"
      ? style.warning
      : style.error;
}

function detailsLabel(state: { technicalDetails: boolean }) {
  return state.technicalDetails
    ? "hide technical details"
    : "technical details";
}

function reviewWidth(state: { browse: { model: { viewport: Viewport } } }) {
  return Math.max(1, state.browse.model.viewport.columns - 1);
}

function styledRow(width: number, paint: typeof plain, ...values: string[]) {
  return wrapPlanLines(values, width).map(paint);
}

function wrapPlanLines(
  lines: readonly string[],
  width: number,
): readonly string[] {
  return lines.flatMap((line) => wrapPlanLine(line, width));
}

function consecutiveGroups<T>(
  items: readonly T[],
  keyFor: (item: T) => string | null,
) {
  const groups: [T, ...T[]][] = [];
  let previous: string | null = null;
  for (const item of items) {
    const key = keyFor(item),
      group = groups.at(-1);
    if (!group || key === null || key !== previous) groups.push([item]);
    else group.push(item);
    previous = key;
  }
  return groups;
}

function plainActionGroupKey(action: RemovalAction): string {
  if (action.kind === "quarantine") return action.kind;
  if (action.kind === "record-cleanup")
    return `${action.kind}:${action.format}`;
  const owner =
    action.owner.kind === "manager"
      ? `manager:${action.owner.managerId}`
      : `plugin:${action.owner.pluginId}`;
  return `${action.kind}:${owner}`;
}

function codexRemovalDetails(item: RemovalAction) {
  if (item.kind !== "managed-removal" || !item.codexClone) return [];
  return [
    stylelessDetail(describeInvocation(item.invocation)),
    stylelessDetail(
      "Network required to verify published Git data at " +
        item.codexClone.origin,
    ),
    ...item.effects.map((e) =>
      stylelessDetail(
        (e.kind === "remove-path"
          ? "Remove cache at "
          : "Edit configuration at ") + e.path,
      ),
    ),
  ];
}

function describePlainActions(
  state: TuiPlanState,
  actions: readonly RemovalAction[],
  index: number,
): readonly string[] {
  const action = actions[0]!;
  if (actions.length === 1) return describePlainAction(state, action, index);
  const prefix = `  ${String(index + 1)}. `;
  const count = affectedInstallationCount(actions);
  const capabilities = `${String(count)} selected ${count === 1 ? "capability" : "capabilities"}`;
  if (action.kind === "quarantine")
    return [
      `${prefix}Move ${capabilities} to Trash`,
      stylelessDetail(
        `From ${String(actions.length)} original ${actions.length === 1 ? "location" : "locations"}.`,
      ),
      stylelessDetail("You can restore them later."),
    ];
  if (action.kind === "managed-removal") {
    const owner =
      action.owner.kind === "manager"
        ? action.owner.managerId
        : `Plugin ${action.owner.pluginId}`;
    return [
      `${prefix}Ask ${owner} to remove ${capabilities}`,
      stylelessDetail(`Uses ${owner}'s supported removal commands.`),
      ...actions.flatMap(codexRemovalDetails),
      stylelessDetail(
        "This managed removal will not enter Trash and cannot be restored by Lampwright.",
      ),
    ];
  }
  const records = actions.reduce(
    (total, candidate) =>
      total +
      (candidate.kind === "record-cleanup" ? candidate.records.length : 0),
    0,
  );
  return [
    `${prefix}Update ${String(records)} installation record ${records === 1 ? "entry" : "entries"}`,
    stylelessDetail(
      `Across ${String(actions.length)} record ${actions.length === 1 ? "file" : "files"}.`,
    ),
  ];
}

function affectedInstallationCount(actions: readonly RemovalAction[]): number {
  const installationIds = new Set(
    actions.flatMap((action) => action.affectedInstallationIds),
  );
  return installationIds.size > 0 ? installationIds.size : actions.length;
}

function describePlainAction(
  state: TuiPlanState,
  action: RemovalAction,
  index: number,
): readonly string[] {
  const prefix = `  ${String(index + 1)}. `;
  if (action.kind === "quarantine")
    return [
      `${prefix}Move ${targetLabel(state, action.target)} to Trash`,
      stylelessDetail(`From: ${action.location.path}`),
      stylelessDetail("You can restore it later."),
    ];
  if (action.kind === "managed-removal") {
    const owner =
      action.owner.kind === "manager"
        ? action.owner.managerId
        : `Plugin ${action.owner.pluginId}`;
    return [
      `${prefix}Ask ${owner} to remove ${targetLabel(state, action.target)}`,
      stylelessDetail(`Uses ${owner}'s supported removal command.`),
      ...codexRemovalDetails(action),
      stylelessDetail(
        "This managed removal will not enter Trash and cannot be restored by Lampwright.",
      ),
    ];
  }
  return [
    `${prefix}Update the installation record`,
    stylelessDetail(`Record: ${action.location.path}`),
  ];
}

function describePlainBlock(block: PlanBlock): readonly string[] {
  if (block.kind === "hard-dependency")
    return [
      `  • Another installed capability requires this: ${block.dependency.reason}`,
      "    A force override can bypass this dependency block.",
    ];
  if (block.kind === "ambiguous-ownership")
    return [
      `  • Lampwright cannot determine who owns it: ${block.reason}`,
      "    A force override can bypass this ownership block.",
    ];
  if (block.kind === "git-protection")
    return [
      `  • Protected project file: ${block.path}`,
      "    This protection cannot be bypassed.",
    ];
  if (block.kind === "system-skill")
    return [
      `  • This is a built-in System Skill supplied by ${agentLabel(block.agentId)}.`,
      "    System Skills cannot be removed.",
    ];
  if (block.kind === "runtime-default-plugin")
    return [
      `  • Plugin ${block.pluginId} is supplied by ${block.exposedTo.map(agentLabel).join(", ") || "its agent harness"}.`,
      "    Runtime-default Plugins cannot be removed.",
    ];
  if (block.kind === "filesystem-permission")
    return [
      `  • Lampwright cannot modify ${block.path}: ${block.reason}`,
      "    Fix the filesystem permission before trying again.",
    ];
  if (block.kind === "cleanup-conflict")
    return [
      `  • The removal record changed at ${block.path}: ${block.reason}`,
      "    Scan again before trying to remove it.",
    ];
  if (block.kind === "adapter-trust")
    return [
      `  • The local adapter ${block.adapterId} is not trusted to run removal commands.`,
    ];
  if (block.kind === "plugin-boundary")
    return [
      `  • This capability belongs to Plugin ${block.pluginId}. Select that Plugin to review its full impact.`,
    ];
  return [
    `  • The managing tool cannot remove this capability: ${block.reason}`,
  ];
}

function describePlainWarning(warning: PlanWarning): readonly string[] {
  if (warning.kind === "soft-reference")
    return [
      `  • Another installed capability may refer to this: ${warning.reference.evidence}`,
    ];
  if (warning.kind === "plugin-impact")
    return [
      ...(warning.antigravity
        ? [
            terminalText(
              "  Antigravity · " +
                warning.antigravity.scope.kind +
                " · " +
                warning.antigravity.root,
            ),
          ]
        : []),
      terminalText(
        `  • Removing Plugin ${warning.pluginId} also affects: ${warning.affectedResources.map(describePluginResource).join(", ") || "other Plugin resources"}`,
      ),
    ];
  if (warning.kind === "ephemeral-download") {
    const item = warning.packageExecution;
    return [
      `  • May download ${item.packageName}@${item.packageVersion} using ${item.runner}.`,
      `    Adapter identity: ${item.adapterHash}`,
    ];
  }
  return [
    `  • The managing tool may still list this capability after removal: ${warning.reason}`,
  ];
}

function describePluginResource(resource: string): string {
  if (resource.startsWith("skill:")) {
    const nameEnd = resource.indexOf(":", "skill:".length);
    const name =
      nameEnd === -1
        ? resource.slice("skill:".length)
        : resource.slice(6, nameEnd);
    return `Skill ${name}`;
  }
  const separator = resource.indexOf(":");
  if (separator === -1) return resource;
  const kind = resource.slice(0, separator);
  const id = resource.slice(separator + 1);
  const label =
    kind === "agent"
      ? "Agent"
      : kind === "command"
        ? "Command"
        : kind === "hook"
          ? "Hook"
          : kind === "configuration"
            ? "Configuration"
            : kind === "plugin"
              ? "Plugin"
              : "Other resource";
  return `${label} ${id}`;
}

function stylelessDetail(value: string): string {
  return `     ${value}`;
}

function describePlainVerification(
  state: TuiPlanState,
  check: VerificationCheck,
): string {
  if (
    check.kind === "target-unavailable" &&
    check.target.kind === "source-group" &&
    /^\d+ selected capabilities$/u.test(state.label)
  )
    return `All ${state.label} are no longer available to agents`;
  if (check.kind === "target-unavailable")
    return `${targetLabel(state, check.target)} is no longer available to agents`;
  if (check.kind === "path-absent")
    return `The original location is no longer active: ${check.path}`;
  if (check.kind === "owner-state-absent")
    return "The managing tool no longer reports the capability as installed";
  if (check.kind === "record-absent")
    return "The installation record no longer lists the capability";
  return "The removal command succeeds";
}

function describePlainVerifications(
  state: TuiPlanState,
  checks: readonly VerificationCheck[],
): string {
  const check = checks[0]!;
  if (checks.length === 1) return describePlainVerification(state, check);
  const count = String(checks.length);
  if (check.kind === "path-absent")
    return `All ${count} original locations are no longer active`;
  if (check.kind === "target-unavailable")
    return `All ${count} selected capabilities are no longer available to agents`;
  if (check.kind === "owner-state-absent")
    return `Managing tools no longer report ${count} selected capabilities as installed`;
  if (check.kind === "record-absent")
    return `All ${count} installation record entries no longer list the selected capabilities`;
  return `All ${count} removal verification commands succeed`;
}

function targetLabel(
  state: TuiPlanState | TuiReportState,
  target: RemovalTarget,
): string {
  const inventory = state.browse.inventory;
  if (target.kind === "installation")
    return (
      inventory.installations.find((item) => item.id === target.installationId)
        ?.skill.name ??
      (state.screen === "plan" ? state.label : "selected capability")
    );
  if (target.kind === "logical-skill")
    return (
      inventory.logicalSkills.find((item) => item.id === target.logicalSkillId)
        ?.skill.name ??
      (state.screen === "plan" ? state.label : "selected capability")
    );
  if (target.kind === "source-group")
    return (
      inventory.groups.find((item) => item.id === target.groupId)?.label ??
      (state.screen === "plan" ? state.label : "selected group")
    );
  return (
    inventory.plugins.find((item) => item.id === target.pluginBoundaryId)
      ?.pluginId ?? (state.screen === "plan" ? state.label : "selected Plugin")
  );
}

function reportBodyLines(state: TuiReportState, style: TuiPaint): string[] {
  const { report } = state;
  const width = reviewWidth(state);
  const outcome =
    report.status === "succeeded"
      ? "Completed"
      : report.status === "partial"
        ? "Completed with concerns"
        : report.status === "blocked"
          ? "Blocked"
          : "Could not complete";
  const outcomeStyle = resultPaint(report.status, style);
  const removed = report.targetResults.filter(
    (item) => item.status === "removed",
  ).length;
  const unchanged = report.targetResults.filter(
    (item) => item.status === "unchanged",
  ).length;
  const unresolved = report.targetResults.filter(
    (item) => item.status !== "removed" && item.status !== "unchanged",
  );
  const actionSuccess = report.actionResults.filter(
    (item) => item.status === "succeeded" || item.status === "unchanged",
  ).length;
  const trashRetention = report.actionResults
    .map((item) => ("details" in item ? item.details : undefined))
    .filter((details) => details?.enteredTrash === true)
    .map((details) => details?.retentionExpiresAt)
    .filter((value): value is string => typeof value === "string");
  const checkPass = report.verificationResults.filter(
    (item) => item.status === "passed",
  ).length;
  const concerns = [
    ...condenseTargetConcerns(state, unresolved),
    ...condenseReportConcerns(
      report.actionResults
        .filter(
          (item) => item.status !== "succeeded" && item.status !== "unchanged",
        )
        .map(
          (item) => `An approved removal ${item.status}: ${resultReason(item)}`,
        ),
    ),
    ...condenseReportConcerns(
      report.verificationResults
        .filter((item) => item.status !== "passed")
        .map((item) => `Verification ${item.status}: ${resultReason(item)}`),
    ),
    ...(report.rescanError === null
      ? []
      : [`• Final scan could not finish: ${report.rescanError.message}`]),
  ];
  const lines = [
    style.title("Lampwright — Final report"),
    "",
    outcomeStyle(outcome),
    ...wrapPlanLine(
      removed > 0
        ? removed === 1
          ? `${state.label} removed.`
          : `${countLabel(removed, "capability")} removed.`
        : "No capabilities were removed.",
      width,
    ).map(removed > 0 ? style.success : outcomeStyle),
    ...(unchanged > 0
      ? [
          style.muted(
            unchanged === 1
              ? `${state.label} remained unchanged.`
              : `${countLabel(unchanged, "capability")} remained unchanged.`,
          ),
        ]
      : []),
    report.rescanError === null
      ? style.success("Final scan completed.")
      : style.error("Final scan could not be completed."),
    ...(report.verificationResults.length === 0
      ? []
      : [
          style.muted(
            `${String(checkPass)} of ${String(report.verificationResults.length)} verification checks passed.`,
          ),
        ]),
    ...(actionSuccess === 0
      ? []
      : [
          style.muted(
            `${countLabel(actionSuccess, "approved removal")} finished.`,
          ),
        ]),
    ...(trashRetention.length === 0
      ? []
      : [
          style.info(
            `Content entered Trash and is recoverable until ${trashRetention.sort()[0]}.`,
          ),
        ]),
    ...(concerns.length === 0
      ? []
      : [
          "",
          style.warning("What still needs attention"),
          ...wrapPlanLines(concerns, width).map(style.warning),
        ]),
  ];
  if (state.technicalDetails)
    lines.push("", ...technicalReportLines(state, style, width));
  return lines;
}

function condenseReportConcerns(values: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) =>
    count === 1 ? `• ${value}` : `• ${String(count)} items: ${value}`,
  );
}

function condenseTargetConcerns(
  state: TuiReportState,
  results: readonly import("../model/types.js").TargetResult[],
): readonly string[] {
  const groups = new Map<string, string[]>();
  for (const result of results) {
    const reason = resultReason(result);
    const names = groups.get(reason) ?? [];
    names.push(targetLabel(state, result.target));
    groups.set(reason, names);
  }
  return [...groups].map(([reason, names]) =>
    names.length === 1
      ? `• ${names[0]}: ${reason}`
      : `• ${String(names.length)} capabilities: ${reason}`,
  );
}

function resultReason(
  result:
    | import("../model/types.js").TargetResult
    | import("../model/types.js").ActionResult
    | import("../model/types.js").VerificationResult,
) {
  return "error" in result
    ? result.error.message
    : "reason" in result
      ? result.reason
      : "did not finish";
}

function reportFooterLines(state: TuiReportState, style: TuiPaint): string[] {
  const fallbacks = state.report.fallbackPlans;
  const details = detailsLabel(state);
  const lines: string[] = [""];
  if (fallbacks.length > 0) {
    const selected = fallbacks[state.fallbackCursor]!;
    lines.push(
      style.warning(
        `${countLabel(fallbacks.length, "separate recoverable fallback")} available.`,
      ),
    );
    lines.push(
      style.focus(
        `Fallback ${String(state.fallbackCursor + 1)}/${String(fallbacks.length)}: ${countLabel(selected.targets.length, "target")} · ${countLabel(selected.actions.length, "action")}`,
      ),
    );
    lines.push(
      style.active("←/→ choose fallback   f review selected fallback") +
        style.muted("   Esc Inventory · q quit"),
    );
    lines.push(
      style.muted(
        "Fallbacks are never executed automatically; review and confirm each separately.",
      ),
    );
  } else lines.push(style.muted("Esc Inventory · q quit"));
  lines.push(style.title("d") + style.muted(` ${details}`));
  return lines;
}

function technicalReportLines(
  state: TuiReportState,
  style: TuiPaint,
  width: number,
): string[] {
  const { report } = state;
  const muted = (...rows: string[]) => styledRow(width, style.muted, ...rows);
  return [
    style.info("Technical details"),
    style.info("Report"),
    ...muted(
      `Status: ${report.status}`,
      `Plan: ${report.planId}`,
      `Source inventory: ${report.inventoryId}`,
      `Started: ${report.startedAt}`,
      `Completed: ${report.completedAt}`,
      `Final inventory: ${report.finalInventoryId ?? "unavailable"}`,
    ),
    style.info(`Targets (${String(report.targetResults.length)})`),
    ...report.targetResults.flatMap((item) =>
      muted(
        `Target ${describeTarget(item.target)} — ${item.status}${"reason" in item ? `: ${item.reason}` : ""}`,
      ),
    ),
    style.info(`Actions (${String(report.actionResults.length)})`),
    ...report.actionResults.flatMap((item) => [
      ...muted(
        `Action ${item.actionId} — ${item.status}${"error" in item ? `: ${item.error.code}: ${item.error.message}` : "reason" in item ? `: ${item.reason}` : ""}`,
      ),
      ...muted(`  Started: ${item.startedAt}`),
      ...muted(`  Completed: ${item.completedAt}`),
    ]),
    style.info(`Verification (${String(report.verificationResults.length)})`),
    ...report.verificationResults.flatMap((item) =>
      muted(
        `Check ${item.checkId} — ${item.status}${"error" in item ? `: ${item.error.code}: ${item.error.message}` : "reason" in item ? `: ${item.reason}` : ""}`,
      ),
    ),
    ...(report.rescanError === null
      ? []
      : [
          style.info("Rescan error"),
          ...muted(`${report.rescanError.code}: ${report.rescanError.message}`),
        ]),
    style.info(`Fallback plans (${String(report.fallbackPlans.length)})`),
    ...report.fallbackPlans.flatMap((plan) =>
      muted(`Fallback plan: ${plan.id}`),
    ),
  ];
}

function describeAction(action: RemovalAction): string {
  if (action.kind === "quarantine")
    return `${action.id}: quarantine ${action.location.path}`;
  if (action.kind === "record-cleanup")
    return `${action.id}: update ${action.format} record(s) in ${action.location.path}`;
  return `${action.id}: managed removal via ${describeInvocation(action.invocation)}; effects: ${action.effects.map((effect) => `${effect.kind} ${effect.path}`).join(", ") || "owner-defined"}`;
}

function describeInvocation(invocation: ManagedRemovalInvocation): string {
  if (invocation.kind === "direct") return describeCommand(invocation.command);
  const packageUse = invocation.packageExecution;
  return `${packageUse.runner} ${packageUse.packageName}@${packageUse.packageVersion} ${invocation.packageArguments.join(" ")} (may download/cache)`;
}

function describeCommand(command: ExecutableCommand): string {
  return [command.executable, ...command.arguments.map(quoteArgument)].join(
    " ",
  );
}

function quoteArgument(value: string): string {
  return /\s/u.test(value) ? JSON.stringify(value) : value;
}

function describeBlock(block: PlanBlock): string {
  const suffix = block.overridable
    ? " (force-overridable)"
    : " (not overridable)";
  if (block.kind === "hard-dependency")
    return `${block.kind}: ${block.dependency.reason}${suffix}`;
  if (block.kind === "ambiguous-ownership")
    return `${block.kind}: ${block.reason}${suffix}`;
  if (block.kind === "git-protection")
    return `${block.kind}: ${block.path}${suffix}`;
  if (block.kind === "system-skill")
    return `${block.kind}: supplied by ${block.agentId}${suffix}`;
  if (block.kind === "runtime-default-plugin")
    return `${block.kind}: Plugin ${block.pluginId}; harnesses ${block.exposedTo.join(", ") || "unknown"}${suffix}`;
  if (
    block.kind === "filesystem-permission" ||
    block.kind === "cleanup-conflict"
  )
    return `${block.kind}: ${block.path}: ${block.reason}${suffix}`;
  if (block.kind === "adapter-trust")
    return `${block.kind}: ${block.adapterId}:${block.contentHash}${suffix}`;
  if (block.kind === "plugin-boundary")
    return `${block.kind}: select Plugin ${block.pluginId} explicitly${suffix}`;
  return `${block.kind}: ${block.reason}; fallback ${block.fallback.kind}${suffix}`;
}

function describeWarning(warning: PlanWarning): string {
  if (warning.kind === "soft-reference")
    return `${warning.kind}: ${warning.reference.evidence}`;
  if (warning.kind === "plugin-impact")
    return terminalText(
      `${warning.kind}: Plugin ${warning.pluginId}; collateral ${warning.affectedResources.join(", ") || "none"}`,
    );
  if (warning.kind === "ephemeral-download") {
    const item = warning.packageExecution;
    return `${warning.kind}: ${item.runner} ${item.packageName}@${item.packageVersion} may download/cache; adapter ${item.adapterHash}`;
  }
  return `${warning.kind}: ${warning.reason}`;
}

function describeVerification(check: VerificationCheck): string {
  if (check.kind === "target-unavailable")
    return `${check.id}: target unavailable — ${describeTarget(check.target)}`;
  if (check.kind === "path-absent")
    return `${check.id}: path absent — ${check.path}`;
  if (check.kind === "record-absent")
    return `${check.id}: record absent — ${check.path} ${check.recordPointer}`;
  if (check.kind === "owner-state-absent")
    return `${check.id}: owner state absent — ${check.externalId}`;
  return `${check.id}: command succeeds — ${describeCommand(check.command)}`;
}

function describeApproval(approval: ApprovalRequirement): string {
  if (approval.kind === "confirmation") return "ordinary confirmation";
  if (approval.kind === "brute-force-confirmation")
    return "separate brute-force confirmation";
  if (approval.kind === "force-override")
    return `force override: ${approval.safeguards.join(", ")}`;
  if (approval.kind === "adapter-trust")
    return `adapter trust: ${approval.adapterId}:${approval.contentHash}`;
  return `package trust: ${approval.runner}:${approval.packageName}@${approval.packageVersion}:${approval.adapterHash}`;
}

function describeUpdateApproval(approval: ApprovalRequirement): string {
  if (approval.kind === "adapter-trust")
    return `Adapter ${approval.adapterId} must be trusted before the update`;
  if (approval.kind !== "package-trust") return describeApproval(approval);
  return `Allow ${approval.runner} to run ${approval.packageName}@${approval.packageVersion}`;
}

function describeTarget(target: RemovalTarget): string {
  return target.kind === "source-group"
    ? "Source Group " + target.groupId
    : describeUpdateTarget(target);
}

function indented(lines: readonly string[]): readonly string[] {
  return lines.map((line) => `  - ${line}`);
}

function orNone(lines: readonly string[]): readonly string[] {
  return lines.length === 0 ? ["none"] : lines;
}
