import { describe, expect, it, vi } from "vitest";
import {
  createBrowseModel,
  createTuiSections,
  plainTuiTheme,
  renderTui,
  TuiController,
} from "../../src/tui/index.js";
import { plan } from "../../src/planning/index.js";
import {
  type ApprovalRequirement,
  type Inventory,
} from "../../src/model/index.js";
import { type DisabledEntry } from "../../src/disabled-storage/index.js";
import {
  type UpdateIntent,
  type UpdatePlan,
  type UpdateReport,
} from "../../src/update/index.js";
import { searchResults } from "../../src/tui/index.js";
import { parseRawTuiAction } from "../../src/tui/terminal.js";
import {
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
  buildPluginBoundary,
  buildSystemSkillFinding,
} from "../../src/testing/index.js";
import {
  reviewPlan,
  detailedPlan,
  updateReport,
} from "../support/tui-update-fixture.js";

function dependencies(
  inventory: Inventory,
  planner = vi.fn((value: Inventory, intent: UpdateIntent) =>
    reviewPlan(value, intent.target),
  ),
) {
  return {
    planner,
    value: {
      scan: async () => inventory,
      plan,
      execute: vi.fn(),
      listDisabled: async () => [],
      planUpdate: planner,
      executeUpdate: vi.fn(),
    },
  };
}

function suspendedEntry(installation = buildInstallation()): DisabledEntry {
  return {
    schemaVersion: 1,
    id: "disabled-entry-1" as DisabledEntry["id"],
    suspendedAt: "2026-08-21T12:00:00.000Z",
    originalLocation: installation.location,
    integrity: { algorithm: "sha256", digest: "c".repeat(64) },
    skillIdentity: installation.identity,
    installationIds: [installation.id],
    ownership: installation.ownership,
    harnessExposures: installation.harnessExposures,
    operation: { id: "suspended", displayNames: [installation.skill.name] },
    restoration: { mode: null, modifiedAt: null },
  };
}

