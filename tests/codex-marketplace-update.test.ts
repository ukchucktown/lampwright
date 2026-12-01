import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";
import {
  planUpdate,
  createInventoryScanner,
  type InventoryCommandRunner,
} from "../src/index.js";
import { createIsolatedTestEnvironmentFixture } from "./support/isolated-test-environment-fixture.js";

const fixture = createIsolatedTestEnvironmentFixture();
const execute = promisify(execFile);

async function marketplaceFixture({
  autoCrlf = false,
  wholeRepository = false,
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
        env: env.environmentVariables,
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
  await git(env.root, "clone", "-q", url, clone);
  const revision = await git(clone, "rev-parse", "HEAD");
  await json(join(clone, ".codex-marketplace-install.json"), {
    source_type: "git",
    source: url,
    ref_name: null,
    sparse_paths: [],
    revision,
  });
  for (const name of plugins) {
    const installedSource =
      wholeRepository && name === plugin ? clone : join(clone, "plugins", name);
    await cp(installedSource, join(cache, name, "1.0.0"), { recursive: true });
  }
  const configText =
    `[marketplaces.diagram-design]\nsource_type = "git"\nsource = ${JSON.stringify(url)}\n` +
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
  it("recognizes an unmodified CRLF checkout and still detects edits", async () => {
    const { scan, clone } = await marketplaceFixture({ autoCrlf: true });
    expect(await readFile(join(clone, ".gitignore"), "utf8")).toBe(
      "ignored.txt\r\n",
    );
    expect((await scan())[0]!.update.kind).toBe("managed");
    await writeFile(join(clone, ".gitignore"), "my change\r\n");
    expect((await scan())[0]!.update.kind).toBe("unresolved");
  });

  it("matches the same marketplace and Plugin in native Codex and Claude records", async () => {
    const { scanner, clone, cache, config, configText, env, json, url, git } =
      await marketplaceFixture();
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
