import { createExecutionModule } from "../../src/execution/index.js";
import {
  createQuarantineModule,
  nodeQuarantineFileSystem,
} from "../../src/quarantine/index.js";
import { plan, planUpdate } from "../../src/planning/index.js";
import { PassThrough } from "node:stream";
import { createNodeTuiTerminal } from "../../src/tui/index.js";
import { pluginSource } from "../../src/execution/catalog-github.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { it, expect, vi } from "vitest";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { systemCommandRunner } from "../../src/inventory/process.js";
import { importCommand } from "../../src/catalog-import-cli.js";
import {
  catalogItemId,
  openCatalogSession,
  type CatalogExecution,
  type CatalogPreviewDependencies,
} from "../../src/catalog/index.js";
import {
  TuiController,
  plainTuiTheme,
  renderTui,
} from "../../src/tui/index.js";
import { parseRawTuiAction } from "../../src/tui/terminal.js";

const profile = createIsolatedTestEnvironmentFixture();
const commit = "a".repeat(40);
async function json(path: string, data: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data));
}
async function read(path: string) {
  return JSON.parse(await readFile(path, "utf8").catch(() => "{}"));
}
async function fixture(names = ["review"], scope = "user") {
  const env = await profile();
  const home = join(env.home, ".claude");
  const plugins = join(home, "plugins");
  const root = join(plugins, "marketplaces", "team");
  const manifest = join(root, ".claude-plugin", "marketplace.json");
  const settings = join(
    scope === "project" ? env.workspace : env.home,
    ".claude",
    "settings.json",
  );
  const known = join(plugins, "known_marketplaces.json");
  const registry = join(plugins, "installed_plugins.json");
  const file = join(env.root, "catalog.yaml");
  await json(file, {
    schemaVersion: 1,
    items: names.map((name) => ({
      name,
      kind: "plugin",
      source: { repository: "org/" + name, marketplace: "team" },
      targets: { [scope]: ["claude-code"] },
    })),
  });
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
  };
  const executablePresent = async (tool: string) => tool === "claude";
  const flags = { fail: false, edit: false, dependencies: false };
  const calls: string[][] = [];
  const execution: CatalogExecution = {
    resolve: vi.fn(async () => commit),
    addAgent: vi.fn(),
    pluginSource: async (repository) => ({
      manifest: {
        name: repository.slice(4),
        version: "1.0.0",
        ...(flags.dependencies ? { dependencies: ["other"] } : {}),
      },
      root: null,
      codex: null,
      resources: [],
      main: true,
    }),
    process: {
      async run(request) {
        const args = [...request.command.arguments];
        calls.push(args);
        expect(request.command.executable).toBe("claude");
        expect(request.cwd).toBe(env.workspace);
        expect(args.slice(-2)).toEqual(["--scope", scope]);
        const result = { exitCode: 0, stdout: "", stderr: "" };
        const rules = await read(settings);
        if (args[1] === "marketplace") {
          expect(args.slice(0, 4)).toEqual([
            "plugin",
            "marketplace",
            "add",
            root,
          ]);
          const source = { source: "directory", path: root };
          await json(known, {
            ...(await read(known)),
            team: { source, installLocation: root },
          });
          await json(settings, {
            ...rules,
            extraKnownMarketplaces: {
              ...rules.extraKnownMarketplaces,
              team: { source },
            },
          });
          if (flags.edit)
            await json(manifest, {
              ...(await read(manifest)),
              concurrent: true,
            });
        } else {
          expect(args[1]).toBe("install");
          if (flags.fail) return { ...result, exitCode: 1 };
          const key = args[2]!;
          const name = key.split("@")[0]!;
          const cache = join(plugins, "cache", "team", name, "1.0.0");
          await json(join(cache, ".claude-plugin", "plugin.json"), {
            name,
            version: "1.0.0",
          });
          const skill = join(cache, "skills", name);
          await mkdir(skill, { recursive: true });
          await writeFile(
            join(skill, "SKILL.md"),
            "---\nname: " + name + "\ndescription: bundled\n---\n",
          );
          const old = await read(registry);
          await json(registry, {
            version: 2,
            plugins: {
              ...old.plugins,
              [key]: [
                ...(old.plugins?.[key] ?? []),
                {
                  scope,
                  installPath: cache,
                  version: "1.0.0",
                  gitCommitSha: commit,
                  ...(scope === "project"
                    ? { projectPath: env.workspace }
                    : {}),
                },
              ],
            },
          });
          await json(settings, {
            ...rules,
            enabledPlugins: { ...rules.enabledPlugins, [key]: true },
          });
        }
        return result;
      },
    },
  };
  const deps: CatalogPreviewDependencies & { execution: CatalogExecution } = {
    environment,
    execution,
    runner: {
      run: async (command) =>
        command.executable === "claude"
          ? { exitCode: 0, stdout: "2.1.337 (Claude Code)\n" }
          : command.executable === "git"
            ? systemCommandRunner.run(command)
            : { exitCode: 1, stdout: "" },
    },
    executablePresent,
    listDisabled: async () => [],
    scan: (_, commandRunner) =>
      createInventoryScanner({
        now: () => new Date(0),
        environment,
        executablePresent,
        commandRunner,
      }).scan({}),
  };
  const invoke = (...args: string[]) =>
    importCommand(
      ["import", file, "--all", "--workspace", env.workspace, ...args],
      deps,
    );
  async function grants() {
    const plan = await invoke("--dry-run");
    return (
      plan.output as { actions: { approvals: string[] }[] }
    ).actions.flatMap((a) => a.approvals.filter((id) => id !== "confirmation"));
  }
  async function apply() {
    return invoke(
      "--yes",
      ...(await grants()).flatMap((id) => ["--approve", id]),
    );
  }
  const controller = new TuiController({
    catalog: await openCatalogSession(file, deps, execution),
    plan: vi.fn(),
    execute: vi.fn(),
    scan: vi.fn(),
  });
  const key = (name: string, ctrl = false) =>
    controller.dispatch(
      parseRawTuiAction(controller.state, ctrl ? "" : name, { name, ctrl }),
    );
  return {
    env,
    file,
    deps,
    root,
    settings,
    known,
    registry,
    manifest,
    calls,
    invoke,
    grants,
    apply,
    execution,
    flags,
    controller,
    key,
  };
}
it("installs two selected Plugins from one marketplace, preserves unrelated entries and skips a repeat", async () => {
  const t = await fixture(["review", "tools"]);
  const sibling = { name: "other", source: "./other" };
  await json(t.manifest, {
    name: "team",
    owner: { name: "Local" },
    plugins: [sibling],
  });
  await json(t.known, {
    elsewhere: { source: { source: "github", repo: "example/elsewhere" } },
  });
  await json(t.settings, { enabledPlugins: { "neighbor@elsewhere": false } });
  const ids = await t.grants();
  expect(new Set(ids).size).toBe(4);
  const unapproved = await t.invoke(
    "--yes",
    ...ids
      .filter((i) => i.startsWith("lookup-"))
      .flatMap((id) => ["--approve", id]),
  );
  expect(unapproved.exitCode).toBe(3);
  expect(t.execution.resolve).not.toHaveBeenCalled();
  const result = await t.apply();
  expect(result.output).toMatchObject({
    verified: true,
    results: [{ status: "completed" }, { status: "completed" }],
  });
  expect(t.calls.map((args) => args[1])).toEqual([
    "marketplace",
    "install",
    "install",
  ]);
  expect((await read(t.manifest)).plugins[0]).toEqual(sibling);
  expect((await read(t.manifest)).plugins[1].source.ref).toBe("main");
  expect((await read(t.known)).elsewhere).toBeDefined();
  expect((await read(t.settings)).enabledPlugins["neighbor@elsewhere"]).toBe(
    false,
  );
  expect((await t.apply()).exitCode).toBe(0);
  expect(t.calls).toHaveLength(3);
  expect(await readdir(t.env.home)).toEqual([".claude"]);
});
it.each(["user", "project"])(
  "shares a fresh %s transfer between CLI and TUI, with separate activation",
  async (scope) => {
    const cli = await fixture(["review"], scope);
    const tui = await fixture(["review"], scope);
    const result = await cli.apply();
    expect(result.exitCode, JSON.stringify(result.output)).toBe(0);
    await tui.controller.start();
    await tui.key("a", true);
    await tui.key("return");
    await tui.key("l");
    await tui.key("y");
    expect(renderTui(tui.controller.state, plainTuiTheme)).toContain(
      "a allow Plugin activation",
    );
    expect(tui.calls).toEqual([]);
    await tui.key("a");
    await tui.key("y");
    await tui.controller.waitForImport();
    expect(tui.controller.state).toMatchObject({
      stage: "report",
      report: {
        verified: true,
        results: (result.output as { results: unknown }).results,
      },
    });
    expect(
      tui.calls.map((a) => a.map((arg) => (arg === tui.root ? cli.root : arg))),
    ).toEqual(cli.calls);
  },
);
it("reuses a verified registration on retry after native install fails", async () => {
  const t = await fixture();
  t.flags.fail = true;
  expect((await t.apply()).exitCode).toBe(1);
  t.flags.fail = false;
  expect((await t.apply()).exitCode).toBe(0);
  expect(t.calls.map((a) => a[1])).toEqual([
    "marketplace",
    "install",
    "install",
  ]);
});
it.each(["conflict", "remote", "dependencies", "edit"])(
  "does not install across a %s boundary",
  async (mode) => {
    const t = await fixture();
    if (mode === "conflict")
      await json(t.manifest, {
        name: "team",
        plugins: [
          { name: "review", source: { source: "github", repo: "org/other" } },
        ],
      });
    if (mode === "remote") {
      await json(t.manifest, { name: "team", plugins: [] });
      await json(t.known, {
        team: {
          source: { source: "github", repo: "org/market" },
          installLocation: t.root,
        },
      });
    }
    t.flags.edit = mode === "edit";
    t.flags.dependencies = mode === "dependencies";
    expect((await t.apply()).exitCode).not.toBe(0);
    expect(t.calls.filter((args) => args[1] === "install")).toEqual([]);
    if (mode === "dependencies") expect(await readdir(t.env.home)).toEqual([]);
    if (mode === "remote") expect((await read(t.manifest)).plugins).toEqual([]);
  },
);

