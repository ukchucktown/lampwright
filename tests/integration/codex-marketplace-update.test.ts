import { TuiController, currentEntries } from "../../src/tui/index.js";
import { browseActions } from "../../src/tui/browse-actions.js";
import {
  createCatalogExporter,
  parseCatalog,
} from "../../src/catalog/index.js";
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { planUpdate, plan } from "../../src/planning/index.js";
import {
  createExecutionModule,
  type ExecutionProcessRequest,
} from "../../src/execution/index.js";
import {
  createQuarantineModule,
  nodeQuarantineFileSystem,
} from "../../src/quarantine/index.js";
import {
  createInventoryScanner,
  type InventoryCommandRunner,
} from "../../src/inventory/index.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

import { formatCliOutput, runCli } from "../../src/cli.js";
import { effectGitBlock } from "../../src/update/marketplace.js";
import { hashSkillDirectory } from "../../src/inventory/content-hash.js";
import { inspectGitProtection } from "../../src/inventory/git-protection.js";

const fixture = createIsolatedTestEnvironmentFixture();
const execute = promisify(execFile);

async function marketplaceFixture({
  autoCrlf = false,
  wholeRepository = false,
  sparse = false,
  reftable = false,
} = {}) {
  const env = await fixture();
  if (autoCrlf)
    await writeFile(
      join(env.home, ".gitconfig"),
      "[core]\n  autocrlf = true\n",
    );
  const home = join(env.home, ".codex");
  const source = join(env.root, "source");
  const clone = join(home, ".tmp", "marketplaces", "diagram-design");
  const cache = join(home, "plugins", "cache", "diagram-design");
  const config = join(home, "config.toml");
  const plugin = "diagram-design";
  const url = pathToFileURL(source).href;
  const git = async (cwd: string, ...args: string[]) =>
    (
      await execute("git", ["-C", cwd, ...args], {
        env: {
          ...env.environmentVariables,
          ...(reftable ? { GIT_DEFAULT_REF_FORMAT: "reftable" } : {}),
        },
      })
    ).stdout.trim();
  const json = async (path: string, data: unknown) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(data));
  };
  const plugins = [plugin, "icons"];
  const sourceRoot = (name: string) =>
    wholeRepository && name === plugin ? source : join(source, "plugins", name);
  for (const name of plugins) {
    await json(join(sourceRoot(name), ".codex-plugin", "plugin.json"), {
      name,
      version: "1.0.0",
    });
  }
  await json(join(source, ".agents", "plugins", "marketplace.json"), {
    name: plugin,
    plugins: plugins.map((name) => ({
      name,
      source: {
        source: "local",
        path: wholeRepository && name === plugin ? "./" : "./plugins/" + name,
      },
    })),
  });
  await json(join(source, "docs", "outside.json"), { excluded: true });
  await writeFile(join(source, ".gitignore"), "ignored.txt\n");
  await git(source, "init", "-q", "-b", "main");
  await git(source, "add", ".");
  await git(
    source,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Fixture",
  );
  await mkdir(dirname(clone), { recursive: true });
  if (sparse) await git(source, "config", "uploadpack.allowFilter", "true");
  const sparsePaths = sparse ? [".agents", "./plugins/"] : [];
  await git(
    env.root,
    "clone",
    "-q",
    ...(sparse ? ["--filter=blob:none", "--no-checkout"] : []),
    url,
    clone,
  );
  if (sparse) {
    await git(clone, "sparse-checkout", "set", ...sparsePaths);
    await git(clone, "checkout", "-q", "HEAD");
  }
  const revision = await git(clone, "rev-parse", "HEAD");
  await json(join(clone, ".codex-marketplace-install.json"), {
    source_type: "git",
    source: url,
    ref_name: null,
    sparse_paths: sparsePaths,
    revision,
  });
  for (const name of plugins) {
    const installedSource =
      wholeRepository && name === plugin ? clone : join(clone, "plugins", name);
    await cp(installedSource, join(cache, name, "1.0.0"), { recursive: true });
  }
  const configText =
    `[marketplaces.diagram-design]\nsource_type = "git"\nsource = ${JSON.stringify(url)}\nsparse_paths = ${JSON.stringify(sparsePaths)}\n` +
    plugins
      .map(
        (name) =>
          `[plugins."${name}@diagram-design"]\nenabled = ${name === plugin}\n`,
      )
      .join("");
  await writeFile(config, configText);
  const runner: InventoryCommandRunner = {
    async run(command) {
      if (command.executable !== "git") return { exitCode: 1, stdout: "" };
      try {
        const { stdout } = await execute("git", [...command.arguments], {
          env: { ...env.environmentVariables, ...command.environment },
        });
        return { exitCode: 0, stdout };
      } catch {
        return { exitCode: 1, stdout: "" };
      }
    },
  };
  const scanner = createInventoryScanner({
    now: () => new Date(0),
    environment: { homeDirectory: env.home, workspaceDirectory: env.workspace },
    commandRunner: runner,
    executablePresent: async (executable) => executable === "codex",
  });
  const scan = async () =>
    (await scanner.scan({})).plugins.filter(
      (p) => p.adapterId === "codex.plugins",
    );
  return {
    scan,
    scanner,
    runner,
    source,
    clone,
    cache,
    git,
    config,
    configText,
    env,
    json,
    url,
  };
}

