import { dirname, join } from "node:path";
import { mkdir, realpath, readdir, lstat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { ANTIGRAVITY_EXECUTABLE } from "../adapter/built-ins.js";
import type { CatalogImportAssignment } from "../catalog/import.js";
import { inspectOutput, writeReviewedDocument } from "../catalog/save.js";
import {
  bindingsSchema,
  inspectSource,
  type AntigravityBinding,
} from "../inventory/antigravity-source.js";
import { pluginName } from "../inventory/antigravity-records.js";
import {
  readBindings,
  antigravityDestinationIssue,
  antigravityBindingsPath,
  associationPaths,
  associationEvidence,
} from "../inventory/catalog-association.js";
import { hashSkillDirectory } from "../inventory/content-hash.js";
import {
  marketplaceDocument,
  localRegistration,
  declaredDependencies,
} from "../inventory/catalog-marketplace.js";
import type { CatalogDestinationOptions } from "../inventory/catalog-destination.js";
import { hasCode } from "../inventory/agent-destination.js";
import { createInventoryScanner } from "../inventory/scanner.js";
import { records } from "./antigravity.js";
import {
  privateEnvironment,
  prepareIsolatedExecutionWorkingDirectory,
} from "./state.js";
import type { ExecutionProcessRunner } from "./types.js";
import type { pluginSource } from "./catalog-github.js";
import {
  checkPlugin,
  ensureMarketplaceEntry,
  ensureDirectory,
  verifyPluginResources,
  type CatalogPlugin,
} from "./catalog-marketplace.js";

async function absent(path: string) {
  return lstat(path).then(
    () => false,
    (error: unknown) => hasCode(error, "ENOENT"),
  );
}
function ownerPaths(home: string) {
  const root = join(home, ".gemini", "config");
  return {
    config: join(root, "config.json"),
    imports: join(root, "import_manifest.json"),
    plugins: join(root, "plugins"),
  };
}
export async function installAntigravityPlugin(
  item: CatalogPlugin,
  assignment: CatalogImportAssignment,
  commit: string,
  source: Awaited<ReturnType<typeof pluginSource>>,
  context: CatalogDestinationOptions,
  processRunner: ExecutionProcessRunner,
  recheck: (checkpoint?: boolean) => Promise<void>,
) {
  const { environment, runner } = context;
  const { name } = item;
  const { repository, marketplace } = item.source;
  const method = source.root ? "install" : "import";
  const recordSource = method === "install" ? "antigravity" : "claude-code";
  const manifest = source.root ?? source.manifest;
  checkPlugin(
    assignment.scope === "user" &&
      pluginName.safeParse(name).success &&
      manifest?.name === name,
    "plugin-name-mismatch",
  );
  checkPlugin(
    !declaredDependencies(manifest.dependencies),
    "plugin-dependencies",
  );
  const { config, imports, plugins } = ownerPaths(environment.homeDirectory);
  const destination = join(plugins, name);
  const bindingPath = antigravityBindingsPath(environment);
  const existing = await readBindings(bindingPath);
  checkPlugin(
    existing && !(await antigravityDestinationIssue(environment, name)),
    "association-conflict",
  );
  const before = await records(config, imports, name);
  checkPlugin(
    !before.selectedImport && (await absent(destination)),
    "destination-conflict",
  );
  const names = async () =>
    await readdir(plugins).catch((error: unknown) => {
      if (!hasCode(error, "ENOENT")) throw error;
      return [] as string[];
    });
  const previous = await names();
  checkPlugin(
    !previous.some((n) => n.toLowerCase() === name.toLowerCase()),
    "destination-conflict",
  );

  const temp = await prepareIsolatedExecutionWorkingDirectory();
  try {
    const cwd = await realpath(temp.cwd);
    const home = join(cwd, "home");
    await mkdir(home);
    const env = privateEnvironment(home);
    const git = async (args: string[]) => {
      const result = await processRunner.run({
        command: { executable: "git", arguments: args },
        cwd,
        environment: env,
        isolatedEnvironment: true,
      });
      checkPlugin(result.exitCode === 0, "checkout-failed");
      return result.stdout.trim();
    };
    const url = "https://github.com/" + repository + ".git";
    await recheck();
    await git([
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "--no-tags",
      "--no-recurse-submodules",
      "--",
      url,
      "repository",
    ]);
    checkPlugin(
      (await git(["-C", "repository", "rev-parse", "HEAD"])) === commit &&
        (await git([
          "-C",
          "repository",
          "config",
          "--local",
          "--get-all",
          "remote.origin.url",
        ])) === url,
      "unverified-revision",
    );
    const input = join(cwd, "input", name);
    const hash = await inspectSource(
      join(cwd, "repository"),
      name,
      method,
      input,
    );
    await verifyPluginResources(input, source.resources);
    const command = {
      executable: ANTIGRAVITY_EXECUTABLE,
      arguments: ["plugin", method, input],
    };
    const trial = await processRunner.run({
      command,
      cwd,
      environment: env,
      isolatedEnvironment: true,
    });
    if (trial.exitCode !== 0) return false;
    const stage = ownerPaths(home);
    const stagedRecords = await records(stage.config, stage.imports, name);
    const preview = await createInventoryScanner({
      environment: { homeDirectory: home, workspaceDirectory: cwd },
      commandRunner: runner,
      now: () => new Date(0),
      executablePresent: async (tool) => tool === ANTIGRAVITY_EXECUTABLE,
    }).scan({});
    const expected = preview.plugins[0];
    checkPlugin(
      preview.plugins.length === 1 &&
        expected?.pluginId === name &&
        expected.antigravity?.treeHash &&
        expected.availability.status !== "unresolved" &&
        stagedRecords.selectedImport?.source === recordSource &&
        (await hashSkillDirectory(input)) === hash,
      "conversion-failed",
    );
    await verifyPluginResources(
      join(stage.plugins, name),
      source.resources.filter((r) => r.path.startsWith("skills/")),
    );
    await recheck();
    const entry: AntigravityBinding = {
      name,
      method,
      source: { github: repository },
      treeHash: expected.antigravity.treeHash,
      commit,
    };
    let association: (() => Promise<boolean>) | undefined;
    if (marketplace) {
      const paths = associationPaths(environment, marketplace);
      const owner = await marketplaceDocument(paths.registry);
      checkPlugin(
        !owner ||
          !Object.hasOwn(owner, marketplace) ||
          localRegistration(owner[marketplace], paths.root),
        "remote-marketplace",
      );
      const definition = await ensureMarketplaceEntry(
        item,
        paths.manifest,
        true,
        commit,
        !source.manifest,
        source.main,
        runner,
        "antigravity",
      );
      const evidence = await associationEvidence(
        environment,
        marketplace,
        name,
        repository,
      );
      checkPlugin(
        evidence?.pluginKey &&
          !existing.plugins.some(
            (record) => record.marketplace?.pluginKey === evidence.pluginKey,
          ),
        "association-conflict",
      );
      entry.marketplace = {
        name: marketplace,
        id: evidence.id,
        pluginKey: evidence.pluginKey,
      };
      association = async () =>
        isDeepStrictEqual(
          definition,
          await marketplaceDocument(paths.manifest),
        ) &&
        isDeepStrictEqual(
          evidence,
          await associationEvidence(environment, marketplace, name, repository),
        );
      await recheck(true);
    }
    await ensureDirectory(dirname(bindingPath), runner);
    await recheck(true);
    const output = await inspectOutput(bindingPath, runner);
    checkPlugin(
      (output.mode === "create" || output.mode === "replace") &&
        isDeepStrictEqual(existing, await readBindings(bindingPath)),
      "protected-destination",
    );
    const next = bindingsSchema.parse({
      version: 1,
      plugins: [...existing.plugins, entry],
    });
    await recheck();
    checkPlugin(
      (!association || (await association())) &&
        (await absent(destination)) &&
        isDeepStrictEqual(before, await records(config, imports, name)),
      "destination-changed",
    );
    const result = await processRunner.run({
      command,
      cwd,
      environment: { DO_NOT_TRACK: "1", DISABLE_TELEMETRY: "1" },
    });
    if (result.exitCode !== 0) return false;
    const after = await records(config, imports, name);
    checkPlugin(
      after.selectedImport?.source === recordSource &&
        isDeepStrictEqual(
          after.selectedImport.components,
          stagedRecords.selectedImport.components,
        ) &&
        after.contents === before.contents &&
        isDeepStrictEqual((await names()).sort(), [...previous, name].sort()) &&
        (await hashSkillDirectory(destination)) === entry.treeHash &&
        (!association || (await association())),
      "verification-failed",
    );
    checkPlugin(
      (await writeReviewedDocument(
        output,
        JSON.stringify(next, null, 2) + "\n",
        runner,
      )) === "completed" &&
        isDeepStrictEqual(next, await readBindings(bindingPath)),
      "verification-failed",
    );
    return true;
  } finally {
    await temp.cleanup();
  }
}
