import { compareText } from "../model/order.js";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export async function hashSkillDirectory(
  directoryPath: string,
  excludedRootEntries: readonly string[] = [],
  skillBytes?: Buffer | null,
): Promise<string> {
  const hash = createHash("sha256");
  await hashDirectory(
    directoryPath,
    directoryPath,
    hash,
    excludedRootEntries,
    skillBytes,
  );
  return hash.digest("hex");
}

async function hashDirectory(
  rootPath: string,
  directoryPath: string,
  hash: ReturnType<typeof createHash>,
  excludedEntries: readonly string[] = [],
  skillBytes?: Buffer | null,
): Promise<void> {
  const entries = await readdir(directoryPath, { withFileTypes: true });
  entries.sort((left, right) => compareText(left.name, right.name));

  for (const entry of entries) {
    if (excludedEntries.includes(entry.name)) continue;
    // Accept a different spelling only if the filesystem resolves the reserved
    // name to this entry. A distinct case-sensitive sibling remains content.
    const reserved = excludedEntries.find(
      (name) =>
        name.toLowerCase() === entry.name.toLowerCase() &&
        !entries.some((candidate) => candidate.name === name),
    );
    if (reserved) {
      const [actual, expected] = await Promise.all([
        lstat(join(directoryPath, entry.name), { bigint: true }),
        lstat(join(directoryPath, reserved), { bigint: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          },
        ),
      ]);
      if (
        expected &&
        actual.ino !== 0n &&
        actual.dev === expected.dev &&
        actual.ino === expected.ino
      )
        continue;
    }
    const entryPath = join(directoryPath, entry.name);
    const relativePath = relative(rootPath, entryPath).split(sep).join("/");
    const stats = await lstat(entryPath);

    if (stats.isSymbolicLink()) {
      updateField(hash, "link");
      updateField(hash, relativePath);
      updateField(hash, await readlink(entryPath));
    } else if (stats.isDirectory()) {
      updateField(hash, "directory");
      updateField(hash, relativePath);
      await hashDirectory(rootPath, entryPath, hash);
    } else if (stats.isFile()) {
      const content =
        entry.name === "SKILL.md" && skillBytes
          ? skillBytes
          : await readFile(entryPath);
      updateField(hash, "file");
      updateField(hash, relativePath);
      updateBuffer(hash, content);
    } else {
      updateField(hash, "other");
      updateField(hash, relativePath);
    }
  }
}

function updateField(hash: ReturnType<typeof createHash>, value: string): void {
  const content = Buffer.from(value, "utf8");
  updateBuffer(hash, content);
}

function updateBuffer(
  hash: ReturnType<typeof createHash>,
  value: Buffer,
): void {
  hash.update(String(value.byteLength));
  hash.update(":");
  hash.update(value);
}
