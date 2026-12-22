import {
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
  buildPluginBoundary,
  buildSystemSkillFinding,
} from "../../src/testing/index.js";

export function exposure(harnessId: string, status: "enabled" | "disabled") {
  return {
    harnessId,
    status,
    control: { kind: "unsupported" as const, reason: "fixture" },
  };
}
export function fixture() {
  const enabled = buildInstallation({
    id: "enabled",
    skill: { name: "Enabled", description: null },
    exposedTo: ["codex"],
    harnessExposures: [exposure("codex", "enabled")],
  });
  const disabled = buildInstallation({
    id: "disabled",
    skill: { name: "Fully disabled", description: null },
    location: {
      path: "/fixtures/disabled",
      canonicalPath: "/fixtures/disabled",
      artifactType: { kind: "directory" },
    },
    exposedTo: ["claude-code"],
    harnessExposures: [exposure("claude-code", "disabled")],
  });
  const partial = buildInstallation({
    id: "partial",
    skill: { name: "Partly disabled", description: null },
    location: {
      path: "/fixtures/partial",
      canonicalPath: "/fixtures/partial",
      artifactType: { kind: "directory" },
    },
    exposedTo: ["codex", "gemini-cli"],
    harnessExposures: [
      exposure("codex", "enabled"),
      exposure("gemini-cli", "disabled"),
    ],
  });
  const pluginInstallation = buildInstallation({
    id: "plugin-installation",
    classification: "managed-plugin-resource",
    skill: { name: "Plugin skill", description: null },
    location: {
      path: "/fixtures/plugin-skill",
      canonicalPath: "/fixtures/plugin-skill",
      artifactType: { kind: "directory" },
    },
    pluginBoundaryId: "plugin-boundary",
    plugin: { id: "plugin-boundary", version: "1.0.0" },
    ownership: {
      kind: "plugin",
      pluginId: "plugin-boundary",
      independentlySelectable: false,
      confidence: "declared",
    },
    exposedTo: ["claude-code"],
    harnessExposures: [exposure("claude-code", "disabled")],
  });
  const inventory = buildInventory({
    installations: [enabled, disabled, partial, pluginInstallation],
    logicalSkills: [
      buildLogicalSkill({
        id: "logical-enabled",
        skill: enabled.skill,
        identity: enabled.identity,
        installationIds: [enabled.id],
      }),
      buildLogicalSkill({
        id: "logical-disabled",
        skill: disabled.skill,
        identity: disabled.identity,
        installationIds: [disabled.id],
      }),
      buildLogicalSkill({
        id: "logical-partial",
        skill: partial.skill,
        identity: partial.identity,
        installationIds: [partial.id],
      }),
    ],
    plugins: [
      {
        ...buildPluginBoundary({
          id: "plugin-boundary",
          pluginId: "plugin-boundary",
          exposedTo: ["claude-code"],
          ownership: {
            kind: "plugin",
            pluginId: "plugin-boundary",
            independentlySelectable: false,
            confidence: "declared",
          },
        }),
        installationIds: [pluginInstallation.id],
      },
    ],
    otherFindings: [buildSystemSkillFinding()],
  });
  return { inventory, enabled, disabled, partial };
}
