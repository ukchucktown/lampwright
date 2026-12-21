import { describe, expect, it } from "vitest";
import {
  createBrowseModel,
  createTrashSections,
  createSearchModel,
  createNightfallTheme,
  createTuiSections,
  detectTuiColorMode,
  layout,
  matches,
  mouseAction,
  parseMouseReport,
  parseMouseReports,
  reduceBrowse,
  reduceSearch,
  selectionTargets,
  styleTui,
  type TuiState,
} from "../../src/tui/index.js";
import { plan } from "../../src/planning/index.js";
import { type QuarantineOperation } from "../../src/quarantine/index.js";
import { wrapTerminalLine } from "../../src/tui/text.js";
import { MouseReportFramer } from "../../src/tui/terminal.js";
import {
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
  buildPluginBoundary,
  buildSystemSkillFinding,
} from "../../src/testing/index.js";
import { groupedInventory, copiesInventory } from "../support/tui-fixture.js";

describe("Trash projection", () => {
  it("separates recoverable, expired, and blocked operations without scanning", () => {
    const operation = (id: string, expiresAt: string): QuarantineOperation =>
      ({
        id,
        displayNames: [id],
        entries: [
          {
            originalLocation: { path: `/trash/${id}` },
          } as never,
        ],
        removedAt: "2026-01-01T00:00:00.000Z",
        expiresAt,
      }) as QuarantineOperation;
    const recoverable = operation("recoverable", "2026-02-01T00:00:00.000Z");
    const expired = operation("expired", "2025-12-31T00:00:00.000Z");
    const blocked = operation("blocked", "2026-02-01T00:00:00.000Z");
    const unavailable = operation("unavailable", "2026-02-01T00:00:00.000Z");
    const sections = createTrashSections(
      [recoverable, expired, blocked, unavailable],
      new Map([
        [
          "blocked",
          {
            schemaVersion: 1,
            operationId: "blocked",
            status: "blocked",
            entries: [],
          },
        ],
        [
          "unavailable",
          {
            status: "preview-unavailable",
            message: "local state cannot be read",
          },
        ],
      ]),
      new Date("2026-01-01T00:00:00.000Z"),
    );
    expect(
      sections.map((section) => [section.label, section.entries.length]),
    ).toEqual([
      ["Recoverable", 1],
      ["Past retention date", 1],
      ["Needs attention", 2],
    ]);
  });
});

describe("terminal theme", () => {
  const context = (
    environment: Readonly<Record<string, string | undefined>>,
    overrides: { readonly isTTY?: boolean; readonly platform?: string } = {},
  ) => ({
    isTTY: overrides.isTTY ?? true,
    platform: overrides.platform ?? "linux",
    environment,
  });

  it("selects the strongest portable color mode and honors NO_COLOR", () => {
    expect(detectTuiColorMode(context({}, { isTTY: false }))).toBe("none");
    expect(
      detectTuiColorMode(context({ NO_COLOR: "", COLORTERM: "truecolor" })),
    ).toBe("none");
    expect(detectTuiColorMode(context({ TERM: "dumb" }))).toBe("none");
    expect(detectTuiColorMode(context({ COLORTERM: "truecolor" }))).toBe(
      "truecolor",
    );
    expect(detectTuiColorMode(context({ TERM_PROGRAM: "Ghostty" }))).toBe(
      "truecolor",
    );
    expect(detectTuiColorMode(context({ TERM: "xterm-256color" }))).toBe(
      "ansi256",
    );
    expect(
      detectTuiColorMode(
        context({ WT_SESSION: "terminal" }, { platform: "win32" }),
      ),
    ).toBe("truecolor");
    expect(detectTuiColorMode(context({ TERM: "xterm" }))).toBe("ansi16");
  });

  it("uses the Nightfall semantic palette without painting a base background", () => {
    const theme = createNightfallTheme("truecolor");
    expect(styleTui(theme, "title", "title")).toContain(
      "\u001B[1;38;2;130;214;214m",
    );
    expect(styleTui(theme, "border", "│")).toContain("\u001B[38;2;43;46;72m");
    expect(styleTui(theme, "focus", "row")).toContain("48;2;72;78;91");
    expect(theme.styles.title.background).toBeUndefined();
    expect(theme.styles.border.background).toBeUndefined();
    expect(styleTui(createNightfallTheme("ansi256"), "active", "x")).toContain(
      "\u001B[1;38;5;",
    );
  });

  it("wraps deeply indented lines within a narrow terminal", () => {
    const lines = wrapTerminalLine("  demo", 2);
    expect(lines.map((line) => line.trim()).join("")).toBe("demo");
    expect(lines.every((line) => line.length <= 2)).toBe(true);
  });
});

