import { vi } from "vitest";
import { type ExecutionModuleOptions } from "../../src/execution/index.js";
import {
  type ManagedRemovalAction,
  type RemovalPlan,
  type RemovalTarget,
} from "../../src/model/index.js";
import { type QuarantineModule } from "../../src/quarantine/index.js";
import { buildInventory, buildRemovalPlan } from "../../src/testing/index.js";

export function quarantineFixture(): QuarantineModule {
  return {
    list: vi.fn(async () => []),
    listOperations: vi.fn(async () => []),
    quarantine: vi.fn(async (request) => ({
      status: "already-absent" as const,
      path: request.location.path,
    })),
    restore: vi.fn(async (entry) => ({
      status: "blocked" as const,
      entryId: entry.id,
      reason: "entry-not-found" as const,
      path: entry.originalLocation.path,
    })),
    previewRestore: vi.fn(async (entry) => ({
      schemaVersion: 1 as const,
      status: "would-restore" as const,
      entryId: entry.id,
      destination: entry.originalLocation.path,
    })),
    purge: vi.fn(async () => ({
      purgedAt: "2026-01-01T00:00:00.000Z",
      entries: [],
    })),
    previewPurge: vi.fn(async () => ({
      schemaVersion: 1 as const,
      entries: [],
    })),
    previewRestoreOperation: vi.fn(),
    restoreOperation: vi.fn(),
    previewPurgeOperation: vi.fn(),
    purgeOperation: vi.fn(),
  };
}
export function harness(
  overrides: Partial<ExecutionModuleOptions> = {},
): ExecutionModuleOptions {
  const inventory = buildInventory();
  const removalPlan = buildRemovalPlan();
  return {
    scan: vi.fn(async () => inventory),
    replan: vi.fn(() => removalPlan),
    quarantine: quarantineFixture(),
    processRunner: { run: vi.fn() },
    inspectGitProtection: vi.fn(async () => ({
      kind: "outside-worktree" as const,
    })),
    auditWriter: { write: vi.fn() },
    packageTrustStore: {
      isTrusted: vi.fn(async () => false),
      trust: vi.fn(async () => undefined),
    },
    now: () => new Date("2026-01-01T00:02:00.000Z"),
    stateRoot: "/fixtures/state",
    ...overrides,
  };
}
export function managedAction(
  id: string,
  target: RemovalTarget,
  overrides: Partial<ManagedRemovalAction> = {},
): ManagedRemovalAction {
  return {
    id: id as ManagedRemovalAction["id"],
    kind: "managed-removal",
    target,
    affectedInstallationIds:
      target.kind === "installation" ? [target.installationId] : [],
    dependsOn: [],
    approvals: [{ kind: "confirmation" }],
    owner: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    adapterId: "fixture-adapter",
    operationId: `remove-${id}`,
    invocation: {
      kind: "direct",
      command: { executable: "fixture-manager", arguments: ["remove", id] },
    },
    fallback: { kind: "available", requiresSeparateConfirmation: true },
    effects: [],
    verifications: [],
    ...overrides,
  };
}
export function installationTarget(
  id: string,
): Extract<RemovalTarget, { kind: "installation" }> {
  return {
    kind: "installation",
    installationId: id as Extract<
      RemovalTarget,
      { kind: "installation" }
    >["installationId"],
  };
}
export function planWithActions(
  targets: readonly RemovalTarget[],
  actions: readonly ManagedRemovalAction[],
  overrides: Parameters<typeof buildRemovalPlan>[0] = {},
): RemovalPlan {
  return buildRemovalPlan({
    targets,
    intent: { kind: "targets", targets, force: false, mode: "managed-first" },
    actions,
    ...overrides,
  });
}
