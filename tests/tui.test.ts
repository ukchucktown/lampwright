import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import {
  createBrowseModel,
  createTrashSections,
  createSearchModel,
  createNightfallTheme,
  createTuiTheme,
  parseThemeDocument,
  createNodeTuiTerminal,
  createTuiSections,
  detectTuiColorMode,
  layout,
  matches,
  mouseAction,
  nightfallThemeDefinition,
  terminalThemeDefinition,
  parseLineTuiAction,
  parseMouseReport,
  parseMouseReports,
  plainTuiTheme,
  plan,
  reduceBrowse,
  reduceSearch,
  renderBrowseLines,
  renderTui,
  runTui,
  searchLayout,
  searchRows,
  searchResults,
  selectionTargets,
  styleTui,
  TuiController,
  type ApprovalRequirement,
  type ExecutionReport,
  type Installation,
  type Inventory,
  type RemovalEvidence,
  type RemovalPlan,
  type QuarantineOperation,
  type TuiAction,
  type TuiDependencies,
  type TuiState,
  type TuiTerminal,
} from "../src/index.js";
import { wrapTerminalLine } from "../src/tui/text.js";
import { MouseReportFramer, parseRawTuiAction } from "../src/tui/terminal.js";
import {
  buildExecutionReport,
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
  buildPluginBoundary,
  buildSystemSkillFinding,
} from "../src/testing/index.js";

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const visibleWidth = (value: string): number =>
  [...value.replace(ansi, "")].length;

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

  it("uses readable Trash review/report text, with IDs only in technical details", () => {
    const operation = trashOperation(
      Array.from({ length: 18 }, (_, index) => `entry-${String(index)}`),
    );
    const browse = trashBrowse(operation, { rows: 10, columns: 76 });
    const review: Extract<TuiState, { screen: "trash-review" }> = {
      screen: "trash-review",
      browse,
      operation,
      kind: "restore",
      preview: {
        schemaVersion: 1 as const,
        operationId: operation.id,
        status: "would-restore",
        entries: operation.entries.map((entry) => ({
          schemaVersion: 1 as const,
          status: "would-restore" as const,
          entryId: entry.id,
          destination: entry.originalLocation.path,
        })),
      },
      technicalDetails: false,
      scrollOffset: 0,
      message: null,
    };
    expect(renderTui(review, plainTuiTheme)).toContain(
      "Restore /tmp/trash-entry-0",
    );
    expect(renderTui(review, plainTuiTheme)).not.toContain("Entry ID:");
    expect(
      renderTui(
        { ...review, technicalDetails: true, scrollOffset: 26 },
        plainTuiTheme,
      ),
    ).toContain("Entry ID: entry-0");
    expect(renderTui({ ...review, scrollOffset: 5 }, plainTuiTheme)).toContain(
      "review 6-",
    );
    const trashFrame = renderTui(
      {
        screen: "browse",
        ...trashBrowse(operation, { rows: 16, columns: 100 }),
      },
      plainTuiTheme,
    );
    expect(trashFrame).toContain("Inventory | Disabled (0) | Trash (1)");
    expect(trashFrame).toContain("enter restore");
    expect(trashFrame).toContain("p purge");
    expect(trashFrame).toContain("esc inventory");
    expect(trashFrame).not.toContain("nothing selected");
    expect(trashFrame).not.toContain("search names by regex");

    const purgeReport: TuiState = {
      screen: "trash-report",
      browse,
      operation,
      kind: "purge",
      result: {
        operationId: operation.id,
        purgedAt: "2026-01-01T00:00:00.000Z",
        entries: [
          {
            entryId: operation.entries[0]!.id,
            status: "blocked",
            reason: "integrity-failed",
          },
        ],
      },
      technicalDetails: false,
      scrollOffset: 0,
    };
    expect(renderTui(purgeReport, plainTuiTheme)).toContain(
      "Could not permanently purge",
    );

    const longOperation = trashOperation([
      "a-very-long-entry-name-that-keeps-a-deeply-nested-original-location-readable",
    ]);
    const narrow = renderTui(
      {
        ...review,
        operation: longOperation,
        browse: trashBrowse(longOperation, { rows: 8, columns: 38 }),
        preview: {
          schemaVersion: 1 as const,
          operationId: longOperation.id,
          status: "would-restore",
          entries: longOperation.entries.map((entry) => ({
            schemaVersion: 1 as const,
            status: "would-restore" as const,
            entryId: entry.id,
            destination: entry.originalLocation.path,
          })),
        },
      },
      plainTuiTheme,
    );
    expect(narrow.split("\n").every((line) => visibleWidth(line) <= 37)).toBe(
      true,
    );
  });

  it("uses gold selection styling for the active view and maps Trash keys", () => {
    const operation = trashOperation(["entry-1"]);
    const browse = trashBrowse(operation, { rows: 20, columns: 100 });
    const theme = createNightfallTheme("truecolor");
    for (const [view, label] of [
      ["inventory", "Inventory"],
      ["disabled", "Disabled (0)"],
      ["trash", "Trash (1)"],
    ] as const) {
      const rendered = renderTui({ screen: "browse", ...browse, view }, theme);
      expect(rendered).toContain(styleTui(theme, "selected", label));
    }
    const themed = renderTui({ screen: "browse", ...browse }, theme);
    expect(themed).toContain(styleTui(theme, "title", "Lampwright"));
    expect(themed).toContain(styleTui(theme, "muted", "Inventory"));
    expect(
      parseLineTuiAction({ screen: "browse", ...browse }, "restore"),
    ).toEqual({ kind: "restore-review" });
    expect(
      parseRawTuiAction({ screen: "browse", ...browse }, "p", {
        name: "p",
        ctrl: false,
      }),
    ).toEqual({ kind: "purge-review" });
    expect(
      mouseAction(
        { screen: "browse", ...browse },
        { button: 0, column: 42, row: 1, pressed: true },
        { dragging: false, doubleClick: false },
      ),
    ).toEqual({ kind: "switch-view", view: "trash" });
    expect(
      mouseAction(
        { screen: "browse", ...browse },
        {
          button: 0,
          column: 4,
          row: layout(browse.model).headerRows + 2,
          pressed: true,
        },
        { dragging: false, doubleClick: true },
      ),
    ).toEqual({ kind: "noop" });
    expect(
      mouseAction(
        { screen: "browse", ...browse },
        {
          button: 0,
          column: 70,
          row: layout(browse.model).headerRows + 3,
          pressed: true,
        },
        { dragging: false, doubleClick: true },
      ),
    ).toEqual({ kind: "select" });
  });

  it("returns Escape from Trash to the preserved Inventory and does not mutate during review", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    const restoreOperation = vi.fn(async () => ({
      operationId: operation.id,
      status: "restored" as const,
      entries: [
        {
          status: "restored" as const,
          entryId: operation.entries[0]!.id,
          destination: operation.entries[0]!.originalLocation.path,
          restoredAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }));
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
        quarantine: fakeTrash(operation, restoreOperation),
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      },
      { rows: 12, columns: 80 },
    );
    await controller.start();
    const original = controller.state;
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "select" });
    expect(controller.state.screen).toBe("trash-review");
    expect(restoreOperation).not.toHaveBeenCalled();
    await controller.dispatch({ kind: "cancel" });
    expect(controller.state.screen).toBe("browse");
    if (controller.state.screen !== "browse")
      throw new Error("expected browse");
    expect(controller.state.view).toBe("trash");
    await controller.dispatch({ kind: "cancel" });
    if (controller.state.screen !== "browse")
      throw new Error("expected inventory");
    expect(controller.state.view).toBe("inventory");
    if (controller.state.screen !== "browse")
      throw new Error("expected browse");
    if (original.screen !== "browse")
      throw new Error("expected original browse");
    expect(controller.state.model).toEqual(original.model);
    expect(controller.state.inventory).toEqual(original.inventory);
  });

  it.each(["restore", "purge"] as const)(
    "requires a visible Trash body to confirm %s",
    async (kind) => {
      const operation = trashOperation(["item"]);
      const quarantine = fakeTrash(operation);
      const restoreOperation = vi.fn(async () => ({
        operationId: operation.id,
        status: "restored" as const,
        entries: [],
      }));
      const purgeOperation = vi.fn(quarantine.purgeOperation);
      const controller = new TuiController({
        scan: async () => groupedInventory(),
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        plan,
        execute: vi.fn(),
        quarantine: { ...quarantine, restoreOperation, purgeOperation },
      });
      await controller.start();
      await controller.dispatch({ kind: "switch-view", view: "trash" });
      await controller.dispatch({
        kind: kind === "restore" ? "restore-review" : "purge-review",
      });
      await controller.dispatch({
        kind: "viewport",
        viewport: { rows: 3, columns: 35 },
      });
      expect(renderTui(controller.state, plainTuiTheme)).toContain(
        "Resize the terminal",
      );
      expect(renderTui(controller.state, plainTuiTheme)).not.toContain(
        "y confirm",
      );
      expect(parseLineTuiAction(controller.state, "yes")).toEqual({
        kind: "noop",
      });
      await controller.dispatch({ kind: "confirm" });
      await controller.waitForTrashExecution();
      expect(restoreOperation).not.toHaveBeenCalled();
      expect(purgeOperation).not.toHaveBeenCalled();
      expect(controller.state).toMatchObject({ screen: "trash-review", kind });
      await controller.dispatch({
        kind: "viewport",
        viewport: { rows: 20, columns: 80 },
      });
      await controller.dispatch({ kind: "confirm" });
      await controller.waitForTrashExecution();
      expect(
        kind === "restore" ? restoreOperation : purgeOperation,
      ).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps a blocked restore review non-mutating when y is pressed", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    const restore = vi.fn();
    const blocked = {
      schemaVersion: 1 as const,
      operationId: operation.id,
      status: "blocked" as const,
      entries: [
        {
          schemaVersion: 1 as const,
          status: "blocked" as const,
          entryId: operation.entries[0]!.id,
          reason: "destination-occupied" as const,
          path: operation.entries[0]!.originalLocation.path,
        },
      ],
    };
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: async () => buildExecutionReport(),
      quarantine: {
        ...fakeTrash(operation, restore),
        previewRestoreOperation: async () => blocked,
      } as NonNullable<TuiDependencies["quarantine"]>,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    await controller.start();
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "move", delta: 2 });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "confirm" });
    expect(controller.state.screen).toBe("trash-review");
    if (controller.state.screen === "trash-review")
      expect(controller.state.message).toContain("no items were changed");
    expect(restore).not.toHaveBeenCalled();
  });

  it("runs confirmed purge through execution and renders partial restore outcomes honestly", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    const purge = vi.fn(async () => ({
      operationId: operation.id,
      purgedAt: "2026-01-01T00:00:00.000Z",
      entries: [
        { entryId: operation.entries[0]!.id, status: "purged" as const },
      ],
    }));
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: async () => buildExecutionReport(),
      quarantine: {
        ...fakeTrash(operation),
        purgeOperation: purge,
      } as NonNullable<TuiDependencies["quarantine"]>,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    await controller.start();
    const original = controller.state;
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "purge-review" });
    expect(controller.state.screen).toBe("trash-review");
    await controller.dispatch({ kind: "confirm" });
    expect(controller.state.screen).toBe("trash-executing");
    await controller.waitForTrashExecution();
    expect(controller.state.screen).toBe("trash-report");
    expect(purge).toHaveBeenCalledTimes(1);

    const report = controller.state as Extract<
      TuiState,
      { screen: "trash-report" }
    >;
    expect(
      renderTui(
        {
          ...report,
          kind: "restore",
          result: {
            operationId: operation.id,
            status: "partial",
            entries: [
              {
                status: "restored",
                entryId: operation.entries[0]!.id,
                destination: operation.entries[0]!.originalLocation.path,
                restoredAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        },
        plainTuiTheme,
      ),
    ).toContain("Restored with concerns");
    await controller.dispatch({ kind: "cancel" });
    await controller.dispatch({ kind: "cancel" });
    if (controller.state.screen !== "browse")
      throw new Error("expected browse");
    if (original.screen !== "browse")
      throw new Error("expected original browse");
    expect(controller.state.model).toEqual(original.model);
    expect(controller.state.inventory).toEqual(original.inventory);
  });

  it("keeps the current position and selection when clicking the active tab", async () => {
    const inventory = groupedInventory(["alpha", "beta"]);
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: async () => buildExecutionReport(),
    });
    await controller.start();
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "move", delta: 1 });
    await controller.dispatch({ kind: "toggle-select" });
    const before = controller.state;
    await controller.dispatch({ kind: "switch-view", view: "inventory" });
    expect(controller.state).toEqual(before);
  });

  it("preserves Inventory Trash state through search and plan round trips", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: async () => buildExecutionReport(),
      quarantine: fakeTrash(operation),
    });
    await controller.start();
    const beforeSearch = controller.state;
    await controller.dispatch({ kind: "open-search" });
    await controller.dispatch({ kind: "cancel" });
    expect(controller.state).toEqual(beforeSearch);
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "cancel" });
    expect(controller.state).toEqual(beforeSearch);
  });

  it("pages, wheels, and clamps an overflowing Trash review on resize", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(
      Array.from({ length: 30 }, (_, index) => `entry-${String(index)}`),
    );
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
        quarantine: fakeTrash(operation),
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      },
      { rows: 10, columns: 60 },
    );
    await controller.start();
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "page", delta: 1 });
    if (controller.state.screen !== "trash-review")
      throw new Error("expected review");
    expect(controller.state.scrollOffset).toBeGreaterThan(0);
    expect(
      mouseAction(
        controller.state,
        { button: 65, column: 2, row: 2, pressed: true },
        { dragging: false, doubleClick: false },
      ),
    ).toEqual({ kind: "move", delta: 1 });
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 7, columns: 24 },
    });
    if (controller.state.screen !== "trash-review")
      throw new Error("expected review");
    expect(controller.state.scrollOffset).toBeGreaterThanOrEqual(0);
  });

  it("renders Trash execution before the confirmed restore mutates", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    const terminal = new ScriptedTerminal([
      { kind: "switch-view", view: "trash" },
      { kind: "select" },
      { kind: "confirm" },
      { kind: "quit" },
    ]);
    const restore = vi.fn(async () => {
      expect(terminal.frames.join("\n")).toContain("Restoring Example skill");
      return {
        operationId: operation.id,
        status: "restored" as const,
        entries: [
          {
            status: "restored" as const,
            entryId: operation.entries[0]!.id,
            destination: operation.entries[0]!.originalLocation.path,
            restoredAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      };
    });
    await runTui(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
        quarantine: fakeTrash(operation, restore),
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      },
      terminal,
    );
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it("keeps Trash open with an honest notice when a second restore preview fails", async () => {
    const inventory = groupedInventory();
    const operation = trashOperation(["entry-1"]);
    let previews = 0;
    const quarantine = {
      ...fakeTrash(operation),
      previewRestoreOperation: async () => {
        previews += 1;
        if (previews > 1) throw new Error("state unavailable");
        return {
          schemaVersion: 1 as const,
          operationId: operation.id,
          status: "would-restore" as const,
          entries: [],
        };
      },
    } as NonNullable<TuiDependencies["quarantine"]>;
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: async () => buildExecutionReport(),
      quarantine,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    await controller.start();
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "select" });
    if (controller.state.screen !== "browse") throw new Error("expected Trash");
    expect(controller.state.model.notice).toContain("could not be previewed");
    expect(renderTui(controller.state, plainTuiTheme)).not.toContain(
      "integrity failed",
    );
  });
});

