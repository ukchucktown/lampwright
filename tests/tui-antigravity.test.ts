import { describe, expect, it } from "vitest";
import {
  createBrowseModel,
  createTuiSections,
  plainTuiTheme,
  renderBrowseLines,
  searchResults,
  type Inventory,
} from "../src/index.js";
import {
  buildInstallation,
  buildInventory,
  buildPluginBoundary,
} from "../src/testing/index.js";

function render(inventory: Inventory, expanded = false, columns = 180) {
  const sections = createTuiSections(inventory);
  const model = createBrowseModel(sections, { columns, rows: 32 });
  const parent = sections[0]!.entries[0]!;
  const frame = renderBrowseLines(
    {
      screen: "browse",
      inventory,
      model: {
        ...model,
        detailRows: 14,
        focus: "entries",
        entryIndex: expanded ? 1 : 0,
        expandedPluginRows: new Set(expanded ? [parent.key] : []),
      },
    },
    plainTuiTheme,
  );
  const divider = frame.findIndex((line) => line.includes("┴"));
  expect(divider).toBeGreaterThan(0);
  const rows = frame
    .slice(0, divider)
    .map((line) => line.split("│").at(-1)!.trim())
    .filter((line) => line.includes("[ ] "));
  const detail = frame
    .slice(divider + 1)
    .join(" ")
    .replace(/\s+/gu, " ");
  return { rows, detail, sections };
}

const variants = [
  { agents: ["antigravity"], label: "Antigravity App" },
  { agents: ["antigravity-cli"], label: "Antigravity CLI" },
  {
    agents: ["antigravity", "antigravity-cli"],
    label: "Antigravity App + CLI",
  },
];
describe.each(variants)("$label in Inventory", ({ agents, label }) => {
  const exposedTo = [...agents, "claude-code", "codex"];
  function expectRow(row: string) {
    expect(row.match(/\bagy\b/gu)).toHaveLength(1);
    expect(row).not.toContain("antigravity");
    expect(row).toContain("claude");
    expect(row).toContain("codex");
  }
  it("compacts an ungrouped Skill without changing its identity or search", () => {
    const inventory = buildInventory({
      installations: [buildInstallation({ exposedTo })],
    });
    const { rows, detail, sections } = render(inventory);
    expect(sections[0]?.label).toBe("No shared source");
    expectRow(rows[0]!);
    expect(detail).toContain(label + ", claude, codex");
    expect(searchResults(sections, "^agy$")).toEqual([]);
    expect(
      searchResults(sections, "^example-skill$")[0]?.entry.exposedTo,
    ).toEqual(exposedTo);
  });
  it("compacts a Plugin boundary and retains the detail label", () => {
    const inventory = buildInventory({
      installations: [],
      plugins: [buildPluginBoundary({ exposedTo })],
    });
    const { rows, detail } = render(inventory);
    expectRow(rows[0]!);
    expect(detail).toContain(label + ", claude, codex");
  });
  it("compacts both the marketplace row and its expanded copy without changing review targets", () => {
    const plugin = buildPluginBoundary({
      exposedTo,
      marketplace: {
        name: "design",
        id: "source",
        pluginKey: "entry",
        scope: { kind: "user" },
      },
    });
    const inventory = buildInventory({ installations: [], plugins: [plugin] });
    expect(render(inventory).detail).toContain(label);
    const { rows, detail, sections } = render(inventory, true);
    expect(rows).toHaveLength(2);
    for (const row of rows) expectRow(row);
    expect(rows[1]).toContain("agy, claude, codex  version 1.0.0");
    expect(detail).toContain("version 1.0.0 · user · enabled");
    expect(detail).toContain(label + ", claude, codex");
    expect(sections[0]!.entries[1]).toMatchObject({
      name: expect.stringContaining(agents.join(", ")),
      exposedTo,
      target: { kind: "plugin", pluginBoundaryId: plugin.id },
    });
  });
});
it.each(["acme/design", null])(
  "retains resource counts, source %s and checkout in marketplace copy details",
  (source) => {
    const plugin = buildPluginBoundary({
      exposedTo: ["antigravity", "antigravity-cli"],
      marketplace: {
        name: "design",
        id: "source",
        pluginKey: "entry",
        scope: { kind: "user" },
      },
      antigravity: {
        root: "/fixtures/checkout",
        source,
        scope: { kind: "user" },
        treeHash: null,
        importHash: null,
      },
      resources: [
        {
          kind: "agent",
          id: "guide",
          location: null,
          protection: null,
          cleanupId: null,
        },
      ],
    });
    const { detail } = render(
      buildInventory({ installations: [], plugins: [plugin] }),
      true,
    );
    expect(detail).toContain("0 owned Skills and 1 other known resource");
    expect(detail).toContain(source ?? "unknown source");
    expect(detail).toContain("/fixtures/checkout");
  },
);
it("wraps mixed availability details without repeating agy on the row", () => {
  const exposedTo = ["antigravity", "antigravity-cli", "codex"];
  const inventory = buildInventory({
    installations: [
      buildInstallation({
        exposedTo,
        harnessExposures: exposedTo.map((harnessId, index) => ({
          harnessId,
          status:
            index === 0 ? "disabled" : index === 1 ? "enabled" : "unresolved",
          control: { kind: "unsupported", reason: "fixture" },
        })),
      }),
    ],
  });
  const { rows } = render(inventory);
  expect(rows[0]).toContain("agy, codex  mixed availability");
  expect(rows[0]).not.toContain("antigravity");
  const { detail } = render(inventory, false, 36);
  expect(detail).toContain("disabled in Antigravity App");
  expect(detail).toContain("enabled in Antigravity CLI");
  expect(detail).toContain("unresolved in codex");
  expect(detail).toContain("Antigravity App + CLI");
});
