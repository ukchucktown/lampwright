import { join } from "node:path";
import { mkdir, readdir, writeFile, readFile } from "node:fs/promises";
import { it, expect, vi } from "vitest";
import { createCatalogPreview } from "../../src/catalog/preview.js";
import { readCatalogFile } from "../../src/catalog/import.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import {
  plainTuiTheme,
  nightfallTheme,
  styleTui,
  searchLayout,
  renderTui,
  TuiController,
  currentEntries,
} from "../../src/tui/index.js";
import { parseRawTuiAction, mouseAction } from "../../src/tui/terminal.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const profile = createIsolatedTestEnvironmentFixture();
async function fixture(columns = 110, rows = 26) {
  const env = await profile();
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
    stateDirectory: env.state,
    configDirectory: env.config,
  };
  const file = join(env.root, "team.yaml");
  const items = [
    {
      kind: "plugin",
      name: "review",
      source: { repository: "team/tools", marketplace: "team" },
      targets: { user: ["claude-code", "codex", "antigravity"] },
    },
    ...Array.from({ length: 16 }, (_, i) => ({
      kind: "skill",
      name: "lint" + i,
      source: { repository: "team/group" + i },
      targets: { project: ["universal"] },
    })),
    {
      kind: "skill",
      name: "known",
      source: { repository: "team/known" },
      targets: { user: ["universal"] },
    },
  ];
  const text = JSON.stringify({ schemaVersion: 1, items });
  await writeFile(file, text);
  const shared = join(env.home, ".agents", "skills");
  const lock = join(env.state, "skills", ".skill-lock.json");
  await mkdir(join(shared, "known"), { recursive: true });
  await writeFile(
    join(shared, "known", "SKILL.md"),
    "---\nname: known\ndescription: installed\n---\n",
  );
  await mkdir(join(shared, "unrelated"));
  await writeFile(
    join(shared, "unrelated", "SKILL.md"),
    "---\nname: unrelated\ndescription: local\n---\n",
  );
  await mkdir(join(env.state, "skills"));
  await writeFile(
    lock,
    JSON.stringify({
      version: 3,
      skills: {
        known: {
          source: "team/known",
          sourceType: "github",
          skillPath: "SKILL.md",
        },
      },
    }),
  );
  const tools = new Set(["skills", "codex", "claude"]);
  const executablePresent = async (name: string) => tools.has(name);
  const run = vi.fn(async () => ({ exitCode: 1, stdout: "" }));
  const catalog = createCatalogPreview(await readCatalogFile(file), {
    environment,
    executablePresent,
    runner: { run },
    listDisabled: async () => [],
    scan: async (_, commandRunner) =>
      createInventoryScanner({
        now: () => new Date(0),
        environment,
        commandRunner,
        executablePresent,
      }).scan({}),
  });
  const preview = vi.spyOn(catalog, "preview");
  const forbidden = vi.fn();
  const themes = {
    current: plainTuiTheme,
    notice: null,
    list: async () => [],
    select: vi.fn(),
  };
  const controller = new TuiController(
    {
      catalog,
      scan: forbidden,
      plan: forbidden,
      execute: forbidden,
      planUpdate: forbidden,
      planAvailability: forbidden,
      themes,
    },
    { columns, rows },
  );
  await controller.start();
  const key = (name: string, text = "", ctrl = false) =>
    controller.dispatch(
      parseRawTuiAction(controller.state, text, { name, ctrl }),
    );
  const frame = () => renderTui(controller.state, plainTuiTheme);
  function model() {
    const state = controller.state;
    if (state.screen !== "browse")
      throw new Error("expected browser: " + frame());
    return state.model;
  }
  return {
    env,
    file,
    text,
    controller,
    preview,
    forbidden,
    run,
    tools,
    key,
    frame,
    model,
  };
}

