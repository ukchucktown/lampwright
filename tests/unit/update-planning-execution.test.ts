import { describe, expect, it } from "vitest";
import { planUpdate } from "../../src/planning/index.js";
import { stringifyModel } from "../../src/model/index.js";
import { buildInventory, buildLogicalSkill } from "../../src/testing/index.js";
import {
  operation,
  installation,
  inventory,
  intent,
} from "../support/update-planning-execution-fixture.js";

describe("targeted Update planning", () => {
  it("produces a deterministic complete plan from Inventory only", () => {
    const item = installation();
    const value = inventory(item);
    const first = planUpdate(value, intent(item));
    const second = planUpdate(value, intent(item));

    expect(stringifyModel(first)).toBe(stringifyModel(second));
    expect(first.actions).toHaveLength(1);
    expect(first.actions[0]).toMatchObject({
      kind: "managed-update",
      operation: { operationId: "update" },
      approvals: [{ kind: "confirmation" }],
    });
    expect(first.warnings.map((warning) => warning.kind)).toEqual([
      "network-access",
      "local-change-unavailable",
    ]);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it("blocks a complete Logical Skill when one member is unsupported", () => {
    const first = installation("one");
    const second = installation("two", 1, {
      identity: first.identity,
      update: { kind: "unsupported", reason: "no Owner operation" },
    });
    const logical = buildLogicalSkill({
      id: "logical",
      identity: first.identity,
      installationIds: [first.id, second.id],
    });
    const value = buildInventory({
      installations: [first, second],
      logicalSkills: [logical],
    });
    const planned = planUpdate(value, {
      target: { kind: "logical-skill", logicalSkillId: logical.id },
      force: true,
    });

    expect(planned.actions).toEqual([]);
    expect(planned.blocks).toContainEqual(
      expect.objectContaining({
        kind: "unsupported-update",
        overridable: false,
      }),
    );
  });

  it("does not let force override Git protection or local changes", () => {
    const changed = operation(1, "protected");
    const item = installation("protected", 1, {
      update: {
        kind: "managed",
        operation: {
          ...changed,
          localChanges: {
            kind: "changed",
            path: "/fixtures/skills/example-skill",
            expectedDigest: { algorithm: "sha256", digest: "b".repeat(64) },
            actualDigest: { algorithm: "sha256", digest: "c".repeat(64) },
          },
          effects: changed.effects.map((effect) => ({
            ...effect,
            protection: {
              ...effect.protection,
              git: { kind: "protected", worktreeRoot: "/fixtures" },
            },
          })),
        },
      },
    });
    const planned = planUpdate(inventory(item), {
      ...intent(item),
      force: true,
    });
    expect(planned.actions).toEqual([]);
    expect(planned.blocks.map((block) => block.kind)).toEqual(
      expect.arrayContaining(["git-protection", "local-changes"]),
    );
  });

  it("blocks protected selected content even when effects claim writable paths", () => {
    const item = installation("protected-target", 1, {
      protection: {
        git: { kind: "protected", worktreeRoot: "/fixtures" },
        system: { kind: "none" },
        filesystem: { kind: "writable" },
      },
    });
    const planned = planUpdate(inventory(item), intent(item));
    expect(planned.actions).toEqual([]);
    expect(planned.blocks).toContainEqual(
      expect.objectContaining({
        kind: "git-protection",
        path: item.location.path,
      }),
    );
  });

  it("blocks read-only selected content even when effects claim writable paths", () => {
    const item = installation("read-only-target", 1, {
      protection: {
        git: { kind: "outside-worktree" },
        system: { kind: "none" },
        filesystem: { kind: "read-only", reason: "fixture permission" },
      },
    });
    const planned = planUpdate(inventory(item), intent(item));
    expect(planned.actions).toEqual([]);
    expect(planned.blocks).toContainEqual(
      expect.objectContaining({
        kind: "filesystem-permission",
        path: item.location.path,
      }),
    );
  });

  it("blocks incomplete roots and roots that contain an unselected boundary", () => {
    const selected = installation("selected");
    const nested = installation("nested", 1, {
      location: {
        path: "/fixtures/skills/selected/nested",
        canonicalPath: "/fixtures/skills/selected/nested",
        artifactType: { kind: "directory" },
      },
    });
    const collision = planUpdate(
      buildInventory({
        installations: [selected, nested],
        logicalSkills: [],
      }),
      intent(selected),
    );
    expect(collision.blocks).toContainEqual(
      expect.objectContaining({ kind: "independent-boundary" }),
    );

    const uncovered = installation("uncovered", 1, {
      location: {
        path: "/fixtures/elsewhere/uncovered",
        canonicalPath: "/fixtures/elsewhere/uncovered",
        artifactType: { kind: "directory" },
      },
    });
    const incomplete = planUpdate(inventory(uncovered), intent(uncovered));
    expect(incomplete.blocks).toContainEqual(
      expect.objectContaining({ kind: "incomplete-authority" }),
    );
  });
});
