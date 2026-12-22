import { pluginSource } from "../../src/execution/catalog-github.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  cp,
  readFile,
  writeFile,
  appendFile,
  access,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  openCatalogSession,
  type CatalogExecution,
  type CatalogPreviewDependencies,
} from "../../src/catalog/index.js";
import { importCommand } from "../../src/catalog-import-cli.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { systemCommandRunner } from "../../src/inventory/process.js";
import { TuiController, parseLineTuiAction } from "../../src/tui/index.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const profile = createIsolatedTestEnvironmentFixture();
const key = "review@team";
const url = "https://github.com/org/review.git";
const manifest = { name: "review", version: "1.0.0", description: "Fixture" };
async function write(file: string, content: unknown) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

async function fixture(mixed = false, layout = "codex", agy = false) {
  const env = await profile();
  const codex = join(env.home, ".codex");
  const config = join(codex, "config.toml");
  const cache = join(codex, "plugins", "cache", "team", "review", "1.0.0");
  const claude = join(env.home, ".claude", "plugins");
  const market = join(claude, "marketplaces", "team");
  const definition = join(market, ".claude-plugin", "marketplace.json");
  const source = join(env.root, "source");
  const git = async (cwd: string, ...args: string[]) =>
    (
      await promisify(execFile)("git", args, {
        cwd,
        env: env.environmentVariables,
      })
    ).stdout.trim();
  const rootManifest = {
    ...manifest,
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  };
  if (layout === "codex" || layout === "pin")
    await write(join(source, ".codex-plugin", "plugin.json"), manifest);
  if (layout === "root") await write(join(source, "plugin.json"), rootManifest);
  if (mixed || layout === "claude")
    await write(join(source, ".claude-plugin", "plugin.json"), manifest);
  await write(
    join(source, "skills", "lint", "SKILL.md"),
    "---\nname: lint\ndescription: test\n---\n",
  );
  await git(source, "init", "-q", "-b", "main");
  await git(source, "add", ".");
  await git(
    source,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Fixture",
  );
  const sha = await git(source, "rev-parse", "HEAD");
  if (layout === "pin") {
    await write(join(source, "later.txt"), "only on main");
    await git(source, "add", ".");
    await git(
      source,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "Later",
    );
  }
  const file = join(env.root, "catalog.yaml");
  await write(file, {
    schemaVersion: 1,
    items: [
      {
        kind: "plugin",
        name: "review",
        source: { repository: "org/review", marketplace: "team" },
        ...(layout === "pin" ? { revision: { commit: sha } } : {}),
        targets: {
          user: mixed
            ? ["codex", "claude-code", ...(agy ? ["antigravity"] : [])]
            : ["codex"],
        },
      },
    ],
  });
  const commands: string[] = [];
  const fault = {
    fail: false,
    dirty: false,
    edit: false,
    stale: false,
    wrong: false,
    wrongName: false,
  };
  const execution: CatalogExecution = {
    resolve: async () => sha,
    pluginSource: async () => ({
      manifest:
        mixed || layout === "claude"
          ? { ...manifest, name: fault.wrongName ? "other" : "review" }
          : null,
      root:
        layout === "root"
          ? { ...rootManifest, name: fault.wrongName ? "other" : "review" }
          : null,
      codex: layout === "codex" || layout === "pin" ? manifest : null,
      resources: [],
      main: true,
    }),
    addAgent: vi.fn(),
    process: {
      async run({ command, environment, cwd, isolatedEnvironment }) {
        const args = command.arguments;
        const result = (reply: unknown) => ({
          exitCode: 0,
          stdout: JSON.stringify(reply),
          stderr: "",
        });
        commands.push([command.executable, ...args].join(" "));
        if (command.executable === "git") {
          if (args[0] === "clone")
            await cp(source, join(cwd!, "repository"), { recursive: true });
          return {
            ...result({}),
            stdout: args.includes("rev-parse") ? sha : url,
          };
        }
        if (command.executable === "agy") {
          const base = join(
            isolatedEnvironment ? environment!.HOME! : env.home,
            ".gemini",
            "config",
          );
          const destination = join(base, "plugins", "review");
          await cp(args[2]!, destination, { recursive: true });
          await write(join(destination, "plugin.json"), manifest);
          await write(join(base, "import_manifest.json"), {
            imports: [
              {
                name: "review",
                source: "claude-code",
                components: ["skills"],
                importedAt: new Date(0).toISOString(),
              },
            ],
          });
          return result({});
        }
        if (command.executable === "claude") {
          const settings = join(env.home, ".claude", "settings.json");
          const source = { source: "directory", path: market };
          const extras = { extraKnownMarketplaces: { team: { source } } };
          if (args[1] === "marketplace") {
            await write(join(claude, "known_marketplaces.json"), {
              team: { source, installLocation: market },
            });
            await write(settings, extras);
          } else {
            const installPath = join(
              claude,
              "cache",
              "team",
              "review",
              "1.0.0",
            );
            await write(
              join(installPath, ".claude-plugin", "plugin.json"),
              manifest,
            );
            await write(join(claude, "installed_plugins.json"), {
              version: 2,
              plugins: {
                [key]: [
                  {
                    scope: "user",
                    installPath,
                    version: "1.0.0",
                    gitCommitSha: sha,
                  },
                ],
              },
            });
            await write(settings, {
              ...extras,
              enabledPlugins: { [key]: true },
            });
          }
          return result({});
        }
        expect(environment?.CODEX_HOME).toBe(codex);
        await access(codex);
        if (args[1] === "marketplace") {
          expect(args).toEqual([
            "plugin",
            "marketplace",
            "add",
            market,
            "--json",
          ]);
          await appendFile(
            config,
            '\n[marketplaces.team]\nsource_type = "local"\nsource = ' +
              JSON.stringify(market) +
              "\n",
          );
          if (fault.edit)
            await appendFile(
              config,
              '[plugins."neighbor@team"]\nenabled = true\n',
            );
          return result({
            marketplaceName: "team",
            installedRoot: market,
            alreadyAdded: false,
          });
        }
        expect(args).toEqual(["plugin", "add", key, "--json"]);
        if (fault.fail) return { exitCode: 1, stdout: "", stderr: "" };
        await mkdir(dirname(cache), { recursive: true });
        await git(env.root, "clone", "--no-local", "-q", source, cache);
        await git(
          cache,
          "remote",
          "set-url",
          "origin",
          fault.wrong ? "https://github.com/org/wrong.git" : url,
        );
        if (layout === "pin") await git(cache, "checkout", "--detach", sha);
        if (fault.dirty) await write(join(cache, "local.md"), "local");
        if (fault.stale) {
          await write(join(cache, "behind.md"), "revision");
          await git(cache, "add", ".");
          await git(
            cache,
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "Mismatch",
          );
        }
        await appendFile(config, '\n[plugins."review@team"]\nenabled = true\n');
        return result({
          name: "review",
          pluginId: key,
          installedPath: cache,
          version: "1.0.0",
          marketplaceName: "team",
          authPolicy: "ON_INSTALL",
        });
      },
    },
  };
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
    configDirectory: env.config,
    stateDirectory: env.state,
    lampwrightConfigDirectory: join(env.config, "lampwright"),
  };
  const executablePresent = async (name: string) =>
    name === "codex" || name === "claude" || (agy && name === "agy");
  const deps: CatalogPreviewDependencies & { execution: CatalogExecution } = {
    execution,
    environment,
    runner: systemCommandRunner,
    executablePresent,
    listDisabled: async () => [],
    scan: (_, commandRunner) =>
      createInventoryScanner({
        environment,
        commandRunner,
        executablePresent,
        now: () => new Date(0),
      }).scan({}),
  };
  const invoke = (...args: string[]) =>
    importCommand(["import", file, "--all", ...args], deps);
  const apply = async (...args: string[]) => {
    const p = await invoke("--dry-run", ...args);
    const ids = (
      p.output as { actions: { approvals: string[] }[] }
    ).actions.flatMap((a) => a.approvals.filter((id) => id !== "confirmation"));
    return invoke(
      "--yes",
      ...args,
      ...[...new Set(ids)].flatMap((id) => ["--approve", id]),
    );
  };
  const controller = new TuiController({
    catalog: await openCatalogSession(file, deps, execution),
    scan: vi.fn(),
    plan: vi.fn(),
    execute: vi.fn(),
  });
  return {
    env,
    sha,
    config,
    cache,
    market,
    definition,
    claude,
    commands,
    apply,
    controller,
    fault,
  };
}