describe("Codex Git marketplace Update evidence", () => {
  it("identifies both installed copies and their single named native command, including a disabled sibling", async () => {
    const { scan, scanner, clone } = await marketplaceFixture();
    const plugins = await scan();
    expect(plugins).toHaveLength(2);
    expect(new Set(plugins.map((p) => p.marketplace?.id)).size).toBe(1);
    expect(new Set(plugins.map((p) => p.marketplace?.pluginKey)).size).toBe(2);
    const plan = planUpdate(await scanner.scan({}), {
      target: { kind: "plugin", pluginBoundaryId: plugins[0]!.id },
      force: false,
    });
    expect(plan.blocks).toEqual([]);
    expect(plan.actions).toHaveLength(1);
    expect(plan.verificationChecks).toHaveLength(2);
    for (const item of plugins) {
      expect(item.update).toMatchObject({
        kind: "managed",
        operation: {
          invocation: {
            command: {
              executable: "codex",
              arguments: [
                "plugin",
                "marketplace",
                "upgrade",
                "diagram-design",
                "--json",
              ],
            },
          },
          effects: expect.arrayContaining([
            {
              kind: "codex-marketplace-checkout",
              path: clone,
              exists: true,
              protection: expect.objectContaining({
                git: { kind: "protected", worktreeRoot: clone },
              }),
            },
          ]),
        },
      });
    }
    expect(
      plugins.find((p) => p.pluginId === "icons@diagram-design")?.availability
        .status,
    ).toBe("disabled");
  });
  it("blocks an Update that targets or can refresh a runtime-default Codex Plugin", async () => {
    const { scanner } = await marketplaceFixture();
    const ordinary = await scanner.scan({});
    const runtime = ordinary.plugins.find(
      (plugin) => plugin.availability.status === "disabled",
    )!;
    const custom = ordinary.plugins.find((plugin) => plugin.id !== runtime.id)!;
    const customSelector = `plugin:${custom.id}`;

    const ordinaryResult = await runCli(
      ["update", customSelector, "--dry-run"],
      { scan: async () => ordinary },
    );
    expect(ordinaryResult.exitCode).toBe(0);
    expect(ordinaryResult.output).toMatchObject({
      kind: "update-plan",
      plan: { blocks: [], actions: [{ kind: "managed-update" }] },
    });

    // Preserve the native command's real affected set, but mark one member as
    // supplying runtime content without its own Update authority.
    const inventory = {
      ...ordinary,
      plugins: ordinary.plugins.map((plugin) =>
        plugin === runtime
          ? {
              ...plugin,
              runtimeDefault: true,
              update: {
                kind: "unsupported" as const,
                reason: "agent runtime controls this Plugin",
              },
            }
          : plugin,
      ),
    };
    const executeUpdate = vi.fn();
    for (const selector of [
      `plugin:${runtime.id}`,
      `marketplace-plugin:${runtime.id}`,
      `marketplace:${runtime.marketplace!.id}`,
      customSelector,
    ]) {
      const result = await runCli(["update", selector, "--yes"], {
        scan: async () => inventory,
        executeUpdate,
      });
      expect(result.exitCode).toBe(3);
      expect(result.output).toMatchObject({
        kind: "update-plan",
        plan: {
          actions: [],
          blocks: expect.arrayContaining([
            expect.objectContaining({
              kind: "runtime-default-plugin",
              target: { kind: "plugin", pluginBoundaryId: runtime.id },
              overridable: false,
            }),
          ]),
        },
      });
    }
    expect(executeUpdate).not.toHaveBeenCalled();
  });

  it("requires the exact checkout directory and accepts equivalent Windows drive and separator spellings", async () => {
    const { scan } = await marketplaceFixture();
    const update = (await scan())[0]!.update;
    if (update.kind !== "managed")
      throw new Error("expected a managed upgrade");
    const checkout = update.operation.effects.find(
      (effect) => effect.kind === "codex-marketplace-checkout",
    )!;
    const check = (worktreeRoot: string) =>
      effectGitBlock(update.operation, checkout, {
        kind: "protected",
        worktreeRoot,
      });
    expect(check(checkout.path)).toBeNull();
    expect(
      check(checkout.path.replace("diagram-design", "Diagram-design")),
    ).toBeTruthy();
    if (process.platform === "win32") {
      const alternate = checkout.path
        .replace(/^[A-Za-z]:/, (drive) =>
          drive === drive.toUpperCase()
            ? drive.toLowerCase()
            : drive.toUpperCase(),
        )
        .replaceAll("\\", "/");
      expect(check(alternate)).toBeNull();
    }
  });

  it("excludes reserved root entries only when the filesystem recognizes their spelling", async () => {
    const { root } = await fixture();
    const dir = join(root, "hash");
    await mkdir(dir);
    const reserved = [".git", ".codex-marketplace-install.json"];
    const original = await hashSkillDirectory(dir, reserved);
    await mkdir(join(dir, ".Git"));
    await writeFile(join(dir, ".Git", "HEAD"), "metadata");
    await writeFile(join(dir, ".Codex-Marketplace-Install.JSON"), "metadata");
    const recognizesAlias = await lstat(join(dir, ".git"))
      .then(() => true)
      .catch(() => false);
    expect((await hashSkillDirectory(dir, reserved)) === original).toBe(
      recognizesAlias,
    );
    await mkdir(join(dir, "nested"));
    const before = await hashSkillDirectory(dir, reserved);
    await writeFile(join(dir, "nested", ".git"), "owned Plugin content");
    expect(await hashSkillDirectory(dir, reserved)).not.toBe(before);
  });

  it("blocks custom per-worktree config and duplicate origin URLs", async () => {
    const { scan, clone, git, url } = await marketplaceFixture();
    await git(clone, "config", "extensions.worktreeConfig", "true");
    await git(clone, "config", "--worktree", "example.localnote", "keep me");
    expect((await scan())[0]!.update).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("worktree configuration"),
    });
    await rm(join(clone, ".git", "config.worktree"));
    await git(clone, "config", "--add", "remote.origin.url", url);
    expect((await scan())[0]!.update).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("origin"),
    });
  });

  it.each([false, true])(
    "preserves local tags after Git packs refs (reftable requested: %s)",
    async (reftable) => {
      const { scan, clone, git } = await marketplaceFixture({ reftable });
      expect((await scan())[0]!.update.kind).toBe("managed");
      expect(await git(clone, "rev-parse", "--show-ref-format")).toBe(
        reftable ? "reftable" : "files",
      );
      await git(
        clone,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "tag",
        "-a",
        "local-note",
        "-m",
        "private release note",
      );
      await git(clone, "pack-refs", "--all");
      expect((await scan())[0]!.update).toMatchObject({
        kind: "unresolved",
        reason: expect.stringContaining("tag"),
      });
    },
  );

  it("admits a verified sparse clone and rejects changes to its patterns or skip-worktree flags", async () => {
    const { scan, clone, git } = await marketplaceFixture({ sparse: true });
    const patterns = join(clone, ".git", "info", "sparse-checkout");
    const recorded = await readFile(patterns, "utf8");
    expect((await scan())[0]!.update).toMatchObject({ kind: "managed" });
    await git(clone, "sparse-checkout", "reapply", "--sparse-index");
    expect((await scan())[0]!.update.kind).toBe("managed");
    await git(clone, "config", "--worktree", "example.localnote", "keep me");
    expect((await scan())[0]!.update).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("worktree configuration"),
    });
    await git(clone, "config", "--worktree", "--unset", "example.localnote");
    await writeFile(patterns, recorded + "/docs/\n");
    expect((await scan())[0]!.update.kind).toBe("unresolved");
    await writeFile(patterns, recorded);
    await git(clone, "update-index", "--skip-worktree", ".gitignore");
    expect((await scan())[0]!.update.kind).toBe("unresolved");
  });

  it("recognizes an unmodified CRLF checkout and still detects edits", async () => {
    const { scan, clone } = await marketplaceFixture({ autoCrlf: true });
    expect(await readFile(join(clone, ".gitignore"), "utf8")).toBe(
      "ignored.txt\r\n",
    );
    expect((await scan())[0]!.update.kind).toBe("managed");
    await writeFile(join(clone, ".gitignore"), "my change\r\n");
    expect((await scan())[0]!.update.kind).toBe("unresolved");
  });

  async function crossOwnerFixture() {
    const {
      runner,
      source,
      clone,
      cache,
      config,
      configText,
      env,
      json,
      url,
      git,
    } = await marketplaceFixture();
    const scanner = createInventoryScanner({
      now: () => new Date(0),
      environment: {
        homeDirectory: env.home,
        workspaceDirectory: env.workspace,
        configDirectory: env.config,
        stateDirectory: env.state,
        agentProcessEnvironment: { LOCALAPPDATA: env.state },
      },
      executablePresent: async () => true,
      commandRunner: {
        run: async (command) =>
          command.executable === "claude"
            ? { exitCode: 0, stdout: "2.1.224 (Claude Code)\n" }
            : runner.run(command),
      },
    });
    const origin = "https://github.com/example/diagram-design.git";
    await git(clone, "remote", "set-url", "origin", origin);
    await writeFile(config, configText.replace(url, origin));
    const metadata = join(clone, ".codex-marketplace-install.json");
    await writeFile(
      metadata,
      (await readFile(metadata, "utf8")).replace(url, origin),
    );
    const claude = join(env.home, ".claude", "plugins");
    const marketplace = join(claude, "marketplaces", "design");
    const installed = join(
      claude,
      "cache",
      "design",
      "diagram-design",
      "1.0.0",
    );
    await cp(join(cache, "diagram-design", "1.0.0"), installed, {
      recursive: true,
    });
    await json(join(installed, ".claude-plugin", "plugin.json"), {
      name: "diagram-design",
      version: "1.0.0",
    });
    await mkdir(join(marketplace, "plugins", "diagram-design"), {
      recursive: true,
    });
    await json(join(marketplace, ".claude-plugin", "marketplace.json"), {
      name: "design",
      plugins: [{ name: "diagram-design", source: "./plugins/diagram-design" }],
    });
    await json(join(claude, "installed_plugins.json"), {
      version: 2,
      plugins: {
        "diagram-design@design": [
          { scope: "user", version: "1.0.0", installPath: installed },
        ],
      },
    });
    const known = join(claude, "known_marketplaces.json");
    const register = async (repo: string) =>
      json(known, {
        design: {
          source: { source: "github", repo },
          installLocation: marketplace,
        },
      });
    await register("example/diagram-design");
    return {
      scanner,
      source,
      config,
      configText,
      env,
      json,
      url,
      register,
      known,
      marketplace,
      origin,
      runner,
    };
  }
  it("executes the selected Antigravity mirror plus Claude and all affected Codex copies", async () => {
    const { env, scanner, json, runner } = await crossOwnerFixture();
    const scan = () => scanner.scan({});
    const name = "diagram-design";
    const copy = (await scan()).plugins.find(
      (item) => item.pluginId === name + "@design",
    )!;
    const base = join(env.home, ".gemini", "config");
    const root = join(base, "plugins", name);
    const upstream = join(env.root, "mirror");
    await json(join(root, "plugin.json"), { name, version: "1" });
    await json(join(upstream, "plugin.json"), { name, version: "2" });
    const path = join(env.config, "lampwright", "antigravity-updates.json");
    const binding = {
      name,
      source: { path: upstream },
      method: "install",
      treeHash: await hashSkillDirectory(root),
      marketplace: {
        id: copy.marketplace!.id,
        pluginKey: copy.marketplace!.pluginKey,
      },
    };
    await json(path, { version: 1, plugins: [binding] });
    const inventory = await scan();
    const target = {
      kind: "marketplace-plugin" as const,
      pluginBoundaryId: copy.id,
    };
    const getPlan = async () =>
      planUpdate(await scan(), { target, force: false });
    const review = await getPlan();
    expect(review.blocks).toEqual([]);
    expect(review.actions).toHaveLength(3);
    expect(review.verificationChecks).toHaveLength(4);
    const text = formatCliOutput({ kind: "update-plan", plan: review }, false);
    expect(text).toContain(upstream);
    expect(text).toContain("icons@diagram-design");
    const now = () => new Date(0);
    const calls: string[] = [];
    const execution = createExecutionModule({
      scan,
      replan: plan,
      replanUpdate: planUpdate,
      now,
      stateRoot: join(env.state, "lampwright"),
      quarantine: createQuarantineModule({
        stateRoot: env.state,
        now,
        createId: () => "unused",
        fileSystem: nodeQuarantineFileSystem,
      }),
      processRunner: {
        async run({ command, cwd, environment, isolatedEnvironment }) {
          if (!isolatedEnvironment) calls.push(command.executable);
          if (command.executable === "agy") {
            const dir = isolatedEnvironment
              ? join(environment!.HOME!, ".gemini", "config")
              : base;
            await cp(join(cwd!, "input", name), join(dir, "plugins", name), {
              recursive: true,
            });
            await json(join(dir, "import_manifest.json"), {
              imports: [
                {
                  name,
                  source: "antigravity",
                  importedAt: now().toISOString(),
                  components: ["skills"],
                },
              ],
            });
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
      inspectGitProtection: (path, type) =>
        inspectGitProtection(path, type?.kind === "directory", runner),
      auditWriter: { write: vi.fn() },
      updateAuditWriter: { write: vi.fn() },
      packageTrustStore: { isTrusted: vi.fn(), trust: vi.fn() },
    });
    const report = await execution.executeUpdate(review, {
      grants: [{ kind: "confirmation" }],
    });
    expect(calls.sort()).toEqual(["agy", "claude", "codex"]);
    expect(report.pluginResults?.map((item) => item.status).sort()).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "updated",
    ]);
    const direct = planUpdate(inventory, {
      target: {
        kind: "plugin",
        pluginBoundaryId: inventory.plugins.find(
          (plugin) => plugin.antigravity,
        )!.id,
      },
      force: false,
    });
    expect(direct.actions).toHaveLength(1);
    await json(join(root, "notes"), {});
    expect((await getPlan()).actions).toEqual([]);
    await rm(root, { recursive: true });
    expect((await getPlan()).actions).toEqual([]);
    await json(path, { version: 1, plugins: [binding, binding] });
    expect((await getPlan()).actions).toEqual([]);
  });
  it("matches the same marketplace and Plugin in native Codex and Claude records", async () => {
    const {
      scanner,
      source,
      config,
      configText,
      json,
      url,
      register,
      known,
      marketplace,
      origin,
    } = await crossOwnerFixture();
    const readCopies = async () =>
      (await scanner.scan({})).plugins.filter((p) =>
        p.pluginId.startsWith("diagram-design@"),
      );
    const copies = await readCopies();
    expect(copies).toHaveLength(2);
    expect(copies[0]!.marketplace?.pluginKey).toEqual(expect.any(String));
    expect(copies[0]!.marketplace?.pluginKey).toBe(
      copies[1]!.marketplace?.pluginKey,
    );
    await writeFile(
      config,
      configText
        .replace('source_type = "git"', 'source_type = "local"')
        .replace(JSON.stringify(url), JSON.stringify(source)),
    );
    await json(known, {
      design: {
        source: { source: "directory", path: source },
        installLocation: marketplace,
      },
    });
    const local = await readCopies();
    expect(local.map((copy) => copy.marketplace?.pluginKey)).toEqual([
      expect.any(String),
      local[0]!.marketplace!.pluginKey,
    ]);
    expect(local.every((copy) => copy.update.kind !== "managed")).toBe(true);
    await writeFile(config, configText.replace(url, origin));
    await register("other/diagram-design");
    const unrelated = await readCopies();
    expect(unrelated[0]!.marketplace!.id).not.toBe(
      unrelated[1]!.marketplace!.id,
    );
  });

  it("blocks the market if a configured sibling has no installed boundary", async () => {
    const { scan, config, configText } = await marketplaceFixture();
    await writeFile(
      config,
      configText + '[plugins."absent@diagram-design"]\nenabled = true\n',
    );
    expect((await scan()).map((p) => p.update)).toEqual(
      Array(2).fill({
        kind: "unresolved",
        reason: expect.stringContaining("no verified installed boundary"),
      }),
    );
  });
  it("blocks local edits, ignored files, unpublished branches and an unexpected origin", async () => {
    const { scan, clone, git } = await marketplaceFixture();
    const reason = async () => (await scan())[0]?.update;
    const tracked = join(clone, ".gitignore");
    const original = await readFile(tracked);
    await writeFile(tracked, "local work");
    expect(await reason()).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("local changes"),
    });
    await writeFile(tracked, original);
    await writeFile(join(clone, "ignored.txt"), "notes");
    expect(await reason()).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("local changes"),
    });
    await rm(join(clone, "ignored.txt"));
    await git(clone, "branch", "local-work");
    expect(await reason()).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("local references"),
    });
    await git(clone, "branch", "-d", "local-work");
    await git(
      clone,
      "remote",
      "set-url",
      "origin",
      "https://example.invalid/other.git",
    );
    expect(await reason()).toMatchObject({
      kind: "unresolved",
      reason: expect.stringContaining("recorded origin"),
    });
  });
  it("reviews a whole-repository installation and blocks its siblings if the installed copy has local work", async () => {
    const { scanner, clone, cache } = await marketplaceFixture({
      wholeRepository: true,
    });
    const installed = join(cache, "diagram-design", "1.0.0");
    async function review() {
      const inventory = await scanner.scan({});
      const sibling = inventory.plugins.find(
        (p) => p.pluginId === "icons@diagram-design",
      )!;
      return planUpdate(inventory, {
        target: { kind: "plugin", pluginBoundaryId: sibling.id },
        force: false,
      });
    }
    const clean = await review();
    expect(clean.blocks).toEqual([]);
    expect(clean.actions).toHaveLength(1);
    expect(
      clean.actions[0]!.operation.effects.filter(
        (e) => e.kind === "codex-marketplace-checkout",
      )
        .map((e) => e.path)
        .sort(),
    ).toEqual([clone, installed].sort());
    await writeFile(join(installed, "ignored.txt"), "local notes");
    const dirty = await review();
    expect(dirty.actions).toEqual([]);
    expect(dirty.blocks).toContainEqual(
      expect.objectContaining({
        reason: expect.stringContaining("ignored.txt"),
      }),
    );
    expect(await readFile(join(installed, "ignored.txt"), "utf8")).toBe(
      "local notes",
    );
  });
  it("blocks an unrelated Git checkout inside a version directory", async () => {
    const { scan, cache, git } = await marketplaceFixture();
    const nested = join(cache, "icons", "1.0.0", "other");
    await mkdir(nested);
    await git(nested, "init", "-q");
    expect(
      (await scan()).find((p) => p.pluginId === "icons@diagram-design")?.update,
    ).toMatchObject({ kind: "unresolved" });
  });
});

