import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { it, expect } from "vitest";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";
import { createInventoryScanner } from "../../src/inventory/index.js";
import { importCommand } from "../../src/catalog-import-cli.js";
import {
  catalogRequests,
  parseCatalog,
  type CatalogItem,
  type previewCatalogImport,
} from "../../src/catalog/index.js";
import { formatCliOutput } from "../../src/cli.js";

const profile = createIsolatedTestEnvironmentFixture();
const skill = (targets: CatalogItem["targets"]): CatalogItem => ({
  kind: "skill",
  name: "lint",
  source: { repository: "example/tools" },
  targets,
});
const plugin = (targets: CatalogItem["targets"]): CatalogItem => ({
  kind: "plugin",
  name: "review",
  source: { repository: "example/tools", marketplace: "team" },
  targets,
});
async function fixture(
  tools: string[] = [],
  items: CatalogItem[] = [skill({ user: ["universal"] })],
) {
  const env = await profile();
  const environment = {
    homeDirectory: env.home,
    workspaceDirectory: env.workspace,
    stateDirectory: env.state,
    nodeVersion: "24.0.0",
  };
  const file = join(env.root, "team.yaml");
  const text = JSON.stringify({ schemaVersion: 1, items });
  await writeFile(file, text);
  const commands: string[] = [];
  const executablePresent = async (name: string) => tools.includes(name);
  const run = (...args: string[]) =>
    importCommand(["import", file, "--dry-run", ...args], {
      environment,
      executablePresent,
      listDisabled: async () => [],
      runner: {
        async run(command) {
          commands.push(command.executable);
          return { exitCode: 1, stdout: "" };
        },
      },
      scan: (workspaceDirectory, commandRunner) =>
        createInventoryScanner({
          now: () => new Date(0),
          environment: { ...environment, workspaceDirectory },
          commandRunner,
          executablePresent,
        }).scan({}),
    });
  async function plan(...args: string[]) {
    const { output } = await run(
      "--all",
      "--workspace",
      env.workspace,
      ...args,
    );
    expect(output).toMatchObject({ kind: "catalog-import-plan" });
    return output as Awaited<ReturnType<typeof previewCatalogImport>>;
  }
  return { env, tools, file, commands, run, plan, text };
}
it("previews offline and offers an exact package only when a supported runner exists", async () => {
  const { run, plan, tools, env, file, text, commands } = await fixture();
  expect(await run("--all")).toMatchObject({
    exitCode: 3,
    output: {
      results: [{ status: "skipped", reason: "missing-manager" }],
      actions: [],
    },
  });
  tools.push("npx");
  const preview = await plan();
  expect(preview.actions).toMatchObject([
    {
      network: true,
      prerequisites: [
        expect.stringContaining("package-trust:npx:skills@1.9.0:"),
        "resolve-revision",
      ],
    },
  ]);
  expect(await plan()).toEqual(preview);
  expect(commands).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(text);
  for (const p of [env.state, env.cache, env.workspace, env.home, env.config])
    expect(await readdir(p)).toEqual([]);
  const validate = new Ajv2020({ strict: false }).compile(
    JSON.parse(await readFile("schemas/cli-v1.schema.json", "utf8")),
  );
  expect(validate(preview), JSON.stringify(validate.errors)).toBe(true);
  expect(formatCliOutput(preview, false)).toContain("skills@1.9.0");
});
it("combines actual shared paths, preserves distinct assignments and recomputes readers after filtering", async () => {
  const { env, plan, tools, run } = await fixture(
    ["skills", "codex", "claude", "agy"],
    [
      skill({
        user: ["codex", "claude-code", "universal"],
        project: ["antigravity", "codex", "universal"],
      }),
    ],
  );
  await mkdir(join(env.home, ".gemini", "antigravity"), { recursive: true });
  expect((await run("--all")).exitCode).toBe(2);
  const all = await plan();
  expect(all.actions.map((a) => a.assignments.map((r) => r.target))).toEqual([
    ["claude-code"],
    ["codex", "universal"],
    ["antigravity", "codex", "universal"],
  ]);
  expect(
    all.results.find((a) => a.target === "universal" && a.scope === "user")
      ?.readers,
  ).toEqual(["codex"]);
  expect((await plan("--target", "codex")).results).toMatchObject([
    { status: "eligible" },
    { reason: "extra-readers" },
  ]);
  tools.push("gemini");
  expect(
    (await plan("--target", "codex", "--scope", "user")).results,
  ).toMatchObject([
    { reason: "extra-readers", readers: ["codex", "gemini-cli"] },
  ]);
});
it("checks existing source and scope independently of the display name", async () => {
  const { env, plan } = await fixture(
    ["skills", "claude"],
    [skill({ user: ["universal", "claude-code"], project: ["universal"] })],
  );
  const canonical = join(env.home, ".agents", "skills", "lint");
  await mkdir(canonical, { recursive: true });
  await writeFile(
    join(canonical, "SKILL.md"),
    "---\nname: lint\ndescription: test\n---\n",
  );
  const lock = join(env.state, "skills", ".skill-lock.json");
  await mkdir(dirname(lock));
  async function record(source: string) {
    await writeFile(
      lock,
      JSON.stringify({
        version: 3,
        skills: {
          lint: {
            source,
            sourceType: "github",
            sourceUrl: "https://github.com/" + source + ".git",
            skillPath: "SKILL.md",
          },
        },
      }),
    );
  }
  await record("example/tools");
  expect((await plan()).results).toMatchObject([
    { status: "eligible" },
    { status: "unchanged" },
    { status: "eligible" },
  ]);
  await record("other/tools");
  expect((await plan()).results).toMatchObject([
    { reason: "source-conflict" },
    { reason: "source-conflict" },
    { status: "eligible" },
  ]);
});
it("distinguishes a missing agent, a missing manager, unavailable routes, pins and independent work", async () => {
  const { plan, env } = await fixture(
    ["codex"],
    [
      plugin({
        user: ["codex", "claude-code", "antigravity", "other"],
        project: ["codex"],
      }),
      { ...skill({ user: ["universal"] }), revision: { version: "2.1.0" } },
    ],
  );
  await mkdir(join(env.home, ".claude"));
  const preview = await plan();
  expect(preview.results.map((a) => a.reason)).toEqual([
    "missing-agent",
    "missing-manager",
    null,
    "unsupported-target",
    "unsupported-scope",
    "unverified-pin",
  ]);
  expect(preview.actions).toMatchObject([
    {
      operation: "install-plugin",
      prerequisites: [
        "create-marketplace",
        "register-marketplace",
        "verify-plugin-dependencies",
        "activate-plugin",
        "resolve-revision",
      ],
    },
  ]);
});
it("does not authorize two sources for a single path or follow a linked parent", async () => {
  const single = skill({ user: ["universal"] });
  const { plan, env, run, text } = await fixture(
    ["skills"],
    [single, { ...single, source: { repository: "other/tools" } }],
  );
  expect((await plan()).actions).toEqual([]);
  await symlink(
    env.workspace,
    join(env.home, ".agents"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const id = catalogRequests(parseCatalog(text))[0]!.itemId;
  expect(await run("--select", id)).toMatchObject({
    exitCode: 3,
    output: { results: [{ reason: "protected-destination" }] },
  });
  expect(await readdir(env.workspace)).toEqual([]);
});
it("refuses implicit selection, mutation flags and malformed input without echoing the document", async () => {
  const { file, run } = await fixture();
  for (const args of [
    [],
    ["--yes", "--all"],
    ["--all", "--select", "x"],
    ["--select", "x"],
  ])
    expect((await run(...args)).exitCode).toBe(2);
  expect(await run("--all", "--target", "unknown")).toMatchObject({
    exitCode: 3,
    output: { results: [], actions: [] },
  });
  await writeFile(file, "schemaVersion: 1\nitems: [sensitive-value]");
  const invalid = await run("--all");
  expect(invalid.exitCode).toBe(2);
  expect(JSON.stringify(invalid.output)).not.toContain("sensitive-value");
});

it("keeps project blockers local and rejects competing Vercel lock entries even with separate paths", async () => {
  const items = [
    skill({ user: ["universal"], project: ["universal"] }),
    {
      ...skill({ user: ["claude-code"] }),
      source: { repository: "other/tools" },
    },
  ];
  const { env, run, plan } = await fixture(["skills", "claude"], items);
  expect(
    await run(
      "--workspace",
      join(env.root, "absent"),
      "--all",
      "--scope",
      "project",
    ),
  ).toMatchObject({
    exitCode: 3,
    output: { results: [{ reason: "invalid-workspace" }] },
  });
  await mkdir(join(env.workspace, ".git"));
  expect((await plan()).results.map((a) => a.reason)).toEqual([
    "destination-conflict",
    "protected-destination",
    "destination-conflict",
  ]);
});
it("checks the actual marketplace manifest, including when registration is still needed", async () => {
  const { env, plan } = await fixture(
    ["codex", "agy"],
    [plugin({ user: ["codex", "antigravity"] })],
  );
  const root = join(env.home, ".claude", "plugins", "marketplaces", "team");
  const manifest = join(root, ".claude-plugin", "marketplace.json");
  await mkdir(dirname(manifest), { recursive: true });
  const record = (name: string, repo: string) =>
    writeFile(
      manifest,
      JSON.stringify({
        name: "team",
        plugins: [{ name, source: { source: "github", repo } }],
      }),
    );
  await record("unrelated", "other/source");
  const first = await plan();
  expect(first.results).toMatchObject([
    {
      prerequisites: [
        "add-marketplace-entry",
        "associate-marketplace",
        "verify-plugin-dependencies",
        "activate-plugin",
        "resolve-revision",
      ],
    },
    {
      prerequisites: [
        "register-marketplace",
        "add-marketplace-entry",
        "verify-plugin-dependencies",
        "activate-plugin",
        "resolve-revision",
      ],
    },
  ]);
  await record("unrelated", "other/revised");
  expect((await plan()).planId).not.toBe(first.planId);
  await record("review", "other/source");
  expect((await plan()).results.map((a) => a.reason)).toEqual([
    "marketplace-conflict",
    "marketplace-conflict",
  ]);
  await record("review", "example/tools");
  await mkdir(join(env.home, ".codex"));
  await writeFile(
    join(env.home, ".codex", "config.toml"),
    '[marketplaces.team]\nsource_type = "local"\nsource = ' +
      JSON.stringify(root) +
      "\n",
  );
  expect((await plan("--target", "codex")).results).toMatchObject([
    {
      status: "eligible",
      prerequisites: [
        "verify-plugin-dependencies",
        "activate-plugin",
        "resolve-revision",
      ],
    },
  ]);
});

it("checks both Claude scopes and shares a single cache operation", async () => {
  const { plan } = await fixture(
    ["claude"],
    [plugin({ user: ["claude-code"], project: ["claude-code"] })],
  );
  expect((await plan()).actions).toMatchObject([
    {
      operation: "install-plugin",
      assignments: [{ scope: "user" }, { scope: "project" }],
    },
  ]);
});
it("skips the whole Plugin on a conflicting marketplace and preserves independent work", async () => {
  const { env, plan } = await fixture(
    ["claude", "codex", "agy", "skills"],
    [
      plugin({ user: ["codex", "claude-code", "antigravity"] }),
      skill({ user: ["universal"] }),
    ],
  );
  const root = join(env.root, "other");
  const manifest = join(root, ".agents", "plugins", "marketplace.json");
  await mkdir(dirname(manifest), { recursive: true });
  await writeFile(
    manifest,
    JSON.stringify({
      name: "team",
      plugins: [
        { name: "review", source: { source: "github", repo: "other/tools" } },
      ],
    }),
  );
  await mkdir(join(env.home, ".codex"));
  await writeFile(
    join(env.home, ".codex", "config.toml"),
    '[marketplaces.team]\nsource_type = "local"\nsource = ' +
      JSON.stringify(root) +
      "\n",
  );
  const preview = await plan();
  expect(preview.results.map((a) => a.status)).toEqual([
    "blocked",
    "blocked",
    "blocked",
    "eligible",
  ]);
  expect(preview.actions).toMatchObject([{ operation: "install-skill" }]);
});
it("blocks unsafe Manager locks in the affected scope only", async () => {
  const { env, plan } = await fixture(
    ["skills"],
    [skill({ user: ["universal"], project: ["universal"] })],
  );
  const lock = join(env.workspace, "skills-lock.json");
  await writeFile(lock, "{");
  expect((await plan()).results).toMatchObject([
    { status: "eligible" },
    { reason: "invalid-lock" },
  ]);
  await writeFile(lock, JSON.stringify({ version: 17, skills: {} }));
  expect((await plan()).results).toMatchObject([
    { status: "eligible" },
    { reason: "unsupported-lock" },
  ]);
});