it("uses the same definition for both agents and preserves local edits and disabled Codex settings on repeat", async () => {
  const t = await fixture(true);
  await write(t.config, '[plugins."sibling@team"]\nenabled = false\n');
  const first = await t.apply();
  expect(first.output).toMatchObject({
    verified: true,
    results: [{ status: "completed" }, { status: "completed" }],
  });
  const before = await readFile(t.definition, "utf8");
  const config = (await readFile(t.config, "utf8")).replace(
    "enabled = true",
    "enabled = false",
  );
  await writeFile(t.config, config);
  await write(join(t.cache, "changes.md"), "local edits");
  await t.apply("--target", "codex");
  expect(t.commands).toHaveLength(4);
  expect(await readFile(t.config, "utf8")).toBe(config);
  expect(await readFile(t.definition, "utf8")).toBe(before);
  expect(await readFile(join(t.cache, "changes.md"), "utf8")).toBe(
    "local edits",
  );
}, 30000);

it("retries a Codex-only transfer in the browser without repeating registration or touching Claude", async () => {
  const t = await fixture();
  t.fault.fail = true;
  expect((await t.apply()).exitCode).toBe(1);
  const before = await readFile(t.definition, "utf8");
  t.fault.fail = false;
  await t.controller.start();
  for (const line of ["all", "", "l", "a", "y"])
    await t.controller.dispatch(parseLineTuiAction(t.controller.state, line));
  await t.controller.waitForImport();
  expect(t.controller.state).toMatchObject({
    stage: "report",
    report: { verified: true },
  });
  expect(t.commands).toHaveLength(3);
  expect(await readFile(t.definition, "utf8")).toBe(before);
  await expect(
    access(join(t.claude, "known_marketplaces.json")),
  ).rejects.toThrow();
  expect((await t.apply()).exitCode).toBe(0);
  expect(t.commands).toHaveLength(3);
}, 30000);
it.each(["wrong", "dirty", "stale", "edit"] as const)(
  "refuses unverified Codex effects for %s evidence",
  async (kind) => {
    const t = await fixture();
    t.fault[kind] = true;
    const result = await t.apply();
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatchObject({
      results: [{ status: "unresolved" }],
    });
    if (kind === "edit") expect(t.commands).toHaveLength(1);
  },
  30000,
);

