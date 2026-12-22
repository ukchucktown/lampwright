import { describe, it, expect, vi } from "vitest";
import { plan } from "../../src/planning/index.js";
import {
  TuiController,
  plainTuiTheme,
  renderBrowseLines,
  renderTui,
  createNightfallTheme,
  styleTui,
  currentEntry,
  panes,
  searchResults,
  type TuiBrowseState,
} from "../../src/tui/index.js";
import { parseRawTuiAction } from "../../src/tui/terminal.js";
import { planUpdate, planAvailability } from "../../src/planning/index.js";
import {
  buildInventory,
  buildExecutionReport,
  buildInstallation,
  buildPluginBoundary,
} from "../../src/testing/index.js";
import { type Installation } from "../../src/model/index.js";

async function tree(
  columns: number,
  {
    singlePlugin = false,
    withSkill = false,
    skillAgent = "codex",
    disabledLast = false,
  } = {},
) {
  const installations: Installation[] = [];
  function copy(id: string, plugin: string, agent: string, n: number) {
    const children = Array.from({ length: n }, (_, i) =>
      buildInstallation({
        id: id + String(i),
        exposedTo: [agent],
        agentId: agent,
        skill: {
          name: "owned-" + String(i).padStart(2, "0"),
          description: null,
        },
        classification: "managed-plugin-resource",
        pluginBoundaryId: id,
        plugin: { id: plugin, version: "1.0.0" },
        ownership: {
          kind: "plugin",
          pluginId: plugin,
          independentlySelectable: false,
          confidence: "declared",
        },
      }),
    );
    installations.push(...children);
    return {
      ...buildPluginBoundary({
        id,
        pluginId: plugin,
        ...(disabledLast && id === "c"
          ? {
              availability: {
                status: "disabled" as const,
                control: { kind: "unsupported" as const, reason: "fixture" },
              },
            }
          : {}),
        exposedTo: [agent],
        marketplace: {
          id: "internal-market-id",
          name: "design",
          pluginKey: plugin,
          scope: { kind: "user" },
        },
        ownership: {
          kind: "plugin",
          pluginId: plugin,
          independentlySelectable: false,
          confidence: "declared",
        },
      }),
      installationIds: children.map((c) => c.id),
    };
  }
  const plugins = [
    copy("a", "alpha", "codex", 32),
    copy("b", "alpha", "claude-code", 31),
  ];
  if (!singlePlugin) plugins.push(copy("c", "longer-plugin", "long-agent", 1));
  if (withSkill)
    installations.push(
      buildInstallation({
        id: "toy",
        skill: { name: "toy", description: null },
        exposedTo: [skillAgent],
      }),
    );
  const update = vi.fn(planUpdate),
    availability = vi.fn(planAvailability);
  const inventory = buildInventory({ installations, plugins });
  const removal = vi.fn(plan);
  const execute = vi.fn(async () => buildExecutionReport());
  const scan = vi.fn(async () => inventory);
  const controller = new TuiController(
    {
      scan,
      plan: removal,
      planUpdate: update,
      planAvailability: availability,
      execute,
    },
    { columns, rows: 22 },
  );
  await controller.start();
  function state(): TuiBrowseState {
    const s = controller.state;
    if (s.screen !== "browse") throw Error(s.screen);
    return s;
  }
  async function key(...keys: string[]) {
    for (const name of keys)
      await controller.dispatch(
        parseRawTuiAction(state(), name.length === 1 ? name : "", { name }),
      );
  }
  const frame = () => renderBrowseLines(state(), plainTuiTheme);

  return {
    state,
    scan,
    key,
    frame,
    update,
    availability,
    removal,
    execute,
    controller,
  };
}