it.each(["missing", "changed"])(
  "reports a %s resource even with the correct Plugin manifest and commit",
  async (fault) => {
    const t = await fixture();
    const path =
      fault === "missing"
        ? "skills/engineering/lint/SKILL.md"
        : "skills/review/SKILL.md";
    t.execution.pluginSource = async () => ({
      manifest: { name: "review", version: "1.0.0" },
      root: null,
      codex: null,
      resources: [{ path, sha: "0".repeat(40) }],
      main: true,
    });
    expect((await t.apply()).output).toMatchObject({
      results: [{ status: "unresolved", reason: "verification-failed" }],
    });
  },
);
it("checks Git before registering a protected marketplace in place", async () => {
  const t = await fixture();
  await json(t.manifest, {
    name: "team",
    plugins: [
      { name: "review", source: { source: "github", repo: "org/review" } },
    ],
  });
  await promisify(execFile)("git", ["init", "-q"], {
    cwd: t.root,
    env: t.env.environmentVariables,
  });
  expect((await t.apply()).exitCode).toBe(3);
  expect(t.calls).toEqual([]);
});
it("checks nested Skills and command files but excludes unrelated docs from GitHub evidence", async () => {
  const paths = [
    "skills/engineering/lint/SKILL.md",
    "commands/show.md",
    "docs/about.md",
  ];
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("commits/main")) return Response.json({ sha: commit });
    if (url.endsWith("plugin.json"))
      return Response.json({
        name: "review",
        skills: ["./skills/engineering/lint"],
      });
    return Response.json({
      sha: commit,
      truncated: false,
      tree: paths.map((path) => ({ type: "blob", sha: commit, path })),
    });
  });
  vi.stubGlobal("fetch", fetch);
  try {
    const source = await pluginSource("org/review", commit);
    expect(source.resources.map((r) => r.path)).toEqual(paths.slice(0, 2));
    expect(source.main).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

const previous = "b".repeat(40);
async function revisionFixture(mixed = false) {
  const t = await fixture(mixed ? ["review", "tools"] : ["review"], "project");
  await json(t.manifest, {
    name: "team",
    plugins: ["review", "tools"].map((name) => ({
      name,
      source: {
        source: "url",
        url: "https://github.com/org/" + name + ".git",
        ref: "main",
      },
    })),
  });
  await json(t.known, {
    team: {
      source: { source: "directory", path: t.root },
      installLocation: t.root,
    },
  });
  const cache = join(
    t.env.home,
    ".claude",
    "plugins",
    "cache",
    "team",
    "review",
    "1.0.0",
  );
  await json(join(cache, ".claude-plugin", "plugin.json"), {
    name: "review",
    version: "1.0.0",
  });
  await json(join(t.env.home, ".claude", "settings.json"), {
    enabledPlugins: { "review@team": true },
  });
  await json(t.registry, {
    version: 2,
    plugins: {
      "review@team": [
        {
          scope: "user",
          version: "1.0.0",
          installPath: cache,
          gitCommitSha: previous,
        },
      ],
    },
  });
  const fail = { afterWrite: false };
  const update = vi.fn(async () => {
    const doc = await read(t.registry);
    doc.plugins["review@team"][0].gitCommitSha = commit;
    await json(t.registry, doc);
    return { exitCode: fail.afterWrite ? 1 : 0, stdout: "", stderr: "" };
  });
  const stateRoot = join(t.env.state, "lampwright");
  t.execution.update = async (approved) =>
    createExecutionModule({
      scan: () => t.deps.scan(t.env.workspace, t.deps.runner),
      replan: plan,
      replanUpdate: planUpdate,
      quarantine: createQuarantineModule({
        stateRoot,
        now: () => new Date(0),
        createId: () => "unused",
        fileSystem: nodeQuarantineFileSystem,
        inspectGitProtection: async () => ({ kind: "outside-worktree" }),
      }),
      processRunner: { run: update },
      inspectGitProtection: async () => ({ kind: "outside-worktree" }),
      auditWriter: { write: vi.fn() },
      updateAuditWriter: { write: vi.fn() },
      packageTrustStore: { isTrusted: async () => false, trust: vi.fn() },
      now: () => new Date(0),
      stateRoot,
    }).executeUpdate(approved, { grants: [{ kind: "confirmation" }] });
  const args = (await t.grants()).flatMap((id) => ["--approve", id]);
  const resolved = await t.invoke("--resolve", ...args);
  const decision = (resolved.output as { revisions: { approvalId: string }[] })
    .revisions[0]!;
  return {
    ...t,
    update,
    fail,
    decision,
    confirm: () => t.invoke("--yes", ...args, "--approve", decision.approvalId),
  };
}
it("resolves current and intended commits, verifies an Owner update and retries only the missing assignment after a failure", async () => {
  const t = await revisionFixture();
  expect(t.decision).toMatchObject({
    operation: "upgrade",
    current: [{ target: "claude-code", scope: "user", commit: previous }],
    proposed: commit,
  });
  t.fail.afterWrite = true;
  const result = await t.confirm();
  expect(result.output).toMatchObject({
    results: [{ reason: "upgrade-failed" }],
    revisions: [{ observed: [{ commit }] }],
  });
  expect(t.calls).toEqual([]);
  expect((await t.apply()).exitCode).toBe(0);
  expect(t.update).toHaveBeenCalledTimes(1);
});
it("does not accept a different proposed revision after review", async () => {
  const t = await revisionFixture();
  t.execution.resolve = async () => "c".repeat(40);
  expect((await t.confirm()).exitCode).toBe(3);
  expect(t.calls).toEqual([]);
  expect(t.update).not.toHaveBeenCalled();
});
it("applies the same verified upgrade through CLI and TUI after independent decisions", async () => {
  const cli = await revisionFixture();
  const tui = await revisionFixture();
  expect((await cli.confirm()).output).toMatchObject({ verified: true });
  await tui.controller.start();
  for (const key of ["return", "l", "u", "a", "y"]) {
    if (key === "return") await tui.key("a", true);
    await tui.key(key);
  }
  await tui.controller.waitForImport();
  expect(tui.controller.state).toMatchObject({
    stage: "report",
    report: { verified: true },
  });
  expect(tui.calls).toEqual(cli.calls);
  expect(tui.update).toHaveBeenCalledTimes(1);
});
it("discards buffered upgrade decisions and keeps independent work visible after a decline", async () => {
  const t = await revisionFixture(true);
  await t.controller.start();
  await t.key("a", true);
  await t.key("return");
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => {},
  });
  const output = Object.assign(new PassThrough(), {
    isTTY: true,
    rows: 30,
    columns: 100,
  });
  const terminal = createNodeTuiTerminal(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
  );
  try {
    terminal.render(t.controller.state);
    input.write("luay");
    await t.controller.dispatch(await terminal.readAction(t.controller.state));
    terminal.render(t.controller.state);
    input.write("n");
    await t.controller.dispatch(await terminal.readAction(t.controller.state));
    const frame = renderTui(t.controller.state, plainTuiTheme);
    expect(frame).toContain("Skipped");
    expect(frame).toContain("tools");
    await t.key("a");
    await t.key("y");
    await t.controller.waitForImport();
    expect(t.calls.map((args) => args[2])).toEqual(["tools@team"]);
    expect(t.update).not.toHaveBeenCalled();
  } finally {
    terminal.close();
  }
});

