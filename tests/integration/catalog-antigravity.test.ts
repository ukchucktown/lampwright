import { createHash } from "node:crypto";
import {
  cp,
  readFile,
  mkdir,
  readdir,
  writeFile,
  access,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { it, expect, vi } from "vitest";
import { importCommand } from "../../src/catalog-import-cli.js";
import {
  openCatalogSession,
  catalogAssignments,
  projectCatalogExport,
  type CatalogExecution,
  type CatalogPreviewDependencies,
} from "../../src/catalog/index.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { systemCommandRunner } from "../../src/inventory/process.js";
import {
  TuiController,
  parseLineTuiAction,
  plainTuiTheme,
  renderTui,
} from "../../src/tui/index.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const profile = createIsolatedTestEnvironmentFixture();
const sha = "a".repeat(40);
const repo = "example/review";
const url = "https://github.com/" + repo + ".git";
const name = "review";
const metadata = { name, version: "1.0.0" };
const content = "---\nname: lint\ndescription: bundled\n---\n";
const skill = "skills/engineering/lint/SKILL.md";
const blob = createHash("sha1")
  .update("blob " + Buffer.byteLength(content) + "\0" + content)
  .digest("hex");
async function write(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}
async function fixture(
  method: "install" | "import" = "install",
  market = true,
) {
  const env = await profile();
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
    configDirectory: env.config,
    stateDirectory: env.state,
    lampwrightConfigDirectory: join(env.config, "lampwright"),
  };
  const binding = join(env.config, "lampwright", "antigravity-updates.json");
  const config = join(env.home, ".gemini", "config");
  const settings = join(config, "config.json");
  const imports = join(config, "import_manifest.json");
  const target = join(config, "plugins", name);
  const marketplace = join(
    env.home,
    ".claude",
    "plugins",
    "marketplaces",
    "team",
    ".claude-plugin",
    "marketplace.json",
  );
  const file = join(env.root, "team.yaml");
  const item = {
    kind: "plugin",
    name,
    source: { repository: repo, ...(market ? { marketplace: "team" } : {}) },
    targets: { user: ["antigravity"] },
  };
  await write(file, { schemaVersion: 1, items: [item] });
  const source = join(env.root, "upstream");
  await write(
    join(
      source,
      method === "install" ? "plugin.json" : ".claude-plugin/plugin.json",
    ),
    metadata,
  );
  await write(join(source, skill), content);
  const fault = {
    available: true,
    wrongOrigin: false,
    wrongCommit: false,
    changed: false,
    record: false,
    staged: false,
  };
  const calls: string[] = [];
  const executablePresent = async (tool: string) =>
    tool === "agy" && fault.available;
  const execution: CatalogExecution = {
    resolve: vi.fn(async () => sha),
    addAgent: vi.fn(),
    pluginSource: async () => ({
      manifest: method === "import" ? metadata : null,
      root: method === "install" ? metadata : null,
      codex: null,
      main: true,
      resources: [{ path: skill, sha: blob }],
    }),
    process: {
      async run(request) {
        const {
          command,
          isolatedEnvironment,
          cwd,
          environment: vars,
        } = request;
        const result = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
        if (command.executable === "git") {
          expect(isolatedEnvironment).toBe(true);
          if (command.arguments[0] === "clone") {
            expect(command.arguments.slice(-2)).toEqual([url, "repository"]);
            await cp(source, join(cwd!, "repository"), { recursive: true });
            return result();
          }
          if (command.arguments.includes("rev-parse"))
            return result(fault.wrongCommit ? "b".repeat(40) : sha);
          return result(
            fault.wrongOrigin ? "https://github.com/another/review.git" : url,
          );
        }
        expect(command.executable).toBe("agy");
        expect(command.arguments.slice(0, 2)).toEqual(["plugin", method]);
        expect(command.arguments).toHaveLength(3);
        calls.push(isolatedEnvironment ? "private" : "live");
        const base = isolatedEnvironment
          ? join(vars!.HOME!, ".gemini", "config")
          : config;
        const output = join(base, "plugins", name);
        await cp(command.arguments[2]!, output, { recursive: true });
        if (method === "import")
          await write(join(output, "plugin.json"), metadata);
        if (
          (!isolatedEnvironment && fault.changed) ||
          (isolatedEnvironment && fault.staged)
        )
          await write(join(output, skill), "different");
        const selected = {
          name,
          source:
            fault.record && !isolatedEnvironment
              ? "wrong"
              : method === "install"
                ? "antigravity"
                : "claude-code",
          importedAt: new Date(0).toISOString(),
          components: ["skills"],
        };
        const current = JSON.parse(
          await readFile(join(base, "import_manifest.json"), "utf8").catch(
            () => '{"imports":[]}',
          ),
        );
        await write(join(base, "import_manifest.json"), {
          imports: [...current.imports, selected],
        });
        return result();
      },
    },
  };
  const deps: CatalogPreviewDependencies & { execution: CatalogExecution } = {
    execution,
    environment,
    executablePresent,
    runner: systemCommandRunner,
    listDisabled: async () => [],
    scan: (_, commandRunner) =>
      createInventoryScanner({
        now: () => new Date(0),
        environment,
        commandRunner,
        executablePresent,
      }).scan({}),
  };
  const invoke = (...args: string[]) =>
    importCommand(["import", file, "--all", ...args], deps);
  async function apply() {
    const plan = await invoke("--dry-run");
    const ids = (
      plan.output as { actions: { approvals: string[] }[] }
    ).actions.flatMap((a) => a.approvals.filter((s) => s !== "confirmation"));
    return invoke("--yes", ...ids.flatMap((id) => ["--approve", id]));
  }
  async function browser() {
    const controller = new TuiController({
      catalog: await openCatalogSession(file, deps, execution),
      scan: vi.fn(),
      plan: vi.fn(),
      execute: vi.fn(),
    });
    await controller.start();
    for (const line of ["all", ""])
      await controller.dispatch(parseLineTuiAction(controller.state, line));
    if (controller.state.screen === "catalog-review")
      for (const line of ["l", "a", "y"])
        await controller.dispatch(parseLineTuiAction(controller.state, line));
    await controller.waitForImport();
    return controller;
  }
  const scan = () => deps.scan(env.workspace, systemCommandRunner);
  return {
    env,
    binding,
    settings,
    imports,
    file,
    target,
    marketplace,
    fault,
    calls,
    scan,
    apply,
    invoke,
    browser,
    execution,
  };
}
it.each(["install", "import"] as const)(
  "verifies one %s for App and CLI without a peer registration",
  async (method) => {
    const t = await fixture(method);
    await mkdir(join(t.env.home, ".gemini", "antigravity"), {
      recursive: true,
    });
    const neighbor = {
      name: "other",
      source: "antigravity",
      importedAt: new Date(0).toISOString(),
      components: ["skills"],
    };
    await write(t.imports, { imports: [neighbor] });
    await write(t.settings, { plugins: { other: { enabled: false } } });
    expect(JSON.stringify((await t.invoke("--dry-run")).output)).not.toContain(
      "register-marketplace",
    );
    const result = await t.apply();
    expect(result.output).toMatchObject({
      verified: true,
      results: [
        {
          status: "completed",
          readers: ["antigravity", "antigravity-cli"],
          commit: sha,
        },
      ],
    });
    expect(t.calls).toEqual(["private", "live"]);
    expect(JSON.parse(await readFile(t.imports, "utf8")).imports[0]).toEqual(
      neighbor,
    );
    expect(
      JSON.parse(await readFile(t.settings, "utf8")).plugins.other.enabled,
    ).toBe(false);
    expect(
      JSON.parse(await readFile(t.binding, "utf8")).plugins[0],
    ).toMatchObject({
      name,
      method,
      source: { github: repo },
      marketplace: { name: "team" },
    });
    expect(catalogAssignments(await t.scan())).toContainEqual(
      expect.objectContaining({
        target: "antigravity",
        item: expect.objectContaining({
          source: { repository: repo, marketplace: "team" },
        }),
      }),
    );
    expect(await readdir(join(t.env.home, ".claude", "plugins"))).toEqual([
      "marketplaces",
    ]);
    expect((await t.apply()).output).toMatchObject({
      verified: true,
      actions: [],
    });
    expect((await t.browser()).state.screen).toBe("browse");
    expect(t.execution.resolve).toHaveBeenCalledTimes(1);
    expect(t.calls).toHaveLength(2);
    await write(t.marketplace, { name: "team", plugins: [] });
    expect((await t.apply()).exitCode).toBe(3);
    expect(t.calls).toHaveLength(2);
  },
);
it("imports a Claude-style Plugin from the browser with no marketplace then leaves its edited copy alone", async () => {
  const t = await fixture("import", false);
  const controller = await t.browser();
  expect(renderTui(controller.state, plainTuiTheme)).toContain("completed");
  expect(await readdir(t.env.home)).toEqual([".gemini"]);
  expect((await t.apply()).output).toMatchObject({
    verified: true,
    actions: [],
  });
  await write(join(t.target, "edit.txt"), "local");
  expect((await t.apply()).exitCode).toBe(3);
  expect(t.calls).toEqual(["private", "live"]);
});
it.each(["settings", "bindings", "missing", "marketplace", "clone"] as const)(
  "preserves conflicting or unavailable %s evidence",
  async (condition) => {
    const t = await fixture();
    if (condition === "missing") t.fault.available = false;
    if (condition === "settings")
      await write(t.settings, { plugins: { review: { enabled: false } } });
    if (condition === "bindings")
      await write(t.binding, {
        version: 1,
        plugins: [
          {
            name,
            source: { github: "other/repo" },
            method: "install",
            treeHash: "0".repeat(64),
          },
        ],
      });
    if (condition === "marketplace")
      await write(t.marketplace, {
        name: "team",
        plugins: [
          { name, source: { source: "github", repo: "example/other" } },
        ],
      });
    if (condition === "clone")
      await mkdir(join(t.target, ".git"), { recursive: true });
    expect((await t.apply()).exitCode).toBe(3);
    await t.browser();
    expect(t.calls).toEqual([]);
    expect(t.execution.resolve).not.toHaveBeenCalled();
  },
);
it.each(["wrongOrigin", "wrongCommit", "changed", "record", "staged"] as const)(
  "never binds unverified %s evidence",
  async (kind) => {
    const t = await fixture();
    t.fault[kind] = true;
    expect((await t.apply()).exitCode).not.toBe(0);
    await expect(access(t.binding)).rejects.toThrow();
  },
);