describe("terminal section projection", () => {
  it("makes custom Plugins removable while keeping System Skills protected", () => {
    const sections = createTuiSections(
      buildInventory({
        installations: [buildInstallation()],
        otherFindings: [buildSystemSkillFinding()],
        logicalSkills: [buildLogicalSkill()],
        plugins: [buildPluginBoundary()],
      }),
    );

    expect(
      sections.map((section) => [section.label, section.selectable]),
    ).toEqual([
      ["No shared source", true],
      ["Plugins", true],
      ["System skills", false],
    ]);
    expect(
      sections.at(-1)?.entries.every((entry) => entry.target === null),
    ).toBe(true);
  });

  it("keeps same-named Skills with different content as separate rows", () => {
    const sections = createTuiSections(
      copiesInventory([
        { agent: "claude-code", digest: "a".repeat(64) },
        { agent: "codex", digest: "b".repeat(64) },
        { agent: "gemini-cli", digest: null },
      ]),
    );
    const rows = sections.find((section) => section.key === "ungrouped")!;

    expect(rows.entries.map((entry) => entry.exposedTo)).toEqual([
      ["claude-code"],
      ["codex"],
      ["gemini-cli"],
    ]);
    expect(rows.entries.every((entry) => entry.targets === undefined)).toBe(
      true,
    );
  });

  it("combines only the copies that match and leaves an edited copy alone", () => {
    const sections = createTuiSections(
      copiesInventory([
        { agent: "claude-code", digest: "a".repeat(64) },
        { agent: "codex", digest: "a".repeat(64) },
        { agent: "gemini-cli", digest: "b".repeat(64) },
      ]),
    );
    const rows = sections.find((section) => section.key === "ungrouped")!;

    expect(rows.entries.map((entry) => entry.exposedTo)).toEqual([
      ["claude-code", "codex"],
      ["gemini-cli"],
    ]);
  });

  it("never combines a Plugin-owned Skill with an identical standalone copy", () => {
    const base = copiesInventory([
      { agent: "claude-code", digest: "a".repeat(64) },
      { agent: "codex", digest: "a".repeat(64) },
    ]);
    const owned = buildInstallation({
      ...base.installations[1]!,
      suspension: {
        kind: "unavailable",
        reason: "fixture ownership has no declared suspension authority",
      },
      classification: "managed-plugin-resource",
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
    });
    const sections = createTuiSections(
      buildInventory({
        installations: [base.installations[0]!, owned],
        logicalSkills: base.logicalSkills,
        identityHints: base.identityHints,
        plugins: [
          {
            ...buildPluginBoundary(),
            exposedTo: ["codex"],
            installationIds: [owned.id],
          },
        ],
      }),
    );
    const rows = sections.find((section) => section.key === "ungrouped")!;

    expect(rows.entries).toHaveLength(1);
    expect(rows.entries[0]).toMatchObject({ exposedTo: ["claude-code"] });
    expect(rows.entries[0]?.targets).toBeUndefined();
  });

  it("names the declared source of a System Skill that an account service supplies", () => {
    const sections = createTuiSections(
      buildInventory({
        installations: [],
        otherFindings: [
          buildSystemSkillFinding(),
          {
            ...buildSystemSkillFinding(),
            id: "finding-synced",
            metadata: { "claude-code-synced-skill": { source: "anthropic" } },
          },
        ],
      }),
    );
    const system = sections.find((section) => section.key === "system")!;

    expect(system.selectable).toBe(false);
    expect(
      system.entries.map((entry) => [entry.owner, entry.target]).sort(),
    ).toEqual([
      ["account sync · anthropic", null],
      ["agent runtime", null],
    ]);
  });

  it("collapses a fully selected Group into one Source Group target", () => {
    const sections = createTuiSections(groupedInventory());
    const bundle = sections[0]!;
    const every = new Set(bundle.entries.map((entry) => entry.key));

    expect(selectionTargets(sections, every)).toEqual([
      { kind: "source-group", groupId: "installation-group-1" },
    ]);
    expect(
      selectionTargets(sections, new Set([bundle.entries[0]!.key])),
    ).toEqual([{ kind: "logical-skill", logicalSkillId: "logical-0" }]);
  });

  it("represents an Installation that belongs to no Logical Skill", () => {
    const sections = createTuiSections(
      buildInventory({ installations: [buildInstallation()] }),
    );

    expect(sections[0]?.entries[0]?.target).toEqual({
      kind: "installation",
      installationId: "installation-1",
    });
  });
});

