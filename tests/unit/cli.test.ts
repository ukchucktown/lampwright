import { describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";

import { buildInventory } from "../../src/testing/index.js";

import { adapterHash } from "../support/cli-fixture.js";
describe("CLI option validation", () => {
  it("rejects bulk and removal-only options", async () => {
    const scan = vi.fn(async () => buildInventory());

    for (const argv of [
      ["update"],
      ["update", "installation:one", "installation:two"],
      ["update", "installation:one", "--all"],
      ["update", "installation:one", "--force"],
      ["update", "installation:one", "--brute-force"],
      ["update", "installation:one", "--include-plugins"],
    ])
      await expect(runCli(argv, { scan })).resolves.toMatchObject({
        exitCode: 2,
        output: { kind: "error", code: "invalid-usage" },
      });
    expect(scan).not.toHaveBeenCalled();
  });

  it("rejects command-specific options that would otherwise be ignored", async () => {
    await expect(
      runCli(["scan", "--trust-package", `npx:fixture@1.2.3:${adapterHash}`]),
    ).resolves.toMatchObject({ exitCode: 2 });
    await expect(
      runCli([
        "restore",
        "entry-1",
        "--trust-adapter",
        `fixture:${adapterHash}`,
      ]),
    ).resolves.toMatchObject({ exitCode: 2 });
    await expect(runCli(["--version", "extra"])).resolves.toMatchObject({
      exitCode: 2,
    });
  });
});
