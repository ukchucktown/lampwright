import {
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { createExecutionModule } from "../../src/execution/index.js";
import { createTuiSections } from "../../src/tui/index.js";
import {
  plan,
  planAvailability,
  planUpdate,
} from "../../src/planning/index.js";
import {
  parseInventory,
  type Inventory,
  type PluginBoundary,
} from "../../src/model/index.js";
import { formatCliOutput } from "../../src/cli.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const environment = createIsolatedTestEnvironmentFixture();
const approval = { grants: [{ kind: "confirmation" as const }] };
async function put(path: string, content: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}
async function setup() {
  const { home, workspace, state } = await environment();
  const base = join(home, ".gemini", "config");
  const config = join(base, "config.json");
  const imports = join(base, "import_manifest.json");
  const user = join(base, "plugins");
  const project = join(workspace, ".agents", "plugins");
  const skill = (root: string) =>
    put(join(root, "skills", "sample", "SKILL.md"), "---\nname: sample\n---\n");
  const plugin = async (name: string, parent = user) => {
    const root = join(parent, name);
    await put(join(root, "plugin.json"), {
      name,
      version: "1.0",
      source: "acme/examples",
    });
    await skill(root);
    await put(join(root, "hooks", "demo.json"), { private: "hook-secret" });
    return root;
  };
  const run = vi.fn(async () => ({ exitCode: 1, stdout: "" }));
  const scan = (available = true) =>
    createInventoryScanner({
      now: () => new Date(0),
      environment: { homeDirectory: home, workspaceDirectory: workspace },
      executablePresent: async (executable) =>
        available && executable === "agy",
      commandRunner: { run },
    }).scan({});
  function execution(
    uninstall: (name: string) => Promise<number> = async () => {
      throw new Error("unexpected command");
    },
  ) {
    return createExecutionModule({
      scan,
      replan: plan,
      replanAvailability: planAvailability,
      quarantine: {
        async quarantine() {
          throw new Error("unexpected fallback");
        },
      } as never,
      processRunner: {
        async run({ command }) {
          expect(command.executable).toBe("agy");
          expect(command.arguments.slice(0, 2)).toEqual([
            "plugin",
            "uninstall",
          ]);
          return {
            exitCode: await uninstall(command.arguments[2]!),
            stdout: "",
            stderr: "",
          };
        },
      },
      inspectGitProtection: async () => ({ kind: "outside-worktree" }),
      auditWriter: { async write() {} },
      availabilityAuditWriter: { async write() {} },
      packageTrustStore: {
        async isTrusted() {
          return false;
        },
        async trust() {},
      },
      disabledStorage: {
        async list() {
          return [];
        },
        async suspend() {
          throw new Error();
        },
        async previewEnable() {
          throw new Error();
        },
        async enable() {
          throw new Error();
        },
      },
      now: () => new Date(0),
      stateRoot: state,
    });
  }
  return {
    home,
    base,
    config,
    imports,
    user,
    project,
    skill,
    plugin,
    scan,
    run,
    execution,
  };
}
function target(plugin: PluginBoundary) {
  return { kind: "plugin" as const, pluginBoundaryId: plugin.id };
}
function remove(
  inventory: Inventory,
  plugins: readonly PluginBoundary[] = inventory.plugins,
) {
  return plan(inventory, {
    kind: "targets",
    targets: plugins.map(target),
    mode: "managed-first",
    force: false,
  });
}
function toggle(
  inventory: Inventory,
  operation: "disable" | "enable" = "disable",
  plugin = inventory.plugins[0]!,
) {
  return planAvailability(inventory, [], {
    operation,
    targets: [target(plugin)],
    force: false,
  });
}
describe("Antigravity Plugins", () => {
  it("adds nested directory, file and category declarations to the default Skills exactly once", async () => {
    const f = await setup();
    const root = await f.plugin("pack");
    const files = [
      "skills/engineering/tdd",
      "skills/engineering/refactor",
      "guides/editorial/style",
      "guides/editorial/copy",
      "guides/editorial/deeper/hidden",
      "skills/undeclared/extra",
    ];
    for (const key of files) await put(join(root, key, "SKILL.md"), "# test");
    await put(join(root, "plugin.json"), {
      name: "pack",
      skills: [
        "./skills/engineering/tdd",
        "skills/engineering/refactor/SKILL.md",
        "./guides/editorial/",
        "skills/sample",
        "skills/engineering/tdd/SKILL.md",
      ],
    });
    const inventory = await f.scan();
    const plugin = inventory.plugins[0]!;
    expect(
      inventory.installations.map((item) => item.skill.name).sort(),
    ).toEqual(["copy", "refactor", "sample", "style", "tdd"]);
    expect(plugin.installationIds).toHaveLength(inventory.installations.length);
    expect(
      inventory.installations.every(
        (item) => item.pluginBoundaryId === plugin.id,
      ),
    ).toBe(true);
    expect(
      plugin.resources
        .filter((resource) => resource.id.endsWith("SKILL.md"))
        .map((resource) => resource.id),
    ).toEqual([
      "guides/editorial/deeper/hidden/SKILL.md",
      "skills/undeclared/extra/SKILL.md",
    ]);
    expect(toggle(inventory).actions).toHaveLength(1);
    expect(remove(inventory).actions).toHaveLength(1);
    expect(
      formatCliOutput(
        { kind: "availability-plan", plan: toggle(inventory) },
        false,
      ),
    ).toContain("skill:tdd");
  });
  it("resolves one category relative to the Plugin root in both scopes", async () => {
    const f = await setup();
    for (const [name, parent] of [
      ["global", f.user],
      ["local", f.project],
    ] as const) {
      const root = join(parent, name);
      await put(join(root, ".antigravity-plugin", "plugin.json"), {
        name,
        skills: "./skills/engineering",
      });
      await put(
        join(root, "skills", "engineering", "tdd", "SKILL.md"),
        "# TDD",
      );
    }
    const inventory = await f.scan();
    expect(
      inventory.installations.map((item) => item.scope.kind).sort(),
    ).toEqual(["user", "workspace"]);
    expect(inventory.logicalSkills).toHaveLength(2);
    expect(
      toggle(
        inventory,
        "disable",
        inventory.plugins.find((item) => item.pluginId === "local")!,
      ).actions,
    ).toEqual([]);
  });
  it("prefers the named directory and adds a child only when separately declared", async () => {
    const f = await setup();
    const root = await f.plugin("demo");
    const direct = "guides/python";
    const child = "guides/python/format";
    for (const key of [direct, child])
      await put(join(root, key, "SKILL.md"), "# guide");
    await put(join(root, "plugin.json"), { name: "demo", skills: direct });
    const first = await f.scan();
    expect(first.installations.map((item) => item.skill.name).sort()).toEqual([
      "python",
      "sample",
    ]);
    expect(toggle(first).actions).toHaveLength(1);
    await put(join(root, "plugin.json"), {
      name: "demo",
      skills: [direct, child],
    });
    const second = await f.scan();
    expect(second.installations.map((item) => item.skill.name).sort()).toEqual([
      "format",
      "python",
      "sample",
    ]);
    expect(remove(second).actions).toHaveLength(1);
    await put(join(root, child, "SKILL.md"), "---\nname: sample\n---\n");
    const duplicate = await f.scan();
    expect(duplicate.installations).toHaveLength(3);
    expect(toggle(duplicate).actions).toEqual([]);
    expect(remove(duplicate).actions).toEqual([]);
  });
  it.each([
    "../outside",
    "/outside",
    "C:/outside",
    "..\\outside",
    "./skills/missing",
    false,
    null,
  ])(
    "blocks unsafe or ambiguous declaration %j while retaining ordinary Skills",
    async (skills) => {
      const f = await setup();
      const root = await f.plugin("demo");
      await put(join(root, "plugin.json"), { name: "demo", skills });
      await put(join(f.user, "outside", "SKILL.md"), "# outside");
      const inventory = await f.scan();
      expect(
        inventory.installations.map((item) => item.skill.name).sort(),
      ).toEqual(["sample"]);
      expect(toggle(inventory).actions).toEqual([]);
      expect(remove(inventory).actions).toEqual([]);
    },
  );
  it("separates the App and CLI bundle from workspace, Gemini and standalone copies without starting an owner", async () => {
    const f = await setup();
    const root = await f.plugin("global");
    const project = await f.plugin("project", f.project);
    await f.skill(join(f.home, ".agents"));
    const ext = join(f.home, ".gemini", "extensions", "global");
    await f.skill(ext);
    await put(join(ext, "gemini-extension.json"), {
      name: "global",
      version: "1",
    });
    await put(join(ext, ".gemini-extension-install.json"), {
      source: "x",
      type: "git",
    });
    const inventory = await f.scan();
    expect(f.run).not.toHaveBeenCalled();
    expect(await readdir(f.base)).toEqual(["plugins"]);
    expect(parseInventory(JSON.parse(JSON.stringify(inventory)))).toEqual(
      inventory,
    );
    expect(inventory.logicalSkills).toHaveLength(4);
    const global = inventory.plugins.find(
      (item) => item.antigravity?.root === root,
    )!;
    const local = inventory.plugins.find(
      (item) => item.antigravity?.root === project,
    )!;
    expect(global).toMatchObject({
      version: "1.0",
      adapterId: "antigravity.plugins",
      antigravity: { scope: { kind: "user" }, source: "acme/examples" },
      exposedTo: ["antigravity", "antigravity-cli"],
      availability: { status: "enabled" },
    });
    expect(local).toMatchObject({
      antigravity: { scope: { kind: "workspace" } },
      availability: { status: "unresolved" },
    });
    expect(remove(inventory, [local]).actions).toEqual([]);
    expect(toggle(inventory, "disable", local).actions).toEqual([]);
    expect(
      planUpdate(inventory, { target: target(global), force: true }).actions,
    ).toEqual([]);
    const child = inventory.installations.find(
      (item) => item.pluginBoundaryId === global.id,
    )!;
    expect(
      plan(inventory, {
        kind: "targets",
        targets: [{ kind: "installation", installationId: child.id }],
        force: true,
        mode: "brute-force",
      }).actions,
    ).toEqual([]);
    const rows = createTuiSections(inventory).flatMap(
      (section) => section.entries,
    );
    expect(
      rows.find((row) => row.key === "plugin:" + global.id)?.description,
    ).toContain("acme/examples");
    expect(
      rows.find((row) => row.key === "plugin:" + local.id)?.description,
    ).toContain("workspace");
    for (const [kind, review] of [
      ["availability-plan", toggle(inventory, "disable", global)],
      ["removal-plan", remove(inventory, [global])],
    ]) {
      const text = formatCliOutput({ kind, plan: review }, false);
      expect(text).toContain(root);
      expect(text).toContain(f.config);
      expect(text).toContain("hooks/demo.json");
      expect(text).toContain("sample");
    }
    expect(JSON.stringify(inventory)).not.toContain("hook-secret");
  });
  it("changes one native setting for both harnesses and verifies each operation by rescan", async () => {
    const f = await setup();
    await f.plugin("demo");
    const extra = {
      sentinel: "secret",
      plugins: { other: { enabled: false } },
    };
    await put(f.config, extra);
    for (const operation of ["disable", "enable"] as const) {
      const snapshot = await f.scan();
      const review = toggle(snapshot, operation);
      expect(review.actions).toMatchObject([
        {
          effects: [
            { harnessId: "antigravity" },
            { harnessId: "antigravity-cli" },
          ],
          mutations: [
            {
              path: f.config,
              operation: { kind: "antigravity-plugin-enabled" },
            },
          ],
        },
      ]);
      expect(JSON.stringify(review)).not.toContain("secret");
      const report = await f.execution().executeAvailability(review, approval);
      expect(report.status).toBe("succeeded");
      expect(JSON.parse(await readFile(f.config, "utf8"))).toMatchObject({
        ...extra,
        plugins: {
          ...extra.plugins,
          demo: { enabled: operation === "enable" },
        },
      });
    }
  });
  it("respects interactive MCP setup and keeps OAuth-only settings eligible", async () => {
    const f = await setup();
    const root = await f.plugin("demo");
    const mcp = join(root, "mcp_config.json");
    await put(mcp, {
      mcpServers: { example: { variables: [{ name: "TOKEN" }] } },
    });
    const inventory = await f.scan();
    expect(inventory.plugins[0]?.availability.status).toBe("disabled");
    expect(toggle(inventory, "enable").actions).toEqual([]);
    expect(remove(inventory).actions).toHaveLength(1);
    await put(f.config, { plugins: { demo: { enabled: true } } });
    expect(toggle(await f.scan()).actions).toHaveLength(1);
    await put(mcp, { mcpServers: { example: { oauth: {} } } });
    await put(f.config, { plugins: { demo: { enabled: false } } });
    expect(toggle(await f.scan(), "enable").actions).toHaveLength(1);
  });
  it("blocks absent agy, duplicate selectors, malformed or linked records and unsupported fallback", async () => {
    const f = await setup();
    const root = await f.plugin("demo");
    function blocked(inventory: Inventory) {
      expect(remove(inventory).actions).toEqual([]);
      expect(toggle(inventory).actions).toEqual([]);
      expect(
        plan(inventory, {
          kind: "targets",
          targets: inventory.plugins.map(target),
          force: true,
          mode: "brute-force",
        }).actions,
      ).toEqual([]);
    }
    blocked(await f.scan(false));
    await f.plugin("demo", f.project);
    const duplicate = await f.scan();
    expect(duplicate.plugins).toHaveLength(2);
    expect(duplicate.logicalSkills).toHaveLength(2);
    blocked(duplicate);
    await rm(f.project, { recursive: true });
    await put(f.config, '{"plugins":{},"plugins":{}}');
    blocked(await f.scan());
    await rm(f.config);
    await put(f.imports, { unknown: true });
    expect(remove(await f.scan()).actions).toEqual([]);
    await rm(f.imports);
    await symlink(
      f.user,
      join(root, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    blocked(await f.scan());
    await put(join(root, "plugin.json"), "{");
    blocked(await f.scan());
  });
  it("protects Git content, keeps hidden manifests and excludes unrelated directories", async () => {
    const f = await setup();
    const root = join(f.user, "example");
    await put(join(root, ".antigravity-plugin", "plugin.json"), {
      name: "example",
      version: "1\u001b[31m",
      source: "https://private:password@example.com/demo",
    });
    await f.skill(join(f.user, "not-a-plugin"));
    await mkdir(join(root, ".git"));
    const snapshot = await f.scan();
    expect(snapshot.plugins).toHaveLength(1);
    expect(snapshot.installations).toEqual([]);
    expect(remove(snapshot).actions).toEqual([]);
    expect(toggle(snapshot).actions).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain("password");
    expect(formatCliOutput(snapshot, false)).not.toContain("\u001b");
    expect(JSON.stringify(createTuiSections(snapshot))).not.toContain(
      "\\u001b",
    );
  });
  it("does not trust malformed manifests or an occupied configuration path", async () => {
    const f = await setup();
    const root = await f.plugin("demo");
    await mkdir(f.config);
    expect(toggle(await f.scan()).actions).toEqual([]);
    await rm(f.config, { recursive: true });
    await put(join(root, "plugin.json"), '{"name":"demo","name":"demo"}');
    expect(remove(await f.scan()).actions).toEqual([]);
    await put(join(root, "plugin.json"), { name: "another" });
    expect(toggle(await f.scan()).actions).toEqual([]);
  });
  it("rejects stale bundle and owner evidence, even when the version stays the same", async () => {
    const f = await setup();
    const root = await f.plugin("demo");
    const inventory = await f.scan();
    const command = vi.fn(async () => 0);
    await put(join(root, "hooks", "demo.json"), { new: true });
    expect(
      (await f.execution(command).execute(remove(inventory), approval)).status,
    ).not.toBe("succeeded");
    const current = await f.scan();
    await put(f.imports, { imports: null });
    expect(
      (await f.execution(command).execute(remove(current), approval)).status,
    ).not.toBe("succeeded");
    expect(command).not.toHaveBeenCalled();
  });
  it("serializes shared owner documents and preserves collateral on a multi-Plugin uninstall", async () => {
    const f = await setup();
    const names = ["alpha", "beta", "keep"];
    for (const name of names) await f.plugin(name);
    const records = names.map((name) => ({
      name,
      source: "antigravity",
      importedAt: "2026-12-12T15:22:47Z",
      components: ["skills"],
    }));
    const config = {
      plugins: Object.fromEntries(
        names.map((name) => [name, { enabled: false }]),
      ),
      other: true,
    };
    await put(f.config, config);
    await put(f.imports, { imports: records });
    const project = await f.plugin("project", f.project);
    const inventory = await f.scan();
    const review = remove(
      inventory,
      inventory.plugins.filter((item) =>
        ["alpha", "beta"].includes(item.pluginId),
      ),
    );
    expect(review.actions).toHaveLength(2);
    const report = await f
      .execution(async (name) => {
        await rm(join(f.user, name), { recursive: true });
        delete config.plugins[name];
        await put(f.config, config);
        await put(f.imports, {
          imports: records.filter((item) =>
            Object.hasOwn(config.plugins, item.name),
          ),
        });
        return 0;
      })
      .execute(review, approval);
    expect(report.status).toBe("succeeded");
    expect(
      (await f.scan()).plugins.map((item) => item.pluginId).sort(),
    ).toEqual(["keep", "project"]);
    expect(await readFile(join(project, "plugin.json"), "utf8")).toContain(
      "project",
    );
  });
  it.each(["failed command", "unchanged Plugin", "lost unrelated settings"])(
    "rejects %s without fallback",
    async (failure) => {
      const f = await setup();
      const root = await f.plugin("demo");
      await put(f.config, { private: "secret" });
      const review = remove(await f.scan());
      const report = await f
        .execution(async () => {
          if (failure === "lost unrelated settings") {
            await rm(root, { recursive: true });
            await put(f.config, {});
          }
          return failure === "failed command" ? 1 : 0;
        })
        .execute(review, approval);
      expect(report.status).not.toBe("succeeded");
      expect(report.fallbackPlans).toEqual([]);
    },
  );
});