function trashOperation(ids: readonly string[]): QuarantineOperation {
  return {
    id: "plan-trash-1",
    displayNames: ["Example skill"],
    removedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-02-01T00:00:00.000Z",
    entries: ids.map((id) => ({
      schemaVersion: 1,
      id: id as never,
      kind: "displaced-artifact",
      createdAt: "2026-01-01T00:00:00.000Z",
      removedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-02-01T00:00:00.000Z",
      originalLocation: {
        path: `/tmp/trash-${id}`,
        canonicalPath: `/tmp/trash-${id}`,
        artifactType: { kind: "file" },
      },
      integrity: { algorithm: "sha256", digest: "0".repeat(64) },
      provenance: {} as never,
      restoration: { mode: null, modifiedAt: null },
    })) as never,
  };
}

function trashBrowse(
  operation: QuarantineOperation,
  viewport: { readonly rows: number; readonly columns: number },
) {
  const inventory = buildInventory();
  return {
    inventory,
    model: createBrowseModel(
      createTrashSections(
        [operation],
        new Map([
          [
            operation.id,
            {
              schemaVersion: 1,
              operationId: operation.id,
              status: "would-restore",
              entries: [],
            },
          ],
        ]),
        new Date("2026-01-01T00:00:00.000Z"),
      ),
      viewport,
    ),
    view: "trash" as const,
    operations: new Map([[`trash-operation:${operation.id}`, operation]]),
  };
}

function fakeTrash(
  operation: QuarantineOperation,
  restoreOperation = vi.fn(),
): NonNullable<TuiDependencies["quarantine"]> {
  return {
    list: async () => operation.entries,
    listOperations: async () => [operation],
    quarantine: async () => {
      throw new Error("not used");
    },
    restore: async () => {
      throw new Error("not used");
    },
    previewRestore: async () => {
      throw new Error("not used");
    },
    purge: async () => ({ purgedAt: "2026-01-01T00:00:00.000Z", entries: [] }),
    previewPurge: async () => ({ schemaVersion: 1, entries: [] }),
    previewRestoreOperation: async () => ({
      schemaVersion: 1,
      operationId: operation.id,
      status: "would-restore",
      entries: operation.entries.map((entry) => ({
        schemaVersion: 1,
        status: "would-restore" as const,
        entryId: entry.id,
        destination: entry.originalLocation.path,
      })),
    }),
    restoreOperation,
    previewPurgeOperation: async () => ({
      schemaVersion: 1,
      operationId: operation.id,
      entries: operation.entries.map((entry) => ({
        entryId: entry.id,
        status: "would-purge" as const,
      })),
    }),
    purgeOperation: async () => ({
      operationId: operation.id,
      purgedAt: "2026-01-01T00:00:00.000Z",
      entries: [],
    }),
  } as never;
}

class ScriptedTerminal implements TuiTerminal {
  readonly frames: string[] = [];
  closed = false;

  constructor(private readonly actions: TuiAction[]) {}

  render(state: TuiState): void {
    this.frames.push(renderTui(state));
  }

  async readAction(): Promise<TuiAction> {
    return this.actions.shift() ?? { kind: "quit" };
  }

  close(): void {
    this.closed = true;
  }
}

function managedInstallation(
  overrides: Parameters<typeof buildInstallation>[0] = {},
): Installation {
  const removal: RemovalEvidence = {
    managed: {
      adapterId: "fixture-adapter",
      operationId: "remove",
      availability: { kind: "available" },
      trust: { kind: "trusted" },
      externalId: "managed-skill",
      invocation: {
        kind: "direct",
        command: {
          executable: "fixture-manager",
          arguments: ["remove", "managed-skill"],
        },
      },
      effects: [],
      verifications: [],
    },
    fallback: { kind: "available", requiresSeparateConfirmation: true },
    recordCleanups: [],
  };
  return buildInstallation({
    manager: { id: "fixture-manager" },
    ownership: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    removal,
    ...overrides,
  });
}