describe("terminal pane navigation", () => {
  const viewport = { rows: 24, columns: 100 };

  it("scrolls a focused detail independently and resets for another entry", () => {
    const sections = createTuiSections(groupedInventory());
    const detailed = sections.map((section, sectionIndex) =>
      sectionIndex === 0
        ? {
            ...section,
            entries: section.entries.map((entry) => ({
              ...entry,
              description: "wrapped detail ".repeat(80),
            })),
          }
        : section,
    );
    const initial = createBrowseModel(detailed, { rows: 18, columns: 50 });
    const focused = reduceBrowse(initial, { kind: "focus", pane: "detail" });
    const scrolled = reduceBrowse(focused, { kind: "move", delta: 2 });

    expect(scrolled.focus).toBe("detail");
    expect(scrolled.detailScroll).toBe(2);
    expect(scrolled.sectionIndex).toBe(initial.sectionIndex);
    expect(scrolled.entryIndex).toBe(initial.entryIndex);

    const changed = reduceBrowse(scrolled, { kind: "point-entry", index: 1 });
    expect(changed.detailScroll).toBe(0);

    const keyboardChanged = reduceBrowse(
      reduceBrowse(scrolled, { kind: "focus", pane: "entries" }),
      { kind: "move", delta: 1 },
    );
    expect(keyboardChanged.detailScroll).toBe(0);
  });

  it("clamps the requested detail height to the current terminal", () => {
    const sections = createTuiSections(groupedInventory());
    const initial = createBrowseModel(sections, viewport);
    const enlarged = reduceBrowse(initial, {
      kind: "resize-detail",
      delta: 100,
    });

    // Two rows above the frame leave two more rows for the panes than before.
    expect(enlarged.detailRows).toBe(15);
    expect(layout(enlarged).detailRows).toBe(15);

    const taller = reduceBrowse(enlarged, {
      kind: "viewport",
      viewport: { rows: 50, columns: 100 },
    });
    expect(layout(taller).detailRows).toBe(15);
  });

  it("advances one row at a time and scrolls only at the viewport margin", () => {
    const sections = createTuiSections(groupedInventory());
    let model = reduceBrowse(
      createBrowseModel(sections, { rows: 14, columns: 90 }),
      { kind: "focus", pane: "entries" },
    );

    let previousScroll = model.entryScroll;
    for (let index = 0; index < 4; index += 1) {
      const next = reduceBrowse(model, { kind: "move", delta: 1 });
      expect(next.entryIndex - model.entryIndex).toBeLessThanOrEqual(1);
      expect(next.entryScroll).toBeGreaterThanOrEqual(previousScroll);
      previousScroll = next.entryScroll;
      model = next;
    }
  });

  it("takes a whole section from the section pane and refuses a protected one", () => {
    const sections = createTuiSections(groupedInventory());
    const model = createBrowseModel(sections, viewport);

    const taken = reduceBrowse(model, { kind: "toggle-select" });
    expect(taken.selected.size).toBe(sections[0]!.entries.length);
    expect(reduceBrowse(taken, { kind: "toggle-select" }).selected.size).toBe(
      0,
    );

    const refused = reduceBrowse(
      createBrowseModel(
        createTuiSections(
          buildInventory({
            installations: [],
            otherFindings: [buildSystemSkillFinding()],
          }),
        ),
        viewport,
      ),
      { kind: "toggle-select" },
    );
    expect(refused.selected.size).toBe(0);
    expect(refused.notice).toContain("cannot be removed");
  });

  it("matches names as a subsequence and ignores descriptions", () => {
    const sections = createTuiSections(groupedInventory());
    const section = sections[0]!;

    expect(matches(section.entries[0]!, section, "apa")).toBe(true);
    expect(matches(section.entries[0]!, section, "zzz")).toBe(false);
    expect(matches(section.entries[0]!, section, "description")).toBe(false);
    expect(matches(section.entries[0]!, section, "acme")).toBe(true);
  });
});

