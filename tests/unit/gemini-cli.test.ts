import { describe, expect, it } from "vitest";

import {
  geminiExtensionUninstallArguments,
  geminiSkillUninstallArguments,
} from "../../src/adapter/built-ins.js";

describe("Gemini CLI adapter", () => {
  it("keeps Windows-style values as structured arguments", () => {
    const name = "C:\\work\\skill & no-shell";
    expect(geminiSkillUninstallArguments("workspace", name)).toEqual([
      "skills",
      "uninstall",
      name,
      "--scope",
      "workspace",
    ]);
    expect(geminiExtensionUninstallArguments(name)).toEqual([
      "extensions",
      "uninstall",
      name,
    ]);
  });
});
