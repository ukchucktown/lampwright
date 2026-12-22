import {
  type ApprovalRequirement,
  type Inventory,
} from "../../src/model/index.js";
import {
  type UpdatePlan,
  type UpdateReport,
  type UpdateTarget,
} from "../../src/update/index.js";

export function reviewPlan(
  inventory: Inventory,
  target: UpdateTarget,
): UpdatePlan {
  return {
    schemaVersion: 1,
    id: "update-plan-1",
    inventoryId: inventory.id,
    createdAt: inventory.scannedAt,
    intent: { target, force: false },
    targets: [target],
    actions: [],
    blocks: [],
    warnings: [],
    verificationChecks: [],
  };
}
export function detailedPlan(inventory: Inventory): UpdatePlan {
  const target = {
    kind: "installation" as const,
    installationId: inventory.installations[0]!.id,
  };
  const approvals: readonly ApprovalRequirement[] = [
    { kind: "confirmation" },
    {
      kind: "package-trust",
      runner: "npx",
      packageName: "@fixture/manager",
      packageVersion: "1.2.3",
      adapterHash: "a".repeat(64),
    },
    {
      kind: "adapter-trust",
      adapterId: "fixture-adapter",
      contentHash: "b".repeat(64),
    },
  ];
  return {
    ...reviewPlan(inventory, target),
    actions: [
      {
        id: "update-action-1",
        kind: "managed-update",
        target,
        affectedInstallationIds: [inventory.installations[0]!.id],
        dependsOn: [],
        approvals,
        operation: {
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
            kind: "ephemeral-package",
            packageExecution: {
              runner: "npx",
              packageName: "@fixture/manager",
              packageVersion: "1.2.3",
              adapterHash: "a".repeat(64),
              mayDownload: true,
            },
            packageArguments: ["update", "fixture-lock-key", "--yes"],
            workingDirectory: { kind: "isolated-temporary" },
          },
          source: {
            id: "fixture-source",
            url: "https://example.test/source",
          },
          ref: "main",
          scope: {
            kind: "workspace",
            workspacePath: "/fixtures/workspace",
          },
          currentRevision: [
            {
              kind: "owner-value",
              path: "/fixtures/manager.json",
              format: "json",
              recordPointer: "/skills/fixture/revision",
              value: 1,
            },
          ],
          ownerRecordDigest: {
            algorithm: "sha256",
            digest: "c".repeat(64),
          },
          effects: [
            {
              kind: "mutation-root",
              path: "/fixtures/skills/example-skill",
              exists: true,
              protection: {
                git: { kind: "outside-worktree" },
                system: { kind: "none" },
                filesystem: { kind: "writable" },
              },
            },
            {
              kind: "configuration-path",
              path: "/fixtures/manager.json",
              exists: true,
              protection: {
                git: { kind: "outside-worktree" },
                system: { kind: "none" },
                filesystem: { kind: "writable" },
              },
            },
          ],
          network: {
            kind: "required",
            reason: "Owner fetches the recorded source",
          },
          packageDownload: {
            kind: "possible",
            packageName: "@fixture/manager",
            packageVersion: "1.2.3",
          },
          localChanges: {
            kind: "unavailable",
            reason: "Owner cannot compare local content",
          },
          verifications: [
            {
              kind: "revision-manifest-value",
              path: "/fixtures/manager.json",
              format: "json",
              recordPointer: "/skills/fixture/revision",
              value: 1,
            },
          ],
        },
        availabilityExpectation: {
          harnessStatuses: [],
          pluginStatus: null,
        },
        selectedInstallations: [],
        selectedPlugin: null,
      },
    ],
    warnings: [
      {
        kind: "network-access",
        target,
        actionId: "update-action-1",
        reason: "Owner fetches the recorded source",
      },
      {
        kind: "package-download",
        target,
        actionId: "update-action-1",
        packageName: "@fixture/manager",
        packageVersion: "1.2.3",
      },
    ],
    verificationChecks: [
      {
        id: "update-check-1",
        actionId: "update-action-1",
        target,
        installationId: inventory.installations[0]!.id,
        pluginBoundaryId: null,
        identity: inventory.installations[0]!.identity,
        pluginId: null,
        source: {
          id: "fixture-source",
          url: "https://example.test/source",
        },
        ref: "main",
        scope: {
          kind: "workspace",
          workspacePath: "/fixtures/workspace",
        },
        owner: {
          kind: "manager",
          managerId: "fixture-manager",
          confidence: "declared",
        },
        currentRevision: [
          {
            kind: "owner-value",
            path: "/fixtures/manager.json",
            format: "json",
            recordPointer: "/skills/fixture/revision",
            value: 1,
          },
        ],
        availabilityExpectation: {
          harnessStatuses: [],
          pluginStatus: null,
        },
      },
    ],
  };
}
export function updateReport(
  planValue: UpdatePlan,
  targetStatus: UpdateReport["targetResults"][0]["status"] = "updated",
): UpdateReport {
  const status =
    targetStatus === "updated" || targetStatus === "unchanged"
      ? "succeeded"
      : targetStatus === "partially-updated"
        ? "partial"
        : targetStatus === "blocked"
          ? "blocked"
          : "failed";
  return {
    schemaVersion: 1,
    planId: planValue.id,
    inventoryId: planValue.inventoryId,
    finalInventoryId: planValue.inventoryId,
    rescanError: null,
    startedAt: "2026-08-21T12:00:00.000Z",
    completedAt: "2026-08-21T12:01:00.000Z",
    status,
    actionResults: planValue.actions.map((action) => ({
      actionId: action.id,
      status: "succeeded" as const,
      startedAt: "2026-08-21T12:00:00.000Z",
      completedAt: "2026-08-21T12:01:00.000Z",
      details: {},
    })),
    targetResults: [
      {
        target: planValue.intent.target,
        status: targetStatus,
        actionIds: planValue.actions.map((action) => action.id),
        reason:
          targetStatus === "updated" || targetStatus === "unchanged"
            ? null
            : "fixture result",
      },
    ],
    verificationResults: planValue.verificationChecks.map((check) => ({
      checkId: check.id,
      status: "passed" as const,
      changed: targetStatus === "updated",
      details: {},
    })),
  };
}
