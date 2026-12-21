import { describe, expect, it } from "vitest";

import { buildInventory, buildLogicalSkill } from "../../src/testing/index.js";
import { createTuiSections, selectionTargets } from "../../src/tui/index.js";

import { fixture } from "../support/tui-disabled-fixture.js";

describe("Disabled TUI projection", () => {
  it("does not let a hidden disabled Group member ride along in a Removal target", () => {
    const { enabled, disabled } = fixture();
    const inventory = buildInventory({
      installations: [enabled, disabled],
      logicalSkills: [
        buildLogicalSkill({
          id: "logical-enabled",
          skill: enabled.skill,
          identity: enabled.identity,
          installationIds: [enabled.id],
          groupId: "mixed-group",
        }),
        buildLogicalSkill({
          id: "logical-disabled",
          skill: disabled.skill,
          identity: disabled.identity,
          installationIds: [disabled.id],
          groupId: "mixed-group",
        }),
      ],
      groups: [
        {
          id: "mixed-group",
          label: "Mixed group",
          tier: "declared",
          evidence: {
            tier: "declared",
            kind: "manager-source",
            managerId: "fixture-manager",
            sourceId: "fixture-source",
          },
          scope: { kind: "user" },
          installationIds: [enabled.id, disabled.id],
        },
      ],
    });
    const sections = createTuiSections(inventory);
    expect(sections[0]?.target).toBeNull();
    expect(
      selectionTargets(sections, new Set(["skill:logical-enabled"])),
    ).toEqual([{ kind: "logical-skill", logicalSkillId: "logical-enabled" }]);
  });
});