describe("Update TUI", () => {
  async function expandedMarketplace() {
    const marketplace = {
      id: "market",
      name: "design",
      pluginKey: "diagram",
      scope: { kind: "user" as const },
    };
    const plugins = [
      buildPluginBoundary({ id: "a", marketplace, exposedTo: ["claude-code"] }),
      buildPluginBoundary({
        id: "b",
        marketplace,
        exposedTo: ["codex"],
        availability: {
          status: "disabled",
          control: { kind: "unsupported", reason: "fixture" },
        },
      }),
      buildPluginBoundary({
        id: "c",
        marketplace: { ...marketplace, pluginKey: "other" },
      }),
    ];
    const inventory = buildInventory({ installations: [], plugins });
    const fixture = dependencies(inventory);
    const removal = vi.fn(plan);
    const availability = vi.fn();
    const controller = new TuiController(
      { ...fixture.value, plan: removal, planAvailability: availability },
      { rows: 24, columns: 120 },
    );
    await controller.start();
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "select" });
    return {
      controller,
      planner: fixture.planner,
      removal,
      availability,
      inventory,
    };
  }

  it("reviews a marketplace from the section, a shared Plugin from its row, and expands the installed copies", async () => {
    const marketplace = {
      id: "source-one",
      name: "design",
      pluginKey: "diagram",
      scope: { kind: "user" as const },
    };
    const plugins = ["claude-code", "codex"].map((agent, index) =>
      buildPluginBoundary({
        id: agent,
        pluginId: "diagram-design@design",
        version: `1.${index}`,
        marketplace,
        exposedTo: [agent],
        ownership: {
          kind: "plugin",
          pluginId: "diagram-design@design",
          independentlySelectable: false,
          confidence: "declared",
        },
      }),
    );
    const unresolved = {
      ...plugins[0]!,
      id: "ambiguous",
      marketplace: { ...marketplace, pluginKey: null },
    };
    const elsewhere = {
      ...plugins[0]!,
      id: "other",
      marketplace: { ...marketplace, id: "source-two" },
    };
    const inventory = buildInventory({
      installations: [],
      plugins: [...plugins, unresolved, elsewhere],
    });
    const sections = createTuiSections(inventory);
    expect(sections).toHaveLength(2);
    expect(
      sections[0]!.entries.filter((entry) => entry.expandable),
    ).toHaveLength(2);
    const single = buildInventory({ installations: [], plugins });
    const fixture = dependencies(single);
    const controller = new TuiController(fixture.value);
    await controller.start();
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: { kind: "marketplace", marketplaceId: "source-one" },
        },
      },
    });
    await controller.dispatch({ kind: "cancel" });
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: { kind: "marketplace", marketplaceId: "source-one" },
        },
      },
    });
    await controller.dispatch({ kind: "cancel" });
    await controller.dispatch({ kind: "clear-selection" });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: {
            kind: "marketplace-plugin",
            pluginBoundaryId: "claude-code",
          },
        },
      },
    });
    await controller.dispatch({ kind: "cancel" });
    const collapsed = renderTui(controller.state, plainTuiTheme);
    expect(collapsed).toContain("[ ] diagram-design  claude, codex  0 skills");
    expect(collapsed).toContain("enter expand");
    expect(collapsed).not.toContain("claude  version 1.0");
    const enter = parseRawTuiAction(controller.state, "\r", { name: "return" });
    await controller.dispatch(enter);
    const expanded = renderTui(controller.state, plainTuiTheme);
    expect(expanded).toContain("[ ] diagram-design  claude, codex  0 skills");
    expect(expanded).toContain("enter collapse");
    expect(expanded).toContain("claude  version 1.0");
    expect(expanded).toContain("codex   version 1.1");
    await controller.dispatch(enter);
    expect(renderTui(controller.state, plainTuiTheme)).not.toContain(
      "codex   version 1.1",
    );
    await controller.dispatch({
      kind: "point-toggle",
      pane: "entries",
      index: 0,
    });
    expect(renderTui(controller.state, plainTuiTheme)).toContain(
      "codex   version 1.1",
    );
  });

  it("offers only Update review on the disabled marketplace copy, even at minimum width", async () => {
    const { controller, planner, removal, availability, inventory } =
      await expandedMarketplace();
    await controller.dispatch({ kind: "move", delta: 2 });
    const state = controller.state;
    if (state.screen !== "browse")
      throw new Error("expected expanded marketplace");
    for (const columns of [120, 60, 9]) {
      const frame = renderTui(
        {
          ...state,
          model: { ...state.model, viewport: { rows: 24, columns } },
        },
        plainTuiTheme,
      );
      const hints = frame.split("\n")[1]!;
      expect(hints).toContain("u update");
      expect(hints).not.toMatch(/enter remove|d disable|space select/u);
      expect([...hints].length).toBeLessThan(columns);
    }
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "disable-review" });
    expect(removal).not.toHaveBeenCalled();
    expect(availability).not.toHaveBeenCalled();
    await controller.dispatch(
      parseRawTuiAction(controller.state, "u", { name: "u" }),
    );
    expect(planner).toHaveBeenCalledWith(inventory, {
      force: false,
      target: { kind: "plugin", pluginBoundaryId: "b" },
    });
  });

  it.each([
    {
      selection: "marketplace",
      index: null,
      expected: { kind: "marketplace", marketplaceId: "market" },
    },
    {
      selection: "Plugin row",
      index: 0,
      expected: { kind: "marketplace-plugin", pluginBoundaryId: "a" },
    },
    {
      selection: "installed copy",
      index: 1,
      expected: { kind: "plugin", pluginBoundaryId: "a" },
    },
  ])(
    "keeps the staged $selection ahead of the focused disabled copy",
    async ({ index, expected }) => {
      const { controller, planner, inventory } = await expandedMarketplace();
      if (index === null)
        await controller.dispatch({ kind: "focus", pane: "sections" });
      else await controller.dispatch({ kind: "point-entry", index });
      await controller.dispatch({ kind: "toggle-select" });
      await controller.dispatch({ kind: "point-entry", index: 2 });
      const hints = renderTui(controller.state, plainTuiTheme).split("\n")[1]!;
      expect(hints).toContain("u update");
      if (index === 1) {
        expect(hints).toContain("enter remove");
        expect(hints).toContain("d disable");
      } else expect(hints).not.toMatch(/enter remove|d disable/u);
      await controller.dispatch({ kind: "update-review" });
      expect(planner).toHaveBeenCalledWith(inventory, {
        force: false,
        target: expected,
      });
    },
  );

  it("keeps a runtime marketplace Plugin visible without exposing a selectable Update target", async () => {
    const ownedSkill = buildInstallation({
      classification: "managed-plugin-resource",
      skill: { name: "runtime-owned-skill", description: null },
      agentId: "codex",
      exposedTo: ["codex"],
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
    });
    const plugin = {
      ...buildPluginBoundary({
        exposedTo: ["codex"],
        marketplace: {
          id: "runtime-source",
          name: "openai-primary-runtime",
          pluginKey: "runtime-plugin",
          scope: { kind: "user" },
        },
        runtimeDefault: true,
      }),
      installationIds: [ownedSkill.id],
    };
    const inventory = buildInventory({
      installations: [ownedSkill],
      plugins: [plugin],
      otherFindings: [buildSystemSkillFinding()],
    });
    const sections = createTuiSections(inventory);
    expect(sections.map(({ label }) => label)).toEqual([
      "System skills",
      "System plugins",
    ]);
    expect(searchResults(sections, plugin.pluginId)).toEqual([]);
    expect(searchResults(sections, "^runtime-owned-skill$")).toMatchObject([
      { category: "System plugins", selectable: false },
    ]);
    const fixture = dependencies(inventory);
    const controller = new TuiController(fixture.value);
    await controller.start();
    await controller.dispatch({ kind: "move", delta: 1 });
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "browse",
      model: {
        selected: new Set(),
        notice: "Runtime-default Plugins are read-only.",
      },
    });
    await controller.dispatch({ kind: "focus", pane: "entries" });
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "browse",
      model: {
        selected: new Set(),
        notice: "Runtime-default Plugins are read-only.",
      },
    });
    const rendered = renderTui(controller.state, plainTuiTheme);
    expect(rendered).toContain(` -  ${plugin.pluginId}`);
    expect(rendered).toContain("agent default · protected");
    expect(rendered).toMatch(
      /Marketplace\s+openai-primary-runtime · user · enabled\./u,
    );
    expect(rendered).toContain("└─ runtime-owned-skill");
    expect(rendered).toContain("fixture-plugin@1.0.0");
    expect(rendered).not.toContain("u update");
    expect(fixture.planner).not.toHaveBeenCalled();
  });

  it("opens one focused or staged Group Update target through Planning", async () => {
    const focused = dependencies(buildInventory());
    const focusedController = new TuiController(focused.value);
    await focusedController.start();
    await focusedController.dispatch({ kind: "update-review" });
    expect(focusedController.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: { kind: "installation", installationId: "installation-1" },
        },
      },
    });

    const one = buildInstallation({ id: "one" });
    const two = buildInstallation({
      id: "two",
      location: {
        path: "/fixtures/skills/two",
        canonicalPath: "/fixtures/skills/two",
        artifactType: { kind: "directory" },
      },
      identity: {
        strongEvidence: [
          {
            strength: "strong",
            kind: "canonical-target",
            canonicalPath: "/fixtures/skills/two",
          },
        ],
        weakEvidence: [],
      },
    });
    const groupedInventory = buildInventory({
      installations: [one, two],
      logicalSkills: [
        buildLogicalSkill({
          id: "logical-one",
          identity: one.identity,
          installationIds: [one.id],
          groupId: "group-1",
        }),
        buildLogicalSkill({
          id: "logical-two",
          identity: two.identity,
          installationIds: [two.id],
          groupId: "group-1",
        }),
      ],
      groups: [
        {
          id: "group-1",
          label: "Complete Group",
          tier: "declared",
          evidence: {
            tier: "declared",
            kind: "manager-source",
            managerId: "fixture-manager",
            sourceId: "fixture-source",
          },
          scope: { kind: "user" },
          installationIds: [one.id, two.id],
        },
      ],
    });
    const grouped = dependencies(groupedInventory);
    const groupedController = new TuiController(grouped.value);
    await groupedController.start();
    await groupedController.dispatch({ kind: "toggle-select" });
    await groupedController.dispatch({ kind: "update-review" });
    expect(groupedController.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: { kind: "source-group", groupId: "group-1" },
        },
      },
    });
    expect(grouped.planner).toHaveBeenCalledOnce();
  });

  it("opens a focused Native Disable target but rejects more than one target", async () => {
    const disabledOne = buildInstallation({
      id: "disabled-one",
      harnessExposures: [
        {
          harnessId: "fixture-agent",
          status: "disabled",
          control: { kind: "unsupported", reason: "fixture" },
        },
      ],
    });
    const disabledTwo = buildInstallation({
      id: "disabled-two",
      location: {
        path: "/fixtures/skills/disabled-two",
        canonicalPath: "/fixtures/skills/disabled-two",
        artifactType: { kind: "directory" },
      },
      identity: {
        strongEvidence: [
          {
            strength: "strong",
            kind: "canonical-target",
            canonicalPath: "/fixtures/skills/disabled-two",
          },
        ],
        weakEvidence: [],
      },
      harnessExposures: [
        {
          harnessId: "fixture-agent",
          status: "disabled",
          control: { kind: "unsupported", reason: "fixture" },
        },
      ],
    });
    const inventory = buildInventory({
      installations: [disabledOne, disabledTwo],
    });
    const fixture = dependencies(inventory);
    const controller = new TuiController(fixture.value);
    await controller.start();
    await controller.dispatch({ kind: "switch-view", view: "disabled" });
    await controller.dispatch({ kind: "update-review" });
    expect(controller.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: { kind: "installation", installationId: "disabled-one" },
        },
      },
    });

    const multiple = new TuiController(fixture.value);
    await multiple.start();
    await multiple.dispatch({ kind: "switch-view", view: "disabled" });
    await multiple.dispatch({ kind: "toggle-select" });
    await multiple.dispatch({ kind: "update-review" });
    expect(multiple.state).toMatchObject({
      screen: "browse",
      model: { notice: "Update requires exactly one target." },
    });
  });

  it("directs Suspended targets to Enable and keeps Plugin children and System Skills read-only", async () => {
    const installation = buildInstallation();
    const suspended = suspendedEntry(installation);
    const suspendedFixture = dependencies(
      buildInventory({ installations: [installation] }),
    );
    const suspendedController = new TuiController({
      ...suspendedFixture.value,
      listDisabled: async () => [suspended],
    });
    await suspendedController.start();
    await suspendedController.dispatch({
      kind: "switch-view",
      view: "disabled",
    });
    await suspendedController.dispatch({ kind: "update-review" });
    expect(suspendedController.state).toMatchObject({
      screen: "browse",
      model: { notice: "Enable a Suspended target before Update." },
    });
    expect(suspendedFixture.planner).not.toHaveBeenCalled();

    const child = buildInstallation({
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
    const pluginFixture = dependencies(
      buildInventory({
        installations: [child],
        plugins: [
          {
            ...buildPluginBoundary(),
            installationIds: [child.id],
          },
        ],
      }),
    );
    const pluginController = new TuiController(pluginFixture.value);
    await pluginController.start();
    await pluginController.dispatch({ kind: "update-review" });
    expect(pluginController.state).toMatchObject({
      screen: "update-plan",
      plan: {
        intent: {
          target: {
            kind: "plugin",
            pluginBoundaryId: "fixture-plugin",
          },
        },
      },
    });
    expect(pluginFixture.planner).toHaveBeenCalledOnce();
    await pluginController.dispatch({ kind: "cancel" });
    pluginFixture.planner.mockClear();
    await pluginController.dispatch({ kind: "focus", pane: "entries" });
    await pluginController.dispatch({ kind: "move", delta: 1 });
    await pluginController.dispatch({ kind: "update-review" });
    expect(pluginController.state).toMatchObject({
      screen: "browse",
      model: {
        notice:
          "Plugin-owned Skills are read-only. Select the complete Plugin.",
      },
    });
    expect(pluginFixture.planner).not.toHaveBeenCalled();

    const systemFixture = dependencies(
      buildInventory({
        installations: [],
        otherFindings: [buildSystemSkillFinding()],
      }),
    );
    const systemController = new TuiController(systemFixture.value);
    await systemController.start();
    await systemController.dispatch({ kind: "update-review" });
    expect(systemController.state).toMatchObject({
      screen: "browse",
      model: { notice: "System Skills are read-only." },
    });
    expect(systemFixture.planner).not.toHaveBeenCalled();
  });

  it("executes through the injected interface and grants shown approvals except Adapter trust", async () => {
    const inventory = buildInventory();
    const planValue = detailedPlan(inventory);
    const executeUpdate = vi.fn(
      async (
        planned: UpdatePlan,
        approvals: readonly ApprovalRequirement[],
      ): Promise<UpdateReport> => {
        void approvals;
        return updateReport(planned);
      },
    );
    const controller = new TuiController({
      scan: async () => inventory,
      plan,
      execute: vi.fn(),
      listDisabled: async () => [],
      planUpdate: () => planValue,
      executeUpdate,
    });
    await controller.start();
    await controller.dispatch({ kind: "update-review" });
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 5, columns: 35 },
    });
    await controller.dispatch({ kind: "confirm" });
    await controller.waitForUpdateExecution();
    expect(executeUpdate).not.toHaveBeenCalled();
    expect(controller.state).toMatchObject({
      screen: "update-plan",
      plan: planValue,
    });
    await controller.dispatch({
      kind: "viewport",
      viewport: { rows: 22, columns: 90 },
    });
    await controller.dispatch({ kind: "confirm" });
    expect(controller.state.screen).toBe("update-executing");
    expect(executeUpdate).not.toHaveBeenCalled();
    expect(renderTui(controller.state, plainTuiTheme)).toContain(
      "Updating example-skill",
    );
    await controller.waitForUpdateExecution();
    expect(controller.state.screen).toBe("update-report");
    expect(executeUpdate.mock.calls[0]![1]).toEqual([
      { kind: "confirmation" },
      {
        kind: "package-trust",
        runner: "npx",
        packageName: "@fixture/manager",
        packageVersion: "1.2.3",
        adapterHash: "a".repeat(64),
      },
    ]);
  });

  it("returns to a fresh startup state after an Update report", async () => {
    const before = buildInventory({ id: "inventory-before" });
    const after = buildInventory({
      id: "inventory-after",
      installations: [],
      logicalSkills: [],
      groups: [],
    });
    let scans = 0;
    const planValue = detailedPlan(before);
    const controller = new TuiController({
      scan: vi.fn(async () => (scans++ === 0 ? before : after)),
      plan,
      execute: vi.fn(),
      listDisabled: async () => [],
      quarantine: { listOperations: async () => [] } as never,
      planUpdate: () => planValue,
      executeUpdate: async () => updateReport(planValue, "updated"),
    });
    await controller.start();
    await controller.dispatch({ kind: "toggle-select" });
    await controller.dispatch({ kind: "switch-view", view: "disabled" });
    await controller.dispatch({ kind: "switch-view", view: "trash" });
    await controller.dispatch({ kind: "cancel" });
    await controller.dispatch({ kind: "update-review" });
    await controller.dispatch({ kind: "confirm" });
    await controller.waitForUpdateExecution();
    await controller.dispatch({ kind: "cancel" });
    const returned = controller.state;
    expect(returned.screen).toBe("browse");
    if (returned.screen !== "browse") throw new Error("Expected browse state");
    expect(returned.model).toEqual(
      createBrowseModel(createTuiSections(after), returned.model.viewport),
    );
    expect(controller.state).toMatchObject({
      screen: "browse",
      inventory: { id: "inventory-after" },
      view: "inventory",
      model: {
        focus: "sections",
        sectionIndex: 0,
        entryIndex: 0,
        selected: new Set(),
        notice: null,
      },
    });
  });
  it("keeps a blocked plan inert even in technical details", async () => {
    const kind = "local-changes" as const;
    const before = buildInventory({ id: "inventory-before" });
    const blockedPlan = {
      ...reviewPlan(before, {
        kind: "installation",
        installationId: before.installations[0]!.id,
      }),
      blocks: [
        {
          kind,
          target: {
            kind: "installation" as const,
            installationId: before.installations[0]!.id,
          },
          installationId: before.installations[0]!.id,
          path: before.installations[0]!.location.path,
          reason: "Local content changed",
          overridable: false as const,
        },
      ],
    };
    const blockedExecute = vi.fn();
    const blocked = new TuiController({
      scan: async () => before,
      plan,
      execute: vi.fn(),
      planUpdate: () => blockedPlan,
      executeUpdate: blockedExecute,
    });
    await blocked.start();
    await blocked.dispatch({ kind: "update-review" });
    expect(renderTui(blocked.state, plainTuiTheme)).toContain(kind);
    await blocked.dispatch({ kind: "toggle-details" });
    const exact = renderTui(blocked.state, plainTuiTheme).replaceAll(
      /\s+/g,
      " ",
    );
    expect(exact).toContain(`"kind":"${kind}"`);
    expect(exact).toContain(
      `"installationId":"${before.installations[0]!.id}"`,
    );
    expect(exact).toContain(
      `"path":"${before.installations[0]!.location.path}"`,
    );
    await blocked.dispatch({ kind: "confirm" });
    expect(blocked.state.screen).toBe("update-plan");
    expect(blockedExecute).not.toHaveBeenCalled();
  });
});
