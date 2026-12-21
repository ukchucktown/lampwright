import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import { formatCliOutput, runCli } from "../../src/cli.js";
import type {
  ApprovalRequirement,
  ExecutionReport,
  Inventory,
} from "../../src/model/types.js";
import type {
  QuarantineEntry,
  QuarantineModule,
} from "../../src/quarantine/types.js";
import {
  buildExecutionReport,
  buildInstallation,
  buildInventory,
  buildPluginBoundary,
} from "../../src/testing/index.js";

import { repositoryRoot, adapterHash } from "../support/cli-fixture.js";

function successfulReport(plan: {
  readonly id: string;
  readonly inventoryId: string;
}): ExecutionReport {
  return buildExecutionReport({
    planId: plan.id,
    inventoryId: plan.inventoryId,
    finalInventoryId: plan.inventoryId,
  });
}

function entry(): QuarantineEntry {
  const path = join(repositoryRoot, "fixtures", "quarantined-skill");
  return {
    schemaVersion: 1,
    id: "entry-1" as never,
    kind: "displaced-artifact",
    createdAt: "2026-01-01T00:00:00.000Z",
    removedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-31T00:00:00.000Z",
    originalLocation: {
      path,
      canonicalPath: path,
      artifactType: { kind: "directory" },
    },
    integrity: { algorithm: "sha256", digest: "b".repeat(64) },
    provenance: {
      actionId: "action-1" as never,
      targets: [
        { kind: "installation", installationId: "installation-1" as never },
      ],
      affectedInstallationIds: ["installation-1" as never],
      subjects: [
        {
          installationIds: ["installation-1" as never],
          ownership: { kind: "filesystem", confidence: "declared" },
          adapterId: "fixture-adapter",
          source: null,
          plugin: null,
          manager: null,
        },
      ],
    },
    restoration: { mode: null, modifiedAt: null },
  };
}

function quarantineFixture(entries: readonly QuarantineEntry[] = [entry()]): {
  readonly module: QuarantineModule;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly purge: ReturnType<typeof vi.fn>;
  readonly previewRestore: ReturnType<typeof vi.fn>;
  readonly previewPurge: ReturnType<typeof vi.fn>;
} {
  const previewRestore = vi.fn(async (selected: QuarantineEntry) => ({
    schemaVersion: 1 as const,
    status: "would-restore" as const,
    entryId: selected.id,
    destination: selected.originalLocation.path,
  }));
  const previewPurge = vi.fn(async () => ({
    schemaVersion: 1 as const,
    entries: entries.map((selected) => ({
      entryId: selected.id,
      status: "would-purge" as const,
    })),
  }));
  const restore = vi.fn(async (selected: QuarantineEntry) => ({
    status: "restored" as const,
    entryId: selected.id,
    destination: selected.originalLocation.path,
    restoredAt: "2026-01-02T00:00:00.000Z",
  }));
  const purge = vi.fn(async () => ({
    purgedAt: "2026-01-02T00:00:00.000Z",
    entries: entries.map((selected) => ({
      entryId: selected.id,
      status: "purged" as const,
    })),
  }));
  return {
    restore,
    purge,
    previewRestore,
    previewPurge,
    module: {
      list: vi.fn(async () => entries),
      listOperations: vi.fn(async () => []),
      quarantine: vi.fn(),
      restore,
      previewRestore,
      purge,
      previewPurge,
      previewRestoreOperation: vi.fn(),
      restoreOperation: vi.fn(),
      previewPurgeOperation: vi.fn(),
      purgeOperation: vi.fn(),
    },
  };
}

function ephemeralInventory(): Inventory {
  const installation = buildInstallation({
    manager: { id: "fixture-manager" },
    ownership: {
      kind: "manager",
      managerId: "fixture-manager",
      confidence: "declared",
    },
    removal: {
      managed: {
        adapterId: "fixture-adapter",
        operationId: "remove",
        availability: { kind: "available" },
        trust: { kind: "trusted" },
        externalId: "fixture-skill",
        invocation: {
          kind: "ephemeral-package",
          packageExecution: {
            runner: "npx",
            packageName: "@fixture/manager",
            packageVersion: "1.2.3",
            adapterHash,
            mayDownload: true,
          },
          packageArguments: ["remove", "fixture-skill"],
        },
        effects: [],
        verifications: [],
      },
      fallback: {
        kind: "available",
        requiresSeparateConfirmation: true,
      },
      recordCleanups: [],
    },
  });
  return buildInventory({ installations: [installation] });
}