describe("Whole-repository Codex marketplace review and execution", () => {
  async function reviewedFixture() {
    const setup = await marketplaceFixture({ wholeRepository: true });
    const scan = () => setup.scanner.scan({});
    const inventory = await scan();
    const plugin = inventory.plugins.find(
      (plugin) => plugin.pluginId === "diagram-design@diagram-design",
    )!;
    const review = planUpdate(inventory, {
      target: { kind: "plugin", pluginBoundaryId: plugin.id },
      force: false,
    });
    expect(review.blocks).toEqual([]);
    expect(review.actions).toHaveLength(1);
    const now = () => new Date(0);
    const executeOwner = (
      run: (
        request: ExecutionProcessRequest,
      ) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
    ) => {
      const execution = createExecutionModule({
        scan,
        replan: plan,
        replanUpdate: planUpdate,
        processRunner: { run },
        inspectGitProtection: (path, type) =>
          inspectGitProtection(path, type?.kind === "directory", setup.runner),
        now,
        stateRoot: setup.env.state,
        quarantine: createQuarantineModule({
          stateRoot: setup.env.state,
          createId: () => "unused",
          now,
          fileSystem: nodeQuarantineFileSystem,
        }),
        auditWriter: { write: vi.fn() },
        updateAuditWriter: { write: vi.fn() },
        packageTrustStore: {
          isTrusted: vi.fn(async () => false),
          trust: vi.fn(),
        },
      });
      return execution.executeUpdate(review, {
        grants: [{ kind: "confirmation" }],
      });
    };
    return { ...setup, inventory, plugin, review, executeOwner };
  }

  it.each([
    "cloud-config-bundle-cache.json",
    "Cloud-Config-Bundle-Cache.JSON",
    "Managed-Config-Override.JSON",
  ])(
    "blocks both copies when %s can supply unreviewed Plugins",
    async (filename) => {
      const { scanner, config, json, plugin } = await reviewedFixture();
      const dir = dirname(config);
      await json(join(dir, filename), {});
      const canonical = filename
        .replace(/^managed-config-/i, "managed-config-")
        .replace(/\.json$/i, ".json");
      const recognized = await lstat(
        join(
          dir,
          filename.startsWith("Cloud")
            ? "cloud-config-bundle-cache.json"
            : canonical,
        ),
      )
        .then(() => true)
        .catch(() => false);
      const inventory = await scanner.scan({});
      const review = planUpdate(inventory, {
        target: { kind: "plugin", pluginBoundaryId: plugin.id },
        force: false,
      });
      if (!recognized) {
        expect(review.blocks).toEqual([]);
        return;
      }
      expect(review.actions).toEqual([]);
      for (const copy of inventory.plugins)
        expect(review.blocks).toContainEqual(
          expect.objectContaining({
            target: { kind: "plugin", pluginBoundaryId: copy.id },
            reason: expect.stringContaining(
              "managed configuration can supply additional marketplace Plugins",
            ),
          }),
        );
    },
  );

  it("shows each copy's Owner, current revision, and verification under its own name while disclosing the command once", async () => {
    const { inventory, plugin } = await reviewedFixture();
    const output = await runCli(
      ["update", `plugin:${plugin.id}`, "--dry-run"],
      { scan: async () => inventory },
    );
    expect(output.exitCode).toBe(0);
    const text = formatCliOutput(output.output, false);
    expect(
      text.match(/Owner invocation: codex plugin marketplace upgrade/g),
    ).toHaveLength(1);
    const sections = text.split("- Plugin: ").slice(1);
    expect(sections).toHaveLength(inventory.plugins.length);
    for (const copy of inventory.plugins) {
      if (copy.update.kind !== "managed")
        throw new Error("expected managed copy");
      const revision = copy.update.operation.currentRevision[0];
      if (revision.kind !== "content-hash")
        throw new Error("expected a cache digest");
      const section = sections.find((section) =>
        section.startsWith(copy.pluginId + " ·"),
      )!;
      expect(section).toContain(`Owner: Plugin ${copy.pluginId}`);
      expect(section).toContain(
        `content digest ${revision.digest.digest} at ${revision.path}`,
      );
      expect(section).toContain(`owner-state-present ${copy.pluginId}`);
      expect(section).toContain(`revision-content-hash ${revision.path}`);
    }
  });

  it("rejects a reviewed plan when local work appears in the installed checkout", async () => {
    const { cache, executeOwner } = await reviewedFixture();
    const notes = join(cache, "diagram-design", "1.0.0", "ignored.txt");
    await writeFile(notes, "my notes");
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const report = await executeOwner(run);
    expect(report.status).toBe("blocked");
    expect(run).not.toHaveBeenCalled();
    expect(report.pluginResults?.map((result) => result.status)).toEqual([
      "blocked",
      "blocked",
    ]);
    expect(await readFile(notes, "utf8")).toBe("my notes");
  });

  it("executes one approved upgrade and rescans the refreshed checkout and the unchanged disabled sibling", async () => {
    const {
      cache,
      clone,
      config,
      configText,
      git,
      source,
      env,
      json,
      url,
      executeOwner,
    } = await reviewedFixture();
    const manifest = join(".codex-plugin", "plugin.json");
    await json(join(source, manifest), {
      name: "diagram-design",
      version: "2.0.0",
    });
    await git(source, "add", manifest);
    await git(
      source,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "Update the Plugin",
    );
    const run = vi.fn(async (request: ExecutionProcessRequest) => {
      expect(request.command).toEqual({
        executable: "codex",
        arguments: [
          "plugin",
          "marketplace",
          "upgrade",
          "diagram-design",
          "--json",
        ],
      });
      // Simulate the Owner replacing its clone from the fixture's local Git origin.
      await rm(clone, { recursive: true });
      await git(env.root, "clone", "-q", url, clone);
      await json(join(clone, ".codex-marketplace-install.json"), {
        source_type: "git",
        source: url,
        ref_name: null,
        sparse_paths: [],
        revision: await git(clone, "rev-parse", "HEAD"),
      });
      await cp(clone, join(cache, "diagram-design", "2.0.0"), {
        recursive: true,
      });
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const report = await executeOwner(run);
    expect(run).toHaveBeenCalledOnce();
    expect(report.actionResults).toMatchObject([{ status: "succeeded" }]);
    expect(report.status).toBe("succeeded");
    expect(report.pluginResults).toHaveLength(2);
    expect(report.pluginResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pluginId: "diagram-design@diagram-design",
          status: "updated",
          agents: ["codex"],
        }),
        expect.objectContaining({
          pluginId: "icons@diagram-design",
          status: "unchanged",
          agents: ["codex"],
        }),
      ]),
    );
    expect(await readFile(config, "utf8")).toBe(configText);
  });
});

