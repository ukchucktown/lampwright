import { join } from "node:path";
import type { z } from "zod";
import { ANTIGRAVITY_EXECUTABLE } from "../adapter/built-ins.js";
import type {
  NativeControlDocumentEvidence,
  PluginBoundary,
  ProtectionStatus,
} from "../model/types.js";
import { readAvailabilityDocument } from "./availability-evidence.js";
import {
  configSchema,
  importsSchema,
  parseRecord,
} from "./antigravity-records.js";
import type { InventoryCommandRunner } from "./types.js";

type ImportRecord = NonNullable<
  z.infer<typeof importsSchema>["imports"]
>[number];

/** Private to one scan. Only the selected record and setting leave the document reader. */
interface UserRecords {
  readonly config: NativeControlDocumentEvidence;
  readonly imports: NativeControlDocumentEvidence;
  readonly configValid: boolean;
  readonly importsValid: boolean;
  readonly record: ImportRecord | null;
  readonly enabled: boolean | null;
  readonly executablePresent: boolean;
}

export interface AntigravityEvidence {
  readonly name: string;
  readonly ownership: PluginBoundary["ownership"];
  readonly bundle: NonNullable<PluginBoundary["antigravity"]>;
  readonly protection: ProtectionStatus;
  readonly user: UserRecords | null;
  readonly nameMatches: boolean;
  readonly bundleIssue: string | null;
  readonly checkoutIssue: string | null;
  readonly requiresSetup: boolean;
}

export async function readAntigravityRecords(
  configRoot: string,
  runner: InventoryCommandRunner,
  executablePresent: (executable: string) => Promise<boolean>,
): Promise<(name: string) => UserRecords> {
  const read = (name: string) =>
    readAvailabilityDocument(
      join(configRoot, name),
      "json",
      { kind: "user" },
      "user",
      true,
      runner,
    );
  const [config, imports, available] = await Promise.all([
    read("config.json"),
    read("import_manifest.json"),
    executablePresent(ANTIGRAVITY_EXECUTABLE).catch(() => false),
  ]);
  const settings = config.unsafe
    ? null
    : parseRecord(config.text ?? "{}", configSchema);
  const registry = imports.unsafe
    ? null
    : parseRecord(imports.text ?? "{}", importsSchema);
  return (name) => ({
    config: config.evidence,
    imports: imports.evidence,
    configValid: settings !== null,
    importsValid: registry !== null,
    record: registry?.imports?.find((item) => item.name === name) ?? null,
    enabled: settings?.plugins?.[name]?.enabled ?? null,
    executablePresent: available,
  });
}

/** All three operations require a safe user configuration. The import record
 * matters only to operations that can rewrite the import registry. */
export function configIssue(user: UserRecords): string | null {
  if (!user.configValid)
    return "Antigravity configuration is malformed or unsafe";
  const { git, filesystem } = user.config.protection;
  return git.kind === "protected" || filesystem.kind !== "writable"
    ? "Antigravity configuration is protected or read-only"
    : null;
}
