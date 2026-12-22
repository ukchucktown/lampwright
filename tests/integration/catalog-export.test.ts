import type { DisabledEntry } from "../../src/disabled-storage/types.js";
import { PassThrough } from "node:stream";
import {
  TuiController,
  renderTui,
  plainTuiTheme,
  currentEntries,
} from "../../src/tui/index.js";
import {
  parseRawTuiAction,
  createNodeTuiTerminal,
} from "../../src/tui/terminal.js";
import { createHash } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, dirname } from "node:path";
import {
  mkdir,
  writeFile,
  readFile,
  readdir,
  rename,
  link,
  symlink,
  rm,
} from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import {
  parseCatalog,
  createCatalogExporter,
} from "../../src/catalog/index.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const profile = createIsolatedTestEnvironmentFixture();
const runner = { run: async () => ({ exitCode: 1, stdout: "" }) };
async function fixture() {
  const env = await profile();
  const name = "lint";
  const folder = join(env.home, ".agents", "skills", name);
  const linked = join(env.home, ".claude", "skills", name);
  await mkdir(folder, { recursive: true });
  await mkdir(dirname(linked), { recursive: true });
  await symlink(
    folder,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    join(folder, "SKILL.md"),
    "---\nname: lint\ndescription: test\n---\n",
  );
  const lock = join(env.state, "skills", ".skill-lock.json");
  await mkdir(dirname(lock));
  async function record(skillPath: string, source = "example/tools") {
    await writeFile(
      lock,
      JSON.stringify({
        version: 3,
        skills: { lint: { source, sourceType: "github", skillPath } },
      }),
    );
  }
  await record(".github/skills/lint/SKILL.md");
  const scanner = createInventoryScanner({
    now: () => new Date(0),
    environment: {
      homeDirectory: env.home,
      workspaceDirectory: env.workspace,
      stateDirectory: env.state,
      configDirectory: env.config,
      nodeVersion: "22.20.0",
    },
    commandRunner: runner,
    executablePresent: async () => false,
  });
  const scan = () => scanner.scan({});
  const out = join(env.workspace, "team.yaml");
  const command = (...args: string[]) => runCli(["export", ...args], { scan });
  return { env, record, folder, linked, out, command, scan };
}
it("exports only the Vercel placements, combining overlapping stable selectors", async () => {
  const { scan, env, record, command } = await fixture();
  const inv = await scan();
  const selected = [
    "installation:" + inv.installations[0]!.id,
    "logical-skill:" + inv.logicalSkills[0]!.id,
    "group:" + inv.groups[0]!.id,
  ];
  const output = await command(
    "--out",
    "-",
    ...selected.flatMap((s) => ["--select", s]),
  );
  expect(output.exitCode).toBe(0);
  expect(parseCatalog(String(output.output))).toEqual({
    schemaVersion: 1,
    items: [
      {
        kind: "skill",
        name: "lint",
        source: {
          repository: "example/tools",
          directory: ".github/skills/lint",
        },
        targets: { user: ["claude-code", "universal"] },
      },
    ],
  });
  expect(String(output.output)).not.toContain(env.home);
  await record("SKILL.md");
  expect(
    parseCatalog(String((await command("--all", "--out", "-")).output)).items[0]
      ?.source,
  ).toEqual({ repository: "example/tools" });
});
it("deduplicates the same Skill across project and user assignments and filters by scope", async () => {
  const { env, command } = await fixture();
  const root = join(env.workspace, ".agents", "skills", "lint");
  await mkdir(root, { recursive: true });
  const content = "---\nname: lint\ndescription: test\n---\n";
  await writeFile(join(root, "SKILL.md"), content);
  const computedHash = createHash("sha256")
    .update("SKILL.md")
    .update(content)
    .digest("hex");
  await writeFile(
    join(env.workspace, "skills-lock.json"),
    JSON.stringify({
      version: 1,
      skills: {
        lint: {
          source: "example/tools",
          sourceType: "github",
          skillPath: ".github/skills/lint",
          computedHash,
        },
      },
    }),
  );
  async function targets(scope: string) {
    const res = await command(
      "--all",
      "--out",
      "-",
      "--workspace",
      env.workspace,
      "--scope",
      scope,
    );
    expect(res.exitCode, JSON.stringify(res.output)).toBe(0);
    const { items } = parseCatalog(String(res.output));
    expect(items).toHaveLength(1);
    return items[0]?.targets;
  }
  const user = { user: ["claude-code", "universal"] },
    project = { project: ["universal"] };
  expect(await targets("user")).toEqual(user);
  expect(await targets("project")).toEqual(project);
  expect(await targets("both")).toEqual({ ...user, ...project });
});
it("excludes unsafe sources, stale records, empty scopes and unknown selections without writes", async () => {
  const { env, folder, linked, record, command, out } = await fixture();
  expect(
    (await command("--select", "installation:absent", "--out", out, "--yes"))
      .exitCode,
  ).toBe(3);
  expect(
    (
      await command(
        "--all",
        "--scope",
        "project",
        "--workspace",
        env.workspace,
        "--out",
        out,
        "--yes",
      )
    ).exitCode,
  ).toBe(3);
  await record("SKILL.md", "https://secret@example.test/not-supported");
  const result = await command("--all", "--out", out, "--yes", "--json");
  expect(result.exitCode).toBe(3);
  expect(JSON.stringify(result)).not.toContain("secret");
  await record("SKILL.md");
  await rm(linked);
  await rm(folder, { recursive: true });
  expect((await command("--all", "--out", out, "--yes")).exitCode).toBe(3);
  expect(await readdir(env.workspace)).toEqual([]);
});
it("reviews without writes and binds replacement approval to the reviewed destination", async () => {
  const { command, env, out } = await fixture();
  const validate = new Ajv2020({ strict: true }).compile(
    JSON.parse(
      await readFile(
        new URL("../../schemas/cli-v1.schema.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const args = ["--all", "--out", out, "--json"];
  const preview = await command(...args, "--dry-run");
  expect(validate(preview.output), JSON.stringify(validate.errors)).toBe(true);
  expect(preview).toMatchObject({
    exitCode: 0,
    output: { kind: "catalog-export-plan" },
  });
  expect((await command(...args)).exitCode).toBe(3);
  expect(await readdir(env.workspace)).toEqual([]);
  const saved = await command(...args, "--yes");
  expect(validate(saved.output), JSON.stringify(validate.errors)).toBe(true);
  expect(saved).toMatchObject({
    exitCode: 0,
    output: { kind: "catalog-export-report", verified: true },
  });
  const yaml = await readFile(out, "utf8");
  const blocked = await command(...args, "--yes");
  expect(blocked.exitCode).toBe(3);
  const approval = (result: typeof blocked) =>
    (result.output as { actions: { approvals: string[] }[] }).actions[0]!
      .approvals[1]!;
  await writeFile(out, "changed");
  expect(
    (await command(...args, "--yes", "--approve", approval(blocked))).exitCode,
  ).toBe(3);
  expect(await readFile(out, "utf8")).toBe("changed");
  const next = await command(...args, "--dry-run");
  expect(
    (await command(...args, "--yes", "--approve", approval(next))).exitCode,
  ).toBe(0);
  expect(await readFile(out, "utf8")).toBe(yaml);
});
it("blocks output through a linked directory or hard link and guards unignored Git paths", async () => {
  const { env, command, out } = await fixture();
  const parent = join(env.root, "link");
  await symlink(
    env.workspace,
    parent,
    process.platform === "win32" ? "junction" : "dir",
  );
  const save = (path: string) => command("--all", "--out", path, "--yes");
  expect((await save(join(parent, "test.yaml"))).exitCode).toBe(3);
  const protectedFile = join(env.root, "original");
  await writeFile(protectedFile, "safe");
  await link(protectedFile, out);
  expect(await save(out)).toMatchObject({
    exitCode: 3,
    output: { blocked: "unsafe-output" },
  });
  expect(await readFile(protectedFile, "utf8")).toBe("safe");
  await rm(out);
  await promisify(execFile)("git", ["init", "-q"], {
    cwd: env.workspace,
    env: env.environmentVariables,
  });
  expect(await save(out)).toMatchObject({
    exitCode: 3,
    output: { blocked: "git-protected" },
  });
  await writeFile(join(env.workspace, ".gitignore"), "team.yaml\n");
  expect((await save(out)).exitCode).toBe(0);
});
it("refuses an ordinary save after the selected source changes", async () => {
  const { scan, record, env, out } = await fixture();
  const exporter = createCatalogExporter({ scan, runner });
  const request = { select: "all", scope: "user", out } as const;
  const before = await exporter.preview(request);
  await record("SKILL.md", "other/source");
  expect(await exporter.save(request, before.plan.planId, [])).toMatchObject({
    blocked: "stale-or-unapproved",
  });
  expect(await readdir(env.workspace)).toEqual([]);
});
it("rejects invalid selection and output combinations before a scan", async () => {
  const scan = vi.fn();
  for (const args of [
    ["--out", "-"],
    ["--all", "--select", "plugin:x", "--out", "-"],
    ["--all", "--out", "-", "--json"],
    ["--all", "--out", "-", "--scope", "bad"],
    ["--all", "--out", "-", "--force"],
  ]) {
    expect((await runCli(["export", ...args], { scan })).exitCode).toBe(2);
  }
  expect(scan).not.toHaveBeenCalled();
});

it("reviews the current Inventory without extra scans or Disabled Storage reads", async () => {
  const fixtureData = await fixture();
  const { env, record } = fixtureData;
  const scan = vi.fn(fixtureData.scan);
  const listDisabled = vi.fn(async () => []);
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
  };
  const exporter = createCatalogExporter({
    scan,
    runner,
    environment,
    suspended: async () => ({ environment, entries: await listDisabled() }),
  });
  const controller = new TuiController({
    scan,
    listDisabled,
    plan: vi.fn(),
    execute: vi.fn(),
    exporter,
  });
  await controller.start();
  const review = async () => {
    await controller.dispatch({ kind: "export-review" });
    await controller.dispatch({ kind: "export-mode" });
    await controller.dispatch({ kind: "export-scope" });
    const state = controller.state;
    if (state.screen !== "catalog-export")
      throw new Error("expected export review");
    await controller.dispatch({ kind: "cancel" });
    return state.preview.yaml;
  };
  const before = await review();
  expect(scan).toHaveBeenCalledTimes(1);
  expect(listDisabled).toHaveBeenCalledTimes(1);
  expect(before).toContain("example/tools");
  await record("SKILL.md", "changed/tools");
  expect(await review()).toEqual(before);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(listDisabled).toHaveBeenCalledTimes(1);
  await controller.start();
  expect(await review()).toContain("changed/tools");
  expect(scan).toHaveBeenCalledTimes(2);
  expect(listDisabled).toHaveBeenCalledTimes(2);
});

it("requires a new review after a source changes and rejects a second change before save", async () => {
  const { scan, out, env, record } = await fixture();
  const controller = new TuiController({
    scan,
    plan: vi.fn(),
    execute: vi.fn(),
    exporter: createCatalogExporter({ scan, runner }),
  });
  await controller.start();
  await controller.dispatch({ kind: "export-review" });
  await controller.dispatch({ kind: "export-mode" });
  const submitPath = async () => {
    await controller.dispatch({ kind: "select" });
    await controller.dispatch({ kind: "clear-query" });
    await controller.dispatch({ kind: "append-query", value: out });
    await controller.dispatch({ kind: "select" });
  };
  await record("SKILL.md", "updated/tools");
  await submitPath();
  expect(controller.state).toMatchObject({
    stage: "review",
    preview: { yaml: expect.stringContaining("updated/tools") },
  });
  await controller.dispatch({ kind: "confirm" });
  expect(await readdir(env.workspace)).toEqual([]);
  await submitPath();
  expect(controller.state).toMatchObject({ stage: "confirm" });
  await record("SKILL.md", "changed-again/tools");
  await controller.dispatch({ kind: "confirm" });
  expect(controller.state).toMatchObject({
    screen: "browse",
    model: { notice: expect.stringContaining("changed") },
  });
  expect(await readdir(env.workspace)).toEqual([]);
});

it("exports a partial group as the CLI does and preserves checks, scope and focus on cancel or failure", async () => {
  const { scan, env, out, command } = await fixture();
  const other = join(env.home, ".agents", "skills", "other");
  await mkdir(other);
  await writeFile(
    join(other, "SKILL.md"),
    "---\nname: other\ndescription: second\n---\n",
  );
  const lock = join(env.state, "skills", ".skill-lock.json");
  const data = JSON.parse(await readFile(lock, "utf8"));
  data.skills.other = { ...data.skills.lint, skillPath: "other/SKILL.md" };
  await writeFile(lock, JSON.stringify(data));
  const exporter = createCatalogExporter({ scan, runner });
  const control = new TuiController({
    scan,
    plan: vi.fn(),
    execute: vi.fn(),
    exporter,
  });
  await control.start();
  const frame = () => renderTui(control.state, plainTuiTheme);
  const open = () =>
    control.dispatch(
      parseRawTuiAction(control.state, "\x05", { name: "e", ctrl: true }),
    );
  expect(frame()).toContain("ctrl+e export");
  await open();
  expect(frame()).toContain("Nothing checked");
  await control.dispatch({ kind: "select" });
  expect(control.state).toMatchObject({ stage: "review" });
  await control.dispatch({ kind: "export-mode" });
  expect(frame()).toContain("other");
  await control.dispatch({ kind: "cancel" });
  const browse = () => {
    const state = control.state;
    if (state.screen !== "browse") throw new Error("expected browse");
    return state;
  };
  const entries = currentEntries(browse().model);
  expect(entries).toHaveLength(2);
  await control.dispatch({
    kind: "point-toggle",
    pane: "entries",
    index: entries.findIndex((r) => r.name === "lint"),
  });
  const initial = browse();
  const logical = initial.inventory.logicalSkills.find(
    (r) => r.skill.name === "lint",
  )!;
  const cli = await command(
    "--select",
    "logical-skill:" + logical.id,
    "--out",
    "-",
  );
  await open();
  expect(frame()).toContain("claude-code, universal");
  expect(frame()).not.toContain("other");
  expect(control.state).toMatchObject({ preview: { yaml: cli.output } });
  await control.dispatch({ kind: "export-scope" });
  await control.dispatch({ kind: "export-scope" });
  expect(frame()).toContain("Nothing can be exported");
  await control.dispatch({ kind: "cancel" });
  expect(browse()).toEqual(initial);
  expect(await readdir(env.workspace)).toEqual([]);
  await open();
  await control.dispatch({ kind: "select" });
  await control.dispatch({ kind: "append-query", value: out });
  await control.dispatch({ kind: "select" });
  await control.dispatch({
    kind: "viewport",
    viewport: { rows: 5, columns: 15 },
  });
  await control.dispatch({ kind: "confirm" });
  expect(await readdir(env.workspace)).toEqual([]);
  await control.dispatch({
    kind: "viewport",
    viewport: { rows: 10, columns: 35 },
  });
  expect(frame()).toContain("y save file");
  await writeFile(out, "later");
  await control.dispatch({ kind: "confirm" });
  expect(await readFile(out, "utf8")).toBe("later");
  expect(browse().model.selected).toEqual(initial.model.selected);
  expect(browse().model.entryIndex).toBe(initial.model.entryIndex);
  expect(browse().model.notice).toContain("changed");
});

it("requires a fresh visible confirmation and explicit replacement after typing the path", async () => {
  const { scan, env, command } = await fixture();
  const out = join(env.workspace, "qsa.yaml");
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => {},
  });
  const output = Object.assign(new PassThrough(), {
    isTTY: true,
    rows: 24,
    columns: 80,
  });
  const terminal = createNodeTuiTerminal(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
  );
  const control = new TuiController({
    scan,
    plan: vi.fn(),
    execute: vi.fn(),
    exporter: createCatalogExporter({ scan, runner }),
  });
  try {
    await control.start();
    await control.dispatch({ kind: "toggle-select" });
    for (const replacement of [false, true]) {
      await control.dispatch({ kind: "export-review" });
      await control.dispatch({ kind: "select" });
      terminal.render(control.state);
      await control.dispatch({ kind: "append-query", value: out.slice(0, -8) });
      input.write("qsa.yaml\ryr");
      for (let i = 0; i < 9; i++)
        await control.dispatch(await terminal.readAction(control.state));
      expect(control.state).toMatchObject({ stage: "confirm", path: out });
      terminal.render(control.state);
      input.write("s");
      expect(await terminal.readAction(control.state)).toEqual({
        kind: "export-scope",
      });
      if (replacement) {
        await control.dispatch({ kind: "confirm" });
        expect(await readFile(out, "utf8")).toBe("prior");
      }
      input.write(replacement ? "r" : "y");
      await control.dispatch(await terminal.readAction(control.state));
      expect(await readFile(out, "utf8")).toBe(
        (await command("--all", "--out", "-")).output,
      );
      if (!replacement) await writeFile(out, "prior");
    }
  } finally {
    terminal.close();
  }
});

it("keeps a suspended Skill selected in Disabled and explains why a stale lock alone cannot travel", async () => {
  const { scan, env, folder, linked } = await fixture();
  const row = (await scan()).installations[0]!;
  const entry: DisabledEntry = {
    schemaVersion: 1,
    id: "stored" as DisabledEntry["id"],
    suspendedAt: new Date(0).toISOString(),
    installationIds: [row.id],
    originalLocation: row.location,
    skillIdentity: row.identity,
    ownership: row.ownership,
    harnessExposures: row.harnessExposures,
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    operation: { id: "operation", displayNames: [row.skill.name] },
    restoration: { mode: null, modifiedAt: null },
  };
  await rename(linked, join(env.root, "stored-link"));
  await rename(folder, join(env.root, "stored-skill"));
  const entries = [entry];
  const listDisabled = vi.fn(async () => entries);
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
  };
  const exporter = createCatalogExporter({
    scan,
    runner,
    environment,
    suspended: async () => ({
      entries: await listDisabled(),
      environment,
    }),
  });
  const controller = new TuiController({
    scan,
    plan: vi.fn(),
    execute: vi.fn(),
    exporter,
    listDisabled,
  });
  await controller.start();
  await controller.dispatch({ kind: "switch-view", view: "disabled" });
  await controller.dispatch({ kind: "toggle-select" });
  const before = controller.state;
  await controller.dispatch({ kind: "export-review" });
  expect(renderTui(controller.state, plainTuiTheme)).toContain(
    "User · universal",
  );
  await controller.dispatch({ kind: "cancel" });
  expect(controller.state).toEqual(before);
  entries.length = 0;
  await controller.dispatch({ kind: "export-review" });
  const frame = renderTui(controller.state, plainTuiTheme);
  expect(frame).toContain("lint · user · The installed files are missing.");
  expect(frame).not.toContain(row.id);
  expect(listDisabled).toHaveBeenCalledTimes(1);
});