describe("Direct Codex Plugins in a shared local marketplace", () => {
  // Exercise the order where an ordinary removal changes the next clone's configuration.
  const ordinaryFirst: typeof plan = (inventory, intent) => {
    const review = plan(inventory, intent);
    const direct = (a: (typeof review.actions)[number]) =>
      Number(a.kind === "managed-removal" && !!a.codexClone);
    return {
      ...review,
      actions: [...review.actions].sort((a, b) => direct(a) - direct(b)),
    };
  };
  async function setup() {
    const { env, git, json, scanner, config, runner } =
      await marketplaceFixture();
    const root = join(
      env.home,
      ".claude",
      "plugins",
      "marketplaces",
      "direct-skills",
    );
    const catalog = join(root, ".claude-plugin", "marketplace.json");
    const names = ["pstack", "mattpocock-skills"];
    const urls = [
      "https://github.com/backnotprop/pstack.git",
      "https://github.com/mattpocock/skills.git",
    ];
    const plugins = names.map((name, i) => ({
      name,
      source: { source: "url", url: urls[i], ref: "main" },
    }));
    await json(catalog, { name: "direct-skills", plugins });
    const header =
      '[marketplaces.direct-skills]\nsource_type = "local"\nsource = ' +
      JSON.stringify(root) +
      "\n";
    const tables = names.map(
      (name) => '[plugins."' + name + '@direct-skills"]\nenabled = true\n',
    );
    await writeFile(config, header + tables.join(""));
    const source = (name: string) => join(env.root, "direct", name);
    const cache = (name: string) =>
      join(
        env.home,
        ".codex",
        "plugins",
        "cache",
        "direct-skills",
        name,
        "1.0.0",
      );
    for (const [i, name] of names.entries()) {
      const dir = source(name);
      await json(join(dir, i === 0 ? "" : ".claude-plugin", "plugin.json"), {
        name,
        version: "1.0.0",
        ...(i === 0
          ? {
              $schema:
                "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            }
          : {}),
      });
      await git(dir, "init", "-q", "-b", "main");
      await git(dir, "add", ".");
      await git(
        dir,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "Initial",
      );
      await git(dir, "tag", "published");
      await git(env.root, "clone", "--no-local", dir, cache(name));
      await git(cache(name), "remote", "set-url", "origin", urls[i]!);
    }
    const scan = () => scanner.scan({});
    const inventory = await scan();
    const selected = inventory.plugins.find(
      (p) => p.pluginId === "pstack@direct-skills",
    )!;
    const target = { kind: "plugin" as const, pluginBoundaryId: selected.id };
    const update = async () =>
      planUpdate(await scan(), { target, force: true });
    const remove = async () =>
      plan(await scan(), {
        kind: "targets",
        targets: [target],
        mode: "managed-first",
        force: false,
      });
    const now = () => new Date(0);
    const owner = vi.fn(async (args: readonly string[]) => {
      if (args[1] === "remove") {
        await rm(dirname(cache("pstack")), { recursive: true });
        await writeFile(config, header + tables[1]);
      }
      return 0;
    });
    const execution = createExecutionModule({
      scan,
      replan: ordinaryFirst,
      replanUpdate: planUpdate,
      now,
      stateRoot: env.state,
      quarantine: createQuarantineModule({
        stateRoot: env.state,
        now,
        createId: () => "unused",
        fileSystem: nodeQuarantineFileSystem,
      }),
      processRunner: {
        async run({ command, cwd }) {
          if (command.executable === "git") {
            const args = command.arguments.map((arg) => {
              const name = names[urls.indexOf(arg)];
              if (name) return pathToFileURL(source(name)).href;
              if (arg.includes("://"))
                throw new Error("Unexpected network URL in an isolated test");
              return arg;
            });
            return {
              exitCode: 0,
              stdout: await git(cwd!, ...args),
              stderr: "",
            };
          }
          expect(command.executable).toBe("codex");
          return {
            exitCode: await owner(command.arguments),
            stdout: "",
            stderr: "",
          };
        },
      },
      inspectGitProtection: (path, type) =>
        inspectGitProtection(path, type?.kind === "directory", runner),
      auditWriter: { write: vi.fn() },
      updateAuditWriter: { write: vi.fn() },
      packageTrustStore: { isTrusted: vi.fn(), trust: vi.fn() },
    });
    return {
      inventory,
      source,
      env,
      runner,
      root,
      execution,
      owner,
      git,
      cache,
      update,
      remove,
      config,
      catalog,
      scan,
      header,
      tables,
      plugins,
      json,
    };
  }
  const approved = { grants: [{ kind: "confirmation" as const }] };
  async function threeOwnerInventory() {
    const { env, runner, root, json, inventory } = await setup();
    const name = "pstack";
    const copy = inventory.plugins.find(
      (p) => p.pluginId === "pstack@direct-skills",
    )!;
    const claude = join(env.home, ".claude", "plugins");
    const installed = join(claude, "cache", "direct-skills", name, "1.0.0");
    await json(join(installed, ".claude-plugin", "plugin.json"), {
      name,
      version: "1.0.0",
    });
    await json(join(claude, "installed_plugins.json"), {
      version: 2,
      plugins: {
        [copy.pluginId]: [
          { scope: "user", version: "1.0.0", installPath: installed },
        ],
      },
    });
    await json(join(claude, "known_marketplaces.json"), {
      "direct-skills": {
        source: { source: "directory", path: root },
        installLocation: root,
      },
    });
    const agy = join(env.home, ".gemini", "config", "plugins", name);
    await json(join(agy, "plugin.json"), { name, version: "1" });
    await json(join(env.config, "lampwright", "antigravity-updates.json"), {
      version: 1,
      plugins: [
        {
          name,
          method: "install",
          source: { github: "backnotprop/pstack" },
          treeHash: await hashSkillDirectory(agy),
          marketplace: {
            id: copy.marketplace!.id,
            pluginKey: copy.marketplace!.pluginKey,
          },
        },
      ],
    });
    const scanner = createInventoryScanner({
      now: () => new Date(0),
      environment: {
        homeDirectory: env.home,
        workspaceDirectory: env.workspace,
        configDirectory: env.config,
        stateDirectory: env.state,
        agentProcessEnvironment: { LOCALAPPDATA: env.state },
      },
      executablePresent: async () => true,
      commandRunner: {
        run: async (cmd) =>
          cmd.executable === "claude"
            ? { exitCode: 0, stdout: "2.1.224 (Claude Code)\n" }
            : runner.run(cmd),
      },
    });
    return { copy, inventory: await scanner.scan({}) };
  }
  it("exports whole and individual Plugin assignments with the entry source", async () => {
    const { inventory, copy } = await threeOwnerInventory();
    async function select(selector: string, disabled = false) {
      const result = await runCli(
        ["export", "--select", selector, "--out", "-"],
        {
          scan: async () =>
            disabled
              ? {
                  ...inventory,
                  plugins: inventory.plugins.map((p) => ({
                    ...p,
                    availability: {
                      ...p.availability,
                      status: "disabled" as const,
                    },
                  })),
                }
              : inventory,
        },
      );
      expect(result.exitCode, JSON.stringify(result.output)).toBe(0);
      return parseCatalog(String(result.output)).items;
    }
    const parent = await select("marketplace-plugin:" + copy.id);
    expect(await select("marketplace-plugin:" + copy.id, true)).toEqual(parent);
    expect(parent).toEqual([
      {
        kind: "plugin",
        name: "pstack",
        source: {
          repository: "backnotprop/pstack",
          marketplace: "direct-skills",
        },
        targets: { user: ["antigravity", "claude-code", "codex"] },
      },
    ]);
    expect(await select("plugin:" + copy.id)).toEqual([
      { ...parent[0], targets: { user: ["codex"] } },
    ]);
    expect(await select("marketplace:" + copy.marketplace!.id)).toHaveLength(2);
  }, 30000);

  it("keeps parent and copy exports distinct without widening removal or disable permissions", async () => {
    const { inventory, copy } = await threeOwnerInventory();
    for (const onlyCodex of [false, true]) {
      const scan = async () => ({
        ...inventory,
        plugins: inventory.plugins.map((p) =>
          onlyCodex && p.id !== copy.id
            ? {
                ...p,
                availability: {
                  ...p.availability,
                  status: "disabled" as const,
                },
              }
            : p,
        ),
      });
      const exporter = createCatalogExporter({
        scan,
        runner: { run: async () => ({ exitCode: 1, stdout: "" }) },
      });
      const controller = new TuiController({
        scan,
        plan,
        execute: vi.fn(),
        exporter,
      });
      await controller.start();
      function browse() {
        const state = controller.state;
        if (state.screen !== "browse") throw new Error("expected browse");
        return state;
      }
      await controller.dispatch({
        kind: "point-section",
        index: browse().model.sections.findIndex(
          (s) => s.key === "marketplace:" + copy.marketplace!.id,
        ),
      });
      const parent = currentEntries(browse().model).findIndex(
        (r) =>
          r.rowKind === "marketplace-plugin" && r.name.startsWith("pstack"),
      );
      expect(parent).toBeGreaterThanOrEqual(0);
      await controller.dispatch({ kind: "point-entry", index: parent });
      async function verify(selector: string) {
        await controller.dispatch({ kind: "toggle-select" });
        const before = browse();
        const authorities = browseActions(before);
        const cli = await runCli(
          ["export", "--select", selector, "--out", "-"],
          { scan },
        );
        expect(cli.exitCode).toBe(0);
        await controller.dispatch({ kind: "export-review" });
        expect(controller.state).toMatchObject({
          screen: "catalog-export",
          preview: { yaml: cli.output },
        });
        await controller.dispatch({ kind: "export-mode" });
        await controller.dispatch({ kind: "cancel" });
        expect(browse()).toEqual(before);
        expect(browseActions(browse())).toEqual(authorities);
        await controller.dispatch({ kind: "clear-selection" });
      }
      await verify("marketplace-plugin:" + copy.id);
      await controller.dispatch({ kind: "select" });
      const child = currentEntries(browse().model).findIndex(
        (r) => r.key === "plugin:" + copy.id,
      );
      expect(child).toBeGreaterThanOrEqual(0);
      await controller.dispatch({ kind: "point-entry", index: child });
      await verify("plugin:" + copy.id);
    }
  }, 30000);
  it("reviews all three owners without the neighboring Plugin", async () => {
    const { inventory, copy } = await threeOwnerInventory();
    const review = planUpdate(inventory, {
      target: { kind: "marketplace-plugin", pluginBoundaryId: copy.id },
      force: false,
    });
    expect(review.blocks).toEqual([]);
    expect(review.actions).toHaveLength(3);
    expect(review.verificationChecks).toHaveLength(3);
  }, 30000);
  it("reviews each source separately and executes only the selected native commands", async () => {
    const {
      inventory,
      execution,
      owner,
      update,
      remove,
      scan,
      source,
      cache,
      git,
    } = await setup();
    for (const p of inventory.plugins.filter((p) =>
      p.pluginId.endsWith("@direct-skills"),
    )) {
      const review = planUpdate(inventory, {
        target: { kind: "marketplace-plugin", pluginBoundaryId: p.id },
        force: false,
      });
      expect(review.blocks).toEqual([]);
      expect(review.actions).toHaveLength(1);
      expect(review.verificationChecks).toHaveLength(1);
      expect(review.actions[0]?.operation.invocation).toMatchObject({
        command: { arguments: ["plugin", "add", p.pluginId, "--json"] },
      });
    }
    const upstream = source("pstack");
    await writeFile(join(upstream, "new.txt"), "upstream");
    await git(upstream, "add", ".");
    await git(
      upstream,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "Change contents",
    );
    owner.mockImplementationOnce(async () => {
      const installed = cache("pstack");
      const origin = await git(installed, "remote", "get-url", "origin");
      await rm(installed, { recursive: true });
      await git(upstream, "clone", "--no-local", upstream, installed);
      await git(installed, "remote", "set-url", "origin", origin);
      return 0;
    });
    const result = await execution.executeUpdate(await update(), approved);
    expect(result.pluginResults?.[0]?.status).toBe("updated");
    expect(result.actionResults[0]).toMatchObject({ status: "succeeded" });
    const removal = await remove();
    expect(removal.blocks).toEqual([]);
    const report = await execution.execute(removal, approved);
    expect(report.actionResults[0]).toMatchObject({ status: "succeeded" });
    expect(owner.mock.calls.flat()).toEqual([
      ["plugin", "add", "pstack@direct-skills", "--json"],
      ["plugin", "remove", "pstack@direct-skills", "--json"],
    ]);
    expect(
      (await scan()).plugins.some(
        (p) => p.pluginId === "mattpocock-skills@direct-skills",
      ),
    ).toBe(true);
  }, 30000);
  it("rejects disabled copies, stale plans, local files and ambiguous catalogs", async () => {
    const {
      execution,
      owner,
      update,
      remove,
      config,
      header,
      tables,
      cache,
      json,
      catalog,
      plugins,
    } = await setup();
    const review = await update();
    await writeFile(config, header + tables.join("").replace("true", "false"));
    expect((await update()).actions).toEqual([]);
    await execution.executeUpdate(review, approved);
    await writeFile(config, header + tables.join(""));
    await writeFile(join(cache("pstack"), "draft"), "local");
    expect((await remove()).actions).toEqual([]);
    expect((await update()).actions).toEqual([]);
    await rm(join(cache("pstack"), "draft"));
    await json(catalog, {
      name: "direct-skills",
      plugins: [...plugins, plugins[0]],
    });
    expect((await update()).actions).toEqual([]);
    expect(owner).not.toHaveBeenCalled();
  }, 30000);
  it.each(["verified", "unrelated edit", "failed command", "stale"])(
    "tracks the shared configuration across ordinary and direct removals (%s)",
    async (scenario) => {
      const {
        config,
        header,
        tables,
        cache,
        env,
        owner,
        json,
        scan,
        execution,
      } = await setup();
      const ordinary = join(
        env.home,
        ".codex",
        "plugins",
        "cache",
        "local",
        "ordinary",
      );
      await json(join(ordinary, "1.0.0", ".codex-plugin", "plugin.json"), {
        name: "ordinary",
        version: "1.0.0",
      });
      const settings =
        '[other]\nwhen=2025-01-01\nlarge=9007199254740993\n"__proto__"="original"\n';
      const remaining = settings + header;
      const first = remaining + tables[0];
      const original = first + '[plugins."ordinary@local"]\nenabled=true\n';
      await writeFile(config, original);
      const inventory = await scan();
      const review = ordinaryFirst(inventory, {
        kind: "targets",
        mode: "managed-first",
        force: false,
        targets: inventory.plugins.map((p) => ({
          kind: "plugin" as const,
          pluginBoundaryId: p.id,
        })),
      });
      expect(review.blocks).toEqual([]);
      expect(review.actions).toHaveLength(2);
      expect(review.actions[0]).toMatchObject({
        owner: { pluginId: "ordinary@local" },
      });
      if (scenario === "stale")
        await writeFile(config, original.replace("original", "changed"));
      owner.mockImplementation(async (args) => {
        const initial = args[2] === "ordinary@local";
        await rm(initial ? ordinary : dirname(cache("pstack")), {
          recursive: true,
        });
        await writeFile(
          config,
          initial
            ? scenario === "unrelated edit"
              ? first.replace("original", "changed")
              : first
            : remaining,
        );
        return scenario === "failed command" ? 1 : 0;
      });
      const result = await execution.execute(review, approved);
      if (scenario === "verified") {
        expect(result.actionResults.map((r) => r.status)).toEqual([
          "succeeded",
          "succeeded",
        ]);
        expect(await readFile(config, "utf8")).toBe(remaining);
      } else {
        expect(owner).toHaveBeenCalledTimes(scenario === "stale" ? 0 : 1);
        expect(result.actionResults.some((r) => r.status === "succeeded")).toBe(
          false,
        );
      }
    },
    30000,
  );
  it.each(["marketplace", "settings", "selected"])(
    "rejects unexpected %s changes to the Codex configuration",
    async (scenario) => {
      const {
        config,
        header,
        tables,
        owner,
        cache,
        remove,
        update,
        execution,
      } = await setup();
      const settings = "model = 'original'\n";
      await writeFile(config, settings + header + tables.join(""));
      owner.mockImplementationOnce(async () => {
        if (scenario === "marketplace") {
          await rm(dirname(cache("pstack")), { recursive: true });
          await writeFile(config, settings + tables[1]);
        } else {
          const original = settings + header + tables.join("");
          await writeFile(
            config,
            scenario === "settings"
              ? original.replace("original", "changed")
              : original.replace(
                  "enabled = true",
                  "enabled = true\nother = true",
                ),
          );
        }
        return 0;
      });
      const result =
        scenario === "marketplace"
          ? await execution.execute(await remove(), approved)
          : await execution.executeUpdate(await update(), approved);
      expect(result.actionResults[0]).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("settings outside") },
      });
    },
    30000,
  );
  it("rejects a clean local commit even if the local tracking branch points to it", async () => {
    const { cache, git, owner, execution, update } = await setup();
    const installed = cache("pstack");
    const unpublished = await git(
      installed,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      "HEAD^{tree}",
      "-p",
      "HEAD",
      "-m",
      "Unpublished",
    );
    await git(installed, "update-ref", "HEAD", unpublished);
    await git(installed, "update-ref", "refs/remotes/origin/main", "HEAD");
    const review = await update();
    expect(review.blocks).toEqual([]);
    const result = await execution.executeUpdate(review, approved);
    expect(result.actionResults[0]?.status).toBe("failed");
    expect(owner).not.toHaveBeenCalled();
  }, 30000);
  it("blocks unpublished tags and detects a failed native command", async () => {
    const { git, cache, owner, execution, update, remove } = await setup();
    owner.mockResolvedValueOnce(1);
    expect(
      (await execution.executeUpdate(await update(), approved)).actionResults[0]
        ?.status,
    ).toBe("failed");
    await git(cache("pstack"), "tag", "local");
    expect(
      (await execution.execute(await remove(), approved)).actionResults[0]
        ?.status,
    ).toBe("failed");
    expect(owner).toHaveBeenCalledTimes(1);
  }, 30000);
});
