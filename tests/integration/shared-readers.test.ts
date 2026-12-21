import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { createTuiSections } from "../../src/tui/index.js";
import { planAvailability, plan } from "../../src/planning/index.js";
import { type Inventory } from "../../src/model/index.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const fixture = createIsolatedTestEnvironmentFixture();

async function setup({
  customGeminiHome = false,
  fromHome = false,
  explicit = false,
} = {}) {
  const { home, workspace } = await fixture();
  async function skill(root: string, name: string) {
    const path = join(root, "skills", name);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "SKILL.md"),
      `---\nname: ${name}\ndescription: Test\n---\n`,
    );
    return path;
  }
  function scan(...executables: string[]) {
    return createInventoryScanner({
      environment: {
        homeDirectory: home,
        workspaceDirectory: fromHome ? home : workspace,
        nodeVersion: "22.20.0",
        ...(customGeminiHome
          ? { agentHomeDirectories: { "gemini-cli": join(home, "custom") } }
          : {}),
      },
      now: () => new Date(0),
      commandRunner: {
        async run(command) {
          return command.executable === "fsutil"
            ? { exitCode: 0, stdout: "Reparse Tag Value : 0xa0000003\r\n" }
            : { exitCode: 1, stdout: "" };
        },
      },
      executablePresent: async (name) => executables.includes(name),
    }).scan(
      explicit
        ? {
            roots: [
              {
                kind: "user",
                path: join(home, "explicit"),
                agentId: "antigravity-cli",
                adapterId: null,
              },
            ],
          }
        : {},
    );
  }
  return { home, workspace, skill, scan };
}

function find(inventory: Inventory, name: string) {
  return inventory.installations.find((item) => item.skill.name === name)!;
}

