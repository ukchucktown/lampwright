import { join } from "node:path";

import process from "node:process";

import { describe, expect, it } from "vitest";

import { repositoryRoot } from "../support/cli-fixture.js";

describe("release readiness", () => {
  it("normalizes exactly one npm 11 or npm 12 pack result", async () => {
    const { normalizeNpmPackResult } =
      // @ts-expect-error The exercised release helper is intentionally executable ESM.
      await import("../../scripts/npm-pack-result.mjs");
    const pack = {
      id: "lampwright@0.8.1",
      name: "lampwright",
      version: "0.8.1",
    };

    expect(normalizeNpmPackResult([pack], "lampwright")).toBe(pack);
    expect(normalizeNpmPackResult({ lampwright: pack }, "lampwright")).toBe(
      pack,
    );
    for (const invalid of [
      [],
      [pack, pack],
      [{ ...pack, name: "other" }],
      { lampwright: pack, other: pack },
      { other: pack },
      { lampwright: [pack] },
      null,
      "lampwright",
    ])
      expect(() => normalizeNpmPackResult(invalid, "lampwright")).toThrow(
        "npm pack returned an unexpected result",
      );
  });

  it("uses platform-safe structured Docker commands for local Linux evidence", async () => {
    const helpers =
      // @ts-expect-error The exercised release helper is intentionally executable ESM.
      await import("../../scripts/test-linux.mjs");
    const { copiedWorktreeFilter, linuxContainerCommands, runContainerSuite } =
      helpers;
    const commands = linuxContainerCommands(
      "24",
      join(repositoryRoot, "staged"),
      "container-id",
    );
    expect(commands).toEqual({
      create: [
        "create",
        "--workdir",
        "/app",
        "node:24",
        "node",
        "scripts/test-linux.mjs",
        "--container",
      ],
      copy: [
        "cp",
        `${join(repositoryRoot, "staged")}${process.platform === "win32" ? "\\" : "/"}.`,
        "container-id:/app",
      ],
      start: ["start", "--attach", "container-id"],
      remove: ["rm", "--force", "container-id"],
    });
    expect(Object.values(commands).flat()).not.toContain("bash");
    expect(Object.values(commands).flat()).not.toContain("-c");
    expect(copiedWorktreeFilter(repositoryRoot, repositoryRoot)).toBe(true);
    expect(
      copiedWorktreeFilter(
        repositoryRoot,
        join(repositoryRoot, "node_modules"),
      ),
    ).toBe(false);
    expect(
      copiedWorktreeFilter(repositoryRoot, join(repositoryRoot, "dist")),
    ).toBe(false);
    expect(
      copiedWorktreeFilter(repositoryRoot, join(repositoryRoot, ".git")),
    ).toBe(false);
    expect(
      copiedWorktreeFilter(repositoryRoot, join(repositoryRoot, "src")),
    ).toBe(true);
    const invocations: { executable: string; arguments: readonly string[] }[] =
      [];
    expect(
      runContainerSuite((executable: string, arguments_: readonly string[]) => {
        invocations.push({ executable, arguments: arguments_ });
        return { status: 0 };
      }),
    ).toBe(0);
    expect(invocations).toEqual([
      { executable: "npm", arguments: ["ci", "--silent"] },
      { executable: "npm", arguments: ["test"] },
    ]);
  });
});
