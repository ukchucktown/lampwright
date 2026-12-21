import { expect, it } from "vitest";
// @ts-expect-error Test tools are executable ESM outside the TypeScript build.
import { requiresFullRun } from "../../scripts/test-affected.mjs";

it("uses the complete suite for shared inputs, type boundaries and unknown changes", () => {
  for (const path of [
    "src/index.ts",
    "src/model/types.ts",
    "src/inventory/agent.d.ts",
    "tests/fixtures/catalog/team.yaml",
    "tests/support/shared.ts",
    "scripts/build.mjs",
    "schemas/cli-v1.schema.json",
    "package-lock.json",
    "vitest.config.ts",
    ".github/workflows/ci.yml",
    "other",
  ]) {
    expect(requiresFullRun(["tests/unit/model.test.ts", path]), path).toBe(
      true,
    );
  }
  expect(
    requiresFullRun(["tests/unit/model.test.ts", "src/catalog/index.ts"]),
  ).toBe(false);
});