describe("global name-regex search", () => {
  it("matches names only, shows all Skills when blank, and refuses empty-matching expressions", () => {
    const inventory = groupedInventory(["camel", "alpha"]);
    const browse = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 100,
    });
    const typed = reduceSearch(createSearchModel(browse), browse.sections, {
      kind: "type",
      value: "^c.*",
    });
    expect(typed.results.map((result) => result.entry.name)).toEqual(["camel"]);
    const blank = reduceSearch(typed, browse.sections, { kind: "clear" });
    expect(blank.matchError).toBeNull();
    expect(blank.results.map((result) => result.entry.name)).toEqual([
      "alpha",
      "camel",
    ]);
    const refused = reduceSearch(blank, browse.sections, {
      kind: "type",
      value: "^c*",
    });
    expect(refused.matchError).toContain("matches empty text");
    expect(refused.results).toEqual([]);
    const malformed = reduceSearch(blank, browse.sections, {
      kind: "type",
      value: "[",
    });
    expect(malformed.matchError).toContain("Invalid regular expression");
  });

  it("keeps existing selection out of staging and toggles the visible new matches", () => {
    const inventory = groupedInventory(["alpha", "beta"]);
    const browse = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 100,
    });
    const selected = { ...browse, selected: new Set(["skill:logical-0"]) };
    const search = reduceSearch(
      createSearchModel(selected),
      selected.sections,
      {
        kind: "stage-all",
      },
    );
    expect(
      search.results.find((result) => result.entry.name === "alpha")?.existing,
    ).toBe(true);
    expect(search.staged).toEqual(new Set(["skill:logical-1"]));
    expect(
      reduceSearch(search, selected.sections, { kind: "stage-all" }).staged,
    ).toEqual(new Set());
  });
});

describe("terminal pointer input", () => {
  const inventory = groupedInventory();
  const browse: TuiState = {
    screen: "browse",
    inventory,
    model: createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 100,
    }),
  };

  const idle = { dragging: false, doubleClick: false } as const;

  const press = (column: number, row: number, button = 0) => ({
    button,
    column,
    row,
    pressed: true,
  });

  it("parses an SGR report and ignores anything else", () => {
    expect(parseMouseReport(`${String.fromCharCode(27)}[<0;12;7M`)).toEqual({
      button: 0,
      column: 12,
      row: 7,
      pressed: true,
    });
    expect(
      parseMouseReport(`${String.fromCharCode(27)}[<0;12;7m`)?.pressed,
    ).toBe(false);
    expect(parseMouseReport(`${String.fromCharCode(27)}[A`)).toBeNull();
  });

  it("scrolls a removal review with the wheel without changing it", () => {
    const simpleInventory = buildInventory();
    const planState: TuiState = {
      screen: "plan",
      browse: {
        inventory: simpleInventory,
        model: createBrowseModel(createTuiSections(simpleInventory), {
          rows: 24,
          columns: 100,
        }),
      },
      plan: plan(simpleInventory, {
        kind: "targets",
        targets: [
          {
            kind: "installation",
            installationId: simpleInventory.installations[0]!.id,
          },
        ],
        force: false,
        mode: "managed-first",
      }),
      label: "example-skill",
      technicalDetails: true,
      scrollOffset: 0,
      returnReport: null,
    };

    expect(mouseAction(planState, press(4, 8, 65), idle)).toEqual({
      kind: "move",
      delta: 1,
    });
  });

  it("maps a click to the row beneath it in either pane", () => {
    const { headerRows, leftWidth } = layout(browse.model);
    const firstPaneRow = headerRows + 2;
    expect(mouseAction(browse, press(4, firstPaneRow), idle)).toEqual({
      kind: "point-section",
      index: 0,
    });
    expect(
      mouseAction(browse, press(leftWidth + 8, firstPaneRow + 2), idle),
    ).toEqual({
      kind: "point-entry",
      index: 1,
    });
  });

  it("selects on a double click rather than a single one", () => {
    const firstPaneRow = layout(browse.model).headerRows + 2;
    expect(
      mouseAction(browse, press(4, firstPaneRow), {
        dragging: false,
        doubleClick: true,
      }),
    ).toEqual({ kind: "point-toggle", pane: "sections", index: 0 });
  });

  it("moves the pane under the wheel and ignores non-pane wheel input", () => {
    const { headerRows, leftWidth } = layout(browse.model);
    const contentRow = headerRows + 3;
    expect(mouseAction(browse, press(4, contentRow, 64), idle)).toEqual({
      kind: "move-pane",
      pane: "sections",
      delta: -1,
    });
    expect(
      mouseAction(browse, press(leftWidth + 8, contentRow, 65), idle),
    ).toEqual({
      kind: "move-pane",
      pane: "entries",
      delta: 1,
    });
    // Bit 2 is a modifier; the wheel still reports through bits 6 and 0.
    expect(mouseAction(browse, press(4, contentRow, 69), idle)).toEqual({
      kind: "move-pane",
      pane: "sections",
      delta: 1,
    });
    expect(
      mouseAction(browse, press(leftWidth + 1, contentRow, 65), idle),
    ).toEqual({
      kind: "noop",
    });
    expect(mouseAction(browse, press(4, 23, 65), idle)).toEqual({
      kind: "noop",
    });
    const moved = reduceBrowse(browse.model, {
      kind: "move-pane",
      pane: "entries",
      delta: 1,
    });
    expect(moved.focus).toBe("entries");
    expect(moved.entryIndex).toBe(1);
    expect(moved.sectionIndex).toBe(browse.model.sectionIndex);
  });

  it("focuses and scrolls detail content and drags its horizontal divider", () => {
    const grid = layout(browse.model);
    const dividerRow = grid.headerRows + 2 + grid.paneRows;
    const detailRow = dividerRow + 1;

    expect(mouseAction(browse, press(4, detailRow), idle)).toEqual({
      kind: "focus",
      pane: "detail",
    });
    expect(mouseAction(browse, press(4, detailRow, 65), idle)).toEqual({
      kind: "move-pane",
      pane: "detail",
      delta: 1,
    });
    expect(mouseAction(browse, press(4, dividerRow), idle)).toEqual({
      kind: "set-detail-rows",
      rows: grid.detailRows,
    });
    expect(
      mouseAction(browse, press(4, dividerRow - 2, 32), {
        dragging: "detail",
        doubleClick: false,
      }),
    ).toEqual({ kind: "set-detail-rows", rows: grid.detailRows + 2 });
  });

  it("resizes from the divider and ignores motion that is not a drag", () => {
    const { headerRows, leftWidth } = layout(browse.model);
    const paneRow = headerRows + 3;
    expect(mouseAction(browse, press(leftWidth + 1, paneRow), idle).kind).toBe(
      "set-left-percent",
    );
    expect(mouseAction(browse, press(30, paneRow, 32), idle)).toEqual({
      kind: "noop",
    });
    expect(
      mouseAction(browse, press(30, paneRow, 32), {
        dragging: "panes",
        doubleClick: false,
      }).kind,
    ).toBe("set-left-percent");
  });

  it("ignores clicks on chrome, the section header, and empty rows", () => {
    const { headerRows, leftWidth } = layout(browse.model);
    const firstPaneRow = headerRows + 2;
    expect(mouseAction(browse, press(4, 2), idle)).toEqual({ kind: "noop" });
    expect(
      mouseAction(browse, press(leftWidth + 8, firstPaneRow), idle),
    ).toEqual({
      kind: "noop",
    });
    expect(mouseAction(browse, press(4, 90), idle)).toEqual({ kind: "noop" });
    expect(mouseAction(browse, press(4, firstPaneRow, 2), idle)).toEqual({
      kind: "noop",
    });
  });
});

