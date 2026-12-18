import { join } from "node:path";
import { lstat } from "node:fs/promises";
import { parse as parseToml } from "@iarna/toml";
import { digest, readStableRegularFile } from "../inventory/evidence.js";
import { privateEnvironment } from "./state.js";
import type { ExecutionModuleOptions } from "./types.js";
import { stringifyModel } from "../model/json.js";
import type { CodexClone } from "../model/types.js";
import { CODEX_PLUGIN_ADAPTER_ID } from "../adapter/built-ins.js";

/** Only the isolated download uses the network. No local object IDs go to GitHub. */
export async function verifyPublishedClone(
  clone: CodexClone,
  id: string,
  configuration: string,
  remove: boolean,
  cwd: string,
  options: ExecutionModuleOptions,
  priorConfigurations?: Map<string, string>,
) {
  // A preceding removal may have edited this same TOML file. Accept only its verified result.
  const expected = {
    ...clone,
    configDigest: priorConfigurations?.get(configuration) ?? clone.configDigest,
  };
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
  if (!evidence || stringifyModel(evidence, 0) !== stringifyModel(expected, 0))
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
  const config = async () => {
    const file = await readStableRegularFile(
      configuration,
      await lstat(configuration),
    );
    if (!file) throw new Error("Cannot verify Codex configuration");
    const doc = parseToml(file.bytes.toString("utf8"));
    return {
      hash: digest(file.bytes).digest,
      plugins: { ...(doc.plugins as Record<string, unknown>) },
    };
  };
  const before = await config();
  if (before.hash !== expected.configDigest)
    throw new Error("The Codex configuration changed");
  delete before.plugins[id];
  return async () => {
    const after = await config();
    if (remove && id in after.plugins)
      throw new Error("Codex retained the Plugin configuration");
    delete after.plugins[id];
    if (stringifyModel(before.plugins, 0) !== stringifyModel(after.plugins, 0))
      throw new Error("Codex changed another Plugin configuration");
    priorConfigurations?.set(configuration, after.hash);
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
  };
}
