import { parseCatalog } from "../../src/catalog/index.js";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  chmod,
  cp,
  mkdtemp,
  rm,
  copyFile,
  mkdir,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { promisify } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import type { Inventory } from "../../src/model/types.js";

import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";
import type { IsolatedTestEnvironment } from "../support/isolated-test-environment.js";
import { repositoryRoot } from "../support/cli-fixture.js";

interface PackageMetadata {
  readonly version: string;
}

interface ExecutableResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const execFileAsync = promisify(execFile);

let executablePath: string;

// Compile once per selected file, never against a previous run's dist tree.
// A temporary sibling of installed dependencies keeps Node resolution local.
beforeAll(async () => {
  const root = await mkdtemp(
    join(repositoryRoot, "node_modules", ".lampwright-e2e-"),
  );
  const dispose = () => rm(root, { recursive: true, force: true });
  try {
    const dist = join(root, "dist");
    await execFileAsync(process.execPath, [
      join(repositoryRoot, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      join(repositoryRoot, "tsconfig.build.json"),
      "--outDir",
      dist,
    ]);
    await copyFile(
      join(repositoryRoot, "package.json"),
      join(root, "package.json"),
    );
    await cp(join(repositoryRoot, "schemas"), join(root, "schemas"), {
      recursive: true,
    });
    executablePath = join(dist, "cli.js");
    return dispose;
  } catch (error) {
    await dispose();
    throw error;
  }
}, 120000);

const createTestEnvironment = createIsolatedTestEnvironmentFixture();

async function runBuiltExecutable(...arguments_: string[]): Promise<string> {
  const environment = await createTestEnvironment();
  const result = await runBuiltExecutableIn(environment, ...arguments_);

  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  return result.stdout;
}

async function runBuiltExecutableIn(
  environment: IsolatedTestEnvironment,
  ...arguments_: string[]
): Promise<ExecutableResult> {
  return runBuiltExecutableWith(
    environment,
    environment.environmentVariables,
    ...arguments_,
  );
}

async function runBuiltExecutableWith(
  environment: IsolatedTestEnvironment,
  environmentVariables: NodeJS.ProcessEnv,
  ...arguments_: string[]
): Promise<ExecutableResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [executablePath, ...arguments_],
      {
        cwd: environment.workspace,
        env: {
          ...environmentVariables,
          PATH: environment.temporary,
          Path: environment.temporary,
        },
      },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "number" &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      "stderr" in error &&
      typeof error.stderr === "string"
    ) {
      return {
        exitCode: error.code,
        stdout: error.stdout,
        stderr: error.stderr,
      };
    }
    throw error;
  }
}

async function writeSideEffectingGeminiExecutable(
  environment: IsolatedTestEnvironment,
): Promise<void> {
  if (process.platform === "win32") {
    await writeFile(
      join(environment.temporary, "gemini.cmd"),
      '@echo invoked>"%USERPROFILE%\\manager-invoked"\r\n@echo 1.0.0\r\n',
      "utf8",
    );
    return;
  }
  const executable = join(environment.temporary, "gemini");
  await writeFile(
    executable,
    '#!/bin/sh\nprintf invoked > "$HOME/manager-invoked"\nprintf "1.0.0\\n"\n',
    "utf8",
  );
  await chmod(executable, 0o755);
}