describe("raw terminal pointer input", () => {
  const ESC = String.fromCharCode(27);

  it("takes every report in one read, including a wheel burst", () => {
    expect(
      parseMouseReports(`${ESC}[<65;3;9M${ESC}[<65;3;10M`).map(
        (report) => report.row,
      ),
    ).toEqual([9, 10]);
    expect(parseMouseReports("no mouse here")).toEqual([]);
  });

  it("frames every report-data split after the SGR sentinel", () => {
    const report = `${ESC}[<0;4;5M`;
    // Before `ESC[<` is complete, input remains ordinary terminal input so
    // Esc/cancel cannot be held indefinitely. Every report-data boundary is
    // framed once the SGR sentinel identifies it as mouse input.
    for (let split = 3; split < report.length; split += 1) {
      const framer = new MouseReportFramer();
      expect(framer.push(report.slice(0, split))).toEqual([]);
      expect(framer.pending).toBe(true);
      expect(framer.push(report.slice(split))).toEqual([
        { button: 0, column: 4, row: 5, pressed: true },
      ]);
      expect(framer.pending).toBe(false);
    }
  });

  it("does not hold incomplete or malformed keyboard escape sequences", () => {
    const framer = new MouseReportFramer();
    expect(framer.push(ESC)).toEqual([]);
    expect(framer.pending).toBe(false);
    expect(framer.push(`${ESC}[A`)).toEqual([]);
    expect(framer.pending).toBe(false);
    expect(framer.push(`${ESC}[<x`)).toEqual([]);
    expect(framer.pending).toBe(false);
  });
});
