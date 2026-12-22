import {
  type Installation,
  type Inventory,
  type ManagedUpdateEvidence,
} from "../../src/model/index.js";
import { buildInstallation, buildInventory } from "../../src/testing/index.js";
export const protection = {
  git: { kind: "outside-worktree" as const },
  system: { kind: "none" as const },
  filesystem: { kind: "writable" as const },
};
export function operation(
  version: number,
  installationName = "example-skill",
  recordPointer = "/skills/fixture/version",
): ManagedUpdateEvidence {
  return {
    adapterId: "fixture-adapter",
    operationId: "update",
    availability: { kind: "available" },
    trust: { kind: "trusted" },
    owner: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    externalId: "fixture-lock-key",
    invocation: {
      kind: "direct",
      command: {
        executable: "fixture-manager",
        arguments: ["update", "fixture-lock-key"],
      },
      workingDirectory: { kind: "exact", path: "/fixtures/workspace" },
    },
    source: { id: "fixture-source", url: "https://example.test/source" },
    ref: "main",
    scope: { kind: "workspace", workspacePath: "/fixtures/workspace" },
    currentRevision: [
      {
        kind: "owner-value",
        path: "/fixtures/manager.json",
        format: "json",
        recordPointer,
        value: version,
      },
    ],
    ownerRecordDigest: { algorithm: "sha256", digest: "a".repeat(64) },
    effects: [
      {
        kind: "mutation-root",
        path: `/fixtures/skills/${installationName}`,
        exists: true,
        protection,
      },
      {
        kind: "configuration-path",
        path: "/fixtures/manager.json",
        exists: true,
        protection,
      },
    ],
    network: { kind: "required", reason: "Owner fetches the recorded source" },
    packageDownload: { kind: "none" },
    localChanges: { kind: "unavailable", reason: "fixture has no comparison" },
    verifications: [
      {
        kind: "revision-manifest-value",
        path: "/fixtures/manager.json",
        format: "json",
        recordPointer,
        value: version,
      },
    ],
  };
}
export function installation(
  id = "installation-1",
  version = 1,
  overrides: Parameters<typeof buildInstallation>[0] = {},
): Installation {
  return buildInstallation({
    id,
    skill: { name: id, description: null },
    source: { id: "fixture-source", url: "https://example.test/source" },
    manager: { id: "fixture-manager" },
    adapterId: "fixture-adapter",
    ownership: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    scope: { kind: "workspace", workspacePath: "/fixtures/workspace" },
    location: {
      path: `/fixtures/skills/${id}`,
      canonicalPath: `/fixtures/skills/${id}`,
      artifactType: { kind: "directory" },
    },
    identity: {
      strongEvidence: [
        {
          strength: "strong",
          kind: "source",
          sourceId: "fixture-source",
          skillPath: id,
        },
      ],
      weakEvidence: [{ strength: "weak", kind: "name", normalizedName: id }],
    },
    update: { kind: "managed", operation: operation(version, id) },
    ...overrides,
  });
}
export function inventory(
  item: Installation,
  id = "inventory-before",
  overrides: Parameters<typeof buildInventory>[0] = {},
): Inventory {
  return buildInventory({
    id,
    installations: [item],
    logicalSkills: [],
    groups: [],
    plugins: [],
    ...overrides,
  });
}
export function intent(item: Installation) {
  return {
    target: { kind: "installation" as const, installationId: item.id },
    force: false,
  };
}