it.each([
  [110, 26],
  [42, 12],
])(
  "keeps Catalog checks independent of focus and collapsed rows at %i columns",
  async (columns, rows) => {
    const { controller, preview, model, frame, key, env, file, text, run } =
      await fixture(columns, rows);
    expect(model().selected.size).toBe(0);
    expect(model().sections.map((s) => s.label)).not.toContain("unrelated");
    expect(frame()).toContain("Catalog");
    expect(frame()).toContain("0/2");
    expect(frame()).not.toMatch(/Inventory|Trash|remove|update|disable/u);
    await key("return");
    expect(preview).toHaveBeenCalledTimes(1);
    await key("right");
    await key("right");
    expect(currentEntries(model())).toHaveLength(4);
    await key("right");
    expect(model().selected.size).toBe(0);
    expect(frame()).toContain("unavailable");
    await key("space", " ");
    expect(model().selected.size).toBe(0);
    await key("down");
    await key("space", " ");
    expect(model().selected.size).toBe(1);
    expect(frame()).toContain("[-]");
    expect(frame()).toContain("1/2");
    await key("left");
    await key("space", " ");
    expect(model().selected.size).toBe(2);
    expect(frame()).toContain("2/2");
    await key("left");
    expect(currentEntries(model())).toHaveLength(1);
    await key("left");
    await key("space", " ");
    expect(model().selected.size).toBe(0);
    await key("a", "", true);
    expect(model().selected.size).toBe(18);
    expect(
      frame()
        .trimEnd()
        .split("\n")
        .every((line) => [...line].length < columns),
    ).toBe(true);
    const before = model();
    await key("return");
    expect(controller.state.screen).toBe("catalog-review");
    expect(preview.mock.calls[1]![0]).toHaveLength(18);
    expect(
      preview.mock.calls[1]![0].some(
        (a) => a.target === "antigravity" || a.itemId.includes("known"),
      ),
    ).toBe(false);
    await key("pagedown");
    await key("escape");
    expect(model()).toEqual(before);
    await key("u", "", true);
    expect(model().selected.size).toBe(0);
    await key("a", "", true);
    await controller.start();
    expect(model().selected.size).toBe(0);
    expect(run).not.toHaveBeenCalled();
    expect(await readFile(file, "utf8")).toBe(text);
    expect(await readdir(env.workspace)).toEqual([]);
  },
);

it("reviews only current checks, refreshes destination evidence and never enters lifecycle screens", async () => {
  const { controller, model, key, frame, tools, forbidden } = await fixture();
  expect(
    parseRawTuiAction(controller.state, "", { name: "e", ctrl: true }),
  ).toEqual({ kind: "noop" });
  for (const shortcut of ["d", "u", "+", "e"]) await key(shortcut, shortcut);
  for (const shortcut of ["t", "e"]) await key(shortcut, "", true);
  await controller.dispatch(
    mouseAction(
      controller.state,
      { row: 1, column: 29, button: 0, pressed: true },
      { dragging: false, doubleClick: false },
    ),
  );
  await controller.dispatch({ kind: "switch-view", view: "trash" });
  await controller.dispatch({ kind: "export-review" });
  expect(model().selected.size).toBe(0);
  await key("?", "?");
  expect(frame()).toContain("Catalog");
  expect(frame()).not.toMatch(/Inventory|Trash|removal|disable|Update/u);
  await key("escape");
  await key("p", "", true);
  expect(controller.state.screen).toBe("theme");
  await key("escape");
  await key("space", " ");
  await key("return");
  expect(frame()).toContain("Create the marketplace");
  expect(frame()).toContain("team/tools");
  expect(frame()).toContain("codex · user");
  expect(frame()).not.toContain("lint");
  await key("y", "y");
  expect(controller.state.screen).toBe("catalog-review");
  await key("escape");
  tools.delete("claude");
  await key("return");
  expect(frame()).toContain("The agent is unavailable");
  expect(forbidden).not.toHaveBeenCalled();
});

it("applies Ctrl+A and Ctrl+U to hidden assignments during search", async () => {
  const { key, model, frame, controller } = await fixture();
  const width = searchLayout(model().viewport).leftWidth;
  await key("/", "/");
  await key("c", "^review$");
  expect(frame()).toContain("review");
  expect(frame()).not.toContain("lint");
  await key("a", "", true);
  expect(renderTui(controller.state, nightfallTheme)).toContain(
    styleTui(
      nightfallTheme,
      "selected",
      "[x] review · codex · user".padEnd(width),
    ),
  );
  await key("escape");
  expect(model().selected.size).toBe(18);
  await key("/", "/");
  await key("k", "known");
  expect(frame()).toContain("Already installed");
  expect(frame()).toContain("1 matching assignment");
  expect(frame()).not.toContain("1 matching assignments");
  await key("u", "", true);
  await key("escape");
  expect(model().selected.size).toBe(0);
});