describe("the non-interactive CLI", () => {
  it("does not let --yes grant local adapter trust and keeps scan trust read-only", async () => {
    const environment = await createTestEnvironment();
    const adapterPath = join(environment.temporary, "command.jsonc");
    const definition = {
      schemaVersion: 1,
      id: "fixture.command",
      name: "Fixture command adapter",
      platforms: ["darwin", "linux", "win32"],
      actions: [
        {
          id: "remove",
          kind: "managed",
          ownerKind: "manager",
          operationId: "remove",
          command: {
            default: { executable: "fixture-manager", arguments: [] },
          },
        },
      ],
    };
    const content = `${JSON.stringify(definition, null, 2)}\n`;
    const contentHash = createHash("sha256").update(content).digest("hex");
    await writeFile(adapterPath, content, "utf8");
    const before = await readdir(environment.state);

    const required = await runBuiltExecutableIn(
      environment,
      "remove",
      "--all",
      "--yes",
      "--adapter",
      adapterPath,
      "--json",
    );

    expect(required.exitCode).toBe(3);
    expect(required.stderr).toBe("");
    expect(JSON.parse(required.stdout)).toMatchObject({
      schemaVersion: 1,
      kind: "trust-required",
      requirements: [
        { adapterId: "fixture.command", contentHash, path: adapterPath },
      ],
    });
    expect(await readdir(environment.state)).toEqual(before);

    const scan = await runBuiltExecutableIn(
      environment,
      "scan",
      "--adapter",
      adapterPath,
      "--trust-adapter",
      `fixture.command:${contentHash}`,
      "--json",
    );

    expect(scan.exitCode).toBe(0);
    expect(JSON.parse(scan.stdout)).toMatchObject({ schemaVersion: 1 });
    expect(await readdir(environment.state)).toEqual(before);
  });
});

