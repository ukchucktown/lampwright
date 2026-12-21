import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { createInventoryScanner } from "../../src/inventory/index.js";
import {
  createExecutionModule,
  type ExecutionProcessRequest,
} from "../../src/execution/index.js";
import {
  plan,
  planUpdate,
  planAvailability,
} from "../../src/planning/index.js";
import { type Inventory } from "../../src/model/index.js";
import { formatCliOutput } from "../../src/cli.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const environment = createIsolatedTestEnvironmentFixture();
async function put(path: string, data: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data));
}
const approved = { grants: [{ kind: "confirmation" as const }] };
async function setup(method: "install" | "import" = "install") {
  const env = await environment();
  const base = join(env.home, ".gemini", "config");
  const name = "example";
  const root = join(base, "plugins", name);
  const source = join(env.root, "upstream");
  const config = join(env.config, "lampwright", "antigravity-updates.json");
  const manifest =
    method === "import" ? ".claude-plugin/plugin.json" : "plugin.json";
  const now = () => new Date(0);
  const probe = vi.fn(async () => ({ exitCode: 1, stdout: "" }));
  const scanner = createInventoryScanner({
    environment: {
      homeDirectory: env.home,
      workspaceDirectory: env.workspace,
      stateDirectory: env.state,
      configDirectory: env.config,
      agentProcessEnvironment: { LOCALAPPDATA: env.state },
    },
    commandRunner: { run: probe },
    now,
    executablePresent: async (executable) =>
      executable === "agy" || executable === "git",
  });
  const scan = () => scanner.scan({});
  await put(join(root, "plugin.json"), { name, version: "1" });
  await put(join(source, manifest), { name, version: "2" });
  const settings = {
    plugins: { example: { enabled: false }, other: { enabled: true } },
    private: "do-not-display",
  };
  await put(join(base, "config.json"), settings);
  const binding = {
    name,
    method,
    source: { path: source },
    treeHash: (await scan()).plugins[0]!.antigravity!.treeHash,
  };
  const bind = (entry: unknown) =>
    put(config, { version: 1, plugins: [entry] });
  await bind(binding);
  const review = (snapshot: Inventory) =>
    planUpdate(snapshot, {
      target: { kind: "plugin", pluginBoundaryId: snapshot.plugins[0]!.id },
      force: false,
    });
  const success = { exitCode: 0, stdout: "owner-private", stderr: "" };
  const owner = async (request: ExecutionProcessRequest) => {
    const { command, cwd, environment: vars, isolatedEnvironment } = request;
    if (command.executable === "git") {
      expect(isolatedEnvironment).toBe(true);
      expect(vars?.GIT_ALLOW_PROTOCOL).toBe("https");
      await cp(source, join(cwd!, "repository"), { recursive: true });
      return success;
    }
    expect(command).toEqual({
      executable: "agy",
      arguments: [
        "plugin",
        method,
        "./input/example",
        ...(method === "import" ? ["--force"] : []),
      ],
    });
    const home = isolatedEnvironment ? vars!.HOME! : env.home;
    const dir = join(home, ".gemini", "config");
    const input = join(cwd!, command.arguments[2]!);
    const output = join(dir, "plugins", name);
    await cp(input, output, { recursive: true });
    if (method === "import")
      await cp(join(output, manifest), join(output, "plugin.json"));
    await put(join(dir, "import_manifest.json"), {
      imports: [
        {
          name,
          source: method === "install" ? "antigravity" : "claude-code",
          importedAt: now().toISOString(),
          components: ["skills"],
        },
      ],
    });
    return success;
  };
  function execute(
    run: (request: ExecutionProcessRequest) => Promise<typeof success>,
  ) {
    return createExecutionModule({
      scan,
      replan: plan,
      replanUpdate: planUpdate,
      now,
      stateRoot: join(env.state, "lampwright"),
      processRunner: { run },
      quarantine: { quarantine: vi.fn() } as never,
      inspectGitProtection: async () => ({ kind: "outside-worktree" }),
      auditWriter: { write: vi.fn() },
      updateAuditWriter: { write: vi.fn() },
      packageTrustStore: { isTrusted: vi.fn(), trust: vi.fn() },
    }).executeUpdate;
  }
  return {
    env,
    root,
    source,
    config,
    manifest,
    base,
    scan,
    probe,
    binding,
    settings,
    bind,
    review,
    owner,
    execute,
  };
}
describe("Antigravity Update", () => {
  it("plans each operation from the same Plugin with only its own effects", async () => {
    const f = await setup();
    const inventory = await f.scan();
    const target = {
      kind: "plugin" as const,
      pluginBoundaryId: inventory.plugins[0]!.id,
    };
    const config = join(f.base, "config.json");
    const imports = join(f.base, "import_manifest.json");
    const enable = planAvailability(inventory, [], {
      operation: "enable",
      targets: [target],
      force: false,
    });
    expect(enable.actions).toMatchObject([
      {
        kind: "native-control",
        mutations: [
          {
            path: config,
            operation: { kind: "antigravity-plugin-enabled", enabled: true },
          },
        ],
      },
    ]);
    const removal = plan(inventory, {
      kind: "targets",
      targets: [target],
      mode: "managed-first",
      force: false,
    });
    expect(removal.actions).toMatchObject([
      {
        kind: "managed-removal",
        effects: expect.arrayContaining([
          expect.objectContaining({ kind: "remove-path", path: f.root }),
          expect.objectContaining({ kind: "modify-path", path: config }),
          expect.objectContaining({ kind: "modify-path", path: imports }),
        ]),
      },
    ]);
    const action = removal.actions[0]!;
    if (action.kind !== "managed-removal")
      throw new Error("Expected managed removal");
    expect(action.effects).toHaveLength(3);
    const operation = f.review(inventory).actions[0]!.operation;
    expect(operation.effects).toMatchObject([
      { kind: "mutation-root", path: f.root, exists: true },
      { kind: "configuration-path", path: config, exists: true },
      { kind: "configuration-path", path: imports, exists: false },
      {
        kind: "configuration-path",
        path: operation.antigravity!.receiptPath,
        exists: false,
      },
    ]);
    const paths = action.effects.map((effect) => effect.path);
    for (const effect of operation.effects.filter((effect) =>
      paths.includes(effect.path),
    ))
      expect(effect.protection).toEqual(
        action.effects.find((other) => other.path === effect.path)?.protection,
      );
  });
  it("keeps interactive setup exclusive to Enable and registry safety exclusive to owner rewrites", async () => {
    const f = await setup();
    const mcp = join(f.root, "mcp_config.json");
    await put(mcp, {
      mcpServers: { example: { variables: [{ name: "TOKEN" }] } },
    });
    await f.bind({
      ...f.binding,
      treeHash: (await f.scan()).plugins[0]!.antigravity!.treeHash,
    });
    const inventory = await f.scan();
    const target = {
      kind: "plugin" as const,
      pluginBoundaryId: inventory.plugins[0]!.id,
    };
    const enable = (value: Inventory) =>
      planAvailability(value, [], {
        operation: "enable",
        targets: [target],
        force: false,
      });
    const remove = (value: Inventory) =>
      plan(value, {
        kind: "targets",
        targets: [target],
        mode: "managed-first",
        force: false,
      });
    expect(enable(inventory).actions).toEqual([]);
    expect(remove(inventory).actions).toHaveLength(1);
    expect(f.review(inventory).actions).toHaveLength(1);
    await rm(mcp);
    await f.bind(f.binding);
    await put(join(f.base, "import_manifest.json"), {
      unexpected: "private metadata",
    });
    const unsafe = await f.scan();
    expect(enable(unsafe).actions).toHaveLength(1);
    expect(remove(unsafe).actions).toEqual([]);
    expect(f.review(unsafe).actions).toEqual([]);
    expect(JSON.stringify(unsafe)).not.toContain("private metadata");
  });
  it.each(["install", "import"] as const)(
    "verifies a local %s and advances only its clean baseline",
    async (method) => {
      const f = await setup(method);
      const initial = f.review(await f.scan());
      expect(initial.blocks).toEqual([]);
      expect(f.probe).not.toHaveBeenCalled();
      expect(await readdir(f.env.state)).toEqual([]);
      expect(initial.actions[0]?.operation.network.kind).toBe("none");
      const run = vi.fn(f.owner);
      const execute = f.execute(run);
      const report = await execute(initial, approved);
      expect(report.targetResults[0]?.status).toBe("updated");
      expect(JSON.stringify(report)).not.toContain("owner-private");
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[0]![0].environment?.HOME).not.toBe(f.env.home);
      const next = f.review(await f.scan());
      expect(next.blocks).toEqual([]);
      expect((await execute(next, approved)).targetResults[0]?.status).toBe(
        "unchanged",
      );
      expect(
        JSON.parse(await readFile(join(f.base, "config.json"), "utf8")),
      ).toEqual(f.settings);
      await put(join(f.root, "notes.json"), { mine: true });
      expect(f.review(await f.scan()).blocks).toContainEqual(
        expect.objectContaining({ kind: "local-changes" }),
      );
    },
  );
  it("prevents a new interactive setup requirement from silently disabling the Plugin", async () => {
    const f = await setup();
    await rm(join(f.base, "config.json"));
    await put(join(f.source, "mcp_config.json"), {
      mcpServers: { example: { variables: [{ name: "TOKEN" }] } },
    });
    const run = vi.fn(f.owner);
    const result = await f.execute(run)(f.review(await f.scan()), approved);
    expect(result.targetResults[0]?.status).toBe("failed");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].isolatedEnvironment).toBe(true);
    expect((await f.scan()).plugins[0]!.version).toBe("1");
  });
  it("acquires a GitHub source only after approval and keeps the remote distinct from the local staging path", async () => {
    const f = await setup();
    await f.bind({ ...f.binding, source: { github: "acme/example" } });
    const review = f.review(await f.scan());
    const text = formatCliOutput({ kind: "update-plan", plan: review }, false);
    expect(text).toContain("https://github.com/acme/example.git");
    expect(text).toContain("private home");
    expect(text).not.toContain("do-not-display");
    const run = vi.fn(f.owner);
    await f.execute(run)(review, { grants: [] });
    expect(run).not.toHaveBeenCalled();
    expect(
      (await f.execute(run)(review, approved)).targetResults[0]?.status,
    ).toBe("updated");
    expect(
      run.mock.calls.map(([request]) => request.command.executable),
    ).toEqual(["git", "agy", "agy"]);
  });
  it("does not run the live owner for stale, linked, missing or ambiguous sources", async () => {
    const f = await setup();
    const review = f.review(await f.scan());
    const run = vi.fn(f.owner);
    await put(join(f.source, f.manifest), { name: "different" });
    expect((await f.execute(run)(review, approved)).status).toBe("blocked");
    expect(run).not.toHaveBeenCalled();
    expect(f.review(await f.scan()).actions).toEqual([]);
    await put(join(f.source, f.manifest), { name: f.binding.name });
    await symlink(
      f.root,
      join(f.source, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(f.review(await f.scan()).actions).toEqual([]);
    await put(f.config, { version: 1, plugins: [f.binding, f.binding] });
    expect(f.review(await f.scan()).actions).toEqual([]);
    for (const source of [
      { path: f.env.home },
      { path: f.root },
      { path: join(f.env.root, "absent") },
      { github: "https://secret@github.com/acme/example" },
      { github: "acme/example", subdirectory: "../escape" },
    ]) {
      await f.bind({ ...f.binding, source });
      const snapshot = await f.scan();
      expect(f.review(snapshot).actions).toEqual([]);
      expect(JSON.stringify(snapshot)).not.toContain("secret@");
    }
  });
  it.each([
    "stage",
    "owner",
    "content",
    "availability",
    "unrelated",
    "new-plugin",
  ])(
    "does not adopt an unverified result after %s failure",
    async (failure) => {
      const f = await setup();
      const review = f.review(await f.scan());
      const run = vi.fn(async (request: ExecutionProcessRequest) => {
        if (
          failure === "stage" ||
          (failure === "owner" && !request.isolatedEnvironment)
        )
          return { exitCode: 1, stdout: "", stderr: "owner-private" };
        const result = await f.owner(request);
        if (!request.isolatedEnvironment) {
          if (failure === "content") await put(join(f.root, "unexpected"), {});
          if (failure === "availability")
            await put(join(f.base, "config.json"), { plugins: {} });
          if (failure === "unrelated")
            await put(join(f.base, "config.json"), {
              ...f.settings,
              private: "changed",
            });
          if (failure === "new-plugin")
            await put(join(f.base, "plugins", "wrong", "plugin.json"), {
              name: "wrong",
            });
        }
        return result;
      });
      const report = await f.execute(run)(review, approved);
      expect(report.targetResults[0]?.status).not.toBe("updated");
      expect(JSON.stringify(report)).not.toContain("owner-private");
      if (failure === "stage") expect(run).toHaveBeenCalledTimes(1);
      expect(await readdir(f.env.state)).toEqual([]);
    },
  );
});