describe("Inventory Plugin tree", () => {
  it.each([60, 80, 140])(
    "keeps branches and focus stable at %i columns",
    async (columns) => {
      const { key, state, frame, execute, removal } = await tree(columns);
      const check = () => {
        const { model } = state();
        const lines = frame();
        expect(lines[3]).toContain("design · 2 plugins · 33 skills");
        expect(lines.every((line) => [...line].length < columns)).toBe(true);
        expect(lines.join(" ")).not.toContain("internal-market-id");
        expect(panes(model).entries.items).toContain(currentEntry(model));
        expect(model.selected.size).toBe(0);
      };
      check();
      expect(frame().join(" ").replace(/\s+/gu, " ")).toContain(
        "claude lacks owned-31",
      );
      await key("right", "right");
      check();
      expect(frame()[5]).toContain("├─ [ ] codex");
      expect(frame()[6]).toContain("└─ [ ] claude");
      await key("right", "right", "right");
      expect(frame()[6]).toContain("│   ├─ owned-00");
      await key("pagedown", "pagedown", "space");
      check();
      expect(state().model.entryScroll).toBeGreaterThan(0);
      await key("left");
      expect(currentEntry(state().model)?.key).toBe("plugin:a");
      check();
      await key("left", "down", "right");
      expect(frame().join(" ")).toContain("├─ owned-00");
      await key("left", "left", "left");
      check();
      expect(currentEntry(state().model)?.name).toBe("alpha");
      await key("left");
      expect(state().model.focus).toBe("sections");
      expect(
        searchResults(state().model.sections, "^owned-00$").every(
          (r) => !r.selectable,
        ),
      ).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      expect(removal).not.toHaveBeenCalled();
    },
  );
  it("keeps a narrow marketplace split fixed as focus moves between sections", async () => {
    const { state, key, frame } = await tree(80, { withSkill: true });
    expect(state().model.leftPercent).toBe(32);
    const divider = frame()[3]!.indexOf("│");
    await key("down", "right", "right");
    expect(frame()[3]!.indexOf("│")).toBe(divider);
    expect(frame()[4]).toContain("claude, codex  32 skills");
  });
  it("counts the checked copies under complete and partial Plugin rows", async () => {
    const { frame, key, removal, availability } = await tree(140);
    await key("space");
    expect(frame()[0]).toContain("3 checked");
    expect(frame().at(-1)).toContain("3 copies checked for Update only");
    await key("right", "right", "right", "space");
    expect(frame()[0]).toContain("2 checked");
    expect(frame().at(-1)).toContain("2 copies checked for Update only");
    await key("return", "d");
    expect(removal).not.toHaveBeenCalled();
    expect(availability).not.toHaveBeenCalled();
  });
  it("checks and clears a Plugin without eligible copies from the marketplace", async () => {
    const { frame, key } = await tree(140, { disabledLast: true });
    await key("space");
    expect(frame()[3]).toContain("[x] design");
    expect(frame()[5]).toContain("[x] longer-plugin");
    expect(frame().at(-1)).toContain("2 copies checked for Update only");
    await key("space");
    expect(frame()[5]).toContain("[ ] longer-plugin");
    expect(frame().at(-1)).not.toContain("Update only");
  });
  it("uses Inventory navigation help when the view is implicit", async () => {
    const { state } = await tree(140);
    const { inventory, model } = state();
    expect(
      renderTui(
        {
          screen: "help",
          browse: { inventory, model },
          sectionIndex: 1,
          entryIndex: 3,
          focus: "entries",
        },
        plainTuiTheme,
      ),
    ).toContain("opens a marketplace Plugin or copy");
  });
  it("measures complete sibling sets independently", async () => {
    const { frame, key } = await tree(140);
    expect(frame()[4]).toContain("[ ] alpha          claude, codex  32 skills");
    expect(frame()[5]).toContain("[ ] longer-plugin  long-agent     1 skill");
    await key("right", "return", "down", "down", "down", "return");
    expect(frame()[5]).toContain("codex   version 1.0.0");
    expect(frame()[6]).toContain("claude  version 1.0.0");
    expect(frame()[8]).toContain("long-agent  version 1.0.0");
    expect(frame()[4]).toContain("[ ] alpha          claude, codex  32 skills");
  });
  it("retains Update-only authority for inherited checks in a one-Plugin marketplace", async () => {
    const { key, frame, controller, update, removal, availability } =
      await tree(120, { singlePlugin: true });
    await key("space", "u");
    expect(update).toHaveBeenLastCalledWith(expect.anything(), {
      target: { kind: "marketplace", marketplaceId: "internal-market-id" },
      force: false,
    });
    await controller.dispatch({ kind: "cancel" });
    await key("space", "right", "space", "u");
    expect(update).toHaveBeenLastCalledWith(expect.anything(), {
      target: { kind: "marketplace-plugin", pluginBoundaryId: "a" },
      force: false,
    });
    await controller.dispatch({ kind: "cancel" });
    await key("return");
    expect(frame().at(-1)).toContain("2 copies checked for Update only");
    expect(frame()[0]).toContain("2 checked");
    expect(frame()[5]).toContain("[x] codex");
    await key("down", "space");
    expect(frame()[0]).toContain("1 checked");
    expect(frame()[3]).toContain("[-] design");
    expect(frame()[4]).toContain("[-] alpha");
    expect(frame()[6]).toContain("[x] claude");
    expect(frame().at(-1)).toContain("Update only");
    await key("return", "d", "u");
    expect(removal).not.toHaveBeenCalled();
    expect(availability).not.toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith(expect.anything(), {
      target: { kind: "plugin", pluginBoundaryId: "b" },
      force: false,
    });
  });
  it("reviews only explicit copies even when all sibling boxes show a check", async () => {
    const { key, controller, update, frame, removal } = await tree(120, {
      singlePlugin: true,
    });
    await key("right", "right", "right", "space", "down", "space", "u");
    expect(frame()[4]).toContain("[x] alpha");
    expect(update).not.toHaveBeenCalled();
    await key("return");
    expect(removal).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        targets: [
          { kind: "plugin", pluginBoundaryId: "a" },
          { kind: "plugin", pluginBoundaryId: "b" },
        ],
      }),
    );
    await controller.dispatch({ kind: "cancel" });
    await key("space", "return");
    expect(removal).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        targets: [{ kind: "plugin", pluginBoundaryId: "a" }],
      }),
    );
  });
  it.each(["sections", "detail"] as const)(
    "reviews only the removable Skill from %s with a marketplace check",
    async (pane) => {
      const { key, frame, controller, removal, availability } = await tree(
        120,
        { singlePlugin: true, withSkill: true },
      );
      await key("space", "down", "space");
      if (pane === "sections") expect(frame()[1]).toContain("enter remove");
      else await controller.dispatch({ kind: "focus", pane: "detail" });
      const intent = expect.objectContaining({
        targets: [{ kind: "installation", installationId: "toy" }],
      });
      await key("return");
      expect(removal).toHaveBeenCalledWith(expect.anything(), intent);
      expect(controller.state).toMatchObject({ screen: "plan", label: "toy" });
      await controller.dispatch({ kind: "cancel" });
      await key("d");
      expect(availability).toHaveBeenCalledWith(expect.anything(), [], intent);
      expect(controller.state).toMatchObject({
        screen: "availability-plan",
        label: "toy",
      });
    },
  );
  it("keeps full values in details when columns truncate", async () => {
    const { key, frame, controller } = await tree(140);
    await controller.dispatch({ kind: "set-left-percent", percent: 55 });
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 36, columns: 42 },
    });
    await key("right", "down");
    expect(frame()[3]).not.toContain("│design");
    expect(frame()[5]).toContain("…");
    const detail = () =>
      frame()
        .slice(frame().findIndex((l) => l.includes("┴")) + 1)
        .join(" ")
        .replace(/\s+/gu, " ");
    expect(detail()).toContain("longer-plugin");
    expect(detail()).toContain("long-agent");
    await key("right", "right");
    expect(frame()[6]).toContain("…");
    expect(detail()).toContain("long-agent");
    expect(detail()).toContain("version 1.0.0 · user · enabled");
  });
  it("does not append an ellipsis for an absent metadata column", async () => {
    const { frame, controller } = await tree(120, {
      singlePlugin: true,
      withSkill: true,
    });
    await controller.dispatch({ kind: "set-left-percent", percent: 50 });
    for (const columns of [26, 28]) {
      await controller.dispatch({
        kind: "viewport",
        viewport: { rows: 24, columns },
      });
      expect(frame()[4]?.split("│")[1]?.trim()).toBe("[ ] toy");
    }
  });
  it("keeps a complete one-letter agent and uses the regular split on wide screens", async () => {
    const { frame, controller, state } = await tree(120, {
      withSkill: true,
      skillAgent: "x",
    });
    expect(state().model.leftPercent).toBe(32);
    await controller.dispatch({ kind: "set-left-percent", percent: 50 });
    await controller.dispatch({
      kind: "viewport",
      viewport: { columns: 28, rows: 22 },
    });
    expect(frame()[4]).toContain("[ ] toy  x");
  });
  it("drops inherited checks and their footer when an execution refresh removes the copies", async () => {
    const { scan, controller, state, key, frame, execute } = await tree(120, {
      singlePlugin: true,
      withSkill: true,
    });
    await key("space", "down", "right", "space", "right", "right", "space");
    expect(frame().at(-1)).toContain("1 copy checked for Update only");
    scan.mockResolvedValueOnce(
      buildInventory({ installations: [], plugins: [] }),
    );
    await key("return");
    await controller.dispatch({ kind: "confirm" });
    await controller.waitForExecution();
    expect(execute).toHaveBeenCalledOnce();
    await controller.dispatch({ kind: "cancel" });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(state().model.selected.size).toBe(0);
    expect(frame().at(-1)).not.toContain("Update only");
    expect(frame()[0]).toContain("nothing selected");
  });
  it("gives focus priority and never checks an owned Skill", async () => {
    const { state, key } = await tree(120);
    const theme = createNightfallTheme("truecolor");
    const lines = () => renderBrowseLines(state(), theme);
    const start = (role: "focus" | "selected") =>
      styleTui(theme, role, "!").split("!")[0]!;
    await key("right", "right", "right", "space", "right");
    expect(lines()[4]).toContain(start("selected") + " [-] alpha");
    expect(lines()[5]).toContain(start("focus") + "  ├─ [x] codex");
    await key("right", "space");
    expect(lines()[5]).toContain(start("selected") + "  ├─ [x] codex");
    expect(lines()[6]).toContain(start("focus") + "  │   ├─ owned-00");
    expect(lines()[6]).not.toContain("[x]");
    await key("down");
    expect(lines()[6]).not.toContain(start("selected"));
  });
});