it("requires an explicit matching-source replacement grant and never changes the commit through it", async () => {
  const t = await revisionFixture();
  const doc = await read(t.file);
  doc.items[0].targets = { user: ["claude-code"] };
  await json(t.file, doc);
  const args = [
    "import",
    t.file,
    "--select",
    catalogItemId(doc.items[0]),
    "--replace",
  ];
  const run = (...extra: string[]) =>
    importCommand([...args, ...extra], t.deps);
  const preview = await run("--dry-run");
  const lookup = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((a) => a.startsWith("lookup-"))!;
  const allowed = ["--approve", lookup];
  const resolve = async () =>
    (
      (await run("--resolve", ...allowed)).output as {
        revisions: { reason: string; approvalId: string }[];
      }
    ).revisions[0]!;
  expect((await resolve()).reason).toBe("unsupported-replacement");
  t.execution.resolve = async () => previous;
  const decision = await resolve();
  expect(decision.approvalId).toMatch(/^replace-/);
  expect((await run("--yes", ...allowed)).exitCode).toBe(3);
  expect(t.update).not.toHaveBeenCalled();
  t.update.mockImplementation(async () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }));
  expect(
    (await run("--yes", ...allowed, "--approve", decision.approvalId)).output,
  ).toMatchObject({ results: [{ status: "completed" }] });
  expect(t.update).toHaveBeenCalledTimes(1);
});
it("holds every selected target of an unsupported pin and completes an independent Plugin", async () => {
  const t = await fixture(["review", "tools"]);
  const doc = await read(t.file);
  doc.items[0].targets.user.push("antigravity");
  doc.items[0].revision = { commit };
  await json(t.file, doc);
  const result = await t.apply();
  expect(result.output).toMatchObject({
    results: [
      { status: "skipped" },
      { status: "skipped" },
      { status: "completed" },
    ],
  });
  expect(
    (await read(t.manifest)).plugins.map((p: { name: string }) => p.name),
  ).toEqual(["tools"]);
});
it("never rewrites a moving definition to satisfy a commit pin", async () => {
  const t = await fixture();
  const doc = await read(t.file);
  doc.items[0].revision = { commit };
  await json(t.file, doc);
  const original = {
    name: "team",
    plugins: [
      {
        name: "review",
        source: {
          source: "url",
          url: "https://github.com/org/review.git",
          ref: "main",
        },
      },
    ],
  };
  await json(t.manifest, original);
  expect((await t.apply()).output).toMatchObject({
    results: [{ reason: "pin-conflict" }],
  });
  expect(await read(t.manifest)).toEqual(original);
  expect(t.calls).toEqual([]);
});