function groupedInventory(
  names: readonly string[] = ["alpha", "beta"],
): Inventory {
  const members = names.map((name) =>
    managedInstallation({
      id: `installation-${name}`,
      skill: { name, description: `${name} description` },
      source: { id: "acme/toolkit", url: null },
      exposedTo: ["claude-code", "codex"],
      location: {
        path: `/fixtures/skills/${name}`,
        canonicalPath: `/fixtures/skills/${name}`,
        artifactType: { kind: "directory" },
      },
      identity: {
        strongEvidence: [
          {
            strength: "strong",
            kind: "canonical-target",
            canonicalPath: `/fixtures/skills/${name}`,
          },
        ],
        weakEvidence: [],
      },
    }),
  );
  return buildInventory({
    installations: members,
    logicalSkills: members.map((installation, index) =>
      buildLogicalSkill({
        id: `logical-${String(index)}`,
        skill: installation.skill,
        identity: {
          strongEvidence: [installation.identity.strongEvidence[0]!],
          weakEvidence: [],
        },
        installationIds: [installation.id],
        groupId: "installation-group-1",
        spansGroups: false,
      }),
    ),
    groups: [
      {
        id: "installation-group-1",
        label: "acme/toolkit",
        tier: "declared",
        evidence: {
          tier: "declared",
          kind: "manager-source",
          managerId: "fixture-manager",
          sourceId: "acme/toolkit",
        },
        scope: { kind: "user" },
        installationIds: members.map((installation) => installation.id),
      },
    ],
  });
}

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

  it("keeps the same text and frame geometry with color disabled", () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const colored = renderTui(state, createNightfallTheme("truecolor"));
    const plain = renderTui(state, plainTuiTheme);

    expect(colored).toContain("\u001B[38;2;43;46;72m");
    expect(colored.replace(ansi, "")).toBe(plain);
    expect(plain).not.toContain(String.fromCharCode(27));
    expect(plain).toContain("[ ]");
    expect(plain).toContain("│");
  });

  it("puts the header and one row of key hints above the browse frame", () => {
    const inventory = groupedInventory();
    const model = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 80,
    });
    const plain = renderBrowseLines(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    );

    expect(plain).toHaveLength(23);
    expect(plain[0]).toMatch(
      /^Lampwright Inventory \| .* {2,}nothing selected$/u,
    );
    expect(plain[2]?.[model.viewport.columns - 2]).toBe("─");
    // The last line holds a notice only, so nothing sits under the scrollbar.
    expect(plain.at(-1)?.trim()).toBe("");
    expect(plain[1]).toMatch(
      /^space select · enter remove · u update · d disable · \/ search +\? help · q quit$/u,
    );
    for (const line of plain) {
      expect(visibleWidth(line)).toBe(model.viewport.columns - 1);
    }
    expect(plain[0]).not.toContain("…");
    expect(plain[1]).not.toContain("…");
  });

  it("distinguishes hint keys from their action descriptions", () => {
    const inventory = groupedInventory();
    const model = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 110,
    });
    const state: TuiState = { screen: "browse", inventory, model };
    const theme = createNightfallTheme("truecolor");
    const colored = renderBrowseLines(state, theme)[1]!;
    const plain = renderBrowseLines(state, plainTuiTheme)[1]!;

    for (const key of ["enter", "d", "u", "space", "/", "ctrl+t", "?", "q"])
      expect(colored).toContain(styleTui(theme, "title", key));
    expect(colored).toContain(styleTui(theme, "muted", "remove"));
    expect(colored).toContain(styleTui(theme, "muted", " · "));
    expect(colored.replace(ansi, "")).toBe(plain);
    expect(visibleWidth(colored)).toBe(109);
  });

  it.each([
    { name: "60 columns", columns: 60 },
    { name: "the minimum browse width", columns: 9 },
  ])("keeps the complete Update hint at $name", ({ columns }) => {
    const inventory = groupedInventory();
    const model = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns,
    });
    const lines = renderBrowseLines(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    );

    expect(lines[1]).toContain("u update");
    if (columns === 60) {
      expect(lines[1]).toContain("enter remove");
      expect(lines[1]).toContain("? help · q quit");
      expect(lines[0]).not.toContain("…");
    }
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(columns - 1);
    }
  });

  it("shows only the hints that apply to the view, the pane, and the selection", () => {
    const inventory = groupedInventory();
    const base = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 110,
    });
    const frame = (
      model: typeof base,
      view?: "inventory" | "disabled" | "trash",
    ) =>
      renderBrowseLines(
        {
          screen: "browse",
          inventory,
          model,
          ...(view === undefined ? {} : { view }),
        },
        plainTuiTheme,
      );
    const footer = (
      model: typeof base,
      view?: "inventory" | "disabled" | "trash",
    ) => frame(model, view)[1]!;
    const pinned = /ctrl\+t view · \? help · q quit$/u;

    expect(footer(base)).toMatch(
      /^space select · enter remove · u update · d disable · \/ search · ctrl\+u clear /u,
    );

    const entries = reduceBrowse(base, { kind: "focus", pane: "entries" });
    const one = reduceBrowse(entries, { kind: "toggle-select" });
    expect(footer(one)).toMatch(
      /^space select · enter remove · u update · d disable · \/ search · ctrl\+u clear /u,
    );
    const two = reduceBrowse(reduceBrowse(one, { kind: "move", delta: 1 }), {
      kind: "toggle-select",
    });
    // The row is the same with nothing, one row, or two rows selected.
    expect(footer(two)).toMatch(
      /^space select · enter remove · u update · d disable · \/ search · ctrl\+u clear /u,
    );
    // The header alone gives the number of selected rows.
    expect(frame(two)[0]).toMatch(/ 2 selected$/u);
    expect(footer(two)).not.toMatch(/\d/u);
    expect(footer(one)).toBe(footer(base));
    expect(footer(two)).toBe(footer(base));

    expect(
      footer(reduceBrowse(base, { kind: "focus", pane: "detail" })),
    ).toMatch(/^↑↓ scroll · PgUp PgDn page · tab pane /u);
    expect(footer(base, "disabled")).toMatch(
      /^space select · e enable · u update · \/ search · ctrl\+u clear /u,
    );
    expect(footer(base, "trash")).toMatch(
      /^enter restore · p purge · esc inventory /u,
    );
    expect(frame(base, "trash")[0]).toMatch(/ read-only recovery$/u);

    // The right group depends on the width alone, so it never moves.
    for (const line of [
      footer(base),
      footer(one),
      footer(two),
      footer(base, "disabled"),
      footer(base, "trash"),
    ])
      expect(line).toMatch(pinned);
  });

  it("names the agents on every row, also when all rows have the same agents", () => {
    const inventory = groupedInventory();
    const model = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 110,
    });
    const lines = renderBrowseLines(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    );
    const entryPane = (line: string) => line.slice(line.indexOf("│") + 1);
    const header = entryPane(lines[3]!);
    const rows = [lines[4]!, lines[5]!].map(entryPane);

    // The fixture gives both Skills the same two agents.
    for (const row of rows) expect(row).toMatch(/claude, codex/u);
    expect(rows[0]).toMatch(/^ \[ \] alpha /u);
    expect(rows[1]).toMatch(/^ \[ \] beta /u);
    // The section header keeps the shared facts and leaves the agents to the rows.
    expect(header).toContain("2 skills");
    expect(header).not.toContain("claude");
  });

  it("selects and clears a whole section without a notice", () => {
    const inventory = groupedInventory();
    const base = createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 80,
    });
    const lastLine = (model: typeof base) =>
      renderBrowseLines({ screen: "browse", inventory, model }, plainTuiTheme)
        .at(-1)!
        .trim();

    // Space on a section row takes the whole section.
    const taken = reduceBrowse(base, { kind: "toggle-select" });
    expect(taken.selected.size).toBe(2);
    expect(taken.notice).toBeNull();
    expect(lastLine(taken)).toBe("");

    const cleared = reduceBrowse(taken, { kind: "toggle-select" });
    expect(cleared.selected.size).toBe(0);
    expect(cleared.notice).toBeNull();
    expect(lastLine(cleared)).toBe("");

    const emptied = reduceBrowse(taken, { kind: "clear-selection" });
    expect(emptied.selected.size).toBe(0);
    expect(emptied.notice).toBeNull();
  });

  it("shows a notice on the last line and keeps the key hints", () => {
    const inventory = groupedInventory();
    const model = {
      ...createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 80,
      }),
      notice: "Update requires exactly one target.",
    };
    const lines = renderBrowseLines(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    );

    expect(lines.at(-1)?.trimEnd()).toBe(
      "! Update requires exactly one target.",
    );
    expect(lines[1]).toContain("enter remove");
    expect(lines).toHaveLength(23);
  });

  it("wraps deeply indented lines within a narrow terminal", () => {
    const lines = wrapTerminalLine("  demo", 2);
    expect(lines.map((line) => line.trim()).join("")).toBe("demo");
    expect(lines.every((line) => line.length <= 2)).toBe(true);
  });
  it.each([
    { columns: 118, rows: 15 },
    { columns: 95, rows: 12 },
    { columns: 140, rows: 35 },
  ])(
    "browses Help sections and controls at $columns by $rows and restores Inventory",
    async (viewport) => {
      const inventory = groupedInventory(["alpha", "beta"]);
      const controller = new TuiController(
        {
          scan: async () => inventory,
          plan: vi.fn(() => {
            throw new Error("unexpected plan");
          }),
          execute: vi.fn(async () => {
            throw new Error("unexpected execution");
          }),
        },
        viewport,
      );
      await controller.start();
      await controller.dispatch({ kind: "focus", pane: "entries" });
      await controller.dispatch({ kind: "move", delta: 1 });
      await controller.dispatch({ kind: "toggle-select" });
      const before = controller.state;
      const key = (name: string, text = "") =>
        controller.dispatch(
          parseRawTuiAction(controller.state, text, {
            name,
            ctrl: false,
            shift: false,
            meta: false,
          }),
        );
      const frame = () =>
        renderTui(controller.state, plainTuiTheme).trimEnd().split("\n");
      const pointer = (
        column: number,
        row: number,
        button = 0,
        doubleClick = false,
      ) =>
        controller.dispatch(
          mouseAction(
            controller.state,
            { column, row, button, pressed: true },
            { dragging: false, doubleClick },
          ),
        );
      expect(parseLineTuiAction(before, "help")).toEqual({ kind: "open-help" });
      await key("", "?");
      const first = frame();
      expect(first).toHaveLength(viewport.rows - 1);
      const inventoryLines = renderTui(before, plainTuiTheme).split("\n");
      const split = first[0]!.indexOf("┬");
      const divider = first.findIndex((row) => row.includes("┴"));
      expect(split).toBe(
        inventoryLines.find((row) => row.includes("┬"))!.indexOf("┬"),
      );
      expect(divider).toBe(
        inventoryLines.findIndex((row) => row.includes("┴")),
      );
      expect(first[0]).toMatch(/^─+┬─+$/u);
      expect(first[1]).toMatch(/^Inventory +│Inventory · 3 keys/u);
      expect(first[2]!.slice(split + 1).trim()).toMatch(
        /^enter +Review removal$/u,
      );
      expect(first[divider + 1]!.trim()).toBe("enter  Review removal");
      expect(first[divider + 2]).toContain("checked items");
      expect(first.at(-1)).toContain("esc close");
      const color = createNightfallTheme("truecolor");
      const colored = renderTui(controller.state, color);
      expect(colored).toContain(
        styleTui(color, "warning", "enter  Review removal"),
      );
      expect(colored.replace(ansi, "").trimEnd()).toBe(first.join("\n"));
      await key("down");
      expect(frame()[1]).toContain("│Move and select · 8 keys");
      expect(frame()[divider + 1]).toContain("↑↓  Move one row");
      expect(frame()[divider + 3]).toContain("Mouse: Scroll the wheel");
      await pointer(split + 3, 4, 0, true);
      expect(controller.state).toMatchObject({
        screen: "help",
        focus: "entries",
        entryIndex: 1,
      });
      expect(frame()[divider + 1]).toContain("PgUp PgDn  Move one page");
      await pointer(split + 3, 3, 65);
      expect(frame()[divider + 1]).toContain("tab  Focus next pane");
      await pointer(2, divider + 2);
      expect(controller.state).toMatchObject({ focus: "detail" });
      await key("d", "d");
      expect(controller.state.screen).toBe("help");
      await pointer(2, 4); // App, the third section
      expect(frame()[1]).toContain("│App · 5 keys");
      expect(frame()[divider + 1]).toContain("ctrl+p  Choose a theme");
      await key("return");
      await key("pagedown");
      await key("pagedown");
      expect(frame()[divider + 1]).toContain("q  Quit");
      expect(frame()[divider + 2]).toContain("Exit Lampwright.");
      await controller.dispatch({
        kind: "viewport",
        viewport: { columns: 20, rows: 6 },
      });
      expect(frame()[0]).toContain("│App");
      expect(frame().join("\n")).toMatch(/│q +/u);
      await key("return");
      expect(frame()[0]).toContain("│App");
      expect(frame().at(-2)).toContain("Exit Lampwright.");
      await controller.dispatch({ kind: "viewport", viewport });
      expect(frame()[1]).toContain("│App · 5 keys");
      expect(frame()[divider + 1]).toContain("q  Quit");
      await controller.dispatch({ kind: "resize-panes", delta: 4 });
      expect(frame()[0]!.indexOf("┬")).toBeGreaterThan(split);
      const detailDelta = viewport.rows === 12 ? 1 : -2;
      await controller.dispatch({ kind: "resize-detail", delta: detailDelta });
      expect(frame().findIndex((row) => row.includes("┴"))).toBe(
        divider - detailDelta,
      );
      await key("escape");
      expect(controller.state).toEqual(before);
    },
  );

  it.each([
    { columns: 95, rows: 7 },
    { columns: 95, rows: 6 },
    { columns: 48, rows: 7 },
  ])(
    "keeps sections, keys and detail together in a $columns by $rows Help grid",
    async (viewport) => {
      const controller = new TuiController(
        {
          scan: async () => groupedInventory(["only"]),
          plan,
          execute: async () => buildExecutionReport(),
        },
        viewport,
      );
      await controller.start();
      const before = controller.state;
      await controller.dispatch({ kind: "open-help" });
      const lines = () =>
        renderTui(controller.state, plainTuiTheme).trimEnd().split("\n");
      const frame = lines();
      expect(frame).toHaveLength(viewport.rows - 1);
      expect(frame[0]).toMatch(/^Inventory +│Inventory · 3 keys/u);
      expect(frame[1]).toMatch(/Move and select *│enter +Review removal/u);
      expect(frame[2]).toMatch(/App +│u +Review update/u);
      expect(frame.at(-2)).toContain("Inspect files");
      expect(frame.at(-1)).toContain("esc close");
      const pointer = (column: number, row: number, button = 0) =>
        controller.dispatch(
          mouseAction(
            controller.state,
            { column, row, button, pressed: true },
            { dragging: false, doubleClick: false },
          ),
        );
      const entryColumn = frame[0]!.indexOf("│") + 3;
      await pointer(3, 3);
      expect(lines()[0]).toContain("│App · 5 keys");
      const theme = lines()[1]!;
      expect(theme).toMatch(/│ctrl\+p +Choose a theme/u);
      expect(theme.indexOf("Choose a theme")).toBe(
        lines()[2]!.indexOf("Resize section pane"),
      );
      expect(lines().join("\n")).not.toMatch(/[›>]/u);
      expect(lines().at(-2)).toContain("Preview a theme.");
      await pointer(entryColumn, 3);
      expect(lines().at(-2)).toContain("Change the width");
      const mouseNote = "Mouse: Drag the vertical divider.";
      if (viewport.columns === 95) expect(lines().at(-2)).toContain(mouseNote);
      else {
        await pointer(3, frame.length - 1, 65);
        expect(lines().at(-2)).toContain(mouseNote);
      }
      await controller.dispatch({
        kind: "viewport",
        viewport: { columns: 118, rows: 15 },
      });
      expect(lines()[0]).toMatch(/─┬─/u);
      expect(
        lines().some((row) => row.includes("shift+←→  Resize section pane")),
      ).toBe(true);
      await controller.dispatch({ kind: "viewport", viewport });
      await controller.dispatch({ kind: "cancel" });
      expect(controller.state).toEqual(before);
    },
  );
  it.each(["inventory", "disabled", "trash"] as const)(
    "shows only applicable %s controls and keeps wrapped notes reachable in a narrow pane",
    async (view) => {
      const inventory = groupedInventory(["only"]);
      const controller = new TuiController(
        {
          scan: async () => inventory,
          plan,
          execute: async () => buildExecutionReport(),
          quarantine: fakeTrash(trashOperation(["removed"])),
        },
        { columns: 20, rows: 6 },
      );
      await controller.start();
      if (view !== "inventory")
        await controller.dispatch({ kind: "switch-view", view });
      const before = controller.state;
      const line = (text: string) =>
        controller.dispatch(parseLineTuiAction(controller.state, text));
      const frame = () =>
        renderTui(controller.state, plainTuiTheme).trimEnd().split("\n");
      await line("help");
      expect(frame()[0]).toMatch(new RegExp("│" + view, "i"));
      expect(frame()[2]).toMatch(/App +│/u);
      await line("in");
      await line("enter");
      const collect = async () => {
        const text = () => frame().at(-2)!.slice(0, 18).trim(); // Exclude the detail scrollbar.
        const detail = [text()];
        for (let i = 0; i < 40; i++) {
          const previous = frame().join("\n");
          await line("down");
          const next = frame();
          expect(next).toHaveLength(5);
          expect(next[0]).toContain("│");
          expect(next.every((row) => visibleWidth(row) <= 19)).toBe(true);
          if (next.join("\n") === previous) break;
          detail.push(text());
        }
        return detail.join(" ");
      };
      const explanation = await collect();
      if (view === "trash")
        expect(explanation).toContain("Mouse: Double-click the entry.");
      else {
        expect(explanation).toContain(
          view === "inventory" ? "Review removal" : "Review enable",
        );
        expect(explanation).toContain(
          "the checked items or the focused entry.",
        );
      }
      await controller.dispatch(
        mouseAction(
          controller.state,
          { column: 1, row: 2, button: 0, pressed: true },
          { dragging: false, doubleClick: false },
        ),
      );
      expect(frame()[0]).toContain("│Move");
      await line("in");
      const seen = new Set<string>();
      for (let i = 0; i < 8; i++) {
        for (const row of frame().slice(1, 3))
          seen.add(
            row
              .slice(row.indexOf("│") + 1, -1)
              .trim()
              .split(/  +/u)[0]!,
          );
        await line("down");
      }
      expect(seen.has("ctrl+t")).toBe(true);
      for (const shortcut of ["space", "ctrl+u", "/"])
        expect(seen.has(shortcut)).toBe(view !== "trash");
      await line("enter");
      expect(await collect()).toContain("Mouse: Click a view tab.");
      await line("back");
      expect(controller.state).toEqual(before);
    },
  );
  it.each([
    { columns: 32, rows: 8 },
    { columns: 22, rows: 8 },
    { columns: 20, rows: 6 },
    { columns: 15, rows: 4 },
  ])(
    "keeps both Help lists and detail on screen across focus and resize at $columns by $rows",
    async (viewport) => {
      const controller = new TuiController(
        {
          scan: async () => groupedInventory(["one"]),
          plan,
          execute: async () => buildExecutionReport(),
        },
        viewport,
      );
      await controller.start();
      const browse = controller.state;
      await controller.dispatch({ kind: "open-help" });
      const frame = () =>
        renderTui(controller.state, plainTuiTheme).trimEnd().split("\n");
      const move = async (name: string) =>
        controller.dispatch(
          parseRawTuiAction(controller.state, "", {
            name,
            ctrl: false,
            meta: false,
            shift: false,
          }),
        );
      if (viewport.columns === 20) {
        await move("pagedown");
        expect(frame().at(-2)).toContain("Preview a theme.");
        await move("pageup");
      }
      await move("down");
      await move("tab");
      await move("down");
      expect(frame().join("\n")).toMatch(/│PgUp PgDn/u);
      const lists = frame()
        .filter((row) => row.includes("│") && !row.startsWith("PgUp"))
        .slice(0, 2);
      await move("tab");
      expect(controller.state).toMatchObject({
        focus: "detail",
        sectionIndex: 1,
        entryIndex: 1,
      });
      expect(frame().join("\n")).toMatch(/│PgUp PgDn/u);
      expect(frame().join("\n")).toMatch(/esc/iu);
      expect(frame()).toHaveLength(viewport.rows - 1);
      expect(
        frame().every((row) => visibleWidth(row) <= viewport.columns - 1),
      ).toBe(true);
      for (const hidden of [
        { columns: 14, rows: 8 },
        { columns: 95, rows: 3 },
      ]) {
        await controller.dispatch({ kind: "viewport", viewport: hidden });
        expect(frame().join(" ")).toMatch(/resize/iu);
        expect(frame().join(" ")).toMatch(/esc/iu);
        const before = controller.state;
        await move("right");
        await move("down");
        await controller.dispatch(
          mouseAction(
            controller.state,
            { column: 2, row: 2, button: 65, pressed: true },
            { dragging: false, doubleClick: false },
          ),
        );
        expect(controller.state).toEqual(before);
      }
      await controller.dispatch({ kind: "viewport", viewport });
      expect(
        frame()
          .filter((row) => row.includes("│") && !row.startsWith("PgUp"))
          .slice(0, 2),
      ).toEqual(lists);
      await move("escape");
      expect(controller.state).toEqual(browse);
    },
  );
  it.each([terminalThemeDefinition, nightfallThemeDefinition])(
    "highlights only the focused Help list row with the $name theme",
    async (definition) => {
      const controller = new TuiController(
        {
          scan: async () => groupedInventory(["one"]),
          plan,
          execute: async () => buildExecutionReport(),
        },
        { columns: 95, rows: 12 },
      );
      await controller.start();
      await controller.dispatch({ kind: "open-help" });
      const state = controller.state;
      if (state.screen !== "help") throw new Error("Expected Help");
      const theme = createTuiTheme(definition, "truecolor");
      const { leftWidth, rightWidth } = layout(state.browse.model);
      const divider = styleTui(theme, "border", "│");
      const section = "Inventory".padEnd(leftWidth);
      const plainKey = "enter  " + styleTui(theme, "muted", "Review removal");
      const highlightedKey = styleTui(
        theme,
        "focus",
        "enter  Review removal".padEnd(rightWidth),
      );
      const frame = () => renderTui(controller.state, theme).split("\n");

      expect(
        frame()[1]!.startsWith(styleTui(theme, "focus", section) + divider),
      ).toBe(true);
      expect(frame()[2]).toContain(divider + plainKey);
      await controller.dispatch({ kind: "focus", pane: "entries" });
      expect(frame()[1]!.startsWith(section + divider)).toBe(true);
      expect(frame()[2]).toContain(divider + highlightedKey);
      expect(frame()[3]).toContain(
        divider + "u      " + styleTui(theme, "muted", "Review update"),
      );
      await controller.dispatch({ kind: "focus", pane: "detail" });
      expect(frame()[1]!.startsWith(section + divider)).toBe(true);
      expect(frame()[2]).toContain(divider + plainKey);
      expect(frame().join("\n")).toContain(
        styleTui(theme, "warning", "enter  Review removal"),
      );
    },
  );

  it("maps stacked definitions to their shortcut and highlights all its visible lines", async () => {
    const viewport = { columns: 32, rows: 18 };
    const controller = new TuiController(
      {
        scan: async () => groupedInventory(["one"]),
        plan,
        execute: async () => buildExecutionReport(),
      },
      viewport,
    );
    await controller.start();
    await controller.dispatch({ kind: "open-help" });
    await controller.dispatch({ kind: "point-section", index: 2 });
    const color = createNightfallTheme("truecolor");
    const lines = () =>
      renderTui(controller.state, plainTuiTheme).trimEnd().split("\n");
    const width = lines()[0]!.indexOf("┬");
    const entry = (i: number) =>
      lines()
        [i]!.slice(width + 1, -1)
        .trimEnd();
    const definitionRow = lines().findIndex((row) =>
      row.includes("│Resize section pane"),
    );
    expect(definitionRow).toBeGreaterThan(0);
    expect(entry(definitionRow - 1)).toBe("shift+←→");
    await controller.dispatch(
      mouseAction(
        controller.state,
        { column: width + 3, row: definitionRow + 1, button: 0, pressed: true },
        { dragging: false, doubleClick: false },
      ),
    );
    expect(controller.state).toMatchObject({
      screen: "help",
      focus: "entries",
      entryIndex: 1,
    });
    const colored = renderTui(controller.state, color).split("\n");
    const detail = colored
      .map((row) => row.replace(ansi, ""))
      .findIndex((row) => row.includes("┴"));
    expect(colored[detail + 2]!.replace(ansi, "")).toContain(
      "Change the width",
    );
    const rightWidth = viewport.columns - width - 3;
    for (const text of ["shift+←→", "Resize section pane"]) {
      expect(colored.join("\n")).toContain(
        styleTui(color, "focus", text.padEnd(rightWidth)),
      );
    }
    expect(colored.join("\n")).toContain(
      styleTui(color, "border", "│") + "ctrl+p",
    );
    expect(colored.join("\n")).toContain(
      styleTui(color, "muted", "Choose a theme"),
    );
    await controller.dispatch({ kind: "move", delta: 1 });
    expect(controller.state).toMatchObject({ entryIndex: 2 });
    await controller.dispatch({
      kind: "viewport",
      viewport: { columns: 15, rows: 4 },
    });
    await controller.dispatch({ kind: "point-entry", index: 0 });
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      seen.add(lines()[1]!.split("│")[1]!.trim());
      await controller.dispatch({ kind: "page", delta: 1 });
    }
    expect([...seen].join(" ")).toMatch(/Choose a theme/u);
    await controller.dispatch({ kind: "page", delta: -1 });
    expect(controller.state.screen).toBe("help");
  });
  it.each([32, 80])(
    "aligns Theme and Add agents modal frames to the same content insets at %i columns",
    (columns) => {
      const inventory = groupedInventory(["only"]);
      const browse = {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          columns,
          rows: 28,
        }),
      };
      const installation = {
        ...inventory.installations[0]!,
        skill: { name: "l".repeat(120), description: null },
      };
      const modal = { screen: "add-agent", browse, installation } as const;
      const picker = {
        ...modal,
        stage: "selection",
        picker: {
          previous: null,
          agents: Array.from({ length: 16 }, (_, i) => `agent-${i}`),
          installedAgents: [],
          selectedAgents: new Set<string>(),
          query: "",
          index: 0,
        },
      } as const;
      const plan = {
        installationId: installation.id,
        selectedAgents: ["antigravity-cli"],
        destinations: [],
        block: null,
      };
      const states: TuiState[] = [
        {
          screen: "theme",
          browse,
          choices: [
            {
              name: "nightfall",
              source: "built-in",
              path: null,
              theme: nightfallThemeDefinition,
              problem: null,
            },
          ],
          index: 0,
          notice: null,
        },
        {
          screen: "add-agent-installation",
          browse,
          installations: [installation],
          index: 0,
        },
      ];
      const color = createNightfallTheme("truecolor");
      const fullScreen: TuiState[] = [
        {
          ...modal,
          stage: "review",
          picker: picker.picker,
          plan,
          scrollOffset: 0,
        },
        { ...modal, stage: "execution", plan },
        {
          ...modal,
          stage: "result",
          scrollOffset: 0,
          report: {
            status: "blocked",
            message: "Destination changed",
            results: [],
          },
        },
      ];
      // Review, execution and results use the full-screen review layout of the other plans.
      for (const state of fullScreen) {
        const lines = renderTui(state, color)
          .replace(ansi, "")
          .trimEnd()
          .split("\n");
        expect(lines.join("\n"), state.screen).not.toMatch(/[┌└│]/u);
        expect(lines[0]).toMatch(/^Lampwright - /u);
        expect(lines.join("")).toContain("l".repeat(columns - 1));
        for (const line of lines)
          expect(visibleWidth(line)).toBeLessThanOrEqual(columns - 1);
      }
      for (const state of states) {
        const colored = renderTui(state, color);
        const lines = colored.replace(ansi, "").split("\n");
        const top = lines.findIndex((line) => line.includes("┌"));
        const bottom = lines.findIndex((line) => line.includes("└"));
        expect(top, state.screen).toBeGreaterThanOrEqual(0);
        const left = lines[top]!.indexOf("┌"),
          right = lines[top]!.indexOf("┐");
        expect(right - left).toBeGreaterThan(4);
        const title = lines[top]!.slice(left, right + 1);
        expect(title).toMatch(/^┌ {2}[^ ─]/u);
        const titleText = title.slice(1, -1).replace(/─+$/u, "");
        expect(colored).toContain(styleTui(color, "muted", titleText));
        const footer = lines[bottom]!.slice(left, right + 1);
        expect(footer).toMatch(/^└(?:─+|─* {2}.+ {2})┘$/u);
        for (const line of lines.slice(top + 1, bottom)) {
          expect(line.slice(left, left + 3)).toBe("│  ");
          expect(line.slice(right - 2, right + 1)).toBe("  │");
        }
        expect(lines[top + 1]!.slice(left + 3, right - 2).trim()).toBe("");
        expect(lines[bottom - 1]!.slice(left + 3, right - 2).trim()).toBe("");
        expect(lines[top + 2]!.slice(left + 3, right - 2).trim()).not.toBe("");
        // Filtered results reserve their slots so the Search field stays in place.
        if (
          state.screen !== "add-agent" ||
          state.stage !== "selection" ||
          !state.picker.query
        )
          expect(lines[bottom - 2]!.slice(left + 3, right - 2).trim()).not.toBe(
            "",
          );
      }
    },
  );
  it.each([
    { columns: 110, rows: 30 },
    { columns: 80, rows: 24 },
    { columns: 60, rows: 18 },
    { columns: 44, rows: 12 },
    { columns: 20, rows: 6 },
  ])("keeps the overlays inside a $columns by $rows terminal", (viewport) => {
    const inventory = groupedInventory();
    const model = createBrowseModel(createTuiSections(inventory), viewport);
    const browse = { inventory, model };
    const states: TuiState[] = [
      {
        screen: "theme",
        browse,
        index: 1,
        notice: null,
        choices: [
          {
            name: "terminal",
            source: "built-in",
            path: null,
            theme: terminalThemeDefinition,
            problem: null,
          },
          {
            name: "broken",
            source: "custom",
            path: "/themes/a-long-directory-name/broken.toml",
            theme: null,
            problem: 'title: "blurple" is not a color or an attribute',
          },
        ],
      },
    ];
    for (const state of states) {
      for (const theme of [plainTuiTheme, createNightfallTheme("truecolor")]) {
        const lines = renderTui(state, theme).split("\n").slice(0, -1);
        expect(lines.length).toBeLessThanOrEqual(viewport.rows - 1);
        for (const line of lines)
          expect(visibleWidth(line)).toBeLessThanOrEqual(viewport.columns - 1);
        const drawn = lines.join("\n").replace(ansi, "");
        if (viewport.columns >= 60) expect(drawn).toContain("┌");
        if (viewport.columns <= 20) expect(drawn).not.toContain("┌");
        // A panel is drawn over the browse view, which stays around it.
        if (drawn.includes("┌"))
          expect(lines[0]?.replace(ansi, "")).toMatch(/^Lamp/u);
      }
    }
  });

  it("keeps line-oriented terminal output monochrome", () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString("utf8");
    });
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
      { theme: createNightfallTheme("truecolor") },
    );

    terminal.render(state);
    terminal.close();
    expect(written).not.toContain(String.fromCharCode(27));
    expect(written).toContain("Lampwright");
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

  it("shows identical copies of one Skill as one row that targets every copy", () => {
    const inventory = copiesInventory([
      { agent: "claude-code", digest: "a".repeat(64) },
      { agent: "codex", digest: "a".repeat(64) },
      { agent: "gemini-cli", digest: "a".repeat(64) },
    ]);
    const sections = createTuiSections(inventory);
    const rows = sections.find((section) => section.key === "ungrouped")!;

    expect(rows.entries).toHaveLength(1);
    const row = rows.entries[0]!;
    expect(row).toMatchObject({
      name: "shared-skill",
      exposedTo: ["claude-code", "codex", "gemini-cli"],
      paths: [
        "/fixtures/claude-code/shared-skill",
        "/fixtures/codex/shared-skill",
        "/fixtures/gemini-cli/shared-skill",
      ],
      note: null,
    });
    const targets = selectionTargets(sections, new Set([row.key]));
    expect(targets).toEqual([
      { kind: "logical-skill", logicalSkillId: "logical-claude-code" },
      { kind: "logical-skill", logicalSkillId: "logical-codex" },
      { kind: "logical-skill", logicalSkillId: "logical-gemini-cli" },
    ]);
    expect(row.availabilityTargets).toEqual(targets);
    expect(
      plan(inventory, {
        kind: "targets",
        targets,
        force: false,
        mode: "managed-first",
      }).targets,
    ).toEqual(targets);
    expect(
      searchResults(sections, "shared").map((result) => result.entry.key),
    ).toEqual([row.key]);
    const model = createBrowseModel(sections, { rows: 24, columns: 150 });
    const preview = renderTui(
      {
        screen: "search",
        browse: { inventory, model, view: "inventory" },
        model: createSearchModel(model),
      },
      plainTuiTheme,
    );
    expect(preview).toContain("Exposure: claude, codex, gemini-cli");
    expect(preview).toContain("/fixtures/claude-code/shared-skill");
    // Presentation only: the Inventory still holds one record for each copy.
    expect(inventory.logicalSkills).toHaveLength(3);
    expect(inventory.installations).toHaveLength(3);
  });

  it.each([
    { other: "codex", expected: "agy, codex" },
    { other: "antigravity-cli", expected: "agy" },
  ])(
    "keeps the correct Antigravity labels when combining with a $other copy",
    ({ other, expected }) => {
      const digest = "a".repeat(64);
      const copies = copiesInventory([
        { agent: "antigravity", digest },
        { agent: other, digest },
      ]);
      const [first, second] = copies.installations;
      const agents = ["antigravity", "antigravity-cli"];
      const shared = {
        ...first!,
        exposedTo: agents,
        harnessExposures: agents.map((harnessId) => ({
          ...first!.harnessExposures[0]!,
          harnessId,
        })),
        agentDestinations: [{ path: first!.location.path, agents }],
      };
      const standAlone = buildInventory({ installations: [shared] });
      expect(createTuiSections(standAlone)[0]?.entries[0]).toMatchObject({
        exposedTo: agents,
      });

      const combined = buildInventory({
        ...copies,
        installations: [shared, second!],
      });
      const sections = createTuiSections(combined);
      const results = searchResults(sections, "^shared-skill$");
      expect(results).toHaveLength(1);
      const entry = results[0]!.entry;
      expect(entry.exposedTo).toEqual([...new Set([...agents, other])].sort());
      const model = createBrowseModel(sections, { rows: 24, columns: 150 });
      const frame = renderBrowseLines(
        { screen: "browse", inventory: combined, model },
        plainTuiTheme,
      );
      const row = frame.find((line) => line.includes("[ ] shared-skill"));
      expect(row?.trimEnd().split(/ {2,}/u).at(-1)).toBe(expected);
      expect(frame.join("\n")).toContain("Antigravity App + CLI");
    },
  );

  it("keeps Junie and Pi on a Skill row without universal", () => {
    const digest = "a".repeat(64);
    const inventory = copiesInventory([
      { agent: "junie", digest },
      { agent: "pi", digest },
    ]);
    const sections = createTuiSections(inventory);
    const model = createBrowseModel(sections, { rows: 24, columns: 150 });
    const frame = renderTui(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    );
    expect(frame).toMatch(/shared-skill +junie, pi/u);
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

  it("shows the owned Skill names and selects a custom Plugin boundary", () => {
    const alpha = buildInstallation({
      id: "plugin-alpha",
      classification: "managed-plugin-resource",
      skill: { name: "alpha-skill", description: "Alpha capability" },
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
    });
    const beta = buildInstallation({
      id: "plugin-beta",
      classification: "managed-plugin-resource",
      skill: { name: "beta-skill", description: "Beta capability" },
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
    });
    const inventory = buildInventory({
      installations: [alpha, beta],
      plugins: [
        {
          ...buildPluginBoundary(),
          installationIds: [alpha.id, beta.id],
        },
      ],
    });
    const sections = createTuiSections(inventory);

    expect(sections[0]).toMatchObject({
      label: "Plugins",
      selectable: true,
      entries: [
        {
          exposedTo: ["fixture-agent"],
          target: {
            kind: "plugin",
            pluginBoundaryId: "fixture-plugin",
          },
        },
        {
          name: "alpha-skill",
          description: "Alpha capability",
          target: null,
          selectable: false,
        },
        {
          name: "beta-skill",
          description: "Beta capability",
          target: null,
          selectable: false,
        },
      ],
    });

    const focused = reduceBrowse(
      createBrowseModel(sections, { rows: 24, columns: 100 }),
      { kind: "focus", pane: "entries" },
    );
    const selected = reduceBrowse(focused, { kind: "toggle-select" });
    expect(selectionTargets(sections, selected.selected)).toEqual([
      { kind: "plugin", pluginBoundaryId: "fixture-plugin" },
    ]);
    const expanded = reduceBrowse(focused, {
      kind: "tree",
      direction: "right",
    });
    const skillFocused = reduceBrowse(expanded, {
      kind: "tree",
      direction: "right",
    });
    const rendered = renderBrowseLines(
      { screen: "browse", inventory, model: skillFocused },
      plainTuiTheme,
    ).join("\n");
    expect(rendered).toContain("├─ alpha-skill");
    expect(rendered).toContain("└─ beta-skill");
    expect(rendered).toContain("Alpha capability");
    expect(rendered).not.toContain("Beta capability");
  });

  it("keeps runtime-default Plugins visible and protected beside custom Plugins", () => {
    const custom = buildPluginBoundary();
    const runtime = buildPluginBoundary({
      id: "runtime-plugin",
      pluginId: "runtime-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "runtime-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
      runtimeDefault: true,
    });
    const inventory = buildInventory({
      installations: [],
      plugins: [custom, runtime],
    });
    const sections = createTuiSections(inventory);
    const plugins = sections.find((section) => section.key === "plugins")!;
    const system = sections.find(
      (section) => section.key === "system-plugins",
    )!;
    expect(system.selectable).toBe(false);
    const customEntry = plugins.entries.find(
      (entry) => entry.key === `plugin:${custom.id}`,
    )!;
    const runtimeEntry = system.entries.find(
      (entry) => entry.key === `plugin:${runtime.id}`,
    )!;

    expect(customEntry.target).toEqual({
      kind: "plugin",
      pluginBoundaryId: custom.id,
    });
    expect(runtimeEntry).toMatchObject({
      target: null,
      note: expect.stringContaining("protected"),
    });
    expect(
      selectionTargets(sections, new Set([customEntry.key, runtimeEntry.key])),
    ).toEqual([{ kind: "plugin", pluginBoundaryId: custom.id }]);

    const runtimeFocused = createBrowseModel([system], {
      rows: 24,
      columns: 100,
    });
    expect(
      renderBrowseLines(
        { screen: "browse", inventory, model: runtimeFocused },
        plainTuiTheme,
      ).join("\n"),
    ).toContain("agent default · protected");
  });

  it("keeps a large Plugin navigable one Skill description at a time", () => {
    const installations = Array.from({ length: 40 }, (_, index) => {
      const suffix = String(index + 1).padStart(2, "0");
      return buildInstallation({
        id: `large-plugin-${suffix}`,
        classification: "managed-plugin-resource",
        skill: {
          name: `skill-${suffix}`,
          description: `Description for skill ${suffix}`,
        },
        plugin: { id: "large-plugin", version: "1.0.0" },
        pluginBoundaryId: "large-plugin",
        ownership: {
          kind: "plugin",
          pluginId: "large-plugin",
          independentlySelectable: false,
          confidence: "declared",
        },
      });
    });
    const inventory = buildInventory({
      installations,
      plugins: [
        {
          ...buildPluginBoundary({
            id: "large-plugin",
            pluginId: "large-plugin",
            ownership: {
              kind: "plugin",
              pluginId: "large-plugin",
              independentlySelectable: false,
              confidence: "declared",
            },
          }),
          installationIds: installations.map((item) => item.id),
        },
      ],
    });
    const sections = createTuiSections(inventory);
    const model = reduceBrowse(
      reduceBrowse(
        reduceBrowse(createBrowseModel(sections, { rows: 18, columns: 90 }), {
          kind: "focus",
          pane: "entries",
        }),
        { kind: "tree", direction: "right" },
      ),
      { kind: "point-entry", index: 40 },
    );

    expect(sections[0]?.entries).toHaveLength(41);
    expect(model.entryScroll).toBeGreaterThan(0);
    expect(reduceBrowse(model, { kind: "toggle-select" }).selected).toEqual(
      new Set(),
    );
    const rendered = renderBrowseLines(
      { screen: "browse", inventory, model },
      plainTuiTheme,
    ).join("\n");
    expect(rendered).toContain("Description for skill 40");
    expect(rendered).not.toContain("Description for skill 01");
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

  it("renders the detail scrollbar and leaves later content reachable", () => {
    const inventory = groupedInventory();
    const sections = createTuiSections(inventory);
    const detailed = sections.map((section, sectionIndex) =>
      sectionIndex === 0
        ? {
            ...section,
            entries: section.entries.map((entry, entryIndex) =>
              entryIndex === 0
                ? {
                    ...entry,
                    description: null,
                    paths: Array.from(
                      { length: 10 },
                      (_, index) => `/detail/path-${String(index + 1)}`,
                    ),
                  }
                : entry,
            ),
          }
        : section,
    );
    let model = createBrowseModel(detailed, viewport);
    model = reduceBrowse(model, { kind: "focus", pane: "detail" });
    model = reduceBrowse(model, { kind: "move", delta: 3 });

    const state: TuiState = { screen: "browse", inventory, model };
    const rendered = renderBrowseLines(state, plainTuiTheme).join("\n");
    const theme = createNightfallTheme("truecolor");
    const colored = renderBrowseLines(state, theme).join("\n");

    expect(rendered).toContain("/detail/path-1");
    expect(rendered).toContain("/detail/path-6");
    expect(rendered).not.toContain("/detail/path-7");
    expect(rendered).not.toContain("detail ");
    expect(rendered).not.toContain("focus=");
    expect(rendered).not.toContain("section=");
    expect(rendered).not.toContain("entry=");
    expect(rendered).not.toContain("▕");
    expect(rendered).not.toContain("█");
    expect(colored).toContain(styleTui(theme, "path", "│"));
    // The thumb has no track: only the pane divider is in the border style.
    expect(colored).not.toContain(styleTui(theme, "border", "│") + "\n");
  });

  it("leaves the browse status row free of navigation diagnostics", () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), viewport),
    };
    const rendered = renderBrowseLines(state, plainTuiTheme).join("\n");

    expect(rendered).not.toContain("focus=");
    expect(rendered).not.toContain("section=");
    expect(rendered).not.toContain("entry=");
  });

  it("keeps the detail pane read-only and backs out to entries", async () => {
    const inventory = groupedInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      viewport,
    );
    await controller.start();
    await controller.dispatch({ kind: "focus", pane: "detail" });
    await controller.dispatch({ kind: "toggle-select" });

    if (controller.state.screen !== "browse")
      throw new Error("expected browse");
    expect(controller.state.model.selected.size).toBe(0);
    expect(controller.state.model.focus).toBe("detail");

    await controller.dispatch({ kind: "cancel" });
    if (controller.state.screen !== "browse")
      throw new Error("expected browse");
    expect(controller.state.model.focus).toBe("entries");
  });

  it("renders a frame of constant height that never reaches the last column", () => {
    const inventory = groupedInventory();
    const base = createBrowseModel(createTuiSections(inventory), viewport);
    for (const size of [
      { rows: 24, columns: 100 },
      { rows: 14, columns: 62 },
      { rows: 50, columns: 200 },
    ]) {
      const model = reduceBrowse(base, { kind: "viewport", viewport: size });
      const lines = renderBrowseLines({ screen: "browse", inventory, model });
      expect(lines).toHaveLength(size.rows - 1);
      for (const line of lines)
        expect(visibleWidth(line)).toBeLessThanOrEqual(size.columns - 1);
    }
  });

  it("keeps every divider intact through repeated terminal and pane resizing", () => {
    const inventory = groupedInventory();
    let model = createBrowseModel(createTuiSections(inventory), viewport);
    const commands = [
      { kind: "viewport", viewport: { rows: 16, columns: 72 } },
      { kind: "set-left-percent", percent: 55 },
      { kind: "resize-detail", delta: 3 },
      { kind: "viewport", viewport: { rows: 32, columns: 140 } },
      { kind: "resize-panes", delta: -12 },
      { kind: "resize-detail", delta: -4 },
    ] as const;

    for (const command of commands) {
      model = reduceBrowse(model, command);
      const lines = renderBrowseLines({ screen: "browse", inventory, model });
      const grid = layout(model);
      const plain = lines.map((line) => line.replace(ansi, ""));

      expect(lines).toHaveLength(model.viewport.rows - 1);
      expect(plain[grid.headerRows]?.[grid.leftWidth]).toBe("┬");
      for (
        let row = grid.headerRows + 1;
        row < grid.headerRows + 1 + grid.paneRows;
        row += 1
      )
        expect(plain[row]?.[grid.leftWidth]).toBe("│");
      expect(plain[grid.headerRows + 1 + grid.paneRows]?.[grid.leftWidth]).toBe(
        "┴",
      );
      for (const line of lines) expect(visibleWidth(line)).toBe(grid.usable);
    }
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

  it("never draws beyond a terminal that is temporarily too small", () => {
    const inventory = groupedInventory();
    const base = createBrowseModel(createTuiSections(inventory), viewport);
    for (const size of [
      { rows: 8, columns: 40 },
      { rows: 7, columns: 40 },
      { rows: 12, columns: 20 },
      { rows: 4, columns: 2 },
    ]) {
      const model = reduceBrowse(base, { kind: "viewport", viewport: size });
      const lines = renderBrowseLines({ screen: "browse", inventory, model });
      expect(lines.length).toBeLessThanOrEqual(size.rows - 1);
      for (const line of lines)
        expect(visibleWidth(line)).toBeLessThanOrEqual(size.columns - 1);
    }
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

  it("renders the same focused row after equivalent keyboard and click movement", () => {
    const inventory = groupedInventory();
    const sections = createTuiSections(inventory);
    const initial = createBrowseModel(sections, viewport);
    const keyboard = reduceBrowse(
      reduceBrowse(initial, { kind: "focus", pane: "entries" }),
      { kind: "move", delta: 1 },
    );
    const clicked = reduceBrowse(initial, { kind: "point-entry", index: 1 });

    expect(clicked.focus).toBe("entries");
    expect(clicked.entryIndex).toBe(1);
    expect(renderTui({ screen: "browse", inventory, model: clicked })).toBe(
      renderTui({ screen: "browse", inventory, model: keyboard }),
    );
    // The default theme marks the focused row with reverse video.
    expect(
      renderTui({ screen: "browse", inventory, model: clicked }),
    ).toContain("\u001B[1;7m");
    expect(
      renderTui(
        { screen: "browse", inventory, model: clicked },
        createNightfallTheme("truecolor"),
      ),
    ).toContain("48;2;72;78;91");

    const doubleClicked = reduceBrowse(initial, {
      kind: "point-toggle",
      pane: "entries",
      index: 1,
    });
    expect(doubleClicked.focus).toBe("entries");
    expect(doubleClicked.entryIndex).toBe(1);
    expect(doubleClicked.selected).toContain(sections[0]!.entries[1]!.key);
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

  it("plans the selection, collapsing a whole bundle into its Group", async () => {
    const inventory = groupedInventory();
    const planned: RemovalPlan["targets"][] = [];
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan: (current, intent) => {
          const removalPlan = plan(current, intent);
          planned.push(removalPlan.targets);
          return removalPlan;
        },
        execute: async () => buildExecutionReport(),
      },
      viewport,
    );

    await controller.start();
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "select" });

    expect(planned[0]).toEqual([
      { kind: "source-group", groupId: "installation-group-1" },
    ]);
  });

  it("retains terminal resizes received during plan, execution, and report screens", async () => {
    const inventory = groupedInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      viewport,
    );

    await controller.start();
    await controller.dispatch({ kind: "select" });
    expect(controller.state.screen).toBe("plan");

    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 18, columns: 76 },
    });
    if (controller.state.screen !== "plan") throw new Error("expected plan");
    expect(controller.state.browse.model.viewport).toEqual({
      rows: 18,
      columns: 76,
    });

    await controller.dispatch({ kind: "cancel" });
    const returned = controller.state as TuiState;
    if (returned.screen !== "browse") throw new Error("expected browse");
    expect(returned.model.viewport).toEqual({ rows: 18, columns: 76 });

    const reportController = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      viewport,
    );
    await reportController.start();
    await reportController.dispatch({ kind: "select" });
    await reportController.dispatch({ kind: "confirm" });
    expect(reportController.state.screen).toBe("executing");
    await reportController.dispatch({
      kind: "viewport",
      viewport: { rows: 20, columns: 84 },
    });
    const resizedExecution = reportController.state as TuiState;
    if (resizedExecution.screen !== "executing")
      throw new Error("expected execution feedback");
    expect(resizedExecution.browse.model.viewport).toEqual({
      rows: 20,
      columns: 84,
    });
    await reportController.waitForExecution();
    const resizedReport = reportController.state as TuiState;
    if (resizedReport.screen !== "report") throw new Error("expected report");
    expect(resizedReport.browse.model.viewport).toEqual({
      rows: 20,
      columns: 84,
    });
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

  it("adds staged matches only on done and leaves System Skills visible but protected", async () => {
    const regular = groupedInventory(["alpha"]);
    const system = buildSystemSkillFinding({
      skill: { name: "system-alpha", description: "runtime" },
    });
    const inventory = buildInventory({
      installations: regular.installations,
      logicalSkills: regular.logicalSkills,
      groups: regular.groups,
      otherFindings: [system],
    });
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 24, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "open-search", value: "alpha" });
    const opened = controller.state;
    if (opened.screen !== "search") throw new Error("expected search");
    expect(opened.model.results).toHaveLength(2);
    await controller.dispatch({ kind: "stage-all-search" });
    const staged = controller.state;
    if (staged.screen !== "search") throw new Error("expected search");
    expect(staged.model.staged.size).toBe(1);
    await controller.dispatch({ kind: "cancel" });
    const cancelled = controller.state;
    if (cancelled.screen !== "browse") throw new Error("expected browse");
    expect(cancelled.model.selected.size).toBe(0);
    await controller.dispatch({ kind: "open-search", value: "alpha" });
    await controller.dispatch({ kind: "stage-all-search" });
    await controller.dispatch({ kind: "apply-search" });
    const applied = controller.state;
    if (applied.screen !== "browse") throw new Error("expected browse");
    expect(applied.model.selected.size).toBe(1);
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

  it("returns from blank search without moving the prior browse position", async () => {
    const regular = groupedInventory(["alpha"]);
    const inventory = buildInventory({
      installations: regular.installations,
      logicalSkills: regular.logicalSkills,
      groups: regular.groups,
      otherFindings: [buildSystemSkillFinding()],
    });
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 24, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "move", delta: 1 });
    const before = controller.state;
    if (before.screen !== "browse") throw new Error("expected browse");
    await controller.dispatch({ kind: "open-search" });
    await controller.dispatch({ kind: "apply-search" });
    const returned = controller.state;
    if (returned.screen !== "browse") throw new Error("expected browse");
    expect(returned.model).toEqual(before.model);
  });

  it("resizes both saved browse and search viewports, then restores the resized browse", async () => {
    const inventory = groupedInventory(["alpha", "beta"]);
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 24, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "open-search", value: "alpha" });
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 12, columns: 40 },
    });
    const resized = controller.state;
    if (resized.screen !== "search") throw new Error("expected search");
    expect(resized.model.viewport).toEqual({ rows: 12, columns: 40 });
    expect(resized.browse.model.viewport).toEqual({ rows: 12, columns: 40 });
    const frame = renderTui(resized, plainTuiTheme).split("\n");
    expect(frame.length).toBeLessThanOrEqual(11);
    expect(frame.every((line) => line.length <= 39)).toBe(true);
    await controller.dispatch({ kind: "apply-search" });
    const returned = controller.state;
    if (returned.screen !== "browse") throw new Error("expected browse");
    expect(returned.model.viewport).toEqual({ rows: 12, columns: 40 });
  });

  it("renders a wrapped preview and ignores preview-pane clicks", () => {
    const inventory = groupedInventory(["alpha"]);
    const browse = {
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 16,
        columns: 48,
      }),
    };
    const state: TuiState = {
      screen: "search",
      browse,
      model: reduceSearch(
        createSearchModel(browse.model),
        browse.model.sections,
        {
          kind: "type",
          value: "alpha",
        },
      ),
    };
    const rendered = renderTui(state, plainTuiTheme);
    const lines = rendered.split("\n");
    expect(lines[0]).toContain("Lampwright search");
    expect(lines[1]).toContain("↑↓ move");
    expect(lines[1]).toContain("ctrl+a");
    expect(lines[2]!.trimEnd()).toMatch(/^┌─+┐$/u);
    expect(lines[3]!.trimEnd()).toMatch(/^│> alpha +│$/u);
    expect(lines[4]!.trimEnd()).toMatch(/^├─+┬─+┤$/u);
    expect(lines.at(-2)!.trimEnd()).toMatch(/^└─+┴─+┘$/u);
    expect(lines.at(-1)).toContain("matching 1 Skill");
    expect(rendered).toContain("Category: acme/toolkit");
    expect(rendered).toContain("Path:");
    const click = { button: 0, row: 6, pressed: true };
    const pointer = { dragging: false as const, doubleClick: false };
    expect(mouseAction(state, { ...click, column: 40 }, pointer)).toEqual({
      kind: "noop",
    });
    expect(mouseAction(state, { ...click, column: 4 }, pointer)).toEqual({
      kind: "point-search-result",
      index: 0,
    });
    const raw = (name: string, text = "", ctrl = false) =>
      parseRawTuiAction(state, text, {
        name,
        ctrl,
        meta: false,
        shift: false,
        sequence: text,
      } as Parameters<typeof parseRawTuiAction>[2]);
    const browseState: TuiState = { screen: "browse", ...browse };
    const browseRaw = (name: string, text = "") =>
      parseRawTuiAction(browseState, text, {
        name,
        ctrl: false,
        meta: false,
        shift: false,
        sequence: text,
      } as Parameters<typeof parseRawTuiAction>[2]);
    expect(browseRaw("/", "/")).toEqual({ kind: "open-search" });
    expect(browseRaw("x", "x")).toEqual({ kind: "append-query", value: "x" });
    expect(raw("q", "q")).toEqual({ kind: "append-query", value: "q" });
    expect(raw("return")).toEqual({ kind: "apply-search" });
    expect(raw("escape")).toEqual({ kind: "cancel" });
    expect(raw("a", "", true)).toEqual({ kind: "stage-all-search" });
    expect(raw("u", "", true)).toEqual({ kind: "clear-selection" });
    expect(raw("c", "", true)).toEqual({ kind: "quit" });
    expect(parseLineTuiAction(state, "all")).toEqual({
      kind: "stage-all-search",
    });
    expect(parseLineTuiAction(state, "done")).toEqual({ kind: "apply-search" });
    expect(parseLineTuiAction(state, "cancel")).toEqual({ kind: "cancel" });
    const compact: TuiState = {
      ...state,
      model: { ...state.model, viewport: { rows: 5, columns: 10 } },
    };
    expect(
      renderTui(compact, plainTuiTheme)
        .split("\n")
        .every((line) => line.length <= 9),
    ).toBe(true);
    expect(mouseAction(compact, { ...click, column: 2 }, pointer)).toEqual({
      kind: "noop",
    });
  });

  it.each([32, 80])(
    "uses the shared search roles in the Add agents modal at %i columns",
    (columns) => {
      const inventory = groupedInventory(["alpha"]);
      const browse = {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 24,
          columns,
        }),
      };
      const picker = {
        screen: "add-agent",
        stage: "selection",
        browse,
        installation: inventory.installations[0]!,
        picker: {
          previous: null,
          agents: ["antigravity-cli", "claude-code"],
          installedAgents: [],
          selectedAgents: new Set(["antigravity-cli"]),
          query: "",
          index: 1,
        },
      } as const;
      const parsed = parseThemeDocument(
        'extends = "nightfall"\n[styles]\nselected = "green underline"\nactive = "magenta bold"\n',
        "custom",
      );
      if (!parsed.ok) throw new Error("Expected valid theme fixture");
      const theme = createTuiTheme(parsed.theme, "truecolor");
      const color = renderTui(picker, theme);
      expect(color.replace(ansi, "")).toBe(renderTui(picker, plainTuiTheme));
      expect(color).toContain(styleTui(theme, "title", "> "));
      expect(color).toContain(styleTui(theme, "muted", "type an agent name"));
      expect(color).toContain(styleTui(theme, "selected", "1 selected"));
      expect(color.split("\n").at(-1)).toContain(
        styleTui(theme, "muted", "2 matches").slice(0, -4),
      );
      const unchecked = renderTui(
        { ...picker, picker: { ...picker.picker, selectedAgents: new Set() } },
        theme,
      );
      expect(unchecked).toContain(styleTui(theme, "muted", "0 selected"));
      expect(color).toContain(
        styleTui(theme, "selected", "[x] antigravity-cli").slice(0, -4),
      );
      expect(color).toContain(
        styleTui(theme, "focus", "[ ] claude").slice(0, -4),
      );
      const typed = renderTui(
        { ...picker, picker: { ...picker.picker, query: "agy", index: 0 } },
        theme,
      );
      expect(typed).toContain(styleTui(theme, "active", "agy"));
      expect(typed).toContain(
        styleTui(theme, "focus", "[x] antigravity-cli").slice(0, -4),
      );
      const clipped = renderTui(
        { ...picker, picker: { ...picker.picker, query: "z".repeat(100) } },
        theme,
      );
      const prompt = clipped
        .split("\n")
        .find((line) => line.includes(styleTui(theme, "title", "> ")));
      expect(prompt).toContain(styleTui(theme, "muted", "…"));
      expect(clipped.replace(ansi, "")).toBe(
        renderTui(
          { ...picker, picker: { ...picker.picker, query: "z".repeat(100) } },
          plainTuiTheme,
        ),
      );
      expect(
        clipped.split("\n").every((line) => visibleWidth(line) < columns),
      ).toBe(true);
    },
  );

  it("makes the prompt clear in color and plain themes, including at narrow widths", () => {
    const inventory = groupedInventory(["alpha"]);
    const browse = {
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 12,
        columns: 40,
      }),
    };
    const blank: TuiState = {
      screen: "search",
      browse,
      model: createSearchModel(browse.model),
    };
    const theme = createNightfallTheme("truecolor");
    const colored = renderTui(blank, theme);
    const plain = renderTui(blank, plainTuiTheme);
    expect(colored.replace(ansi, "")).toBe(plain);
    expect(colored).toContain(styleTui(theme, "muted", "type a name regex"));
    expect(plain.split("\n")[3]!.trimEnd()).toMatch(
      /^│> type a name regex +│$/u,
    );
    expect(plain.split("\n").at(-1)).toContain("matching 1 Skill");
    const grid = searchLayout(blank.model.viewport);
    for (const frame of [plain, colored].map((rendered) =>
      rendered.replace(ansi, "").split("\n").slice(2, -1),
    )) {
      expect(frame.every((line) => [...line].length === grid.usable)).toBe(
        true,
      );
      for (const row of frame.slice(3, -1)) {
        expect(row[grid.leftWidth + 1]).toBe("│");
        expect(row.at(-1)).toBe("│");
      }
    }
    const wide = renderTui(
      {
        ...blank,
        model: { ...blank.model, viewport: { rows: 12, columns: 100 } },
      },
      plainTuiTheme,
    );
    expect(wide.split("\n")[1]).toContain("ctrl+a");
    expect(wide.split("\n")[1]).toContain("ctrl+u");
    expect(wide.split("\n")[1]).toContain("ctrl+c");
    const invalid = renderTui(
      {
        ...blank,
        model: reduceSearch(blank.model, browse.model.sections, {
          kind: "type",
          value: "[",
        }),
      },
      plainTuiTheme,
    );
    expect(invalid.split("\n").at(-1)).toContain("Invalid regular expression");

    const pluralInventory = groupedInventory(["alpha", "beta"]);
    const pluralBrowse = createBrowseModel(createTuiSections(pluralInventory), {
      rows: 12,
      columns: 40,
    });
    expect(
      renderTui(
        {
          screen: "search",
          browse: { inventory: pluralInventory, model: pluralBrowse },
          model: createSearchModel(pluralBrowse),
        },
        plainTuiTheme,
      )
        .split("\n")
        .at(-1),
    ).toContain("matching 2 Skills");

    const typed: TuiState = {
      ...blank,
      model: reduceSearch(blank.model, browse.model.sections, {
        kind: "type",
        value: "alpha",
      }),
    };
    expect(renderTui(typed, theme)).toContain(
      styleTui(theme, "active", "alpha"),
    );
    const narrow = renderTui(
      {
        ...typed,
        model: {
          ...typed.model,
          viewport: { rows: 12, columns: 20 },
        },
      },
      plainTuiTheme,
    ).split("\n");
    expect(narrow[3]!.trimEnd()).toMatch(/^│> alpha +│$/u);
    expect(narrow.every((line) => line.length <= 19)).toBe(true);
  });

  it("keeps search paging and pointer rows aligned after a resize", () => {
    const inventory = groupedInventory(["alpha", "beta", "camel", "delta"]);
    const browse = {
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 16,
        columns: 48,
      }),
    };
    const state: TuiState = {
      screen: "search",
      browse,
      model: createSearchModel(browse.model),
    };
    expect(searchLayout(state.model.viewport)).toMatchObject({
      compact: false,
      resultStartRow: 6,
      resultRows: 8,
    });
    expect(searchRows(state.model.viewport)).toBe(8);
    const resized: TuiState = {
      ...state,
      model: reduceSearch(state.model, browse.model.sections, {
        kind: "viewport",
        viewport: { rows: 11, columns: 48 },
      }),
    };
    expect(searchLayout(resized.model.viewport)).toMatchObject({
      compact: false,
      resultStartRow: 6,
      resultRows: 3,
    });
    expect(searchRows(resized.model.viewport)).toBe(3);
    expect(
      mouseAction(
        resized,
        {
          button: 0,
          column: 4,
          row: searchLayout(resized.model.viewport).resultStartRow + 2,
          pressed: true,
        },
        { dragging: false, doubleClick: false },
      ),
    ).toEqual({ kind: "point-search-result", index: 2 });
  });
});