describe("Shared Skill readers", () => {
  it("uses workspace precedence once when home is the workspace and preserves the native owner", async () => {
    const { home, scan, skill } = await setup({ fromHome: true });
    await skill(join(home, ".agents"), "shared");
    await skill(join(home, ".gemini"), "native");
    const before = await readdir(home);
    const inventory = await scan("gemini", "codex", "agy");
    expect(inventory.installations).toHaveLength(2);
    expect(find(inventory, "shared")).toMatchObject({
      scope: { kind: "workspace", workspacePath: home },
      exposedTo: ["antigravity-cli", "codex", "gemini-cli"],
      ownership: { kind: "filesystem" },
      manager: null,
      removal: { managed: null },
    });
    const native = find(inventory, "native");
    expect(native).toMatchObject({
      scope: { kind: "workspace", workspacePath: home },
      exposedTo: ["antigravity-cli", "gemini-cli"],
      manager: { id: "gemini-cli" },
    });
    expect(
      plan(inventory, {
        kind: "targets",
        targets: [{ kind: "installation", installationId: native.id }],
        mode: "managed-first",
        force: false,
      }).actions,
    ).toMatchObject([
      {
        kind: "managed-removal",
        invocation: {
          command: {
            executable: "gemini",
            arguments: [
              "skills",
              "uninstall",
              "native",
              "--scope",
              "workspace",
            ],
          },
        },
      },
    ]);
    expect(await readdir(home)).toEqual(before);
  });
  it("keeps custom Gemini ownership separate from Antigravity and preserves explicit recursive roots", async () => {
    const { home, workspace, skill, scan } = await setup({
      customGeminiHome: true,
      explicit: true,
    });
    await skill(join(home, "custom"), "native");
    await skill(join(home, ".gemini"), "legacy");
    await skill(join(home, "explicit", "nested"), "declared");
    await skill(
      join(home, ".gemini", "antigravity-cli", "skills", "nested"),
      "hidden",
    );
    const snapshot = await scan("agy");
    expect(snapshot.installations).toHaveLength(3);
    expect(find(snapshot, "declared")).toMatchObject({
      ownership: { kind: "filesystem" },
      exposedTo: ["antigravity-cli"],
    });
    expect(find(snapshot, "legacy")).toMatchObject({
      manager: null,
      harnessExposures: [
        { harnessId: "antigravity-cli", control: { kind: "unsupported" } },
      ],
    });
    expect(find(snapshot, "native")).toMatchObject({
      manager: { id: "gemini-cli" },
      removal: { managed: { availability: { kind: "unavailable" } } },
      harnessExposures: [
        {
          harnessId: "gemini-cli",
          control: {
            kind: "native",
            writableLayerPaths: [
              join(home, "custom", "settings.json"),
              join(workspace, ".gemini", "settings.json"),
            ],
          },
        },
      ],
    });
    expect((await scan("agy")).id).toBe(snapshot.id);
  });
  it("keeps standalone Skills visible without harnesses and reads Codex rules from the user home", async () => {
    const { home, workspace, skill, scan } = await setup();
    const path = await skill(join(home, ".agents"), "personal");
    await skill(join(workspace, ".agents"), "project");
    await mkdir(join(home, ".gemini"));
    await writeFile(join(home, ".gemini", "settings.json"), "{}");
    const absent = await scan();
    expect(absent.installations.map((item) => item.exposedTo)).toEqual([
      ["agent-skills"],
      ["agent-skills"],
    ]);
    await mkdir(join(home, ".codex"));
    await writeFile(
      join(home, ".codex", "config.toml"),
      `[[skills.config]]\npath = ${JSON.stringify(join(path, "SKILL.md"))}\nenabled = false\n`,
    );
    const inventory = await scan();
    expect(find(inventory, "personal").harnessExposures).toMatchObject([
      { harnessId: "codex", status: "disabled" },
    ]);
    const project = find(inventory, "project");
    expect(project.exposedTo).toEqual(["codex"]);
    const disable = planAvailability(inventory, [], {
      operation: "disable",
      force: false,
      targets: [{ kind: "installation", installationId: project.id }],
    });
    expect(disable.actions).toMatchObject([
      { kind: "native-control", effects: [{ harnessId: "codex" }] },
    ]);
    expect(JSON.stringify(disable.actions)).not.toContain("settings.json");
    const both = await scan("gemini");
    expect(find(both, "personal").harnessExposures).toMatchObject([
      { harnessId: "codex", status: "disabled" },
      { harnessId: "gemini-cli", status: "enabled" },
    ]);
  });
  it("limits Antigravity discovery to immediate Skills and keeps Gemini controls separate", async () => {
    const { home, workspace, skill, scan } = await setup();
    const google = join(home, ".gemini");
    await skill(join(google, "config"), "common");
    await skill(join(google, "config", "skills", "nested"), "ignored");
    await skill(join(google, "antigravity-cli"), "private");
    await skill(google, "legacy");
    await skill(join(home, ".agents"), "personal");
    await skill(join(workspace, ".agents"), "project");
    const inventory = await scan("codex");
    expect(inventory.installations).toHaveLength(5);
    expect(find(inventory, "personal").exposedTo).toEqual(["codex"]);
    expect(find(inventory, "project").exposedTo).toEqual([
      "antigravity-cli",
      "codex",
    ]);
    expect(find(inventory, "common").exposedTo).toEqual([
      "antigravity",
      "antigravity-cli",
    ]);
    const rows = createTuiSections(inventory).flatMap(
      (section) => section.entries,
    );
    expect(rows.find((row) => row.name === "common")?.exposedTo).toEqual([
      "antigravity",
      "antigravity-cli",
    ]);
    for (const name of ["private", "legacy"]) {
      expect(find(inventory, name)).toMatchObject({
        manager: null,
        removal: { managed: null },
        harnessExposures: [
          { harnessId: "antigravity-cli", control: { kind: "unsupported" } },
        ],
      });
    }
    const both = await scan("gemini", "agy");
    expect(find(both, "legacy")).toMatchObject({
      manager: { id: "gemini-cli" },
      harnessExposures: [
        { harnessId: "antigravity-cli", control: { kind: "unsupported" } },
        { harnessId: "gemini-cli", control: { kind: "native" } },
      ],
    });
  });
  it("keeps the Gemini reader of a shared Vercel Skill with an Antigravity link and a custom Gemini home", async () => {
    const { home, skill, scan } = await setup({ customGeminiHome: true });
    const source = await skill(join(home, ".agents"), "review");
    await skill(join(home, "custom"), "native");
    await writeFile(
      join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          review: {
            source: "acme/review",
            sourceType: "github",
            skillPath: "skills/review",
          },
        },
      }),
    );
    const link = join(home, ".gemini", "skills", "review");
    await mkdir(dirname(link), { recursive: true });
    await symlink(
      source,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    const inventory = await scan("gemini", "agy");
    expect(inventory.installations).toHaveLength(2);
    expect(find(inventory, "review").exposedTo).toEqual([
      "antigravity-cli",
      "gemini-cli",
      "universal",
    ]);
    expect(find(inventory, "native").manager).toEqual({ id: "gemini-cli" });
  });
  it("uses executable evidence without extra links and reconciles one Vercel link with one lifecycle action", async () => {
    const { home, workspace, skill, scan } = await setup();
    const source = await skill(join(home, ".agents"), "review");
    await skill(join(workspace, ".agents"), "project");
    const entry = {
      source: "acme/review",
      sourceType: "github",
      skillPath: "skills/review",
    };
    await writeFile(
      join(home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          review: entry,
          missing: { ...entry, skillPath: "skills/missing" },
        },
      }),
    );
    const initial = await scan("codex", "agy");
    expect(find(initial, "review").exposedTo).toEqual(["codex", "universal"]);
    expect(find(initial, "project").exposedTo).toEqual([
      "antigravity-cli",
      "codex",
    ]);
    expect(find(initial, "missing").exposedTo).toEqual([]);
    const link = join(home, ".gemini", "config", "skills", "review");
    await mkdir(dirname(link), { recursive: true });
    await symlink(
      source,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    const inventory = await scan("codex", "agy");
    expect(inventory.installations).toHaveLength(3);
    const review = find(inventory, "review");
    expect(review.exposedTo).toEqual([
      "antigravity",
      "antigravity-cli",
      "codex",
      "universal",
    ]);
    expect(review.removal.supplementalArtifacts).toMatchObject([
      { location: { path: link } },
    ]);
    const removal = plan(inventory, {
      kind: "targets",
      targets: [{ kind: "installation", installationId: review.id }],
      mode: "managed-first",
      force: false,
    });
    expect(removal.actions).toHaveLength(1);
  });
});
