import { describe, it, expect, vi } from "vitest";
import { plan } from "../src/index.js";
import {
  TuiController,
  plainTuiTheme,
  renderBrowseLines,
  createNightfallTheme,
  styleTui,
  currentEntry,
  panes,
  searchResults,
  type TuiBrowseState,
} from "../src/tui/index.js";
import { parseRawTuiAction } from "../src/tui/terminal.js";
import { browseActions } from "../src/tui/browse-actions.js";
import {
  buildInventory,
  buildInstallation,
  buildPluginBoundary,
} from "../src/testing/index.js";
import type { Installation } from "../src/index.js";

async function tree(columns: number, single = false) {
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
  if (!single) plugins.push(copy("c", "longer-plugin", "long-agent", 1));
  const inventory = buildInventory({ installations, plugins });
  const removal = vi.fn(plan);
  const execute = vi.fn();
  const controller = new TuiController(
    { scan: async () => inventory, plan: removal, execute },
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
      await controller.dispatch(parseRawTuiAction(state(), "", { name }));
  }
  const frame = () => renderBrowseLines(state(), plainTuiTheme);
  const actions = () => browseActions(state());
  return { state, key, frame, actions, removal, execute, controller };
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
    const { actions, key, frame } = await tree(120, true);
    await key("space");
    expect(actions().update.target).toEqual({
      kind: "marketplace",
      marketplaceId: "internal-market-id",
    });
    await key("space", "right", "space");
    expect(actions().update.target).toEqual({
      kind: "marketplace-plugin",
      pluginBoundaryId: "a",
    });
    await key("return");
    expect(frame()[5]).toContain("[x] codex");
    await key("down", "space");
    expect(frame()[3]).toContain("[-] design");
    expect(frame()[4]).toContain("[-] alpha");
    expect(frame()[6]).toContain("[x] claude");
    expect(actions().removal).toEqual([]);
    expect(actions().availability).toEqual([]);
    expect(actions().update.target).toEqual({
      kind: "plugin",
      pluginBoundaryId: "b",
    });
    expect(frame().at(-1)).toContain("Update only");
  });
  it("reviews only explicit copies, even when all sibling boxes show a check", async () => {
    const { actions, key, frame, removal } = await tree(120, true);
    await key("right", "right", "right", "space", "down", "space");
    expect(frame()[4]).toContain("[x] alpha");
    expect(actions().update.target).toBeNull();
    expect(actions().removal).toEqual([
      { kind: "plugin", pluginBoundaryId: "a" },
      { kind: "plugin", pluginBoundaryId: "b" },
    ]);
    await key("space", "return");
    expect(removal).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        targets: [{ kind: "plugin", pluginBoundaryId: "a" }],
      }),
    );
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
