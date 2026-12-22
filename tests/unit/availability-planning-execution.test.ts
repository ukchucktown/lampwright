import { describe, expect, it } from "vitest";
import { planAvailability } from "../../src/planning/index.js";

import {
  buildInstallation,
  buildInventory,
  buildPluginBoundary,
  buildSystemSkillFinding,
} from "../../src/testing/index.js";

describe("Availability Planning and Execution", () => {
  it("blocks hard dependencies by default and force never bypasses ownership or System protection", () => {
    const required = buildInstallation({
      id: "required",
      skill: { name: "required", description: null },
      location: {
        path: "/fixtures/required",
        canonicalPath: "/fixtures/required",
        artifactType: { kind: "directory" },
      },
    });
    const dependent = buildInstallation({
      id: "dependent",
      skill: { name: "dependent", description: null },
      location: {
        path: "/fixtures/dependent",
        canonicalPath: "/fixtures/dependent",
        artifactType: { kind: "directory" },
      },
    });
    const dependency = {
      kind: "hard" as const,
      dependentInstallationId: dependent.id,
      target: { kind: "installation" as const, installationId: required.id },
      source: { kind: "adapter" as const, adapterId: "fixture-adapter" },
      reason: "dependent requires required",
    };
    const inventory = buildInventory({
      installations: [required, dependent],
      dependencies: [dependency],
    });
    const target = {
      kind: "installation" as const,
      installationId: required.id,
    };
    const blocked = planAvailability(inventory, [], {
      operation: "disable",
      targets: [target],
      force: false,
    });
    expect(blocked.actions).toEqual([]);
    expect(blocked.blocks).toContainEqual(
      expect.objectContaining({ kind: "hard-dependency", overridable: true }),
    );
    const forced = planAvailability(inventory, [], {
      operation: "disable",
      targets: [target],
      force: true,
    });
    expect(forced.actions[0]?.approvals).toContainEqual({
      kind: "force-override",
      safeguards: ["dependency"],
    });
    const cycleInventory = buildInventory({
      installations: [required, dependent],
      dependencies: [
        dependency,
        {
          ...dependency,
          dependentInstallationId: required.id,
          target: {
            kind: "installation",
            installationId: dependent.id,
          },
        },
      ],
    });
    const cycleIntent = {
      operation: "disable" as const,
      targets: [
        { kind: "installation" as const, installationId: required.id },
        { kind: "installation" as const, installationId: dependent.id },
      ],
    };
    expect(
      planAvailability(cycleInventory, [], {
        ...cycleIntent,
        force: false,
      }).actions,
    ).toEqual([]);
    const forcedCycle = planAvailability(cycleInventory, [], {
      ...cycleIntent,
      force: true,
    });
    expect(forcedCycle.actions).toHaveLength(2);
    expect(forcedCycle.actions[1]?.dependsOn).toEqual([
      forcedCycle.actions[0]?.id,
    ]);

    const managedRemoval = {
      managed: {
        adapterId: "fixture-adapter",
        operationId: "remove",
        availability: { kind: "available" as const },
        trust: { kind: "trusted" as const },
        externalId: "owned-skill",
        invocation: {
          kind: "direct" as const,
          command: {
            executable: "fixture-manager",
            arguments: ["remove", "owned-skill"],
          },
        },
        effects: [],
        verifications: [],
      },
      fallback: {
        kind: "available" as const,
        requiresSeparateConfirmation: true as const,
      },
      recordCleanups: [],
    };
    const pluginOwned = buildInstallation({
      id: "plugin-owned",
      classification: "managed-plugin-resource",
      plugin: { id: "fixture-plugin", version: "1.0.0" },
      pluginBoundaryId: "fixture-plugin",
      ownership: {
        kind: "plugin",
        pluginId: "fixture-plugin",
        independentlySelectable: false,
        confidence: "declared",
      },
      removal: managedRemoval,
    });
    const managerOwned = buildInstallation({
      id: "manager-owned",
      manager: { id: "manager" },
      ownership: {
        kind: "manager",
        managerId: "manager",
        confidence: "declared",
      },
      removal: managedRemoval,
    });
    for (const protectedInstallation of [pluginOwned, managerOwned]) {
      const absolute = planAvailability(
        buildInventory({
          installations: [protectedInstallation],
          plugins:
            protectedInstallation.id === pluginOwned.id
              ? [
                  {
                    ...buildPluginBoundary(),
                    installationIds: [pluginOwned.id],
                  },
                ]
              : [],
        }),
        [],
        {
          operation: "disable",
          targets: [
            {
              kind: "installation",
              installationId: protectedInstallation.id,
            },
          ],
          force: true,
        },
      );
      expect(absolute.actions).toEqual([]);
      expect(absolute.blocks.some((block) => !block.overridable)).toBe(true);
    }

    const system = buildSystemSkillFinding({ id: "system-owned" });
    expect(() =>
      planAvailability(
        buildInventory({ installations: [], otherFindings: [system] }),
        [],
        {
          operation: "disable",
          targets: [
            { kind: "installation", installationId: system.id as never },
          ],
          force: true,
        },
      ),
    ).toThrow(/Installation not found/);
  });
});
