import { lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { parseRecord, pluginName } from "./antigravity-records.js";
import { hashSkillDirectory } from "./content-hash.js";
import { pathKey, readStableRegularFile } from "./evidence.js";

const segment = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
const relativeDirectory = z
  .string()
  .refine((path) =>
    path.split("/").every((part) => segment.test(part) && !part.endsWith(".")),
  );
const binding = z.strictObject({
  name: pluginName,
  method: z.enum(["install", "import"]),
  source: z.union([
    z.strictObject({
      path: z
        .string()
        .refine(
          (value) =>
            isAbsolute(value) &&
            !value.startsWith("\\\\") &&
            resolve(value) === value &&
            !/[\p{Cc}\p{Cf}]/u.test(value),
        ),
    }),
    z.strictObject({
      github: z
        .string()
        .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/)
        .refine((repo) => !repo.endsWith(".") && !repo.endsWith(".git")),
      subdirectory: relativeDirectory.optional(),
    }),
  ]),
  treeHash: z.string().regex(/^[a-f0-9]{64}$/),
  commit: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  marketplace: z
    .strictObject({
      id: z.string().min(1),
      pluginKey: z.string().min(1),
      name: z
        .string()
        .max(128)
        .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
        .optional(),
    })
    .optional(),
});
export type AntigravityBinding = z.infer<typeof binding>;
export const bindingsSchema = z
  .strictObject({ version: z.literal(1), plugins: z.array(binding) })
  .refine(
    ({ plugins }) =>
      new Set(plugins.map((item) => item.name.toLowerCase())).size ===
      plugins.length,
  );
export const receiptSchema = z.strictObject({
  head: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .nullable()
    .default(null),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  treeHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export async function regularFile(path: string) {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stats) return null;
  const file = await readStableRegularFile(path, stats);
  if (!file || pathKey(file.canonicalPath) !== pathKey(path))
    throw new Error("Expected an unlinked, stable Antigravity document");
  return file;
}

/** Stage only the reviewed ordinary files. Never copy the checkout or follow a link. */
export async function inspectSource(
  root: string,
  name: string,
  method: AntigravityBinding["method"],
  destination?: string,
) {
  if (
    pathKey(await realpath(root)) !== pathKey(root) ||
    !(await lstat(root)).isDirectory()
  )
    throw new Error("Unsafe Antigravity source directory");
  const manifests = [
    "plugin.json",
    ".antigravity-plugin/plugin.json",
    ".gemini-plugin/plugin.json",
    ".claude-plugin/plugin.json",
  ];
  const allowed =
    method === "import" ? manifests.slice(-1) : manifests.slice(0, -1);
  const found: string[] = [];
  for (const file of manifests) {
    const [parent] = file.split("/");
    if (
      file.includes("/") &&
      !(await lstat(join(root, parent!)).catch(() => null))?.isDirectory()
    )
      continue;
    const entry = await regularFile(join(root, file));
    if (!entry) continue;
    const manifest = parseRecord(
      entry.bytes.toString("utf8"),
      z.looseObject({ name: pluginName }),
    );
    // A native root manifest can coexist with metadata for the same
    // Plugin in another agent. Only the native manifest controls install.
    if (
      method === "install" &&
      found.includes("plugin.json") &&
      file === ".claude-plugin/plugin.json" &&
      manifest?.name === name
    )
      continue;
    if (!manifest || manifest.name !== name || !allowed.includes(file))
      throw new Error(
        "The source manifest does not match the selected Antigravity Plugin and method",
      );
    found.push(file);
  }
  if (found.length !== 1)
    throw new Error(
      "Expected one matching Plugin manifest in the source directory",
    );
  async function visit(directory: string, target?: string) {
    if (target) await mkdir(target, { recursive: true });
    for (const key of await readdir(directory)) {
      if (directory === root && key === ".git") continue;
      const path = join(directory, key);
      const stats = await lstat(path);
      if (
        key.toLowerCase() === ".git" ||
        key === ".gitmodules" ||
        stats.isSymbolicLink()
      )
        throw new Error(
          "Linked or nested source trees cannot update an Antigravity Plugin",
        );
      if (stats.isDirectory())
        await visit(path, target ? join(target, key) : undefined);
      else {
        const file = await regularFile(path);
        if (!file)
          throw new Error("The Plugin source changed during inspection");
        if (target)
          await writeFile(join(target, key), file.bytes, {
            flag: "wx",
            mode: stats.mode & 0o777,
          });
      }
    }
  }
  await visit(root, destination);
  const hash = await hashSkillDirectory(root, [".git"]);
  if (destination && hash !== (await hashSkillDirectory(destination)))
    throw new Error("Staged Plugin content does not match the source");
  return hash;
}