describe("the built lampwright executable", () => {
  it("scans, previews, confirms, and restores a user Skill across separate CLI sessions", async () => {
    const profile = await createTestEnvironment();
    const root = join(profile.home, ".agents", "skills", "review");
    const skill = join(root, "SKILL.md");
    const contents =
      "---\nname: review\ndescription: Isolated review\n---\n# Review\n";
    await mkdir(root, { recursive: true });
    await writeFile(skill, contents);
    const run = async (...args: string[]) => {
      const result = await runBuiltExecutableIn(profile, ...args, "--json");
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const discovered = (await run("scan")) as Inventory;
    const item = discovered.installations.find(
      (i) => i.location.path === root,
    )!;
    expect(item.skill.name).toBe("review");
    const target = "installation:" + item.id;
    expect(await run("remove", target, "--dry-run")).toMatchObject({
      kind: "removal-plan",
    });
    expect(await readFile(skill, "utf8")).toBe(contents);
    expect(await readdir(profile.state)).toEqual([]);
    const removed = await run("remove", target, "--brute-force", "--yes");
    expect(removed.kind).toBe("execution-report");
    await expect(readFile(skill)).rejects.toMatchObject({ code: "ENOENT" });
    const entry = removed.report.actionResults[0].details.entryId;
    await run("restore", entry, "--yes");
    expect(await readFile(skill, "utf8")).toBe(contents);
    expect((await run("scan")).installations).toContainEqual(
      expect.objectContaining({ id: item.id }),
    );
  });

  it("selects a Skill in the line TUI and cancels review without changes", async () => {
    const profile = await createTestEnvironment();
    const root = join(profile.home, ".agents", "skills", "tui-review");
    const file = join(root, "SKILL.md");
    const contents = "---\nname: tui-review\ndescription: TUI smoke\n---\n";
    await mkdir(root, { recursive: true });
    await writeFile(file, contents);
    const commands = ["right", "space", "review", "back", "q"];
    const frames: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [executablePath],
        {
          cwd: profile.workspace,
          env: {
            ...profile.environmentVariables,
            PATH: profile.temporary,
            Path: profile.temporary,
          },
          timeout: 20000,
        },
        (error, _stdout, stderr) =>
          error
            ? reject(error)
            : stderr
              ? reject(new Error(stderr))
              : resolve(),
      );
      let frame = "";
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
        frame += chunk;
        if (!frame.endsWith("> ")) return;
        frames.push(frame);
        frame = "";
        child.stdin!.write((commands.shift() ?? "q") + "\n");
      });
    });
    expect(commands).toEqual([]);
    expect(frames[2]).toContain("[x] tui-review");
    expect(frames[3]).toContain("Review removal");
    expect(frames[4]).toContain("[x] tui-review");
    expect(await readFile(file, "utf8")).toBe(contents);
    expect(await readdir(profile.state)).toEqual([]);
  });
  it("detects Gemini without invoking it during a read-only scan", async () => {
    const environment = await createTestEnvironment();
    const skillRoot = join(
      environment.home,
      ".gemini",
      "skills",
      "review-tools",
    );
    await mkdir(skillRoot, { recursive: true });
    await writeFile(
      join(skillRoot, "SKILL.md"),
      "---\nname: review-tools\ndescription: Review changes\n---\n",
      "utf8",
    );
    await writeSideEffectingGeminiExecutable(environment);

    const result = await runBuiltExecutableWith(
      environment,
      {
        ...environment.environmentVariables,
        ...(process.platform === "win32" ? { PATHEXT: ".CMD" } : {}),
      },
      "scan",
      "--json",
    );

    expect(result.exitCode).toBe(0);
    const inventory = JSON.parse(result.stdout) as Inventory;
    expect(
      inventory.installations.find(
        (candidate) => candidate.location.path === skillRoot,
      )?.removal.managed,
    ).toMatchObject({ availability: { kind: "available" } });
    expect(await readdir(environment.home)).toEqual([".gemini"]);
  });

  it("keeps exported YAML independent of suspension and stderr diagnostics", async () => {
    const env = await createTestEnvironment();
    const root = join(env.home, ".agents", "skills", "lint");
    const lock = join(env.state, "skills");
    await mkdir(root, { recursive: true });
    await mkdir(lock, { recursive: true });
    await writeFile(
      join(root, "SKILL.md"),
      "---\nname: lint\ndescription: example\n---\n",
    );
    await writeFile(
      join(lock, ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          lint: {
            source: "example/engineering",
            sourceType: "github",
            skillPath: "skills/lint/SKILL.md",
            skillFolderHash: "test-hash",
          },
        },
      }),
    );
    const exportArgs = ["export", "--all", "--scope", "user", "--out", "-"];
    const reference = await runBuiltExecutableIn(env, ...exportArgs);
    expect(reference.exitCode, reference.stderr).toBe(0);
    expect(parseCatalog(reference.stdout).items[0]?.targets).toEqual({
      user: ["universal"],
    });
    const { stdout } = await runBuiltExecutableIn(env, "scan", "--json");
    const row = (JSON.parse(stdout) as Inventory).installations.find(
      (i) => i.location.path === root,
    )!;
    const disabled = await runBuiltExecutableIn(
      env,
      "disable",
      "installation:" + row.id,
      "--yes",
      "--json",
    );
    expect(disabled.exitCode, disabled.stdout + disabled.stderr).toBe(0);
    expect((await runBuiltExecutableIn(env, ...exportArgs)).stdout).toBe(
      reference.stdout,
    );
    const file = join(env.root, "team.yaml");
    await writeFile(file, reference.stdout);
    // A satisfied import needs no lookup or mutation, even with --resolve or --yes.
    for (const mode of ["--dry-run", "--resolve", "--yes"]) {
      const matching = await runBuiltExecutableIn(
        env,
        "import",
        file,
        "--all",
        "--target",
        "universal",
        mode,
        "--json",
      );
      expect(matching.exitCode, matching.stderr + matching.stdout).toBe(0);
      expect(JSON.parse(matching.stdout)).toMatchObject({
        kind:
          mode === "--yes" ? "catalog-import-report" : "catalog-import-plan",
        actions: [],
        results: [{ status: "unchanged", target: "universal" }],
      });
    }
    expect(await readFile(file, "utf8")).toBe(reference.stdout);
    const preview = await runBuiltExecutableIn(env, ...exportArgs, "--dry-run");
    expect(preview.stdout).toBe("");
    expect(preview.stderr).toContain("eligible");
    const invalid = await runBuiltExecutableIn(env, ...exportArgs, "--json");
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      kind: "error",
      code: "invalid-usage",
    });
    expect(invalid.exitCode).toBe(2);
  });
  it("reads the Vercel global lock from the home-relative location when XDG_STATE_HOME is unset", async () => {
    const environment = await createTestEnvironment();
    const canonical = join(
      environment.home,
      ".agents",
      "skills",
      "review-tools",
    );
    await mkdir(canonical, { recursive: true });
    await writeFile(
      join(canonical, "SKILL.md"),
      "---\nname: review-tools\ndescription: Review changes\n---\n",
      "utf8",
    );
    await writeFile(
      join(environment.home, ".agents", ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {
          "review-tools": {
            source: "acme/review-tools",
            sourceType: "github",
            sourceUrl: "https://github.com/acme/review-tools.git",
            skillPath: "skills/review-tools",
          },
        },
      }),
      "utf8",
    );

    const withoutStateHome = { ...environment.environmentVariables };
    delete withoutStateHome.XDG_STATE_HOME;
    const result = await runBuiltExecutableWith(
      environment,
      withoutStateHome,
      "scan",
      "--json",
    );

    expect(result.exitCode).toBe(0);
    const inventory = JSON.parse(result.stdout) as Inventory;
    const installation = inventory.installations.find(
      (candidate) => candidate.location.path === canonical,
    );
    expect(installation).toMatchObject({
      manager: { id: "vercel-skills" },
      adapterId: "vercel.skills",
      source: {
        id: "acme/review-tools",
        url: "https://github.com/acme/review-tools.git",
      },
      ownership: { kind: "manager", managerId: "vercel-skills" },
    });
    expect(await readdir(environment.state)).toEqual([]);
  });

  it("prints help and exits successfully", async () => {
    const output = await runBuiltExecutable("--help");

    expect(output).toContain(
      "Usage:\n  lampwright [--theme <name>]\n  lampwright scan",
    );

    const usage = output.split("\n").map((line) => line.trim());
    expect(usage).toContain("lampwright import <file>");
    for (const [command, flags] of Object.entries({
      export: ["--out", "--approve"],
      import: [
        "--target",
        "--resolve",
        "--replace",
        "--approve",
        "--trust-package",
      ],
    })) {
      const line = usage.find(
        (s) =>
          s.startsWith("lampwright " + command + " ") && s.includes("--all"),
      );
      for (const flag of [
        "--select",
        "--scope",
        "--workspace",
        "--dry-run",
        "--yes",
        "--json",
        ...flags,
      ])
        expect(line).toContain(flag);
    }
    expect(output).toContain(
      "lampwright disable <selector...> [--dry-run] [--yes] [--force]",
    );
    expect(output).toContain(
      "lampwright enable <selector...> [--dry-run] [--yes] [--json]",
    );
    expect(output).toContain("Enable only:  disabled-entry:<entry-id>");
    expect(output).toContain(
      "lampwright update <selector> [--dry-run] [--yes] [--json]",
    );
    expect(
      output
        .split("\n")
        .find((line) => line.trimStart().startsWith("lampwright add-agent ")),
    ).toContain("[--adapter <path>]");
    expect(output).toContain("--trust-adapter");
    expect(output).toContain("--version");
  });

  it("prints the package version and exits successfully", async () => {
    const packageMetadata = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as PackageMetadata;

    await expect(runBuiltExecutable("--version")).resolves.toBe(
      `${packageMetadata.version}\n`,
    );
  });

  it.skipIf(process.platform === "win32")(
    "runs through the symlink created for a package executable",
    async () => {
      const environment = await createTestEnvironment();
      const packageExecutable = join(
        environment.temporary,
        "lampwright-package-bin",
      );
      await symlink(executablePath, packageExecutable, "file");
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [packageExecutable, "--version"],
        { cwd: environment.workspace, env: environment.environmentVariables },
      );
      const packageMetadata = JSON.parse(
        await readFile(join(repositoryRoot, "package.json"), "utf8"),
      ) as PackageMetadata;

      expect(stderr).toBe("");
      expect(stdout).toBe(`${packageMetadata.version}\n`);
    },
  );
});
