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
      {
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
      },
    );
  const preview = await invoke("--dry-run");
  const approval = (
    preview.output as { actions: { approvals: string[] }[] }
  ).actions[0]!.approvals.find((id) => id.startsWith("lookup-"))!;
  const confirm = (...args: string[]) =>
    invoke("--approve", approval, "--yes", ...args);
  return {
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