it("never extends a Claude remote marketplace cache even when Codex has no registration", async () => {
  const t = await fixture();
  const doc = { name: "team", plugins: [] };
  await write(t.definition, doc);
  await write(join(t.claude, "known_marketplaces.json"), {
    team: {
      source: { source: "github", repo: "org/remote" },
      installLocation: t.market,
    },
  });
  expect((await t.apply()).output).toMatchObject({
    results: [{ status: "blocked", reason: "remote-marketplace" }],
  });
  expect(t.commands).toEqual([]);
  expect(JSON.parse(await readFile(t.definition, "utf8"))).toEqual(doc);
  await expect(access(t.config)).rejects.toThrow();
});

it("selects only Codex and keeps the existing disabled Claude copy and registration byte-identical", async () => {
  const t = await fixture(true);
  expect((await t.apply("--target", "claude-code")).exitCode).toBe(0);
  const settings = join(dirname(t.claude), "settings.json");
  const value = JSON.parse(await readFile(settings, "utf8"));
  value.enabledPlugins[key] = false;
  await write(settings, value);
  const files = [
    settings,
    t.definition,
    join(t.claude, "installed_plugins.json"),
    join(t.claude, "known_marketplaces.json"),
    join(
      t.claude,
      "cache",
      "team",
      "review",
      "1.0.0",
      ".claude-plugin",
      "plugin.json",
    ),
  ];
  const snapshot = () =>
    Promise.all(files.map((file) => readFile(file, "utf8")));
  const before = await snapshot();
  expect((await t.apply("--target", "codex")).exitCode).toBe(0);
  expect(await snapshot()).toEqual(before);
  expect(
    t.commands.slice(2).every((command) => command.startsWith("codex plugin ")),
  ).toBe(true);
}, 30000);

it("accepts a Codex-only manifest without Claude metadata or standalone Skills", async () => {
  const sha = "a".repeat(40);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes(".claude-plugin/"))
        return new Response(null, { status: 404 });
      if (url.includes(".codex-plugin/")) return Response.json(manifest);
      if (url.endsWith("/main")) return Response.json({ sha });
      return Response.json({
        sha,
        truncated: false,
        tree: [{ type: "blob", path: ".codex-plugin/plugin.json", sha }],
      });
    }),
  );
  try {
    expect(await pluginSource("org/review", sha, "codex")).toMatchObject({
      codex: manifest,
      manifest: null,
      main: true,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["root", "claude"])(
  "verifies names and versions for a %s manifest without a Codex manifest",
  async (layout) => {
    const t = await fixture(false, layout);
    t.fault.wrongName = true;
    expect((await t.apply()).output).toMatchObject({
      results: [{ reason: "plugin-name-mismatch" }],
    });
    expect(t.commands).toEqual([]);
    t.fault.wrongName = false;
    expect((await t.apply()).output).toMatchObject({ verified: true });
  },
  30000,
);

it("shares an Antigravity-first definition with Claude and Codex and performs no repeat operations", async () => {
  const t = await fixture(true, "codex", true);
  const result = await t.apply();
  expect(result.output).toMatchObject({
    verified: true,
    results: [
      { target: "antigravity", status: "completed" },
      { target: "claude-code", status: "completed" },
      { target: "codex", status: "completed" },
    ],
  });
  expect(
    t.commands
      .filter((command) => command.includes("marketplace add"))
      .map((command) => command.split(" ")[0]),
  ).toEqual(["claude", "codex"]);
  const calls = [...t.commands];
  expect((await t.apply()).output).toMatchObject({
    actions: [],
    verified: true,
  });
  expect(t.commands).toEqual(calls);
}, 30000);

it("verifies a detached Codex commit without granting Update authority or advancing it on repeat", async () => {
  const t = await fixture(false, "pin");
  const result = await t.apply();
  expect(result.output).toMatchObject({
    verified: true,
    results: [{ status: "completed", commit: t.sha }],
  });
  expect(
    JSON.parse(await readFile(t.definition, "utf8")).plugins[0].source,
  ).toEqual({ source: "url", url, sha: t.sha });
  expect((await t.apply()).output).toMatchObject({
    actions: [],
    results: [{ status: "unchanged" }],
  });
  expect(t.commands).toHaveLength(2);
}, 30000);
