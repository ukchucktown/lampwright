import {
  type Installation,
  type Inventory,
  type RemovalEvidence,
} from "../../src/model/index.js";

import {
  buildInstallation,
  buildInventory,
  buildLogicalSkill,
} from "../../src/testing/index.js";
export function managedInstallation(
  overrides: Parameters<typeof buildInstallation>[0] = {},
): Installation {
  const removal: RemovalEvidence = {
    managed: {
      adapterId: "fixture-adapter",
      operationId: "remove",
      availability: { kind: "available" },
      trust: { kind: "trusted" },
      externalId: "managed-skill",
      invocation: {
        kind: "direct",
        command: {
          executable: "fixture-manager",
          arguments: ["remove", "managed-skill"],
        },
      },
      effects: [],
      verifications: [],
    },
    fallback: { kind: "available", requiresSeparateConfirmation: true },
    recordCleanups: [],
  };
  return buildInstallation({
    manager: { id: "fixture-manager" },
    ownership: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    removal,
    ...overrides,
  });
}
export function groupedInventory(
  names: readonly string[] = ["alpha", "beta"],
): Inventory {
  const members = names.map((name) =>
    managedInstallation({
      id: `installation-${name}`,
      skill: { name, description: `${name} description` },
      source: { id: "acme/toolkit", url: null },
      exposedTo: ["claude-code", "codex"],
      location: {
        path: `/fixtures/skills/${name}`,
        canonicalPath: `/fixtures/skills/${name}`,
        artifactType: { kind: "directory" },
      },
      identity: {
        strongEvidence: [
          {
            strength: "strong",
            kind: "canonical-target",
            canonicalPath: `/fixtures/skills/${name}`,
          },
        ],
        weakEvidence: [],
      },
    }),
  );
  return buildInventory({
    installations: members,
    logicalSkills: members.map((installation, index) =>
      buildLogicalSkill({
        id: `logical-${String(index)}`,
        skill: installation.skill,
        identity: {
          strongEvidence: [installation.identity.strongEvidence[0]!],
          weakEvidence: [],
        },
        installationIds: [installation.id],
        groupId: "installation-group-1",
        spansGroups: false,
      }),
    ),
    groups: [
      {
        id: "installation-group-1",
        label: "acme/toolkit",
        tier: "declared",
        evidence: {
          tier: "declared",
          kind: "manager-source",
          managerId: "fixture-manager",
          sourceId: "acme/toolkit",
        },
        scope: { kind: "user" },
        installationIds: members.map((installation) => installation.id),
      },
    ],
  });
}
export function copiesInventory(
  copies: readonly { readonly agent: string; readonly digest: string | null }[],
): Inventory {
  const name = {
    strength: "weak" as const,
    kind: "name" as const,
    normalizedName: "shared-skill",
  };
  const hash = (digest: string) => ({
    strength: "weak" as const,
    kind: "content-hash" as const,
    algorithm: "sha256" as const,
    digest,
  });
  const identity = (copy: (typeof copies)[number]) => {
    const path = `/fixtures/${copy.agent}/shared-skill`;
    return {
      strongEvidence: [
        {
          strength: "strong" as const,
          kind: "canonical-target" as const,
          canonicalPath: path,
        },
      ] as const,
      weakEvidence: copy.digest === null ? [name] : [name, hash(copy.digest)],
    };
  };
  const installations = copies.map((copy) => {
    const path = `/fixtures/${copy.agent}/shared-skill`;
    return buildInstallation({
      id: `installation-${copy.agent}`,
      skill: { name: "shared-skill", description: "Fixture skill" },
      identity: identity(copy),
      agentId: copy.agent,
      exposedTo: [copy.agent],
      location: {
        path,
        canonicalPath: path,
        artifactType: { kind: "directory" },
      },
      ownership: { kind: "filesystem", confidence: "inferred" },
    });
  });
  const digests = [
    ...new Set(copies.flatMap((copy) => copy.digest ?? [])),
  ].sort();
  return buildInventory({
    installations,
    logicalSkills: copies.map((copy) =>
      buildLogicalSkill({
        id: `logical-${copy.agent}`,
        skill: { name: "shared-skill", description: "Fixture skill" },
        identity: identity(copy),
        installationIds: [`installation-${copy.agent}`],
      }),
    ),
    identityHints: [
      {
        evidence: name,
        installationIds: copies.map((copy) => `installation-${copy.agent}`),
      },
      ...digests.flatMap((digest) => {
        const ids = copies
          .filter((copy) => copy.digest === digest)
          .map((copy) => `installation-${copy.agent}`);
        return ids.length > 1
          ? [{ evidence: hash(digest), installationIds: ids }]
          : [];
      }),
    ],
  });
}
