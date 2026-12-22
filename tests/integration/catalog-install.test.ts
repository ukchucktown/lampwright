import { PassThrough } from "node:stream";
import {
  openCatalogSession,
  type CatalogExecution,
  type CatalogPreviewDependencies,
} from "../../src/catalog/index.js";
import {
  TuiController,
  renderTui,
  plainTuiTheme,
  createNodeTuiTerminal,
} from "../../src/tui/index.js";
import { parseRawTuiAction } from "../../src/tui/terminal.js";
import { formatCliOutput } from "../../src/cli.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { systemCommandRunner } from "../../src/inventory/process.js";
import { join, dirname } from "node:path";
import { mkdir, writeFile, readFile, readdir, symlink } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { importCommand } from "../../src/catalog-import-cli.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { createAddAgentModule } from "../../src/execution/add-agent.js";
import { nodeArtifactFileSystem } from "../../src/filesystem/artifact-filesystem.js";
import { temporarySkillsPackage } from "../../src/inventory/catalog-destination.js";
import type { ExecutionProcessRequest } from "../../src/execution/types.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";
import {
  resolveSkillRevision,
  windowsManagerCommand,
} from "../../src/execution/catalog-skill.js";
const profile = createIsolatedTestEnvironmentFixture();
const commit = "a".repeat(40);
async function fixture(
  scope = "user",
  agents = ["universal", "codex", "claude-code"],
) {
  const env = await profile();
  const file = join(env.root, "catalog.yaml");
  const yaml = JSON.stringify({
    schemaVersion: 1,
    items: [
      {
        kind: "skill",
        name: "lint",
        source: { repository: "example/repo", directory: "skills/lint" },
        targets: { [scope]: agents },
      },
    ],
  });
  await writeFile(file, yaml);
  const project = scope === "project";
  const lock = project
    ? join(env.workspace, "skills-lock.json")
    : join(env.state, "skills", ".skill-lock.json");
  const unrelated = {
    source: "example/repo",
    sourceType: "github",
    skillPath: "skills/other/SKILL.md",
  };
  await mkdir(dirname(lock), { recursive: true });
  const original = JSON.stringify({
    version: project ? 2 : 3,
    skills: { other: unrelated },
  });
  await writeFile(lock, original);
  const tools = new Set(["skills", "codex"]);
  const executablePresent = async (name: string) => tools.has(name);
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
    stateDirectory: env.state,
    nodeVersion: "24.0.0",
  };
  const resolve = vi.fn(async () => commit);
  const hook = vi
    .fn<(root: string, path: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const run = vi.fn(async (req: ExecutionProcessRequest) => {
    const args = req.command.arguments;
    if (args[0] === "--version")
      return { exitCode: 0, stdout: "1.9.0", stderr: "" };
    const root = project ? req.cwd! : req.environment!.HOME!;
    const path = join(root, ".agents", "skills", "lint");
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "SKILL.md"),
      "---\nname: lint\ndescription: fixture\n---\n",
    );
    const staged = project
      ? join(root, "skills-lock.json")
      : join(req.environment!.XDG_STATE_HOME!, "skills", ".skill-lock.json");
    await mkdir(dirname(staged), { recursive: true });
    await writeFile(
      staged,
      JSON.stringify({
        version: project ? 2 : 3,
        skills: {
          lint: {
            source: "example/repo",
            sourceType: "github",
            skillPath: "skills/lint/SKILL.md",
            ref: commit,
            commit,
          },
        },
      }),
    );
    await hook(root, path);
    return { exitCode: 0, stdout: "{}", stderr: "" };
  });
  const deps: CatalogPreviewDependencies & { execution: CatalogExecution } = {
    environment,
    executablePresent,
    listDisabled: async () => [],
    runner: systemCommandRunner,
    scan: (_, commandRunner) =>
      createInventoryScanner({
        environment,
        commandRunner,
        now: () => new Date(0),
        executablePresent,
      }).scan({}),
    execution: {
      resolve,
      process: { run },
      addAgent: (scan) =>
        createAddAgentModule({
          scan,
          fileSystem: nodeArtifactFileSystem,
          inspectGit: async () => ({ kind: "outside-worktree" }),
        }),
    },
  };
  const invoke = (...args: string[]) =>
    importCommand(
      [
        "import",
        file,
        "--all",
        "--workspace",
        env.workspace,
        "--json",
        ...args,
      ],
      deps,
    );
  const preview = await invoke("--dry-run");
  const approval = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  const confirm = (...args: string[]) =>
    invoke("--approve", approval, "--yes", ...args);
  return {
    deps,
    run,
    resolve,
    invoke,
    confirm,
    tools,
    hook,
    env,
    lock,
    unrelated,
    original,
    file,
    approval,
  };
}

