import { describe, expect, it, vi } from "vitest";

import { defaultInventoryScanEnvironment } from "../../src/inventory/index.js";

describe("Vercel Managed Update evidence", () => {
  it("retains only the presence of agent-detection secrets", () => {
    vi.stubEnv("COPILOT_GITHUB_TOKEN", "fixture-secret");
    try {
      expect(
        defaultInventoryScanEnvironment().agentProcessEnvironment
          ?.COPILOT_GITHUB_TOKEN,
      ).toBe("present");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