describe("terminal removal interactions", () => {
  it("reviews a custom Plugin with every owned Skill and resource before uninstall", async () => {
    const child = buildInstallation({
      id: "plugin-review",
      classification: "managed-plugin-resource",
      skill: { name: "review-skill", description: "Review capability" },
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
    });
    const boundary = {
      ...buildPluginBoundary(),
      installationIds: [child.id],
      resources: [
        {
          kind: "command" as const,
          id: "review-command",
          location: null,
          protection: null,
          cleanupId: null,
        },
      ],
    };
    const inventory = buildInventory({
      installations: [child],
      plugins: [boundary],
    });
    const execute = vi.fn(async () => buildExecutionReport());
    const controller = new TuiController(
      { scan: async () => inventory, plan, execute },
      { rows: 30, columns: 100 },
    );

    await controller.start();
    await controller.dispatch({ kind: "select" });

    expect(controller.state).toMatchObject({
      screen: "plan",
      plan: {
        targets: [{ kind: "plugin", pluginBoundaryId: "fixture-plugin" }],
      },
    });
    const rendered = renderTui(controller.state, plainTuiTheme);
    expect(rendered).toContain("Remove fixture-plugin@1.0.0?");
    expect(rendered).toContain("Skill review-skill");
    expect(rendered).toContain("Command review-command");
    expect(rendered).not.toContain("skill:review-skill:");
    expect(rendered).toContain("will not enter Trash");
    expect(execute).not.toHaveBeenCalled();
  });

  it("presents a ready recoverable plan in plain language", async () => {
    const inventory = buildInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 30, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    const rendered = renderTui(controller.state, plainTuiTheme);

    expect(rendered).toContain("Remove example-skill?");
    expect(rendered).toContain("READY TO REMOVE");
    expect(rendered).toContain("What will happen");
    expect(rendered).toContain("Move example-skill to Trash");
    expect(rendered).toContain("You can restore it later.");
    expect(rendered).toContain("Files are not permanently deleted.");
    expect(rendered).not.toContain("failed managed removal");
    expect(rendered).not.toContain("removal-plan-");
    expect(rendered).not.toContain("action-");
    expect(rendered).not.toContain("Blocks (0)");
    expect(rendered).not.toContain("ordinary confirmation");
  });

  it("makes managed-removal recovery limits explicit before confirmation", async () => {
    const inventory = buildInventory({
      installations: [managedInstallation()],
    });
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 40, columns: 120 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    const rendered = renderTui(controller.state, plainTuiTheme);
    expect(rendered).toContain(
      "will not enter Trash and cannot be restored by Lampwright",
    );
    expect(rendered).toContain(
      "Managed removal is not recoverable by Lampwright and will not enter Trash",
    );
  });

  it("summarizes repeated actions and checks for a large selected Group", async () => {
    const names = Array.from(
      { length: 22 },
      (_, index) => `skill-${String(index + 1)}`,
    );
    const inventory = groupedInventory(names);
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 80, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "select" });

    const summary = renderTui(controller.state, plainTuiTheme);
    expect(summary).toContain(
      "Ask fixture-manager to remove 22 selected capabilities",
    );
    expect(summary).toContain(
      "All 22 selected capabilities are no longer available to agents",
    );
    expect(summary.match(/Ask fixture-manager to remove/gu)).toHaveLength(1);

    await controller.dispatch({ kind: "toggle-details" });
    const details = renderTui(controller.state, plainTuiTheme);
    expect(details).toContain("Actions (22)");
    expect(details).toContain("Verification (1)");
  });

  it("summarizes repeated location checks for a recoverable Group removal", async () => {
    const names = Array.from(
      { length: 22 },
      (_, index) => `skill-${String(index + 1)}`,
    );
    const inventory = groupedInventory(names);
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan: (current, intent) =>
          plan(current, { ...intent, mode: "brute-force" }),
        execute: async () => buildExecutionReport(),
      },
      { rows: 80, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "select" });

    const summary = renderTui(controller.state, plainTuiTheme);
    expect(summary).toContain("Move 22 selected capabilities to Trash");
    expect(summary).toContain("All 22 original locations are no longer active");
    expect(summary.match(/original locations?/gu)).toHaveLength(2);

    await controller.dispatch({ kind: "toggle-details" });
    const details = renderTui(controller.state, plainTuiTheme);
    expect(details).toContain("Actions (22)");
    expect(details).toContain("Verification (23)");
  });

  it("explains an executable download warning before the actions", async () => {
    const inventory = buildInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan: (current, intent) => ({
          ...plan(current, intent),
          warnings: [
            {
              kind: "ephemeral-download" as const,
              target: {
                kind: "installation" as const,
                installationId: inventory.installations[0]!.id,
              },
              packageExecution: {
                runner: "npx" as const,
                packageName: "fixture-manager",
                packageVersion: "1.2.3",
                adapterHash: "sha256:fixture",
                mayDownload: true as const,
              },
            },
          ],
        }),
        execute: async () => buildExecutionReport(),
      },
      { rows: 30, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    const rendered = renderTui(controller.state, plainTuiTheme);

    expect(rendered).toContain("REVIEW BEFORE REMOVING");
    expect(rendered).toContain("May download fixture-manager@1.2.3 using npx");
    expect(rendered).toContain("Adapter identity: sha256:fixture");
    expect(rendered).toContain("Review this warning");
    expect(rendered).not.toContain("ephemeral-download");
  });

  it("reveals exact plan records only when technical details are requested", async () => {
    const inventory = buildInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 50, columns: 100 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    const summary = renderTui(controller.state, plainTuiTheme);

    await controller.dispatch({ kind: "toggle-details" });
    const details = renderTui(controller.state, plainTuiTheme);

    expect(summary).not.toContain("removal-plan-");
    expect(details).toContain("Technical details");
    expect(details).toContain("Plan: removal-plan-");
    expect(details).toContain("Installation installation-1");
    expect(details).toContain("ordinary confirmation");
    expect(details).toContain("d hide technical details");
  });

  it("scrolls an overflowing plan inside the terminal with controls pinned", async () => {
    const inventory = buildInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 14, columns: 60 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "toggle-details" });
    const first = renderTui(controller.state, plainTuiTheme);

    await controller.dispatch({ kind: "page", delta: 1 });
    await controller.dispatch({ kind: "page", delta: 1 });
    const second = renderTui(controller.state, plainTuiTheme);

    expect(first.split("\n").length - 1).toBeLessThanOrEqual(13);
    expect(second.split("\n").length - 1).toBeLessThanOrEqual(13);
    expect(first).toContain("review 1-");
    expect(second).toContain("Technical details");
    expect(second).toContain("y remove");
    expect(second).not.toBe(first);
  });

  it("moves up one visible line on the first key after a detailed removal review widens", async () => {
    const controller = new TuiController(
      { scan: async () => buildInventory(), plan, execute: vi.fn() },
      { rows: 14, columns: 60 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "toggle-details" });
    const position = () => {
      const state = controller.state;
      if (state.screen !== "plan") throw new Error("Expected a Removal Plan");
      const frame = renderTui(state, plainTuiTheme);
      expect(frame).toContain("y remove");
      const range = /review (\d+)-(\d+)\/(\d+)/u.exec(frame);
      if (!range) throw new Error("Expected a scrollable review");
      expect(state.scrollOffset).toBe(Number(range[1]) - 1);
      return {
        first: Number(range[1]),
        last: Number(range[2]),
        total: Number(range[3]),
      };
    };
    const start = position();
    await controller.dispatch({ kind: "page", delta: 1 });
    expect(position().first).toBe(start.last + 1);
    for (let page = 1; page < Math.ceil(start.total / start.last); page++)
      await controller.dispatch({ kind: "page", delta: 1 });
    expect(position().last).toBe(start.total);
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 14, columns: 120 },
    });
    const wide = position();
    expect(wide.total).toBeLessThan(start.total);
    expect(wide.last).toBe(wide.total);
    await controller.dispatch(
      parseRawTuiAction(controller.state, "", { name: "up" }),
    );
    expect(position().first).toBe(wide.first - 1);
    const wheel = mouseAction(
      controller.state,
      { button: 64, column: 2, row: 2, pressed: true },
      { dragging: false, doubleClick: false },
    );
    if (!wheel) throw new Error("Expected wheel action");
    await controller.dispatch(wheel);
    expect(position().first).toBe(wide.first - 2);
    await controller.dispatch({ kind: "toggle-details" });
    expect(controller.state).toMatchObject({
      technicalDetails: false,
      scrollOffset: 0,
    });
  });

  it("uses a compact plan prompt when the terminal is too small", async () => {
    const inventory = buildInventory();
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 4, columns: 20 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });

    const rendered = renderTui(controller.state, plainTuiTheme);
    expect(rendered.split("\n").length - 1).toBeLessThanOrEqual(3);
    expect(rendered).toContain("Resize the terminal");
    expect(rendered).toContain("q quit");
    expect(rendered).not.toContain("review 1-0");
  });

  it("keeps a removal review unchanged when its footer consumes the viewport", async () => {
    const inventory = groupedInventory();
    const planner = vi.fn(plan);
    const execute = vi.fn(async () => buildExecutionReport());
    const controller = new TuiController({
      scan: async () => inventory,
      plan: planner,
      execute,
    });
    await controller.start();
    await controller.dispatch({ kind: "select" });
    const visible = controller.state;
    if (visible.screen !== "plan") throw new Error("Expected removal review");
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 7, columns: 20 },
    });
    expect(renderTui(controller.state, plainTuiTheme)).toContain(
      "Resize the terminal",
    );
    const hidden = controller.state;
    for (const action of [
      { kind: "force" },
      { kind: "toggle-details" },
      { kind: "confirm" },
    ] as const)
      await controller.dispatch(action);
    await controller.waitForExecution();
    expect(controller.state).toBe(hidden);
    expect(execute).not.toHaveBeenCalled();
    expect(planner).toHaveBeenCalledTimes(1);
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 24, columns: 100 },
    });
    await controller.dispatch({ kind: "confirm" });
    await controller.waitForExecution();
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("keeps the end of a long affected path reachable on a narrow terminal", async () => {
    const path =
      "/fixtures/a-very-long-skill-location/with/several/directories/important-tail";
    const inventory = buildInventory({
      installations: [
        buildInstallation({
          location: {
            path,
            canonicalPath: path,
            artifactType: { kind: "directory" },
          },
        }),
      ],
    });
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async () => buildExecutionReport(),
      },
      { rows: 14, columns: 42 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });

    const pages: string[] = [];
    for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
      pages.push(renderTui(controller.state, plainTuiTheme));
      await controller.dispatch({ kind: "page", delta: 1 });
    }
    expect(pages.join("\n")).toContain("important-tail");
  });

  it("renders blocked plans and cannot execute them", async () => {
    const inventory = buildInventory({
      installations: [
        buildInstallation({
          protection: {
            git: { kind: "protected", worktreeRoot: "/fixtures/project" },
            system: { kind: "none" },
            filesystem: { kind: "writable" },
          },
        }),
      ],
    });
    const execute = vi.fn();
    const terminal = new ScriptedTerminal([
      { kind: "select" },
      { kind: "confirm" },
      { kind: "quit" },
    ]);

    const outcome = await runTui(
      { scan: async () => inventory, plan, execute },
      terminal,
    );

    expect(outcome.status).toBe("cancelled");
    expect(execute).not.toHaveBeenCalled();
    const frames = terminal.frames.join("\n");
    expect(frames).toContain("CANNOT REMOVE");
    expect(frames).toContain("Protected project file");
    expect(frames).toContain("/fixtures/skills/example-skill");
    expect(frames).toContain("This protection cannot be bypassed");
    expect(frames.replace(ansi, "")).toContain("d technical details");
    expect(frames).not.toContain("git-protection");
  });

  it("does not mutate on cancellation and executes only after plan confirmation", async () => {
    const inventory = buildInventory();
    const cancelledExecute = vi.fn();
    const cancelledTerminal = new ScriptedTerminal([
      { kind: "select" },
      { kind: "cancel" },
      { kind: "quit" },
    ]);
    await runTui(
      { scan: async () => inventory, plan, execute: cancelledExecute },
      cancelledTerminal,
    );
    expect(cancelledExecute).not.toHaveBeenCalled();

    const calls: {
      readonly plan: RemovalPlan;
      readonly approvals: readonly ApprovalRequirement[];
    }[] = [];
    const execute = vi.fn(
      async (
        removalPlan: RemovalPlan,
        approvals: readonly ApprovalRequirement[],
      ) => {
        calls.push({ plan: removalPlan, approvals });
        return buildExecutionReport({
          planId: removalPlan.id,
          inventoryId: removalPlan.inventoryId,
          finalInventoryId: removalPlan.inventoryId,
        });
      },
    );
    const confirmedTerminal = new ScriptedTerminal([
      { kind: "select" },
      { kind: "confirm" },
      { kind: "quit" },
    ]);
    const outcome = await runTui(
      { scan: async () => inventory, plan, execute },
      confirmedTerminal,
    );

    expect(outcome.status).toBe("completed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.approvals).toContainEqual({ kind: "confirmation" });
    expect(confirmedTerminal.frames.join("\n")).toContain(
      "Nothing has changed yet",
    );
    expect(confirmedTerminal.frames.join("\n")).toContain("Completed");
  });

  it("renders execution feedback before a delayed executor resolves", async () => {
    const inventory = buildInventory();
    let resolveExecution: ((report: ExecutionReport) => void) | undefined;
    let submittedPlan: RemovalPlan | undefined;
    const execute = vi.fn((removalPlan: RemovalPlan) => {
      submittedPlan = removalPlan;
      return new Promise<ExecutionReport>((resolve) => {
        resolveExecution = resolve;
      });
    });
    class FeedbackTerminal extends ScriptedTerminal {
      override render(state: TuiState): void {
        if (state.screen === "executing")
          expect(execute).not.toHaveBeenCalled();
        super.render(state);
      }
    }
    const terminal = new FeedbackTerminal([
      { kind: "select" },
      { kind: "confirm" },
      { kind: "quit" },
    ]);

    const outcome = runTui(
      { scan: async () => inventory, plan, execute },
      terminal,
    );

    await vi.waitFor(() =>
      expect(terminal.frames.join("\n")).toContain(
        "The approved removal is running",
      ),
    );
    const feedback = terminal.frames.join("\n");
    expect(feedback).toContain("Removing example-skill");
    expect(feedback).toContain("1 approved target · 1 approved action");
    expect(feedback).toContain(
      "Verification and the final inventory scan must finish before results appear",
    );
    expect(feedback).not.toMatch(/\d+%/u);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(resolveExecution).toBeDefined();
    expect(submittedPlan).toBeDefined();
    resolveExecution!(
      buildExecutionReport({
        planId: submittedPlan!.id,
        inventoryId: submittedPlan!.inventoryId,
        finalInventoryId: submittedPlan!.inventoryId,
      }),
    );

    await expect(outcome).resolves.toMatchObject({ status: "completed" });
    expect(terminal.frames.join("\n")).toContain("Completed");
  });

  it("returns from the Removal report to a fresh Inventory, and exits on q", async () => {
    const full = groupedInventory(["alpha", "beta", "gamma"]);
    const afterRemoval = groupedInventory(["beta", "gamma"]);
    let scans = 0;
    let failScan = false;
    const operation = { id: "operation-1" } as QuarantineOperation;
    const dependencies: TuiDependencies = {
      scan: async () => {
        if (failScan) throw new Error("scan is unavailable");
        scans += 1;
        return scans === 1 ? full : afterRemoval;
      },
      plan,
      execute: async (removalPlan) =>
        buildExecutionReport({
          planId: removalPlan.id,
          inventoryId: removalPlan.inventoryId,
        }),
      quarantine: {
        listOperations: async () => (scans === 1 ? [] : [operation]),
      } as unknown as NonNullable<TuiDependencies["quarantine"]>,
      listDisabled: async () => [],
    };
    const reach = async () => {
      scans = 0;
      const controller = new TuiController(dependencies, {
        rows: 24,
        columns: 100,
      });
      await controller.start();
      await controller.dispatch({ kind: "focus", pane: "entries" });
      await controller.dispatch({ kind: "select" });
      await controller.dispatch({ kind: "confirm" });
      await controller.waitForExecution();
      expect(controller.state.screen).toBe("report");
      return controller;
    };
    const key = { name: "", ctrl: false, meta: false, shift: false };

    const returning = await reach();
    const report = returning.state;
    expect(renderTui(report, plainTuiTheme)).toContain(
      "Esc Inventory · q quit",
    );
    expect(parseRawTuiAction(report, "", { ...key, name: "escape" })).toEqual({
      kind: "cancel",
    });
    expect(parseRawTuiAction(report, "q", key)).toEqual({ kind: "quit" });
    expect(parseLineTuiAction(report, "back")).toEqual({ kind: "cancel" });
    expect(parseLineTuiAction(report, "quit")).toEqual({ kind: "quit" });

    await returning.dispatch({ kind: "cancel" });
    const browse = returning.state;
    if (browse.screen !== "browse") throw new Error("expected browse");
    expect(scans).toBe(2);
    expect(browse.view).toBe("inventory");
    expect(browse.inventory).toBe(afterRemoval);
    expect(
      browse.model.sections.flatMap((section) =>
        section.entries.map((entry) => entry.name),
      ),
    ).toEqual(["beta", "gamma"]);
    expect(browse.model.selected.size).toBe(0);
    // The Trash count comes from a new read, not from before the Removal.
    expect(browse.operations?.size).toBe(1);
    expect(renderTui(browse, plainTuiTheme)).toContain("Trash (1)");

    const quitting = await reach();
    await quitting.dispatch({ kind: "quit" });
    expect(quitting.state.screen).toBe("done");

    // A refresh that fails never shows the Inventory from before the Removal.
    const failing = await reach();
    failScan = true;
    await failing.dispatch({ kind: "cancel" });
    expect(failing.state).toMatchObject({
      screen: "done",
      report: expect.objectContaining({ status: expect.any(String) }),
    });
  });

  it("renders a readable scrolling report and keeps identifiers behind details", async () => {
    const inventory = groupedInventory(["alpha", "beta", "gamma", "delta"]);
    const controller = new TuiController(
      {
        scan: async () => inventory,
        plan,
        execute: async (removalPlan) => ({
          ...buildExecutionReport({
            planId: removalPlan.id,
            inventoryId: removalPlan.inventoryId,
            finalInventoryId: null,
            status: "partial",
            rescanError: {
              code: "scan-failed",
              message: "final scan is unavailable",
              details: {},
            },
            targetResults: removalPlan.targets.map((target) => ({
              target,
              status: "partially-removed" as const,
              actionIds: removalPlan.actions.map((action) => action.id),
              reason: "one location remains",
            })),
            actionResults: removalPlan.actions.map((action) => ({
              actionId: action.id,
              startedAt: "2026-01-01T00:00:00.000Z",
              completedAt: "2026-01-01T00:00:01.000Z",
              status: "skipped" as const,
              reason: "a prior action failed",
            })),
            verificationResults: [],
          }),
          fallbackPlans: [
            plan(inventory, { ...removalPlan.intent, mode: "brute-force" }),
            plan(inventory, { ...removalPlan.intent, mode: "brute-force" }),
          ],
        }),
      },
      { rows: 12, columns: 62 },
    );
    await controller.start();
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "confirm" });
    await controller.waitForExecution();
    const first = renderTui(controller.state, plainTuiTheme);
    expect(first).toContain("Completed with concerns");
    expect(first).toContain("←/→ choose fallback");
    expect(first).not.toContain("removal-plan-");
    expect(first).not.toContain("scan-failed");

    await controller.dispatch({ kind: "page", delta: 1 });
    const paged = renderTui(controller.state, plainTuiTheme);
    expect(paged).toContain("report ");
    expect(paged).toContain("Final scan could not be completed");
    await controller.dispatch({ kind: "select-fallback", delta: 1 });
    const selected = controller.state;
    if (selected.screen !== "report") throw new Error("expected report");
    expect(selected.fallbackCursor).toBe(1);
    await controller.dispatch({ kind: "toggle-details" });
    const detailPages = [renderTui(controller.state, plainTuiTheme)];
    for (let index = 0; index < 8; index += 1) {
      await controller.dispatch({ kind: "page", delta: 1 });
      detailPages.push(renderTui(controller.state, plainTuiTheme));
    }
    const details = detailPages.join("\n");
    expect(details).toContain("Technical details");
    expect(details).toContain("scan-failed");
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 28, columns: 80 },
    });
    const resized = controller.state;
    if (resized.screen !== "report") throw new Error("expected report");
    expect(resized.scrollOffset).toBeLessThanOrEqual(30);
  });

  it("documents every technical report status family and fallback boundary", () => {
    const documentation = readFileSync(
      new URL("../docs/tui.md", import.meta.url),
      "utf8",
    );
    for (const status of [
      "partially-removed",
      "unresolved",
      "succeeded",
      "skipped",
      "passed",
      "finalInventoryId",
      "startedAt",
      "completedAt",
    ])
      expect(documentation).toContain(status);
    expect(documentation).toContain("never runs automatically");
  });

  it("keeps a large Group's selected-capability label in a succeeded report", () => {
    const inventory = groupedInventory(
      Array.from({ length: 22 }, (_, index) => `skill-${String(index)}`),
    );
    const removalPlan = plan(inventory, {
      kind: "targets",
      targets: [{ kind: "source-group", groupId: inventory.groups[0]!.id }],
      force: false,
      mode: "managed-first",
    });
    const state: TuiState = {
      screen: "report",
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 28,
          columns: 100,
        }),
      },
      report: buildExecutionReport({
        planId: removalPlan.id,
        inventoryId: removalPlan.inventoryId,
        finalInventoryId: removalPlan.inventoryId,
        actionResults: removalPlan.actions.map((action) => ({
          actionId: action.id,
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: "2026-01-01T00:00:01.000Z",
          status: "succeeded" as const,
          details: {},
        })),
        targetResults: [
          {
            target: removalPlan.targets[0]!,
            status: "removed",
            actionIds: removalPlan.actions.map((action) => action.id),
          },
        ],
        verificationResults: [
          {
            checkId: removalPlan.verificationChecks[0]!.id,
            status: "passed",
            details: {},
          },
        ],
      }),
      label: "22 selected capabilities",
      fallbackCursor: 0,
      technicalDetails: false,
      scrollOffset: 0,
    };
    const rendered = renderTui(state, plainTuiTheme);
    expect(rendered).toContain("22 selected capabilities removed");
    expect(rendered).toContain("1 of 1 verification checks passed");
    expect(rendered).toContain("Final scan completed");
    expect(parseLineTuiAction(state, "pagedown")).toEqual({
      kind: "page",
      delta: 1,
    });
    expect(parseLineTuiAction(state, "next")).toEqual({
      kind: "select-fallback",
      delta: 1,
    });
    expect(
      parseRawTuiAction(state, "", { name: "right", ctrl: false }),
    ).toEqual({ kind: "select-fallback", delta: 1 });
    expect(
      mouseAction(
        state,
        { button: 65, column: 4, row: 5, pressed: true },
        { dragging: false, doubleClick: false },
      ),
    ).toEqual({ kind: "move", delta: 1 });
  });

  it("keeps blocked report identifiers behind technical details", () => {
    const inventory = buildInventory();
    const state: TuiState = {
      screen: "report",
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 28,
          columns: 100,
        }),
      },
      report: buildExecutionReport({
        status: "blocked",
        targetResults: [
          {
            target: {
              kind: "installation",
              installationId: inventory.installations[0]!.id,
            },
            status: "blocked",
            actionIds: [],
            reason: "protected by policy",
          },
        ],
      }),
      label: "example-skill",
      fallbackCursor: 0,
      technicalDetails: false,
      scrollOffset: 0,
    };
    const rendered = renderTui(state, plainTuiTheme);
    expect(rendered).toContain("Blocked");
    expect(rendered).toContain("No capabilities were removed");
    expect(rendered).not.toContain("removal-plan-");
  });

  it("renders the existing error outcome when execution throws synchronously", async () => {
    const inventory = buildInventory();
    const execute = vi.fn(() => {
      throw new Error("executor unavailable");
    });
    const terminal = new ScriptedTerminal([
      { kind: "select" },
      { kind: "confirm" },
    ]);

    const outcome = await runTui(
      { scan: async () => inventory, plan, execute },
      terminal,
    );

    expect(outcome).toEqual({
      status: "failed",
      message: "executor unavailable",
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const frames = terminal.frames.join("\n");
    expect(frames).toContain("The approved removal is running");
    expect(frames).toContain("Unable to continue: executor unavailable");
  });

  it("requires a separate review and confirmation for a managed-removal fallback", async () => {
    const inventory = buildInventory({
      installations: [managedInstallation()],
    });
    const calls: {
      readonly plan: RemovalPlan;
      readonly approvals: readonly ApprovalRequirement[];
    }[] = [];
    const execute = vi.fn(
      async (
        removalPlan: RemovalPlan,
        approvals: readonly ApprovalRequirement[],
      ): Promise<ExecutionReport> => {
        calls.push({ plan: removalPlan, approvals });
        if (calls.length === 1) {
          const fallback = plan(inventory, {
            kind: "targets",
            targets: removalPlan.targets,
            force: false,
            mode: "brute-force",
          });
          return buildExecutionReport({
            planId: removalPlan.id,
            inventoryId: removalPlan.inventoryId,
            finalInventoryId: removalPlan.inventoryId,
            status: "failed",
            actionResults: removalPlan.actions.map((action) => ({
              actionId: action.id,
              startedAt: "2026-01-01T00:02:00.000Z",
              completedAt: "2026-01-01T00:02:01.000Z",
              status: "failed" as const,
              error: {
                code: "manager-failed",
                message: "manager command failed",
                details: {},
              },
            })),
            targetResults: removalPlan.targets.map((target) => ({
              target,
              status: "failed" as const,
              actionIds: removalPlan.actions.map((action) => action.id),
              reason: "managed removal failed",
            })),
            fallbackPlans: [fallback],
          });
        }
        return buildExecutionReport({
          planId: removalPlan.id,
          inventoryId: removalPlan.inventoryId,
          finalInventoryId: removalPlan.inventoryId,
        });
      },
    );
    const terminal = new ScriptedTerminal([
      { kind: "select" },
      { kind: "confirm" },
      { kind: "fallback" },
      { kind: "confirm" },
      { kind: "quit" },
    ]);

    const outcome = await runTui(
      { scan: async () => inventory, plan, execute },
      terminal,
    );

    expect(outcome.status).toBe("completed");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.plan.intent.mode).toBe("managed-first");
    expect(calls[1]?.plan.intent.mode).toBe("brute-force");
    expect(calls[1]?.approvals).toContainEqual({
      kind: "brute-force-confirmation",
    });
    const frames = terminal.frames.join("\n");
    expect(frames).toContain("Could not complete");
    expect(frames).toContain("Fallbacks are never executed automatically");
    expect(frames).toContain("Remove example-skill?");
    expect(frames).toContain(
      "This is a separate recoverable removal after the managed attempt failed",
    );
    expect(frames).not.toContain("Remove Brute-force fallback");
  });

  it("supports command-oriented input when raw terminal controls are unavailable", () => {
    const inventory = buildInventory();
    const browse: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };

    expect(parseLineTuiAction(browse, "search alpha")).toEqual({
      kind: "append-query",
      value: "alpha",
    });
    expect(parseLineTuiAction(browse, "take")).toEqual({
      kind: "toggle-select",
    });
    expect(parseLineTuiAction(browse, "in")).toEqual({
      kind: "tree",
      direction: "right",
    });
    expect(parseLineTuiAction(browse, "detail")).toEqual({
      kind: "focus",
      pane: "detail",
    });
    expect(parseLineTuiAction(browse, "pageup")).toEqual({
      kind: "page",
      delta: -1,
    });
    expect(parseLineTuiAction(browse, "grow-detail")).toEqual({
      kind: "resize-detail",
      delta: 1,
    });
    const removalPlan: TuiState = {
      screen: "plan",
      browse,
      plan: plan(inventory, {
        kind: "targets",
        targets: [
          {
            kind: "installation",
            installationId: inventory.installations[0]!.id,
          },
        ],
        force: false,
        mode: "managed-first",
      }),
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
      returnReport: null,
    };
    expect(parseLineTuiAction(removalPlan, "yes")).toEqual({
      kind: "confirm",
    });
    expect(parseLineTuiAction(removalPlan, "details")).toEqual({
      kind: "toggle-details",
    });
    expect(parseLineTuiAction(removalPlan, "pagedown")).toEqual({
      kind: "page",
      delta: 1,
    });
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

  function fakeTty() {
    const input = new PassThrough() as PassThrough & {
      isTTY: boolean;
      setRawMode: (value: boolean) => void;
    };
    input.isTTY = true;
    input.setRawMode = () => undefined;
    const written: string[] = [];
    const output = Object.assign(new EventEmitter(), {
      isTTY: true,
      rows: 24,
      columns: 100,
      write: (value: string) => {
        written.push(value);
        return true;
      },
    });
    return { input, output, written };
  }

  it("applies terminal color detection to raw rendering", () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const plainHost = fakeTty();
    const plainTerminal = createNodeTuiTerminal(
      plainHost.input as unknown as NodeJS.ReadStream,
      plainHost.output as unknown as NodeJS.WriteStream,
      { environment: { NO_COLOR: "", COLORTERM: "truecolor" } },
    );
    plainTerminal.render(state);
    expect(plainHost.written.at(-1)).not.toContain("[38;");
    expect(plainHost.written.at(-1)).not.toContain("[48;");
    plainTerminal.close();

    const colorHost = fakeTty();
    const colorTerminal = createNodeTuiTerminal(
      colorHost.input as unknown as NodeJS.ReadStream,
      colorHost.output as unknown as NodeJS.WriteStream,
      { environment: { COLORTERM: "truecolor" } },
    );
    colorTerminal.render(state);
    // The default theme follows the terminal: palette colors only.
    expect(colorHost.written.at(-1)).toContain("[1;36m");
    expect(colorHost.written.at(-1)).not.toContain("[38;2;");
    expect(colorHost.written.at(-1)).not.toContain("[38;5;");
    colorTerminal.setTheme?.(nightfallThemeDefinition);
    colorTerminal.render(state);
    expect(colorHost.written.at(-1)).toContain("[38;2;");
    colorTerminal.close();
  });

  it("reports a lone Escape quickly and still reads a complete arrow key", async () => {
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "help",
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 24,
          columns: 100,
        }),
      },
    };
    const browse: TuiState = { screen: "browse", ...state.browse };

    // Escape is the first byte of every arrow key, so the terminal waits for
    // the rest of a sequence. The wait must stay far below the 500 ms default.
    const started = Date.now();
    const closing = terminal.readAction(state);
    input.write("\u001B");
    await expect(closing).resolves.toEqual({ kind: "cancel" });
    expect(Date.now() - started).toBeLessThan(300);

    // A complete sequence in one read is one key, not Escape and two letters.
    const moving = terminal.readAction(browse);
    input.write("\u001B[B");
    await expect(moving).resolves.toEqual({ kind: "move", delta: 1 });
    terminal.close();
  });

  it("drops confirmations before and during a coalesced resize until the restored frame is drawn", async () => {
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    const controller = new TuiController(
      { scan: async () => buildInventory(), plan, execute: vi.fn() },
      { rows: 24, columns: 100 },
    );
    try {
      await controller.start();
      await controller.dispatch({ kind: "select" });
      terminal.render(controller.state);
      input.write("y");
      output.rows = 3;
      output.emit("resize");
      input.write("y");
      output.rows = 24;
      output.emit("resize");
      input.write("y");
      await controller.dispatch(await terminal.readAction(controller.state));
      terminal.render(controller.state);
      input.write("n");
      expect(await terminal.readAction(controller.state)).toEqual({
        kind: "cancel",
      });
    } finally {
      terminal.close();
    }
  });
  it("delivers terminal resizes immediately so the controller can repaint", async () => {
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    expect(output.listenerCount("resize")).toBe(1);

    const action = terminal.readAction({ screen: "loading" });
    output.rows = 16;
    output.columns = 72;
    output.emit("resize");

    await expect(
      Promise.race([
        action,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 30)),
      ]),
    ).resolves.toEqual({
      kind: "viewport",
      viewport: { rows: 16, columns: 72 },
    });
    terminal.close();
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("uses q to quit from the inventory instead of adding it to the filter", async () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );

    input.write("q");
    await expect(terminal.readAction(state)).resolves.toEqual({ kind: "quit" });
    terminal.close();
  });

  it("cycles keyboard focus through the detail pane", async () => {
    const inventory = groupedInventory();
    const initial: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );

    input.write("\t");
    await expect(terminal.readAction(initial)).resolves.toEqual({
      kind: "focus",
      pane: "entries",
    });
    const entries: TuiState = {
      ...initial,
      model: reduceBrowse(initial.model, { kind: "focus", pane: "entries" }),
    };

    input.write("\t");
    await expect(terminal.readAction(entries)).resolves.toEqual({
      kind: "focus",
      pane: "detail",
    });
    const detail: TuiState = {
      ...initial,
      model: reduceBrowse(initial.model, { kind: "focus", pane: "detail" }),
    };

    input.write(`${ESC}[Z`);
    await expect(terminal.readAction(detail)).resolves.toEqual({
      kind: "focus",
      pane: "entries",
    });
    terminal.close();
  });

  it("toggles removal-plan details from the raw keyboard", async () => {
    const inventory = buildInventory();
    const browse = {
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const state: TuiState = {
      screen: "plan",
      browse,
      plan: plan(inventory, {
        kind: "targets",
        targets: [
          {
            kind: "installation",
            installationId: inventory.installations[0]!.id,
          },
        ],
        force: false,
        mode: "managed-first",
      }),
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
      returnReport: null,
    };
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );

    input.write("d");
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "toggle-details",
    });
    input.write(`${ESC}[6~`);
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "page",
      delta: 1,
    });
    terminal.close();
  });

  it("recognizes a double click only on the same pane row", async () => {
    const inventory = groupedInventory();
    const section = createTuiSections(inventory)[0]!;
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(
        [section, { ...section, key: "second-section", label: "Second" }],
        { rows: 24, columns: 100 },
      ),
    };
    const { headerRows, leftWidth } = layout(state.model);
    const pointerRow = headerRows + 3;
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );

    input.write(`${ESC}[<0;4;${String(pointerRow)}M`);
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "point-section",
      index: 1,
    });
    const sectionState: TuiState = {
      ...state,
      model: reduceBrowse(state.model, { kind: "point-section", index: 1 }),
    };

    input.write(`${ESC}[<0;${String(leftWidth + 8)};${String(pointerRow)}M`);
    await expect(terminal.readAction(sectionState)).resolves.toEqual({
      kind: "point-entry",
      index: 0,
    });
    const entryState: TuiState = {
      ...sectionState,
      model: reduceBrowse(sectionState.model, {
        kind: "point-entry",
        index: 0,
      }),
    };

    input.write(`${ESC}[<0;${String(leftWidth + 8)};${String(pointerRow)}M`);
    await expect(terminal.readAction(entryState)).resolves.toEqual({
      kind: "point-toggle",
      pane: "entries",
      index: 0,
    });
    terminal.close();
  });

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

  it("reads a report readline would shred, without typing its digits", async () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const { input, output, written } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    const pointerRow = layout(state.model).headerRows + 2;

    // Readline splits this into eight keypresses; none is a whole report.
    input.write(`${ESC}[<0;4;${String(pointerRow)}M`);
    const action = await terminal.readAction(state);
    expect(action).toEqual({ kind: "point-section", index: 0 });

    // The digits must not have reached the filter as typed characters.
    const raced = await Promise.race([
      terminal.readAction(state),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 30)),
    ]);
    expect(raced).toBeNull();
    terminal.close();

    const codes = written.join("");
    expect(codes).toContain("[?1049h");
    expect(codes).toContain("[?1006h");
    expect(codes).toContain("[?1049l");
    expect(codes).toContain("[?1006l");
  });

  it("reads a report split after its SGR sentinel without typing fragments", async () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    const pointerRow = layout(state.model).headerRows + 2;

    input.write(`${ESC}[<`);
    input.write(`0;4;${String(pointerRow)}M`);
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "point-section",
      index: 0,
    });
    terminal.close();
  });

  it("releases a malformed held SGR prefix for ordinary keyboard input", async () => {
    const inventory = groupedInventory();
    const state: TuiState = {
      screen: "browse",
      inventory,
      model: createBrowseModel(createTuiSections(inventory), {
        rows: 24,
        columns: 100,
      }),
    };
    const { input, output } = fakeTty();
    const terminal = createNodeTuiTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );

    input.write(`${ESC}[<`);
    input.write("x");
    input.write("j");
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "append-query",
      value: "x",
    });
    await expect(terminal.readAction(state)).resolves.toEqual({
      kind: "append-query",
      value: "j",
    });
    terminal.close();
  });
});