it.each(["project", "user"])(
  "installs one verified %s Skill, adds a missing reader on retry, then writes nothing",
  async (scope) => {
    const {
      run,
      resolve,
      tools,
      invoke,
      confirm,
      lock,
      unrelated,
      env,
      approval,
    } = await fixture(scope);
    expect((await invoke("--approve", approval)).exitCode).toBe(3);
    expect((await invoke("--yes")).exitCode).toBe(3);
    expect(resolve).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    const result = await confirm();
    expect(result.output).toMatchObject({
      kind: "catalog-import-report",
      results: [
        { status: "skipped" },
        { status: "completed", commit },
        { status: "completed", commit },
      ],
    });
    const validate = new Ajv2020({ strict: false }).compile(
      JSON.parse(await readFile("schemas/cli-v1.schema.json", "utf8")),
    );
    expect(validate(result.output), JSON.stringify(validate.errors)).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    const command = run.mock.calls[1]![0];
    expect(command.command.arguments).toEqual([
      "add",
      "example/repo/skills/lint#" + commit,
      "--skill",
      "lint",
      "--agent",
      "codex",
      "universal",
      "--copy",
      "--yes",
      "--json",
      ...(scope === "user" ? ["--global"] : []),
    ]);
    expect(command.environment?.HOME).not.toBe(env.home);
    expect(command.isolatedEnvironment).toBe(true);
    expect(JSON.parse(await readFile(lock, "utf8")).skills.other).toEqual(
      unrelated,
    );
    tools.add("claude");
    const retry = await invoke("--yes");
    expect(retry.output).toMatchObject({
      verified: true,
      results: [
        { status: "completed" },
        { status: "unchanged" },
        { status: "unchanged" },
      ],
    });
    expect((await invoke("--yes")).output).toMatchObject({
      actions: [],
      verified: true,
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledTimes(1);
  },
);

it("requires exact package trust in addition to the fresh lookup grant", async () => {
  const { tools, invoke, resolve, run, confirm } = await fixture("user", [
    "universal",
  ]);
  tools.delete("skills");
  tools.add("npx");
  expect((await confirm()).exitCode).toBe(3);
  const { output } = await invoke("--dry-run");
  const approval = (
    output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  const args = ["--yes", "--approve", approval];
  expect((await invoke(...args)).exitCode).toBe(3);
  expect(
    (await invoke(...args, "--trust-package", temporarySkillsPackage + "x"))
      .exitCode,
  ).toBe(2);
  expect(resolve).not.toHaveBeenCalled();
  expect(
    (await invoke(...args, "--trust-package", temporarySkillsPackage)).exitCode,
  ).toBe(0);
  expect(run.mock.calls[0]![0].command.arguments.slice(0, 3)).toEqual([
    "--yes",
    "skills@1.9.0",
    "add",
  ]);
});

it.each(["source", "catalog", "link"])(
  "rejects unsafe %s evidence before publication",
  async (fault) => {
    const { hook, file, confirm, env, lock, original } = await fixture();
    hook.mockImplementation(async (root, path) => {
      if (fault === "link")
        await symlink(
          env.workspace,
          join(path, "unsafe"),
          process.platform === "win32" ? "junction" : "dir",
        );
      if (fault === "catalog") await writeFile(file, "{}");
      if (fault === "source")
        await writeFile(
          join(root, "state", "skills", ".skill-lock.json"),
          "{}",
        );
    });
    expect((await confirm()).exitCode).not.toBe(0);
    expect(await readFile(lock, "utf8")).toBe(original);
    expect(await readdir(env.home)).toEqual([]);
  },
);
it("resolves standard Windows npm launchers through Node without shell interpolation", async () => {
  const { root } = await profile();
  for (const [tool, path] of [
    ["skills", "skills/bin/cli.mjs"],
    ["npx", "npm/bin/npx-cli.js"],
  ] as const) {
    const entry = join(root, "node_modules", path);
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(join(root, tool + ".cmd"), "do not execute");
    await writeFile(entry, "");
    expect(await windowsManagerCommand(tool, ["--version"], [root])).toEqual({
      executable: process.execPath,
      arguments: [entry, "--version"],
    });
  }
});

it("keeps replacement staging inside Git-ignored paths when only the lock and shared tree are ignored", async () => {
  const { env, lock, unrelated, invoke } = await fixture("project", [
    "universal",
  ]);
  await promisify(execFile)("git", ["init", "-q"], {
    cwd: env.workspace,
    env: env.environmentVariables,
  });
  await writeFile(
    join(env.workspace, ".gitignore"),
    ".agents/\nskills-lock.json\n",
  );
  const preview = await invoke("--dry-run");
  const id = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  expect((await invoke("--approve", id, "--yes")).exitCode).toBe(0);
  expect(JSON.parse(await readFile(lock, "utf8")).skills.other).toEqual(
    unrelated,
  );
  expect(await readdir(join(env.workspace, ".agents", "skills"))).toEqual([
    "lint",
  ]);
});

it("refuses a newly selected npx route when the approved Manager disappears during resolution", async () => {
  const { resolve, tools, confirm, run, lock, original } = await fixture();
  resolve.mockImplementation(async () => {
    tools.delete("skills");
    tools.add("npx");
    return commit;
  });
  expect((await confirm()).exitCode).toBe(3);
  expect(run).not.toHaveBeenCalled();
  expect(await readFile(lock, "utf8")).toBe(original);
});
it("keeps a dangling agent link from gaining access to the imported Skill", async () => {
  const { env, invoke, run } = await fixture("user", ["universal"]);
  const link = join(env.home, ".claude", "skills", "lint");
  await mkdir(dirname(link), { recursive: true });
  await symlink(
    join(env.home, ".agents", "skills", "lint"),
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  const preview = await invoke("--dry-run");
  const id = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  expect((await invoke("--yes", "--approve", id)).exitCode).not.toBe(0);
  expect(run).not.toHaveBeenCalled();
});

it("names the Skill and prints only one lookup and package approval across destinations", async () => {
  const { tools, invoke } = await fixture();
  tools.delete("skills");
  tools.add("npx");
  tools.add("claude");
  const preview = await invoke();
  expect(preview.exitCode).toBe(3);
  const text = formatCliOutput(preview.output, false);
  expect(text.match(/--approve lookup-/g)).toHaveLength(1);
  expect(text.match(/--trust-package/g)).toHaveLength(1);
  expect(text).toContain("lint from example/repo");
});

it("requests only the declared repository HEAD and refuses redirects", async () => {
  const request = vi.fn(async () => Response.json({ sha: commit }));
  vi.stubGlobal("fetch", request);
  try {
    expect(await resolveSkillRevision("example/tools")).toBe(commit);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "https://api.github.com/repos/example/tools/commits/HEAD",
      { redirect: "error", signal: expect.any(AbortSignal) },
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

async function terminalFixture(additional = false) {
  const test = await fixture("user", ["universal", "codex"]);
  const { file, deps } = test;
  if (additional) {
    const doc = JSON.parse(await readFile(file, "utf8"));
    doc.items.push({
      kind: "skill",
      name: "abc",
      source: { repository: "example/other" },
      targets: { user: ["universal"] },
    });
    await writeFile(file, JSON.stringify(doc));
  }
  const session = await openCatalogSession(file, deps, deps.execution);
  const controller = new TuiController({
    catalog: session,
    scan: vi.fn(),
    plan: vi.fn(),
    execute: vi.fn(),
  });
  const key = (name: string, ctrl = false) =>
    controller.dispatch(
      parseRawTuiAction(controller.state, ctrl ? "" : name, { name, ctrl }),
    );
  const frame = () => renderTui(controller.state, plainTuiTheme);
  const start = () => controller.start();
  const report = async () => {
    await controller.waitForImport();
    const state = controller.state;
    if (state.screen !== "catalog-review" || state.stage !== "report")
      throw new Error(frame());
    return state.report;
  };
  return { ...test, key, start, report, frame, controller };
}

it("reuses CLI approvals and effects, leaves unchecked Skills alone and refreshes on return", async () => {
  const cli = await fixture("user", ["universal", "codex"]);
  const baseline = await cli.confirm();
  const t = await terminalFixture(true);
  await t.start();
  await t.key("down");
  await t.key("space");
  await t.key("return");
  expect(t.frame()).not.toContain("abc");
  await t.key("y");
  expect(t.resolve).not.toHaveBeenCalled();
  await t.key("l");
  await t.key("escape");
  expect(t.controller.state).toMatchObject({ screen: "browse" });
  await t.key("return");
  await t.key("y");
  expect(t.controller.state).toMatchObject({
    stage: "review",
    approved: false,
  });
  await t.key("l");
  await t.key("y");
  expect((await t.report())?.results).toEqual(
    (baseline.output as { results: unknown }).results,
  );
  expect(await readFile(t.lock, "utf8")).toEqual(
    await readFile(cli.lock, "utf8"),
  );
  expect(t.run.mock.calls.map(([r]) => r.command)).toEqual(
    cli.run.mock.calls.map(([r]) => r.command),
  );
  expect(await readdir(join(t.env.home, ".agents", "skills"))).toEqual([
    "lint",
  ]);
  await t.key("escape");
  await t.key("a", true);
  await t.key("return");
  expect(t.frame()).toContain("abc");
  expect(t.frame()).not.toContain("lint");
});

it("requires fresh visible approval for lookup, package trust and installation", async () => {
  const t = await terminalFixture();
  t.tools.delete("skills");
  t.tools.add("npx");
  await t.start();
  await t.key("a", true);
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => {},
  });
  const output = Object.assign(new PassThrough(), {
    isTTY: true,
    rows: 30,
    columns: 100,
  });
  const tty = createNodeTuiTerminal(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
  );
  try {
    tty.render(t.controller.state);
    for (const sequence of ["\rlpy", "lpy", "py"]) {
      input.write(sequence);
      await t.controller.dispatch(await tty.readAction(t.controller.state));
      tty.render(t.controller.state);
      input.write("x");
      expect(await tty.readAction(t.controller.state)).toEqual({
        kind: "noop",
      });
    }
    expect(t.frame()).toContain("skills@1.9.0");
    expect(t.run).not.toHaveBeenCalled();
    await t.key("y");
    expect(await t.report()).toMatchObject({ verified: true });
  } finally {
    tty.close();
  }
});

it("adds universal to a named-only request for this run without changing scope or file", async () => {
  const t = await fixture("project", ["codex"]);
  t.tools.add("gemini");
  const initial = await readFile(t.file, "utf8");
  const controller = new TuiController({
    scan: vi.fn(),
    plan: vi.fn(),
    execute: vi.fn(),
    catalog: await openCatalogSession(t.file, t.deps, t.deps.execution),
  });
  const key = (name: string, ctrl = false) =>
    controller.dispatch(
      parseRawTuiAction(controller.state, name, { name, ctrl }),
    );
  await controller.start();
  await key("a", true);
  expect(controller.state).toMatchObject({ model: { selected: new Set() } });
  await key("t");
  await key("s");
  await key("1");
  expect(renderTui(controller.state, plainTuiTheme)).toContain("[x] universal");
  await key("return");
  await key("a", true);
  await key("return");
  expect(controller.state).toMatchObject({
    stage: "review",
    selected: [
      { scope: "project", target: "codex" },
      { scope: "project", target: "universal" },
    ],
  });
  await key("l");
  await key("y");
  await controller.waitForImport();
  expect(controller.state).toMatchObject({
    stage: "report",
    report: { verified: true },
  });
  expect(await readFile(t.file, "utf8")).toBe(initial);
  expect(await readdir(t.env.home)).toEqual([]);
});

it.each(["catalog", "destination", "cancel"])(
  "invalidates decisions on %s before publication",
  async (change) => {
    const t = await terminalFixture();
    await t.start();
    await t.key("a", true);
    await t.key("return");
    await t.key("l");
    if (change === "catalog")
      await writeFile(t.file, (await readFile(t.file, "utf8")) + "\n");
    if (change === "destination")
      await mkdir(join(t.env.home, ".agents", "skills", "lint"), {
        recursive: true,
      });
    await t.key("y");
    if (change === "cancel") await t.key("escape");
    const report = await t.report();
    expect(report?.verified).toBe(false);
    expect(report?.results[0]?.reason).toBe(
      change === "cancel" ? "cancelled" : change + "-changed",
    );
    expect(t.run).not.toHaveBeenCalled();
    expect(await readFile(t.lock, "utf8")).toBe(t.original);
  },
);

it("keeps independent checked work eligible after the first Skill fails", async () => {
  const t = await terminalFixture(true);
  await t.start();
  await t.key("a", true);
  await t.key("return");
  await t.key("l");
  await t.key("y");
  expect(await t.report()).toMatchObject({
    results: [
      { status: "failed" },
      { status: "completed" },
      { status: "completed" },
    ],
  });
  expect(t.frame()).toContain("installation failed");
});

it("leaves an existing disabled Codex copy and its native setting unchanged", async () => {
  const t = await fixture("user", ["universal"]);
  const doc = JSON.parse(await readFile(t.file, "utf8"));
  doc.items.push({
    kind: "skill",
    name: "other",
    source: { repository: "example/repo", directory: "skills/other" },
    targets: { user: ["codex"] },
  });
  await writeFile(t.file, JSON.stringify(doc));
  const path = join(t.env.home, ".agents", "skills", "other", "SKILL.md");
  const config = join(t.env.home, ".codex", "config.toml");
  const settings =
    "[[skills.config]]\npath = " + JSON.stringify(path) + "\nenabled = false\n";
  const content = "---\nname: other\ndescription: preserve\n---\n";
  for (const file of [path, config])
    await mkdir(dirname(file), { recursive: true });
  await writeFile(path, content);
  await writeFile(config, settings);
  const controller = new TuiController({
    catalog: await openCatalogSession(t.file, t.deps, t.deps.execution),
    scan: vi.fn(),
    plan: vi.fn(),
    execute: vi.fn(),
  });
  await controller.start();
  if (controller.state.screen !== "browse") throw new Error("No browser");
  expect(
    controller.state.inventory.installations.find(
      (i) => i.skill.name === "other",
    )?.harnessExposures,
  ).toContainEqual(
    expect.objectContaining({ harnessId: "codex", status: "disabled" }),
  );
  for (const kind of [
    "select-all-eligible",
    "select",
    "import-lookup",
    "confirm",
  ] as const)
    await controller.dispatch({ kind });
  await controller.waitForImport();
  expect(controller.state).toMatchObject({
    stage: "report",
    report: { results: [{ status: "completed", target: "universal" }] },
  });
  expect(await readFile(config, "utf8")).toBe(settings);
  expect(await readFile(path, "utf8")).toBe(content);
});

it("stops before the next independent action after cancellation", async () => {
  const t = await terminalFixture(true);
  await t.start();
  t.hook.mockImplementationOnce(async () => {
    await t.key("escape");
  });
  await t.key("a", true);
  await t.key("return");
  await t.key("l");
  await t.key("y");
  const report = await t.report();
  expect(report).toMatchObject({ cancelled: true });
  expect(report?.results.every((row) => row.reason === "cancelled")).toBe(true);
  expect(t.resolve).toHaveBeenCalledTimes(1);
  expect(await readFile(t.lock, "utf8")).toBe(t.original);
});

it("distinguishes a failed lookup from a stale plan", async () => {
  const t = await terminalFixture();
  t.resolve.mockRejectedValueOnce(new Error("private details"));
  await t.start();
  await t.key("a", true);
  await t.key("return");
  await t.key("l");
  await t.key("y");
  expect((await t.report())?.results[0]?.reason).toBe("lookup-failed");
  expect(t.frame()).toContain("GitHub revision lookup failed");
  expect(t.frame()).not.toContain("private details");
  expect(t.run).not.toHaveBeenCalled();
});

it("honors a full Skill commit pin and never substitutes HEAD", async () => {
  const t = await fixture("user", ["universal"]);
  const original = JSON.parse(await readFile(t.file, "utf8"));
  original.items[0].revision = { commit };
  await writeFile(t.file, JSON.stringify(original));
  const preview = await t.invoke("--dry-run");
  const id = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  expect((await t.invoke("--yes", "--approve", id)).exitCode).toBe(0);
  expect(t.resolve).not.toHaveBeenCalled();
  expect(t.run.mock.calls[1]![0].command.arguments[1]).toBe(
    "example/repo/skills/lint#" + commit,
  );
  expect((await t.invoke("--yes")).output).toMatchObject({
    results: [{ status: "unchanged" }],
  });
  original.items[0].revision = { commit: "b".repeat(40) };
  await writeFile(t.file, JSON.stringify(original));
  expect((await t.invoke("--yes")).output).toMatchObject({
    results: [{ reason: "unverified-pin" }],
  });
  expect(t.run).toHaveBeenCalledTimes(2);
});

it("holds same-scope reuse before a mixed-scope install if the new revision would drift", async () => {
  const t = await fixture("user", ["universal"]);
  expect((await t.confirm()).exitCode).toBe(0);
  const doc = JSON.parse(await readFile(t.file, "utf8"));
  doc.items[0].targets = { user: ["claude-code"], project: ["universal"] };
  await writeFile(t.file, JSON.stringify(doc));
  t.tools.add("claude");
  t.resolve.mockResolvedValue("b".repeat(40));
  const plan = await t.invoke("--dry-run");
  const actions = (plan.output as { actions: { approvals: string[] }[] })
    .actions;
  const id = actions
    .flatMap((a) => a.approvals)
    .find((a) => a.startsWith("lookup-"))!;
  const result = await t.invoke("--yes", "--approve", id);
  expect(result.output).toMatchObject({
    results: [
      { reason: "unsupported-upgrade" },
      { reason: "unsupported-upgrade" },
    ],
  });
  expect(await readdir(t.env.home)).toEqual([".agents"]);
  expect(await readdir(t.env.workspace)).toEqual([]);
});
