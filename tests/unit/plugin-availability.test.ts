import { describe, expect, it } from "vitest";
import { planAvailability } from "../../src/planning/index.js";
import { type PluginBoundary } from "../../src/model/index.js";
import {
  buildInventory,
  buildPluginBoundary,
} from "../../src/testing/index.js";

describe("whole-Plugin availability", () => {
  it("keeps runtime-default and unsupported Plugins blocked without actions", () => {
    for (const plugin of [
      buildPluginBoundary({ runtimeDefault: true }),
      buildPluginBoundary(),
    ] satisfies PluginBoundary[]) {
      const inventory = buildInventory({ plugins: [plugin] });
      const availabilityPlan = planAvailability(inventory, [], {
        operation: "disable",
        targets: [{ kind: "plugin", pluginBoundaryId: plugin.id }],
        force: true,
      });
      expect(availabilityPlan.actions).toEqual([]);
      expect(availabilityPlan.blocks.some((block) => !block.overridable)).toBe(
        true,
      );
    }
  });
});