/** Separate copies of one Skill, one per agent, with hints as a scan records them. */
function copiesInventory(
  copies: readonly { readonly agent: string; readonly digest: string | null }[],
): Inventory {
  const name = {
    strength: "weak" as const,
    kind: "name" as const,
    normalizedName: "shared-skill",
  };
  const hash = (digest: string) => ({
    strength: "weak" as const,
    kind: "content-hash" as const,
    algorithm: "sha256" as const,
    digest,
  });
  const identity = (copy: (typeof copies)[number]) => {
    const path = `/fixtures/${copy.agent}/shared-skill`;
    return {
      strongEvidence: [
        {
          strength: "strong" as const,
          kind: "canonical-target" as const,
          canonicalPath: path,
        },
      ] as const,
      weakEvidence: copy.digest === null ? [name] : [name, hash(copy.digest)],
    };
  };
  const installations = copies.map((copy) => {
    const path = `/fixtures/${copy.agent}/shared-skill`;
    return buildInstallation({
      id: `installation-${copy.agent}`,
      skill: { name: "shared-skill", description: "Fixture skill" },
      identity: identity(copy),
      agentId: copy.agent,
      exposedTo: [copy.agent],
      location: {
        path,
        canonicalPath: path,
        artifactType: { kind: "directory" },
      },
      ownership: { kind: "filesystem", confidence: "inferred" },
    });
  });
  const digests = [
    ...new Set(copies.flatMap((copy) => copy.digest ?? [])),
  ].sort();
  return buildInventory({
    installations,
    logicalSkills: copies.map((copy) =>
      buildLogicalSkill({
        id: `logical-${copy.agent}`,
        skill: { name: "shared-skill", description: "Fixture skill" },
        identity: identity(copy),
        installationIds: [`installation-${copy.agent}`],
      }),
    ),
    identityHints: [
      {
        evidence: name,
        installationIds: copies.map((copy) => `installation-${copy.agent}`),
      },
      ...digests.flatMap((digest) => {
        const ids = copies
          .filter((copy) => copy.digest === digest)
          .map((copy) => `installation-${copy.agent}`);
        return ids.length > 1
          ? [{ evidence: hash(digest), installationIds: ids }]
          : [];
      }),
    ],
  });
}
