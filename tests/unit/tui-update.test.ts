import { describe, expect, it } from "vitest";
import {
  createBrowseModel,
  createTuiSections,
  createNightfallTheme,
  parseLineTuiAction,
  plainTuiTheme,
  renderTui,
  styleTui,
  updatePlanScrollMetrics,
  updateReportScrollMetrics,
  type TuiState,
} from "../../src/tui/index.js";
import { type Inventory, type LogicalSkillId } from "../../src/model/index.js";
import {
  type UpdateAvailabilityExpectation,
  type UpdatePlan,
  type UpdateReport,
} from "../../src/update/index.js";

import { parseRawTuiAction } from "../../src/tui/terminal.js";
import {
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
} from "../../src/testing/index.js";
import { detailedPlan, updateReport } from "../support/tui-update-fixture.js";

function browseState(): TuiState {
  const inventory = buildInventory();
  return {
    screen: "browse",
    inventory,
    model: createBrowseModel(createTuiSections(inventory), {
      rows: 24,
      columns: 100,
    }),
    view: "inventory",
    disabledEntries: [],
  };
}

function equivalentInstallationPlan(count: number): {
  readonly inventory: Inventory;
  readonly plan: UpdatePlan;
} {
  const installations = Array.from({ length: count }, (_, index) => {
    const number = String(index + 1);
    const path = `/fixtures/skills/example-skill-${number}`;
    return buildInstallation({
      id: `installation-${number}`,
      location: {
        path,
        canonicalPath: path,
        artifactType: { kind: "directory" },
      },
      identity: {
        strongEvidence: [
          { strength: "strong", kind: "canonical-target", canonicalPath: path },
        ],
        weakEvidence: [],
      },
    });
  });
  const inventory = buildInventory({ installations });
  const fixture = detailedPlan(inventory);
  const firstAction = fixture.actions[0]!;
  const firstCheck = fixture.verificationChecks[0]!;
  const target = {
    kind: "logical-skill" as const,
    logicalSkillId: "logical-skill-1" as LogicalSkillId,
  };
  const actions = installations.map((installation, index) => {
    const number = String(index + 1);
    const availabilityExpectation: UpdateAvailabilityExpectation = {
      harnessStatuses: ["claude", "codex", "gemini"].map((harnessId) => ({
        installationId: installation.id,
        strongEvidence: [installation.identity.strongEvidence[0]!],
        harnessId,
        status: "enabled" as const,
      })),
      pluginStatus: null,
    };
    return {
      ...firstAction,
      id: `update-action-${number}`,
      target,
      affectedInstallationIds: [installation.id],
      operation: {
        ...firstAction.operation,
        externalId: `fixture-lock-key-${number}`,
        invocation: {
          ...firstAction.operation.invocation,
          packageArguments: ["update", `fixture-lock-key-${number}`, "--yes"],
        },
        effects: firstAction.operation.effects.map((effect) => ({
          ...effect,
          path:
            effect.kind === "mutation-root"
              ? installation.location.path
              : effect.path,
        })),
      },
      availabilityExpectation,
    };
  });
  return {
    inventory,
    plan: {
      ...fixture,
      intent: { target, force: false },
      targets: [target],
      actions,
      warnings: actions.flatMap((action) => [
        {
          kind: "network-access" as const,
          target,
          actionId: action.id,
          reason: "Owner fetches the recorded source",
        },
        {
          kind: "package-download" as const,
          target,
          actionId: action.id,
          packageName: "@fixture/manager",
          packageVersion: "1.2.3",
        },
        {
          kind: "local-change-unavailable" as const,
          target,
          installationId: action.affectedInstallationIds[0]!,
          reason: "Owner cannot compare local content",
        },
      ]),
      verificationChecks: installations.map((installation, index) => ({
        ...firstCheck,
        id: `update-check-${String(index + 1)}`,
        actionId: `update-action-${String(index + 1)}`,
        target,
        installationId: installation.id,
        identity: installation.identity,
        availabilityExpectation: actions[index]!.availabilityExpectation,
      })),
    },
  };
}