describe("the non-interactive CLI", () => {
  it("resolves source selectors through Planning and returns the complete dry-run plan without execution", async () => {
    const inventory = buildInventory({
      installations: [
        buildInstallation({ source: { id: "fixture-source", url: null } }),
      ],
    });
    const execute = vi.fn();

    const result = await runCli(
      ["remove", "source:fixture-source", "--dry-run"],
      { scan: async () => inventory, execute },
    );

    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({
      schemaVersion: 1,
      kind: "removal-plan",
      plan: {
        targets: [{ kind: "installation", installationId: "installation-1" }],
      },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("passes force and explicit Plugin inclusion unchanged to the planner", async () => {
    const inventory = buildInventory({ plugins: [buildPluginBoundary()] });

    const result = await runCli(
      ["remove", "--all", "--include-plugins", "--force", "--dry-run"],
      { scan: async () => inventory },
    );

    expect(result.output).toMatchObject({
      kind: "removal-plan",
      plan: {
        intent: {
          kind: "all",
          includePlugins: true,
          force: true,
          mode: "managed-first",
        },
        targets: expect.arrayContaining([
          { kind: "plugin", pluginBoundaryId: "fixture-plugin" },
        ]),
      },
    });
  });

  it("requires explicit package trust in addition to --yes and accepts scoped exact package grants", async () => {
    const inventory = ephemeralInventory();
    const calls: (readonly ApprovalRequirement[])[] = [];
    const execute = vi.fn(
      async (plan, approvals: readonly ApprovalRequirement[]) => {
        calls.push(approvals);
        return successfulReport(plan);
      },
    );

    await runCli(["remove", "installation:installation-1", "--yes"], {
      scan: async () => inventory,
      execute,
    });
    await runCli(
      [
        "remove",
        "installation:installation-1",
        "--yes",
        "--trust-package",
        `npx:@fixture/manager@1.2.3:${adapterHash}`,
      ],
      { scan: async () => inventory, execute },
    );

    expect(calls[0]).toEqual([{ kind: "confirmation" }]);
    expect(calls[1]).toEqual([
      { kind: "confirmation" },
      {
        kind: "package-trust",
        runner: "npx",
        packageName: "@fixture/manager",
        packageVersion: "1.2.3",
        adapterHash,
      },
    ]);
  });

  it("previews every Quarantine mutation and does not call mutating methods during dry runs", async () => {
    const fixture = quarantineFixture();

    const restore = await runCli(["restore", "entry-1", "--dry-run"], {
      quarantine: fixture.module,
    });
    const purge = await runCli(["purge", "entry-1", "--dry-run"], {
      quarantine: fixture.module,
    });

    expect(restore).toMatchObject({
      exitCode: 0,
      output: {
        kind: "quarantine-plan",
        command: "restore",
        missingEntryIds: [],
        preview: { status: "would-restore" },
      },
    });
    expect(purge).toMatchObject({
      exitCode: 0,
      output: {
        kind: "quarantine-plan",
        command: "purge",
        missingEntryIds: [],
        preview: { entries: [{ status: "would-purge" }] },
      },
    });
    expect(fixture.previewRestore).toHaveBeenCalledOnce();
    expect(fixture.previewPurge).toHaveBeenCalledOnce();
    expect(fixture.restore).not.toHaveBeenCalled();
    expect(fixture.purge).not.toHaveBeenCalled();
  });

  it("does not let --yes bypass a blocked Quarantine preview", async () => {
    const fixture = quarantineFixture();
    fixture.previewRestore.mockResolvedValue({
      schemaVersion: 1,
      status: "blocked",
      entryId: "entry-1",
      reason: "git-protected",
      path: entry().originalLocation.path,
    });

    const result = await runCli(["restore", "entry-1", "--yes"], {
      quarantine: fixture.module,
    });

    expect(result).toMatchObject({
      exitCode: 3,
      output: {
        kind: "quarantine-plan",
        preview: { status: "blocked", reason: "git-protected" },
      },
    });
    expect(fixture.restore).not.toHaveBeenCalled();
  });

  it("uses stable, documented exit statuses for usage, confirmation, blocks, and execution failures", async () => {
    const inventory = buildInventory();
    const fixture = quarantineFixture([]);

    await expect(
      runCli(["remove", "--include-plugins"]),
    ).resolves.toMatchObject({ exitCode: 2, output: { kind: "error" } });
    await expect(
      runCli(["remove", "unknown:installation-1", "--dry-run"], {
        scan: async () => inventory,
      }),
    ).resolves.toMatchObject({ exitCode: 2, output: { kind: "error" } });
    await expect(
      runCli(["remove", "installation:missing", "--dry-run"], {
        scan: async () => inventory,
      }),
    ).resolves.toMatchObject({ exitCode: 3, output: { kind: "error" } });
    await expect(
      runCli(["remove", "installation:installation-1"], {
        scan: async () => inventory,
      }),
    ).resolves.toMatchObject({
      exitCode: 3,
      output: { kind: "confirmation-required" },
    });
    await expect(
      runCli(["restore", "missing", "--dry-run"], {
        quarantine: fixture.module,
      }),
    ).resolves.toMatchObject({
      exitCode: 3,
      output: { kind: "quarantine-plan", missingEntryIds: ["missing"] },
    });
    await expect(
      runCli(
        ["remove", "installation:installation-1", "--brute-force", "--yes"],
        {
          scan: async () => inventory,
          execute: async (plan) =>
            buildExecutionReport({
              planId: plan.id,
              inventoryId: plan.inventoryId,
              finalInventoryId: plan.inventoryId,
              status: "failed",
              actionResults: [
                {
                  actionId: plan.actions[0]!.id,
                  startedAt: "2026-01-01T00:02:00.000Z",
                  completedAt: "2026-01-01T00:03:00.000Z",
                  status: "failed",
                  error: {
                    code: "fixture-failed",
                    message: "fixture failed",
                    details: {},
                  },
                },
              ],
            }),
        },
      ),
    ).resolves.toMatchObject({ exitCode: 1 });
  });

  it("validates every public output family against the published v1 schema", async () => {
    const schema = JSON.parse(
      await readFile(
        join(repositoryRoot, "schemas", "cli-v1.schema.json"),
        "utf8",
      ),
    ) as object;
    const validate = new Ajv2020({ allErrors: true, strict: true }).compile(
      schema,
    );
    const inventory = buildInventory();
    const fixture = quarantineFixture();
    const execute = async (plan: {
      readonly id: string;
      readonly inventoryId: string;
    }): Promise<ExecutionReport> => successfulReport(plan);
    const outputs = await Promise.all([
      runCli(["scan"], { scan: async () => inventory }),
      runCli(["remove", "installation:installation-1", "--dry-run"], {
        scan: async () => inventory,
      }),
      runCli(["remove", "installation:installation-1"], {
        scan: async () => inventory,
      }),
      runCli(
        ["remove", "installation:installation-1", "--brute-force", "--yes"],
        { scan: async () => inventory, execute },
      ),
      runCli(["restore", "entry-1", "--dry-run"], {
        quarantine: fixture.module,
      }),
      runCli(["purge", "entry-1"], { quarantine: fixture.module }),
      runCli(["restore", "entry-1", "--yes"], {
        quarantine: fixture.module,
      }),
      runCli(["purge", "entry-1", "--yes"], {
        quarantine: fixture.module,
      }),
      runCli(["unknown"]),
    ]);
    outputs.push({
      exitCode: 3,
      output: {
        schemaVersion: 1,
        kind: "trust-required",
        requirements: [
          {
            adapterId: "fixture.command",
            contentHash: adapterHash,
            path: join(repositoryRoot, "fixture.jsonc"),
          },
        ],
      },
    });

    for (const { output } of outputs) {
      expect(validate(output), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it("snapshot-tests deterministic JSON and renders actionable human blocks", async () => {
    const missing = await runCli(["restore", "missing", "--dry-run"], {
      quarantine: quarantineFixture([]).module,
    });
    const json = formatCliOutput(missing.output, true);

    expect(json).toMatchInlineSnapshot(`
      "{
        "command": "restore",
        "entries": [],
        "kind": "quarantine-plan",
        "missingEntryIds": [
          "missing"
        ],
        "preview": null,
        "schemaVersion": 1
      }
      "
    `);
    expect(formatCliOutput(missing.output, true)).toBe(json);

    const protectedInventory = buildInventory({
      installations: [
        buildInstallation({
          protection: {
            git: { kind: "protected", worktreeRoot: repositoryRoot },
            system: { kind: "none" },
            filesystem: { kind: "writable" },
          },
        }),
      ],
    });
    const blocked = await runCli(
      ["remove", "installation:installation-1", "--dry-run"],
      { scan: async () => protectedInventory },
    );
    const human = formatCliOutput(blocked.output, false);
    const execute = vi.fn();
    const forced = await runCli(
      ["remove", "installation:installation-1", "--force", "--yes"],
      { scan: async () => protectedInventory, execute },
    );

    expect(human).toContain("git-protection");
    expect(human).toContain("not overridable");
    expect(human).toContain("Resolve the blocks");
    expect(forced.exitCode).toBe(3);
    expect(execute).not.toHaveBeenCalled();
  });
});
