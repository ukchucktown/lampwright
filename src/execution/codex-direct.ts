import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { lstat } from "node:fs/promises";
import { parse as parseToml } from "@iarna/toml";
import { digest, readStableRegularFile } from "../inventory/evidence.js";
import { privateEnvironment } from "./state.js";
import type { ExecutionModuleOptions } from "./types.js";
import { stringifyModel } from "../model/json.js";
import type {
  CodexClone,
  ManagedRemovalAction,
  RemovalPlan,
} from "../model/types.js";
import { CODEX_PLUGIN_ADAPTER_ID } from "../adapter/built-ins.js";

/** Only the isolated download uses the network. No local object IDs go to GitHub. */
export async function verifyPublishedClone(
  clone: CodexClone,
  id: string,
  configuration: string,
  remove: boolean,
  cwd: string,
  options: ExecutionModuleOptions,
) {
  const environment = privateEnvironment(cwd);
  const git = async (...args: string[]) => {
    const result = await options.processRunner.run({
      command: { executable: "git", arguments: args },
      cwd,
      isolatedEnvironment: true,
      environment,
    });
    if (result.exitCode !== 0)
      throw new Error("Cannot verify published Codex Plugin history");
    return result.stdout.trimEnd();
  };
  const mirror = join(cwd, "published.git");
  await git(
    "clone",
    "--bare",
    "--no-recurse-submodules",
    "--",
    clone.origin,
    mirror,
  );
  const published = (...args: string[]) => git("-C", mirror, ...args);
  const latest = await published("rev-parse", "refs/heads/main");
  if (!/^[a-f0-9]{40}$/.test(latest))
    throw new Error("Missing published main branch");
  const revisions = new Set(
    (await published("rev-list", "refs/heads/main")).split("\n"),
  );
  if (!revisions.has(clone.head))
    throw new Error("Installed commit is outside published main history");
  const tags = new Set(
    (
      await published(
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/tags",
      )
    ).split("\n"),
  );
  const objects = new Set(
    (
      await published("rev-list", "--objects", "--no-object-names", "--all")
    ).split("\n"),
  );
  const current = async () =>
    (await options.scan()).plugins.find(
      (p) => p.adapterId === CODEX_PLUGIN_ADAPTER_ID && p.pluginId === id,
    );
  const fresh = await current();
  const management = remove
    ? fresh?.removal.managed
    : fresh?.update.kind === "managed"
      ? fresh.update.operation
      : null;
  if (
    management?.availability.kind !== "available" ||
    management.effects.some(
      (effect) =>
        effect.protection.filesystem.kind === "read-only" ||
        (effect.path !== clone.path &&
          effect.protection.git.kind === "protected"),
    )
  )
    throw new Error(
      "The reviewed Codex command or its writable paths are no longer available",
    );
  const evidence = management.codexClone;
  if (!evidence || stringifyModel(evidence, 0) !== stringifyModel(clone, 0))
    throw new Error("The reviewed Codex Plugin or catalog changed");
  const local = (...args: string[]) =>
    git("--no-optional-locks", "-C", clone.path, ...args);
  const refs = await local("for-each-ref", "--format=%(refname) %(objectname)");
  if (
    digest(Buffer.from(refs)).digest !== clone.refs ||
    refs.split("\n").some((r) => r.startsWith("refs/tags/") && !tags.has(r))
  )
    throw new Error("The Codex Plugin has unverified Git references");
  const contents = await local(
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objectname)",
  );
  if (!contents || contents.split("\n").some((object) => !objects.has(object)))
    throw new Error("The Codex Plugin contains unpublished Git objects");
  const check = await checkConfiguration(
    configuration,
    id,
    clone.configDigest,
    remove,
  );
  return async () => {
    const hash = await check();
    if (!remove) {
      const updated = await current();
      const installed =
        updated?.update.kind === "managed"
          ? updated.update.operation.codexClone
          : null;
      if (
        installed?.head !== latest ||
        installed.origin !== clone.origin ||
        installed.catalogDigest !== clone.catalogDigest
      )
        throw new Error(
          "Codex did not install the verified main revision from the reviewed catalog",
        );
    }
    return hash;
  };
}

function table(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

async function readConfiguration(path: string, id: string, absent: boolean) {
  const file = await readStableRegularFile(path, await lstat(path));
  if (!file) throw new Error("Cannot verify Codex configuration");
  const doc = parseToml(
    new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
  );
  const plugins: unknown = doc.plugins;
  if (plugins !== undefined && !table(plugins))
    throw new Error("Invalid Codex Plugin configuration");
  const present = plugins !== undefined && Object.hasOwn(plugins, id);
  if (present === absent)
    throw new Error(
      absent
        ? "Codex retained the Plugin configuration"
        : "Missing Codex Plugin configuration",
    );
  if (plugins) {
    if (present) {
      const entry = plugins[id];
      if (!table(entry)) throw new Error("Invalid Codex Plugin settings");
      // Codex can materialize its default when refreshing an enabled Plugin.
      if (!Object.hasOwn(entry, "enabled")) entry.enabled = true;
    }
    if (!Object.keys(plugins).length) delete doc.plugins;
  }
  return { doc, hash: digest(file.bytes).digest };
}

async function checkConfiguration(
  path: string,
  id: string,
  expectedDigest: string,
  remove: boolean,
) {
  const before = await readConfiguration(path, id, false);
  if (before.hash !== expectedDigest)
    throw new Error("The Codex configuration changed");
  if (remove) {
    const plugins = before.doc.plugins as Record<string, unknown>;
    delete plugins[id];
    if (!Object.keys(plugins).length) delete before.doc.plugins;
  }
  return async () => {
    const after = await readConfiguration(path, id, remove);
    // Compare parsed TOML directly. JSON serialization loses types such as dates and large integers.
    if (!isDeepStrictEqual(before.doc, after.doc))
      throw new Error(
        "Codex changed settings outside the approved Plugin operation",
      );
    return after.hash;
  };
}

/** Only plans that replace a verified clone need to track shared Codex configuration across commands. */
export function createCodexRemovalGuard(plan: RemovalPlan) {
  const digests = new Map<string, string>();
  for (const action of plan.actions) {
    if (action.kind !== "managed-removal" || !action.codexClone) continue;
    const path = action.effects.find((e) => e.kind === "modify-path")!.path;
    digests.set(path, action.codexClone.configDigest);
  }
  return async (
    action: ManagedRemovalAction,
    cwd: string | undefined,
    options: ExecutionModuleOptions,
  ) => {
    if (
      action.adapterId !== CODEX_PLUGIN_ADAPTER_ID ||
      action.owner.kind !== "plugin"
    )
      return null;
    const path = action.effects.find((e) => e.kind === "modify-path")?.path;
    if (!path || !digests.has(path)) return null;
    const expected = digests.get(path)!;
    const id = action.owner.pluginId;
    if (action.codexClone && !cwd)
      throw new Error("Missing isolated Codex working directory");
    const check = action.codexClone
      ? await verifyPublishedClone(
          { ...action.codexClone, configDigest: expected },
          id,
          path,
          true,
          cwd!,
          options,
        )
      : await checkConfiguration(path, id, expected, true);
    return async () => {
      const next = await check();
      const cache = action.effects.find((e) => e.kind === "remove-path")!.path;
      const absent = await lstat(cache)
        .then(() => false)
        .catch((err: NodeJS.ErrnoException) => err.code === "ENOENT");
      if (!absent) throw new Error("Codex retained the Plugin cache");
      digests.set(path, next);
    };
  };
}