function mixedSuccessfulUpdateReport(planValue: UpdatePlan): UpdateReport {
  const actionIds = Array.from(
    { length: 25 },
    (_, index) => `update-action-${String(index + 1)}`,
  );
  return {
    schemaVersion: 1,
    planId: planValue.id,
    inventoryId: planValue.inventoryId,
    finalInventoryId: planValue.inventoryId,
    rescanError: null,
    startedAt: "2026-08-21T12:00:00.000Z",
    completedAt: "2026-08-21T12:01:00.000Z",
    status: "succeeded",
    actionResults: actionIds.map((actionId) => ({
      actionId,
      status: "succeeded",
      startedAt: "2026-08-21T12:00:00.000Z",
      completedAt: "2026-08-21T12:01:00.000Z",
      details: {},
    })),
    targetResults: [
      {
        target: planValue.intent.target,
        status: "updated",
        actionIds,
        reason: null,
      },
    ],
    verificationResults: actionIds.map((_, index) => ({
      checkId: `update-check-${String(index + 1)}`,
      status: "passed",
      changed: index < 24,
      details: {},
    })),
  };
}

describe("Update TUI", () => {
  it("counts one logical skill once when two installations change", () => {
    const fixture = equivalentInstallationPlan(2);
    const installationIds = fixture.inventory.installations.map(
      (item) => item.id,
    );
    const logicalInstallationIds: [
      (typeof installationIds)[number],
      ...(typeof installationIds)[number][],
    ] = [installationIds[0]!, ...installationIds.slice(1)];
    const inventory = {
      ...fixture.inventory,
      logicalSkills: [
        buildLogicalSkill({
          id: "logical-skill-1",
          installationIds: logicalInstallationIds,
        }),
      ],
    };
    const state = {
      screen: "update-plan" as const,
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 1_000,
          columns: 80,
        }),
        view: "inventory" as const,
        disabledEntries: [],
      },
      plan: fixture.plan,
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
    };
    const rendered = renderTui(state, plainTuiTheme);
    expect(rendered).toContain("1 skill");
    expect(rendered).not.toContain("2 skills");
  });

  it("keeps an equivalent 25-skill Update review decision-focused", () => {
    const fixture = equivalentInstallationPlan(25);
    const state = {
      screen: "update-plan" as const,
      browse: {
        inventory: fixture.inventory,
        model: createBrowseModel(createTuiSections(fixture.inventory), {
          rows: 1_000,
          columns: 80,
        }),
        view: "inventory" as const,
        disabledEntries: [],
      },
      plan: fixture.plan,
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
    };

    const rendered = renderTui(state, plainTuiTheme);
    const renderedLines = rendered.trimEnd().split("\n");
    const footerLineCount = 1;
    expect(renderedLines.length - footerLineCount).toBeLessThanOrEqual(60);
    expect(rendered).toContain("25 skills");
    expect(rendered).toContain("This update needs internet access");
    expect(rendered).toContain("The same 25 skills stay installed");
    expect(rendered).toContain("Lampwright cannot undo this update for you");
    expect(rendered).not.toContain("Owner action");
    expect(rendered).not.toContain("affected Installation");
    expect(rendered).not.toContain("Scope:");
    expect(rendered).not.toContain("Invocation:");
    expect(rendered).not.toContain("Trust:");
    expect(rendered.replaceAll(/\s+/g, " ")).toContain(
      "Lampwright cannot check for edits, so this update may overwrite them.",
    );
    for (const machineLabel of [
      "network-access",
      "package-download",
      "local-change-unavailable",
    ])
      expect(rendered).not.toContain(machineLabel);
    expect(rendered.match(/Allow npx to run/g)).toHaveLength(1);
    expect(rendered).not.toContain("update-action-25");
    expect(rendered).not.toContain("fixture-lock-key-25");
    expect(rendered).not.toContain("/fixtures/skills/example-skill-25");

    const technicalTop = renderTui(
      { ...state, technicalDetails: true },
      plainTuiTheme,
    );
    expect(technicalTop).toContain('"actionId":"update-action-1"');
    expect(technicalTop).toContain('"installationId":"installation-1"');
    expect(technicalTop).toContain('"kind":"network-access"');

    const technicalState = { ...state, technicalDetails: true };
    const details = renderTui(
      {
        ...technicalState,
        scrollOffset: updatePlanScrollMetrics(technicalState).maximumOffset,
      },
      plainTuiTheme,
    );
    expect(details).toContain("Action ID: update-action-25");
    expect(details).toContain("Check ID: update-check-25");
    expect(details).toContain("fixture-lock-key-25");
    expect(details).toContain(
      "• Invocation: npx @fixture/manager@1.2.3 update",
    );
    expect(details).toContain("/fixtures/skills/example-skill-25");
  });

  it("keeps unlike Owner actions and a Plugin boundary in separate summaries", () => {
    const fixture = equivalentInstallationPlan(2);
    const first = fixture.plan.actions[0]!;
    const second = fixture.plan.actions[1]!;
    const unlikePlan: UpdatePlan = {
      ...fixture.plan,
      actions: [
        first,
        {
          ...second,
          operation: {
            ...second.operation,
            source: { id: "other-source", url: "https://example.test/other" },
          },
        },
      ],
    };
    const state = {
      screen: "update-plan" as const,
      browse: {
        inventory: fixture.inventory,
        model: createBrowseModel(createTuiSections(fixture.inventory), {
          rows: 100,
          columns: 80,
        }),
        view: "inventory" as const,
        disabledEntries: [],
      },
      plan: unlikePlan,
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
    };
    const unlike = renderTui(state, plainTuiTheme);
    expect(unlike.match(/• 1 skill/g)).toHaveLength(2);
    expect(unlike).toContain("1 skill from fixture-source");
    expect(unlike).toContain("1 skill from other-source");

    const firstCheck = fixture.plan.verificationChecks[0]!;
    const secondCheck = fixture.plan.verificationChecks[1]!;
    const unlikeVerificationPlan: UpdatePlan = {
      ...fixture.plan,
      warnings: [],
      verificationChecks: [
        firstCheck,
        {
          ...secondCheck,
          currentRevision: [
            {
              kind: "content-hash",
              path: "/fixtures/skills/example-skill-2",
              digest: { algorithm: "sha256", digest: "d".repeat(64) },
            },
          ],
        },
      ],
    };
    const unlikeVerification = renderTui(
      { ...state, plan: unlikeVerificationPlan },
      plainTuiTheme,
    );
    expect(unlikeVerification).toContain("stays installed");

    const pluginTarget = {
      kind: "plugin" as const,
      pluginBoundaryId: "fixture-plugin",
    };
    const pluginPlan: UpdatePlan = {
      ...fixture.plan,
      intent: { target: pluginTarget, force: false },
      targets: [pluginTarget],
      actions: [{ ...first, target: pluginTarget }],
      warnings: [],
      verificationChecks: [],
    };
    expect(
      renderTui(
        { ...state, plan: pluginPlan, label: "fixture-plugin" },
        plainTuiTheme,
      ),
    ).toContain("Plugin fixture-plugin");
  });

  it("maps the Update command and key only from Inventory or Disabled browse", () => {
    for (const state of [
      browseState(),
      { ...browseState(), view: "disabled" as const },
    ]) {
      expect(parseLineTuiAction(state, "update")).toEqual({
        kind: "update-review",
      });
      expect(parseRawTuiAction(state, "u", { name: "u", ctrl: false })).toEqual(
        { kind: "update-review" },
      );
    }
    const trash = { ...browseState(), view: "trash" as const };
    expect(parseLineTuiAction(trash, "update")).toEqual({ kind: "noop" });
    expect(parseRawTuiAction(trash, "u", { name: "u", ctrl: false })).toEqual({
      kind: "noop",
    });
  });

  it("renders the complete Owner boundary and keeps a long Update review scrollable", () => {
    const inventory = buildInventory();
    const planValue = detailedPlan(inventory);
    const model = createBrowseModel(createTuiSections(inventory), {
      rows: 80,
      columns: 120,
    });
    const state = {
      screen: "update-plan" as const,
      browse: {
        inventory,
        model,
        view: "inventory" as const,
        disabledEntries: [],
      },
      plan: planValue,
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
    };
    const defaultRendered = renderTui(state, plainTuiTheme);
    for (const expected of [
      "1 skill",
      "1 skill from fixture-source",
      "After the update",
      "Lampwright cannot undo this update for you",
    ])
      expect(defaultRendered).toContain(expected);
    expect(defaultRendered).not.toContain("Owner record digest");
    const truecolorTheme = createNightfallTheme("truecolor");
    const colored = renderTui(state, truecolorTheme);
    expect(colored).toContain(
      styleTui(truecolorTheme, "title", "Lampwright - Update example-skill"),
    );
    for (const heading of [
      "Review these warnings",
      "Planned updates",
      "Before update",
      "After the update",
    ])
      expect(colored).toContain(styleTui(truecolorTheme, "title", heading));
    for (const warning of [
      "! This update needs internet access.",
      "! Lampwright may download @fixture/manager@1.2.3 before the update.",
      "Lampwright cannot undo this update for you.",
    ])
      expect(colored).toContain(styleTui(truecolorTheme, "warning", warning));
    for (const key of ["y", "d", "Esc", "q"])
      expect(colored).toContain(styleTui(truecolorTheme, "title", key));
    expect(colored).toContain(styleTui(truecolorTheme, "muted", " update · "));
    expect(colored).toContain(
      styleTui(truecolorTheme, "muted", " returns to the previous view · "),
    );
    const top = defaultRendered.split("Review these warnings")[0]!;
    expect(top).not.toContain("Update example-skill?");
    expect(top).not.toContain("READY TO UPDATE");
    expect(top).not.toContain("REVIEW BEFORE UPDATE");
    expect(top).not.toContain("1 skill");

    const rendered = renderTui(
      { ...state, technicalDetails: true },
      plainTuiTheme,
    );
    for (const expected of [
      "Lampwright - Update example-skill",
      "Owner: Manager fixture-manager",
      "Adapter fixture-adapter",
      "selector fixture-lock-key",
      "npx @fixture/manager@1.2.3 update fixture-lock-key --yes",
      "Source: fixture-source (https://example.test/source)",
      "Ref: main",
      "Scope: workspace /fixtures/workspace",
      "json value 1 at /fixtures/manager.json /skills/fixture/revision",
      `Owner record digest: sha256:${"c".repeat(64)}`,
      "mutation-root /fixtures/skills/example-skill",
      "Network: required",
      "@fixture/manager@1.2.3 may download or use a cache",
      `package trust: npx:@fixture/manager@1.2.3:${"a".repeat(64)}`,
      "revision manifest value: json 1 at /fixtures/manager.json /skills/fixture/revision",
      "keeps its strong identity, Owner, source, ref, Scope, boundary, and availability",
      "Lampwright cannot undo this update for you",
    ])
      expect(rendered).toContain(expected);
    expect(rendered.toLowerCase()).not.toContain("up-to-date");

    const compact = {
      ...state,
      browse: {
        ...state.browse,
        model: {
          ...state.browse.model,
          viewport: { rows: 12, columns: 100 },
        },
      },
    };
    const metrics = updatePlanScrollMetrics(compact);
    expect(metrics.maximumOffset).toBeGreaterThan(0);
    expect(renderTui(compact, plainTuiTheme)).toContain("review 1-");
    expect(
      renderTui(
        { ...compact, scrollOffset: metrics.maximumOffset },
        plainTuiTheme,
      ),
    ).toContain("Lampwright cannot undo this update for you");
  });

  it("discloses exact Native Disable and Plugin availability expectations before confirmation", () => {
    const installation = buildInstallation({
      harnessExposures: [
        {
          harnessId: "fixture-agent",
          status: "disabled",
          control: { kind: "unsupported", reason: "fixture" },
        },
      ],
    });
    const inventory = buildInventory({ installations: [installation] });
    const base = detailedPlan(inventory);
    const check = base.verificationChecks[0]!;
    const availabilityExpectation: UpdateAvailabilityExpectation = {
      harnessStatuses: [
        {
          installationId: installation.id,
          strongEvidence: [
            installation.identity.strongEvidence[0]!,
            ...installation.identity.strongEvidence.slice(1),
          ],
          harnessId: "fixture-agent",
          status: "disabled" as const,
        },
      ],
      pluginStatus: null,
    };
    const nativePlan: UpdatePlan = {
      ...base,
      verificationChecks: [{ ...check, availabilityExpectation }],
    };
    const state = {
      screen: "update-plan" as const,
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 80,
          columns: 120,
        }),
        view: "disabled" as const,
        disabledEntries: [],
      },
      plan: nativePlan,
      label: installation.skill.name,
      technicalDetails: false,
      scrollOffset: 0,
    };
    expect(renderTui(state, plainTuiTheme)).toContain(
      "The same skill stays installed, and each app keeps its prior on/off setting.",
    );

    const pluginTarget = {
      kind: "plugin" as const,
      pluginBoundaryId: "fixture-plugin",
    };
    const pluginPlan: UpdatePlan = {
      ...nativePlan,
      intent: { target: pluginTarget, force: false },
      targets: [pluginTarget],
      actions: nativePlan.actions.map((action) => ({
        ...action,
        target: pluginTarget,
      })),
      verificationChecks: [
        {
          ...check,
          target: pluginTarget,
          installationId: null,
          pluginBoundaryId: "fixture-plugin",
          identity: null,
          pluginId: "fixture-plugin",
          availabilityExpectation: {
            ...availabilityExpectation,
            pluginStatus: "enabled",
          },
        },
      ],
    };
    expect(renderTui({ ...state, plan: pluginPlan }, plainTuiTheme)).toContain(
      "The plugin stays installed, and it keeps its prior on/off setting.",
    );
  });

  it.each([
    "updated",
    "unchanged",
    "partially-updated",
    "blocked",
    "failed",
    "unresolved",
  ] as const)(
    "renders the %s target status without a remote claim",
    (status) => {
      const inventory = buildInventory();
      const planValue = detailedPlan(inventory);
      const state = {
        screen: "update-report" as const,
        browse: {
          inventory,
          model: createBrowseModel(createTuiSections(inventory), {
            rows: 40,
            columns: 110,
          }),
          view: "inventory" as const,
          disabledEntries: [],
        },
        report: updateReport(planValue, status),
        label: "example-skill",
        technicalDetails: false,
        scrollOffset: 0,
      };
      const rendered = renderTui(state, plainTuiTheme);
      const reportLines = rendered.split("\n");
      expect(reportLines[0]?.trimEnd()).toBe(
        "Lampwright - Update example-skill",
      );
      expect(reportLines[1]?.trim()).toBe("");
      expect(reportLines[2]).toContain("example-skill:");
      expect(reportLines[3]?.trim()).toBe("");
      expect(reportLines[4]?.trimEnd()).toBe(
        "d technical details · Esc refreshes Inventory · q quits",
      );
      expect(rendered).not.toContain("Installation Group");
      expect(rendered).not.toContain("Final Inventory scan");
      expect(rendered).not.toContain("verification check");
      expect(rendered).not.toContain("completed");
      expect(rendered).toContain(
        `example-skill: ${status === "updated" ? 1 : 0} updated, ${status === "updated" ? 0 : 1} unchanged${status === "updated" || status === "unchanged" ? "" : ` (${status === "partially-updated" ? "partially updated" : status})`}`,
      );
      expect(rendered.toLowerCase()).not.toContain("up-to-date");
      const truecolorTheme = createNightfallTheme("truecolor");
      const colored = renderTui(state, truecolorTheme);
      const summary = `example-skill: ${status === "updated" ? 1 : 0} updated, ${status === "updated" ? 0 : 1} unchanged${status === "updated" || status === "unchanged" ? "" : ` (${status === "partially-updated" ? "partially updated" : status})`}`;
      expect(colored).toContain(
        styleTui(
          truecolorTheme,
          status === "updated" || status === "unchanged"
            ? "success"
            : status === "partially-updated"
              ? "warning"
              : "error",
          summary,
        ),
      );
      const compact = {
        ...state,
        browse: {
          ...state.browse,
          model: {
            ...state.browse.model,
            viewport: { rows: 9, columns: 90 },
          },
        },
      };
      expect(
        updateReportScrollMetrics(compact).maximumOffset,
      ).toBeGreaterThanOrEqual(0);
    },
  );

  it("uses the shared header and footer styling and keeps report details behind d", () => {
    const inventory = buildInventory();
    const planValue = detailedPlan(inventory);
    const state = {
      screen: "update-report" as const,
      browse: {
        inventory,
        model: createBrowseModel(createTuiSections(inventory), {
          rows: 40,
          columns: 110,
        }),
        view: "inventory" as const,
        disabledEntries: [],
      },
      report: updateReport(planValue, "unchanged"),
      label: "example-skill",
      technicalDetails: false,
      scrollOffset: 0,
    };
    const truecolorTheme = createNightfallTheme("truecolor");
    const rendered = renderTui(state, truecolorTheme);

    expect(rendered).toContain(
      styleTui(truecolorTheme, "title", "Lampwright - Update example-skill"),
    );
    for (const key of ["d", "Esc", "q"])
      expect(rendered).toContain(styleTui(truecolorTheme, "title", key));
    for (const description of [
      " technical details · ",
      " refreshes Inventory · ",
      " quits",
    ])
      expect(rendered).toContain(
        styleTui(truecolorTheme, "muted", description),
      );

    const details = renderTui(
      { ...state, technicalDetails: true },
      plainTuiTheme,
    );
    expect(details).toContain("Technical details");
    expect(details).toContain("Target Installation installation-1: unchanged");
    expect(details).toContain("Final Inventory scan completed.");
    expect(details).toContain(
      "d hide technical details · Esc refreshes Inventory · q quits",
    );
  });

  it("reports updated and unchanged Installation counts for a successful mixed Update", () => {
    const inventory = buildInventory();
    const planValue = detailedPlan(inventory);
    const rendered = renderTui(
      {
        screen: "update-report",
        browse: {
          inventory,
          model: createBrowseModel(createTuiSections(inventory), {
            rows: 40,
            columns: 110,
          }),
          view: "inventory",
          disabledEntries: [],
        },
        report: mixedSuccessfulUpdateReport(planValue),
        label: "example-skill",
        technicalDetails: false,
        scrollOffset: 0,
      },
      plainTuiTheme,
    );

    expect(rendered).toContain("example-skill: 24 updated, 1 unchanged");
  });
});
