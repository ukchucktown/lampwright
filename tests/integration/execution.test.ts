import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createExecutionModule,
  createFileExecutionAuditWriter,
  createFilePackageTrustStore,
} from "../../src/execution/index.js";
import {
  stringifyModel,
  type DeclarativeDocumentFormat,
  type RemovalActionId,
  type VerificationCheckId,
} from "../../src/model/index.js";
import { type QuarantineResult } from "../../src/quarantine/index.js";
import { buildRemovalPlan } from "../../src/testing/index.js";
import { verifyRecordAbsent } from "../../src/execution/records.js";
import {
  quarantineFixture,
  harness,
  managedAction,
  installationTarget,
  planWithActions,
} from "../support/execution-fixture.js";

const temporaryDirectories: string[] = [];

const recordDocuments: readonly [DeclarativeDocumentFormat, string][] = [
  [
    "json",
    `${JSON.stringify({ skills: { "0": { version: 1 }, keep: true } }, null, 2)}\n`,
  ],
  [
    "jsonc",
    '{\n  // manager records\n  "skills": {\n    "0": { "version": 1 },\n    "keep": true,\n  },\n}\n',
  ],
  ["yaml", "skills:\n  '0':\n    version: 1\n  keep: true\n"],
];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("Execution", () => {
  it("uses exact trusted npx packages from isolated Lampwright state", async () => {
    const root = await mkdtemp(join(tmpdir(), "lampwright-execution-"));
    temporaryDirectories.push(root);
    const target = installationTarget("installation-1");
    const action = managedAction("action-ephemeral", target, {
      approvals: [
        { kind: "confirmation" },
        {
          kind: "package-trust",
          runner: "npx",
          packageName: "fixture-manager",
          packageVersion: "1.2.3",
          adapterHash: "a".repeat(64),
        },
      ],
      invocation: {
        kind: "ephemeral-package",
        packageExecution: {
          runner: "npx",
          packageName: "fixture-manager",
          packageVersion: "1.2.3",
          adapterHash: "a".repeat(64),
          mayDownload: true,
        },
        packageArguments: ["remove", "skill"],
      },
    });
    const removalPlan = planWithActions([target], [action]);
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const trust = vi.fn(async () => true);
    const options = harness({
      replan: vi.fn(() => removalPlan),
      processRunner: { run },
      packageTrustStore: {
        isTrusted: trust,
        trust: vi.fn(async () => undefined),
      },
      stateRoot: root,
    });

    await createExecutionModule(options).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });

    expect(trust).toHaveBeenCalledWith(
      expect.objectContaining({
        packageName: "fixture-manager",
        packageVersion: "1.2.3",
      }),
    );
    expect(run).toHaveBeenCalledWith({
      command: {
        executable: "npx",
        arguments: ["--yes", "fixture-manager@1.2.3", "remove", "skill"],
      },
      cwd: expect.stringContaining("lampwright-execution-"),
      environment: expect.objectContaining({
        DISABLE_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
        npm_config_cache: join(root, "execution", "v1", "npm-cache"),
        npm_config_global: "false",
      }),
    });
  });

  it("does not let force stand in for exact package trust", async () => {
    const root = await mkdtemp(join(tmpdir(), "lampwright-untrusted-"));
    temporaryDirectories.push(root);
    const target = installationTarget("installation-1");
    const packageTrust = {
      kind: "package-trust" as const,
      runner: "npx" as const,
      packageName: "fixture-manager",
      packageVersion: "1.2.3",
      adapterHash: "b".repeat(64),
    };
    const action = managedAction("action-untrusted", target, {
      approvals: [
        { kind: "confirmation" },
        packageTrust,
        { kind: "force-override", safeguards: ["dependency"] },
      ],
      invocation: {
        kind: "ephemeral-package",
        packageExecution: {
          runner: packageTrust.runner,
          packageName: packageTrust.packageName,
          packageVersion: packageTrust.packageVersion,
          adapterHash: packageTrust.adapterHash,
          mayDownload: true,
        },
        packageArguments: ["remove", "skill"],
      },
    });
    const removalPlan = planWithActions([target], [action]);
    const options = harness({
      replan: vi.fn(() => removalPlan),
      stateRoot: root,
    });

    const report = await createExecutionModule(options).execute(removalPlan, {
      grants: [
        { kind: "confirmation" },
        { kind: "force-override", safeguards: ["dependency"] },
      ],
    });

    expect(report.status).toBe("blocked");
    expect(report.actionResults[0]).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("package-trust"),
    });
    expect(options.packageTrustStore.trust).not.toHaveBeenCalled();
    expect(options.processRunner.run).not.toHaveBeenCalled();
  });

  it.each(recordDocuments)(
    "captures a %s record preimage before exact declarative cleanup",
    async (format, content) => {
      const root = await mkdtemp(join(tmpdir(), "lampwright-record-"));
      temporaryDirectories.push(root);
      const recordPath = join(root, "manager.json");
      await writeFile(recordPath, content);
      const target = installationTarget("installation-1");
      const fileDigest = createHash("sha256").update(content).digest("hex");
      const recordDigest = createHash("sha256")
        .update(stringifyModel({ version: 1 }, 0))
        .digest("hex");
      const action = {
        id: "record-action" as const,
        kind: "record-cleanup" as const,
        affectedTargets: [target],
        affectedInstallationIds: [target.installationId],
        dependsOn: [],
        approvals: [{ kind: "brute-force-confirmation" as const }],
        location: {
          path: recordPath,
          canonicalPath: recordPath,
          artifactType: { kind: "file" as const },
        },
        adapterId: "fixture-adapter",
        format,
        expectedFileHash: { algorithm: "sha256" as const, digest: fileDigest },
        protection: {
          git: { kind: "outside-worktree" as const },
          system: { kind: "none" as const },
          filesystem: { kind: "writable" as const },
        },
        records: [
          {
            recordPointer: "/skills/0",
            expectedRecordHash: {
              algorithm: "sha256" as const,
              digest: recordDigest,
            },
          },
        ],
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
        verificationChecks: [
          {
            id: "record-check" as VerificationCheckId,
            kind: "record-absent",
            actionId: action.id as RemovalActionId,
            path: recordPath,
            format,
            recordPointer: "/skills/0",
            expectedRecordHash: {
              algorithm: "sha256",
              digest: recordDigest,
            },
          },
        ],
      });
      const captured: unknown[] = [];
      const quarantine = quarantineFixture();
      vi.mocked(quarantine.quarantine).mockImplementation(async (request) => {
        captured.push(request);
        return {
          status: "quarantined",
          entry: { id: "record-entry" },
        } as unknown as QuarantineResult;
      });
      const options = harness({
        replan: vi.fn(() => removalPlan),
        quarantine,
        stateRoot: root,
      });

      const report = await createExecutionModule(options).execute(removalPlan, {
        grants: [{ kind: "brute-force-confirmation" }],
      });

      expect(captured).toEqual([
        expect.objectContaining({
          kind: "record-cleanup-preimage",
          expectedPreimageHash: { algorithm: "sha256", digest: fileDigest },
        }),
      ]);
      const postimage = await readFile(recordPath, "utf8");
      expect(postimage).not.toContain("version");
      expect(postimage).toContain("keep");
      expect(report).toMatchObject({
        status: "succeeded",
        actionResults: [{ status: "succeeded" }],
        verificationResults: [{ status: "passed" }],
      });
    },
  );

  it.each([
    ["json", '{"items":["first","second","keep"]}\n'],
    [
      "jsonc",
      '{\n  // ordered entries\n  "items": ["first", "second", "keep"],\n}\n',
    ],
    ["yaml", "items:\n  - first\n  - second\n  - keep\n"],
  ] as const)(
    "removes approved %s array records without index-shift collateral",
    async (format, content) => {
      const root = await mkdtemp(join(tmpdir(), "lampwright-array-"));
      temporaryDirectories.push(root);
      const recordPath = join(root, `manager.${format}`);
      await writeFile(recordPath, content);
      const target = installationTarget("installation-1");
      const fileDigest = createHash("sha256").update(content).digest("hex");
      const actionId = "array-record-action" as RemovalActionId;
      const records = [
        { pointer: "/items/0", value: "first" },
        { pointer: "/items/1", value: "second" },
      ].map(({ pointer, value }) => ({
        recordPointer: pointer,
        expectedRecordHash: {
          algorithm: "sha256" as const,
          digest: createHash("sha256")
            .update(stringifyModel(value, 0))
            .digest("hex"),
        },
      }));
      const action = {
        id: actionId,
        kind: "record-cleanup" as const,
        affectedTargets: [target],
        affectedInstallationIds: [target.installationId],
        dependsOn: [],
        approvals: [{ kind: "brute-force-confirmation" as const }],
        location: {
          path: recordPath,
          canonicalPath: recordPath,
          artifactType: { kind: "file" as const },
        },
        adapterId: "fixture-adapter",
        format,
        expectedFileHash: { algorithm: "sha256" as const, digest: fileDigest },
        protection: {
          git: { kind: "outside-worktree" as const },
          system: { kind: "none" as const },
          filesystem: { kind: "writable" as const },
        },
        records,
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
        verificationChecks: records.map((record, index) => ({
          id: `array-check-${index}` as VerificationCheckId,
          kind: "record-absent" as const,
          actionId,
          path: recordPath,
          format,
          recordPointer: record.recordPointer,
          expectedRecordHash: record.expectedRecordHash,
        })),
      });
      const quarantine = quarantineFixture();
      vi.mocked(quarantine.quarantine).mockResolvedValue({
        status: "quarantined",
        entry: { id: "array-entry" },
      } as unknown as QuarantineResult);
      const options = harness({
        replan: vi.fn(() => removalPlan),
        quarantine,
        stateRoot: root,
      });

      const report = await createExecutionModule(options).execute(removalPlan, {
        grants: [{ kind: "brute-force-confirmation" }],
      });

      const postimage = await readFile(recordPath, "utf8");
      expect(postimage).not.toContain("first");
      expect(postimage).not.toContain("second");
      expect(postimage).toContain("keep");
      expect(
        report.verificationResults.every((item) => item.status === "passed"),
      ).toBe(true);
    },
  );

  it("does not treat a changed object record as absent", async () => {
    const root = await mkdtemp(join(tmpdir(), "lampwright-record-check-"));
    temporaryDirectories.push(root);
    const recordPath = join(root, "manager.json");
    await writeFile(recordPath, '{"skills":{"0":{"version":2}}}\n');

    await expect(
      verifyRecordAbsent({
        id: "changed-object-check" as VerificationCheckId,
        kind: "record-absent",
        actionId: "record-action" as RemovalActionId,
        path: recordPath,
        format: "json",
        recordPointer: "/skills/0",
        expectedRecordHash: {
          algorithm: "sha256",
          digest: createHash("sha256")
            .update(stringifyModel({ version: 1 }, 0))
            .digest("hex"),
        },
      }),
    ).resolves.toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "rejects a record document link without following its target",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "lampwright-link-record-"));
      temporaryDirectories.push(root);
      const targetPath = join(root, "target.json");
      const recordPath = join(root, "manager.json");
      const content = '{"skills":{"remove":true}}\n';
      await writeFile(targetPath, content);
      await symlink(targetPath, recordPath);
      const target = installationTarget("installation-1");
      const actionId = "linked-record-action" as RemovalActionId;
      const removalPlan = buildRemovalPlan({
        targets: [target],
        intent: {
          kind: "targets",
          targets: [target],
          force: false,
          mode: "brute-force",
        },
        actions: [
          {
            id: actionId,
            kind: "record-cleanup",
            affectedTargets: [target],
            affectedInstallationIds: [target.installationId],
            dependsOn: [],
            approvals: [{ kind: "brute-force-confirmation" }],
            location: {
              path: recordPath,
              canonicalPath: targetPath,
              artifactType: { kind: "file" },
            },
            adapterId: "fixture-adapter",
            format: "json",
            expectedFileHash: {
              algorithm: "sha256",
              digest: createHash("sha256").update(content).digest("hex"),
            },
            protection: {
              git: { kind: "outside-worktree" },
              system: { kind: "none" },
              filesystem: { kind: "writable" },
            },
            records: [
              {
                recordPointer: "/skills/remove",
                expectedRecordHash: {
                  algorithm: "sha256",
                  digest: createHash("sha256").update("true").digest("hex"),
                },
              },
            ],
          },
        ],
      });
      const options = harness({
        replan: vi.fn(() => removalPlan),
        stateRoot: root,
      });

      const report = await createExecutionModule(options).execute(removalPlan, {
        grants: [{ kind: "brute-force-confirmation" }],
      });

      expect(report.actionResults[0]).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("regular file") },
      });
      expect(await readFile(targetPath, "utf8")).toBe(content);
      expect(options.quarantine.quarantine).not.toHaveBeenCalled();
    },
  );

  it("creates audit and trust state only when their mutating operations run", async () => {
    const root = await mkdtemp(join(tmpdir(), "lampwright-state-"));
    temporaryDirectories.push(root);
    const stateRoot = join(root, "state");
    const options = harness({
      replan: vi.fn(() => buildRemovalPlan()),
      stateRoot,
      auditWriter: createFileExecutionAuditWriter(stateRoot),
      packageTrustStore: createFilePackageTrustStore(stateRoot),
    });

    await createExecutionModule(options).execute(buildRemovalPlan(), {
      grants: [],
    });

    await expect(
      readFile(join(stateRoot, "audit", "v1")),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/ENOENT|EISDIR/),
    });

    const requirement = {
      runner: "npx" as const,
      packageName: "fixture-manager",
      packageVersion: "1.2.3",
      adapterHash: "c".repeat(64),
    };
    expect(await options.packageTrustStore.isTrusted(requirement)).toBe(false);
    await expect(readdir(stateRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await options.packageTrustStore.trust(requirement);
    expect(await options.packageTrustStore.isTrusted(requirement)).toBe(true);

    const target = installationTarget("installation-1");
    const action = managedAction("audited-action", target);
    const removalPlan = planWithActions([target], [action]);
    const mutatingOptions = harness({
      replan: vi.fn(() => removalPlan),
      stateRoot,
      auditWriter: createFileExecutionAuditWriter(stateRoot),
      packageTrustStore: options.packageTrustStore,
      processRunner: {
        run: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      },
    });
    await createExecutionModule(mutatingOptions).execute(removalPlan, {
      grants: [{ kind: "confirmation" }],
    });
    const auditDirectory = join(stateRoot, "audit", "v1");
    const auditFiles = await readdir(auditDirectory);
    expect(auditFiles).toHaveLength(1);
    expect(
      JSON.parse(await readFile(join(auditDirectory, auditFiles[0]!), "utf8")),
    ).toMatchObject({
      plan: { id: removalPlan.id },
      approvals: { grants: [{ kind: "confirmation" }] },
      report: { actionResults: [{ status: "succeeded" }] },
    });
  });
});
