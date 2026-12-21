import { describe, expect, it, vi } from "vitest";
import { createExecutionModule } from "../../src/execution/index.js";
import {
  type ManagedRemovalAction,
  type QuarantineAction,
  type VerificationCheckId,
} from "../../src/model/index.js";
import { type QuarantineResult } from "../../src/quarantine/index.js";
import { buildInventory, buildRemovalPlan } from "../../src/testing/index.js";

import {
  quarantineFixture,
  harness,
  managedAction,
  installationTarget,
  planWithActions,
} from "../support/execution-fixture.js";

describe("Execution", () => {
  it("fresh-scans and leaves persistent audit state untouched when no action runs", async () => {
    const options = harness();
    const report = await createExecutionModule(options).execute(
      buildRemovalPlan(),
      { grants: [] },
    );

    expect(options.scan).toHaveBeenCalledTimes(2);
    expect(options.replan).toHaveBeenCalledOnce();
    expect(report).toMatchObject({
      status: "succeeded",
      inventoryId: "inventory-1",
      finalInventoryId: "inventory-1",
      actionResults: [],
      targetResults: [{ status: "unchanged", actionIds: [] }],
      fallbackPlans: [],
    });
    expect(options.auditWriter.write).not.toHaveBeenCalled();
  });

  it("blocks a forged or stale plan before approvals or mutation are consulted", async () => {
    const supplied = buildRemovalPlan();
    const options = harness({
      replan: vi.fn(() => buildRemovalPlan({ id: "fresh-plan" })),
    });

    const report = await createExecutionModule(options).execute(supplied, {
      grants: [{ kind: "confirmation" }],
    });

    expect(report.status).toBe("blocked");
    expect(report.targetResults[0]).toMatchObject({ status: "blocked" });
    expect(options.processRunner.run).not.toHaveBeenCalled();
    expect(options.auditWriter.write).not.toHaveBeenCalled();
    expect(options.scan).toHaveBeenCalledOnce();
  });

  it("passes direct Owner commands as structured no-shell requests and audits mutation", async () => {
    const target = installationTarget("installation-1");
    const removalPlan = planWithActions(
      [target],
      [
        managedAction("action-1", target, {
          invocation: {
            kind: "direct",
            command: {
              executable: "fixture-manager",
              arguments: ["remove", "action-1"],
            },
            workingDirectory: {
              kind: "exact",
              path: "/fixtures/project",
            },
          },
        }),
      ],
    );
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const options = harness({
      replan: vi.fn(() => removalPlan),
      processRunner: { run },
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(run).toHaveBeenCalledWith({
      command: {
        executable: "fixture-manager",
        arguments: ["remove", "action-1"],
      },
      cwd: "/fixtures/project",
      environment: {
        DISABLE_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
      },
    });
    expect(report).toMatchObject({
      status: "succeeded",
      actionResults: [{ status: "succeeded" }],
      targetResults: [{ status: "removed" }],
    });
    expect(options.auditWriter.write).toHaveBeenCalledOnce();
  });

  it("returns and audits unresolved outcomes when the post-mutation rescan fails", async () => {
    const target = installationTarget("installation-1");
    const action = managedAction("action-rescan", target);
    const removalPlan = planWithActions([target], [action]);
    const inventory = buildInventory();
    const scan = vi
      .fn<() => Promise<ReturnType<typeof buildInventory>>>()
      .mockResolvedValueOnce(inventory)
      .mockRejectedValueOnce(new Error("scanner unavailable"));
    const options = harness({
      scan,
      replan: vi.fn(() => removalPlan),
      processRunner: {
        run: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      },
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(report).toMatchObject({
      status: "partial",
      finalInventoryId: null,
      rescanError: { code: "final-rescan-failed" },
      targetResults: [{ status: "partially-removed" }],
    });
    expect(options.auditWriter.write).toHaveBeenCalledWith(
      expect.objectContaining({ report }),
    );
  });

  it("does not run an action-owned verification command when that action was not approved", async () => {
    const target = installationTarget("installation-1");
    const verification = {
      kind: "command-succeeds" as const,
      command: { executable: "fixture-manager", arguments: ["verify"] },
      successExitCodes: [0],
    };
    const action = managedAction("action-unapproved", target, {
      verifications: [verification],
    });
    const removalPlan = planWithActions([target], [action], {
      verificationChecks: [
        {
          id: "command-check" as VerificationCheckId,
          actionId: action.id,
          ...verification,
        },
      ],
    });
    const options = harness({ replan: vi.fn(() => removalPlan) });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [],
    });

    expect(options.processRunner.run).not.toHaveBeenCalled();
    expect(report.status).toBe("blocked");
    expect(report.verificationResults).toEqual([
      {
        checkId: "command-check",
        status: "skipped",
        reason: "owning action did not complete successfully",
      },
    ]);
  });

  it("blocks a newly Git-protected effect immediately before Owner invocation", async () => {
    const target = installationTarget("installation-1");
    const action = managedAction("action-protected", target, {
      effects: [
        {
          kind: "remove-path",
          path: "/fixtures/protected",
          protection: {
            git: { kind: "ignored", worktreeRoot: "/fixtures" },
            system: { kind: "none" },
            filesystem: { kind: "writable" },
          },
        },
      ],
    });
    const removalPlan = planWithActions([target], [action]);
    const options = harness({
      replan: vi.fn(() => removalPlan),
      inspectGitProtection: vi.fn(async () => ({
        kind: "protected" as const,
        worktreeRoot: "/fixtures",
      })),
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(report.status).toBe("blocked");
    expect(report.actionResults[0]).toMatchObject({ status: "skipped" });
    expect(options.processRunner.run).not.toHaveBeenCalled();
  });

  it("executes an explicitly approved overridable safeguard without reporting it blocked", async () => {
    const target = installationTarget("installation-1");
    const action = managedAction("action-forced", target, {
      approvals: [
        { kind: "confirmation" },
        { kind: "force-override", safeguards: ["ambiguity"] },
      ],
    });
    const removalPlan = planWithActions([target], [action], {
      blocks: [
        {
          kind: "ambiguous-ownership",
          target,
          reason: "fixture ambiguity",
          overridable: true,
        },
      ],
    });
    const options = harness({
      replan: vi.fn(() => removalPlan),
      processRunner: {
        run: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      },
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [
        { kind: "confirmation" },
        { kind: "force-override", safeguards: ["ambiguity"] },
      ],
    });

    expect(report.status).toBe("succeeded");
    expect(report.targetResults[0]).toMatchObject({ status: "removed" });
  });

  it("reports a target partially removed when one sibling succeeds and another becomes protected", async () => {
    const target = installationTarget("installation-1");
    const succeeded = managedAction("action-sibling-success", target);
    const protectedAction = managedAction("action-sibling-protected", target, {
      effects: [
        {
          kind: "remove-path",
          path: "/fixtures/newly-protected",
          protection: {
            git: { kind: "ignored", worktreeRoot: "/fixtures" },
            system: { kind: "none" },
            filesystem: { kind: "writable" },
          },
        },
      ],
    });
    const removalPlan = planWithActions([target], [succeeded, protectedAction]);
    const options = harness({
      replan: vi.fn(() => removalPlan),
      inspectGitProtection: vi.fn(async (path) =>
        path === "/fixtures/newly-protected"
          ? { kind: "protected" as const, worktreeRoot: "/fixtures" }
          : { kind: "outside-worktree" as const },
      ),
      processRunner: {
        run: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      },
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(report.status).toBe("partial");
    expect(report.actionResults.map((result) => result.status)).toEqual([
      "succeeded",
      "skipped",
    ]);
    expect(report.targetResults[0]).toMatchObject({
      status: "partially-removed",
    });
  });

  it("stops dependents after failure while concurrent independent actions continue", async () => {
    const targets = ["a", "b", "c"].map((id) =>
      installationTarget(`installation-${id}`),
    );
    const actions = [
      managedAction("action-a", targets[0]!),
      managedAction("action-b", targets[1]!, {
        dependsOn: ["action-a" as ManagedRemovalAction["id"]],
      }),
      managedAction("action-c", targets[2]!),
    ];
    const removalPlan = planWithActions(targets, actions);
    const fallback = buildRemovalPlan({
      id: "fallback-plan",
      inventoryId: "inventory-1",
      targets: [targets[0]!],
      intent: {
        kind: "targets",
        targets: [targets[0]!],
        force: false,
        mode: "brute-force",
      },
      actions: [
        {
          id: "fallback-action",
          kind: "quarantine",
          target: targets[0]!,
          affectedInstallationIds: [targets[0]!.installationId],
          dependsOn: [],
          approvals: [
            { kind: "confirmation" },
            { kind: "brute-force-confirmation" },
          ],
          location: {
            path: "/fixtures/skills/a",
            canonicalPath: "/fixtures/skills/a",
            artifactType: { kind: "directory" },
          },
        },
      ],
    });
    let active = 0;
    let maximumActive = 0;
    const run = vi.fn(
      async (request: { command: { arguments: readonly string[] } }) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await Promise.resolve();
        active -= 1;
        return {
          exitCode: request.command.arguments.at(-1) === "action-a" ? 1 : 0,
          stdout: "",
          stderr: "",
        };
      },
    );
    const replan = vi.fn((_inventory, intent) =>
      intent.mode === "brute-force" ? fallback : removalPlan,
    );
    const options = harness({
      replan,
      processRunner: { run },
      maxConcurrency: 2,
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(maximumActive).toBe(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(report.actionResults.map((result) => result.status)).toEqual([
      "failed",
      "blocked",
      "succeeded",
    ]);
    expect(report.targetResults.map((result) => result.status)).toEqual([
      "failed",
      "blocked",
      "removed",
    ]);
    expect(report.status).toBe("partial");
    expect(report.fallbackPlans).toHaveLength(1);
    expect(report.fallbackPlans[0]?.intent.mode).toBe("brute-force");
    expect(options.quarantine.quarantine).not.toHaveBeenCalled();
  });

  it("passes the exact approved artifact and Inventory provenance to Quarantine", async () => {
    const target = installationTarget("installation-1");
    const action: QuarantineAction = {
      id: "quarantine-action" as QuarantineAction["id"],
      kind: "quarantine",
      target,
      affectedInstallationIds: [target.installationId],
      dependsOn: [],
      approvals: [{ kind: "brute-force-confirmation" }],
      location: {
        path: "/fixtures/skills/example-skill",
        canonicalPath: "/fixtures/skills/example-skill",
        artifactType: { kind: "directory" },
      },
    };
    const removalPlan = buildRemovalPlan({
      targets: [target],
      intent: {
        kind: "targets",
        targets: [target],
        force: false,
        mode: "brute-force",
      },
      actions: [action],
    });
    const quarantine = quarantineFixture();
    vi.mocked(quarantine.quarantine).mockResolvedValue({
      status: "quarantined",
      entry: { id: "quarantine-entry" },
    } as unknown as QuarantineResult);
    const options = harness({
      replan: vi.fn(() => removalPlan),
      quarantine,
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "brute-force-confirmation" }],
    });

    expect(quarantine.quarantine).toHaveBeenCalledWith({
      kind: "displaced-artifact",
      location: action.location,
      provenance: {
        actionId: action.id,
        targets: [target],
        affectedInstallationIds: [target.installationId],
        operation: {
          id: removalPlan.id,
          displayNames: ["example-skill"],
        },
        subjects: [
          expect.objectContaining({
            installationIds: [target.installationId],
            ownership: { kind: "filesystem", confidence: "declared" },
          }),
        ],
      },
    });
    expect(report.actionResults[0]).toMatchObject({ status: "succeeded" });
  });

  it("marks a successful mutation unresolved when the final Inventory still exposes its target", async () => {
    const target = installationTarget("installation-1");
    const action = managedAction("action-unverified", target);
    const removalPlan = planWithActions([target], [action], {
      verificationChecks: [
        {
          id: "target-check" as VerificationCheckId,
          kind: "target-unavailable",
          target,
        },
      ],
    });
    const fallback = buildRemovalPlan({
      id: "verification-fallback",
      targets: [target],
      intent: {
        kind: "targets",
        targets: [target],
        force: false,
        mode: "brute-force",
      },
      actions: [
        {
          id: "verification-fallback-action",
          kind: "quarantine",
          target,
          affectedInstallationIds: [target.installationId],
          dependsOn: [],
          approvals: [
            { kind: "confirmation" },
            { kind: "brute-force-confirmation" },
          ],
          location: {
            path: "/fixtures/skills/example-skill",
            canonicalPath: "/fixtures/skills/example-skill",
            artifactType: { kind: "directory" },
          },
        },
      ],
    });
    const options = harness({
      replan: vi.fn((_inventory, intent) =>
        intent.mode === "brute-force" ? fallback : removalPlan,
      ),
      processRunner: {
        run: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      },
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(report.status).toBe("partial");
    expect(report.verificationResults[0]).toMatchObject({ status: "failed" });
    expect(report.targetResults[0]).toMatchObject({
      status: "partially-removed",
      reason: "final verification failed",
    });
    expect(report.fallbackPlans).toHaveLength(1);
  });
});
