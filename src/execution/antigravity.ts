import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { z } from "zod";
import {
  configSchema,
  importsSchema,
  parseRecord,
} from "../inventory/antigravity-records.js";
import { hashSkillDirectory } from "../inventory/content-hash.js";
import { digest, readStableRegularFile } from "../inventory/evidence.js";
import { stringifyModel } from "../model/json.js";
import type { Inventory, ManagedRemovalAction } from "../model/types.js";

async function readRecord<T>(path: string, schema: z.ZodType<T>) {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const file = stats === null ? null : await readStableRegularFile(path, stats);
  const parsed = parseRecord(
    stats === null ? "{}" : (file?.bytes.toString("utf8") ?? ""),
    schema,
  );
  if (parsed === null) throw new Error("Unsafe Antigravity owner document");
  return { parsed, hash: file ? digest(file.bytes).digest : null };
}

export async function records(
  configPath: string,
  importsPath: string,
  exclude?: string,
) {
  const config = await readRecord(configPath, configSchema);
  const imports = await readRecord(importsPath, importsSchema);
  if (exclude && config.parsed.plugins) delete config.parsed.plugins[exclude];
  if (config.parsed.plugins && !Object.keys(config.parsed.plugins).length)
    delete config.parsed.plugins;
  return {
    selectedImport: imports.parsed.imports?.find(
      (item) => item.name === exclude,
    ),
    config: config.hash,
    imports: imports.hash,
    contents: stringifyModel(
      {
        config: config.parsed,
        imports: (imports.parsed.imports ?? []).filter(
          (item) => item.name !== exclude,
        ),
      },
      0,
    ),
  };
}

/** The scheduler serializes actions that share these documents. Advance the
 * expected hashes only after verifying the previous uninstall's collateral. */
export function createAntigravityRemovalGuard(inventory: Inventory) {
  let previous: { config: string | null; imports: string | null } | undefined;
  return async (action: ManagedRemovalAction) => {
    const target = action.target;
    const plugin =
      target.kind === "plugin"
        ? inventory.plugins.find((item) => item.id === target.pluginBoundaryId)
        : null;
    if (
      !plugin?.antigravity ||
      plugin.antigravity.scope.kind !== "user" ||
      plugin.availability.control.kind !== "native" ||
      plugin.availability.control.mechanism !== "antigravity-plugin-enabled"
    )
      throw new Error("Missing Antigravity Plugin evidence");
    const { root, treeHash, importHash } = plugin.antigravity;
    const layer = plugin.availability.control.layers[0]!;
    const config = join(dirname(dirname(root)), "config.json");
    const imports = join(dirname(config), "import_manifest.json");
    if (
      layer.path !== config ||
      ![config, imports].every((path) =>
        action.effects.some(
          (effect) => effect.kind === "modify-path" && effect.path === path,
        ),
      ) ||
      !action.effects.some(
        (effect) => effect.kind === "remove-path" && effect.path === root,
      )
    )
      throw new Error("Unexpected Antigravity removal effects");
    for (const path of [
      root,
      dirname(root),
      dirname(config),
      dirname(dirname(config)),
    ])
      if (!(await lstat(path)).isDirectory())
        throw new Error("Antigravity Plugin directory changed");
    const before = await records(config, imports, plugin.pluginId);
    const expected = previous ?? {
      config: layer.preimageHash?.digest ?? null,
      imports: importHash?.digest ?? null,
    };
    if (
      before.config !== expected.config ||
      before.imports !== expected.imports ||
      treeHash !== (await hashSkillDirectory(root))
    )
      throw new Error(
        "Antigravity Plugin or owner documents changed since review",
      );
    return async () => {
      const after = await records(config, imports);
      if (before.contents !== after.contents)
        throw new Error(
          "Antigravity retained the Plugin record or changed unrelated owner settings",
        );
      previous = { config: after.config, imports: after.imports };
    };
  };
}