it("re-exports the original source alone and when a Claude copy arrives later", async () => {
  const t = await fixture();
  expect((await t.apply()).exitCode).toBe(0);
  const exported = async () =>
    projectCatalogExport(await t.scan(), { scope: "both", select: "all" })
      .catalog?.items;
  expect(await exported()).toEqual(
    JSON.parse(await readFile(t.file, "utf8")).items,
  );
  const plugins = join(t.env.home, ".claude", "plugins");
  const root = join(plugins, "marketplaces", "team");
  const cache = join(plugins, "cache", "team", name, "1.0.0");
  await write(join(plugins, "known_marketplaces.json"), {
    team: {
      source: { source: "directory", path: root },
      installLocation: root,
    },
  });
  await write(join(cache, ".claude-plugin", "plugin.json"), metadata);
  await write(join(plugins, "installed_plugins.json"), {
    version: 2,
    plugins: {
      "review@team": [
        {
          scope: "user",
          version: "1.0.0",
          installPath: cache,
          gitCommitSha: sha,
        },
      ],
    },
  });
  const items = await exported();
  expect(items).toHaveLength(1);
  expect(items?.[0]?.targets.user?.slice().sort()).toEqual([
    "antigravity",
    "claude-code",
  ]);
  await write(t.marketplace, {
    name: "team",
    plugins: [{ name, source: { source: "github", repo: "other/plugin" } }],
  });
  expect((await t.scan()).plugins.find((p) => p.antigravity)?.update.kind).toBe(
    "unresolved",
  );
});

it("protects an unregistered named remote marketplace and skips unsupported AGY scopes and pins", async () => {
  const t = await fixture();
  const original = { name: "team", plugins: [] };
  await write(t.marketplace, original);
  const plugins = join(t.env.home, ".claude", "plugins");
  await write(join(plugins, "known_marketplaces.json"), {
    team: {
      source: { source: "github", repo: "example/market" },
      installLocation: join(plugins, "marketplaces", "team"),
    },
  });
  expect((await t.apply()).exitCode).toBe(3);
  expect(JSON.parse(await readFile(t.marketplace, "utf8"))).toEqual(original);
  const doc = JSON.parse(await readFile(t.file, "utf8"));
  doc.items[0].targets.project = ["antigravity"];
  doc.items[0].revision = { commit: sha };
  await write(t.file, doc);
  expect(
    (await t.invoke("--workspace", t.env.workspace, "--dry-run")).output,
  ).toMatchObject({
    results: [{ reason: "unverified-pin" }, { reason: "unsupported-scope" }],
  });
  expect(t.execution.resolve).not.toHaveBeenCalled();
  expect(t.calls).toEqual([]);
});
