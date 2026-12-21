import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  createExecutionModule,
  type ExecutionProcessRequest,
} from "../../src/execution/index.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import {
  plan,
  planAvailability,
  planUpdate,
} from "../../src/planning/index.js";
import { type Inventory } from "../../src/model/index.js";
import { inspectGitProtection } from "../../src/inventory/git-protection.js";
import { systemCommandRunner } from "../../src/inventory/process.js";
import { effectGitBlock } from "../../src/update/marketplace.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const fixture = createIsolatedTestEnvironmentFixture();
const exec = promisify(execFile);
async function put(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

async function cloneFixture(autoCrlf = false) {
  const env = await fixture();
  if (autoCrlf)
    await writeFile(
      join(env.home, ".gitconfig"),
      "[core]\n  autocrlf = true\n",
    );
  const base = join(env.home, ".gemini", "config");
  const root = join(base, "plugins", "example");
  const repo = join(env.root, "published");
  const origin = "https://github.com/acme/example.git";
  const registry = join(base, "import_manifest.json");
  const config = join(env.config, "lampwright", "antigravity-updates.json");
  const now = () => new Date(0);
  const git = async (cwd: string, ...args: string[]) =>
    (
      await exec("git", args, { cwd, env: env.environmentVariables })
    ).stdout.trim();
  const commit = async (version: string) => {
    await put(join(repo, "plugin.json"), { name: "example", version });
    await git(repo, "add", ".");
    await git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      version,
    );
    return git(repo, "rev-parse", "HEAD");
  };
  await mkdir(repo);
  await git(repo, "init", "-q", "-b", "main");
  await writeFile(join(repo, ".gitignore"), "*.local\n");
  const first = await commit("1");
  const clone = async (destination: string, initial = false) => {
    await git(
      env.root,
      // Production clones the staged source without user or system Git settings.
      ...(initial ? [] : ["-c", "core.autocrlf=false"]),
      "clone",
      "-q",
      ...(initial ? ["--depth=1"] : ["--single-branch", "--no-tags"]),
      pathToFileURL(repo).href,
      destination,
    );
    await git(destination, "remote", "set-url", "origin", origin);
  };
  await clone(root, true);
  if (autoCrlf) {
    const tracked = join(root, ".gitignore");
    expect(await readFile(tracked, "utf8")).toBe("*.local\r\n");
    // A copied checkout must pass a content check, independent of index timestamps.
    await utimes(tracked, new Date(0), new Date(0));
  }
  const record = {
    imports: [
      {
        name: "example",
        source: "antigravity",
        importedAt: now().toISOString(),
        components: ["skills"],
      },
    ],
  };
  await put(registry, record);
  const scanner = createInventoryScanner({
    now,
    environment: {
      homeDirectory: env.home,
      workspaceDirectory: env.workspace,
      configDirectory: env.config,
      stateDirectory: env.state,
      agentProcessEnvironment: { LOCALAPPDATA: env.state },
    },
    commandRunner: {
      run(command) {
        if (command.isolatedEnvironment)
          return systemCommandRunner.run(command);
        return systemCommandRunner.run({
          ...command,
          isolatedEnvironment: true,
          environment: {
            ...Object.fromEntries(
              Object.entries(env.environmentVariables).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
              ),
            ),
            ...command.environment,
          },
        });
      },
    },
    executablePresent: async () => true,
  });
  const scan = () => scanner.scan({});
  const unbound = await scan();
  const plugin = unbound.plugins[0]!;
  expect(
    plugin.antigravity?.checkout?.head,
    JSON.stringify(plugin.update),
  ).toBe(first);
  const target = { kind: "plugin" as const, pluginBoundaryId: plugin.id };
  const binding = {
    name: "example",
    method: "install",
    source: { github: "acme/example" },
    treeHash: plugin.antigravity?.treeHash,
  };
  await put(config, { version: 1, plugins: [binding] });
  const review = (inventory: Inventory) =>
    planUpdate(inventory, { target, force: false });
  const execute = (
    run: (
      request: ExecutionProcessRequest,
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
  ) =>
    createExecutionModule({
      scan,
      replan: plan,
      replanUpdate: planUpdate,
      now,
      stateRoot: join(env.state, "lampwright"),
      processRunner: { run },
      quarantine: { quarantine: vi.fn() } as never,
      inspectGitProtection: (path, artifact) =>
        inspectGitProtection(
          path,
          artifact?.kind === "directory",
          systemCommandRunner,
        ),
      auditWriter: { write: vi.fn() },
      updateAuditWriter: { write: vi.fn() },
      packageTrustStore: { isTrusted: vi.fn(), trust: vi.fn() },
    }).executeUpdate;
  const owner = async (request: ExecutionProcessRequest) => {
    const { command, cwd, environment, isolatedEnvironment } = request;
    if (command.executable === "git") {
      expect(isolatedEnvironment).toBe(true);
      if (command.arguments[0] === "clone") {
        expect(command.arguments).toEqual([
          "clone",
          "--single-branch",
          "--no-tags",
          "--no-recurse-submodules",
          "--",
          origin,
          "./input/example",
        ]);
        await clone(join(cwd!, "input", "example"));
      } else {
        const result = await exec("git", [...command.arguments], {
          cwd: cwd!,
          env: environment!,
        }).catch(() => null);
        return {
          exitCode: result ? 0 : 1,
          stdout: result?.stdout ?? "",
          stderr: "",
        };
      }
    } else {
      expect(command).toEqual({
        executable: "agy",
        arguments: ["plugin", "install", "./input/example"],
      });
      const destination = isolatedEnvironment
        ? join(environment!.HOME!, ".gemini", "config")
        : base;
      const path = join(destination, "plugins", "example");
      if (!isolatedEnvironment) await rm(path, { recursive: true });
      await cp(join(cwd!, "input", "example"), path, { recursive: true });
      await put(join(destination, "import_manifest.json"), record);
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  return {
    root,
    config,
    registry,
    commit,
    git,
    scan,
    unbound,
    review,
    execute,
    owner,
    binding,
    target,
    first,
  };
}

describe("Antigravity user Plugin Git clones", () => {
  it("exposes a clean hash but permits only the approved published Update", async () => {
    const f = await cloneFixture();
    expect(f.review(f.unbound).actions).toEqual([]);
    const current = await f.scan();
    expect(
      plan(current, {
        kind: "targets",
        targets: [f.target],
        mode: "managed-first",
        force: true,
      }).actions,
    ).toEqual([]);
    expect(
      planAvailability(current, [], {
        operation: "disable",
        targets: [f.target],
        force: true,
      }).actions,
    ).toEqual([]);
    const review = f.review(current);
    expect(review.blocks).toEqual([]);
    const operation = review.actions[0]!.operation;
    const effect = operation.effects.find(
      (effect) => effect.kind === "antigravity-plugin-checkout",
    )!;
    expect(effect.protection.git).toEqual({
      kind: "protected",
      worktreeRoot: f.root,
    });
    expect(
      effectGitBlock(
        { ...operation, source: { id: "other", url: null } },
        effect,
        effect.protection.git,
      ),
    ).not.toBeNull();
    expect(
      effectGitBlock(operation, effect, { kind: "outside-worktree" }),
    ).not.toBeNull();
    const next = await f.commit("2");
    const report = await f.execute(f.owner)(review, {
      grants: [{ kind: "confirmation" }],
    });
    expect(report.targetResults[0]?.status, JSON.stringify(report)).toBe(
      "updated",
    );
    expect(await f.git(f.root, "rev-parse", "HEAD")).toBe(next);
    const updated = await f.scan();
    expect(updated.plugins[0]?.antigravity?.checkout?.head).toBe(next);
    expect(f.review(updated).blocks).toEqual([]);
  }, 30000);
  it("checks a clean CRLF checkout without overlooking tracked edits", async () => {
    const f = await cloneFixture(true);
    expect(f.review(await f.scan()).blocks).toEqual([]);
    await writeFile(join(f.root, ".gitignore"), "*.local\r\nnotes\r\n");
    const changed = f.review(await f.scan());
    expect(changed.actions).toEqual([]);
    expect(changed.blocks).toMatchObject([
      { kind: "git-protection", path: f.root },
    ]);
  }, 30000);
  it("allows only an empty legacy Git branches directory", async () => {
    const f = await cloneFixture();
    const branches = join(f.root, ".git", "branches");
    await mkdir(branches, { recursive: true });
    expect(f.review(await f.scan()).actions).toHaveLength(1);
    const entry = join(branches, "private");
    await writeFile(entry, "local branch data");
    expect(f.review(await f.scan()).actions).toEqual([]);
    await rm(entry);
    await mkdir(entry);
    expect(f.review(await f.scan()).actions).toEqual([]);
  }, 30000);
  it("blocks a mismatched origin, missing owner record, hidden files, tags, hooks and extra branches", async () => {
    const f = await cloneFixture();
    const blocked = async () =>
      expect(f.review(await f.scan()).actions).toEqual([]);
    expect(f.review(await f.scan()).actions).toHaveLength(1);
    await put(f.config, {
      version: 1,
      plugins: [{ ...f.binding, source: { github: "acme/other" } }],
    });
    await blocked();
    await put(f.config, { version: 1, plugins: [f.binding] });
    const registry = await readFile(f.registry);
    await rm(f.registry);
    await blocked();
    await writeFile(f.registry, registry);
    for (const path of [
      "ignored.local",
      "notes",
      ".git/hooks/pre-commit",
      ".git/private",
    ]) {
      await put(join(f.root, path), {});
      const review = f.review(await f.scan());
      expect(review.blocks).toMatchObject([
        { kind: "git-protection", path: f.root, overridable: false },
      ]);
      if (path === "notes")
        expect(review.blocks[0]?.reason).toContain("local changes");
      expect(review.actions).toEqual([]);
      await rm(join(f.root, path));
    }
    await f.git(f.root, "update-index", "--assume-unchanged", "plugin.json");
    await blocked();
    await f.git(f.root, "update-index", "--no-assume-unchanged", "plugin.json");
    await f.git(f.root, "tag", "mine");
    await blocked();
    await f.git(f.root, "tag", "-d", "mine");
    await f.git(f.root, "branch", "local-work");
    await blocked();
  }, 30000);
  it("rejects unpublished history before any owner command", async () => {
    const f = await cloneFixture();
    const review = f.review(await f.scan());
    const run = vi.fn(async (request: ExecutionProcessRequest) =>
      request.command.arguments[0] === "merge-base"
        ? { exitCode: 1, stdout: "", stderr: "" }
        : f.owner(request),
    );
    const result = await f.execute(run)(review, {
      grants: [{ kind: "confirmation" }],
    });
    expect(result.targetResults[0]?.status).toBe("failed");
    expect(
      run.mock.calls.every(([request]) => request.command.executable === "git"),
    ).toBe(true);
  }, 30000);
});
