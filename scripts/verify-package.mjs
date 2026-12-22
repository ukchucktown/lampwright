import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { createRequire } from "node:module";
import { Ajv2020 } from "ajv/dist/2020.js";

import { normalizeNpmPackResult } from "./npm-pack-result.mjs";

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const npmCli = process.env.npm_execpath;
if (typeof npmCli !== "string" || npmCli.length === 0)
  throw new Error("verify-package must be run through an npm script");

const output = execFileSync(
  process.execPath,
  [npmCli, "pack", "--dry-run", "--json", "--ignore-scripts"],
  { encoding: "utf8" },
);
const pack = normalizeNpmPackResult(JSON.parse(output), packageJson.name);
if (pack.name !== packageJson.name || pack.version !== packageJson.version)
  throw new Error("packed name/version does not match package.json");
if (!/\bdisable\b/u.test(packageJson.description))
  throw new Error("packed description omits reversible disable behavior");
if (!/\bupdate\b/u.test(packageJson.description))
  throw new Error("packed description omits targeted Update behavior");
if (!Array.isArray(pack.files) || pack.files.length === 0)
  throw new Error("npm pack returned no files");

const files = new Map(pack.files.map((file) => [file.path, file]));
const exactFiles = new Set([
  "CONTEXT.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "README.md",
  "SECURITY.md",
  "package.json",
]);
const allowedDirectories = ["dist/", "docs/", "schemas/"];
for (const path of files.keys()) {
  if (
    !exactFiles.has(path) &&
    !allowedDirectories.some((directory) => path.startsWith(directory))
  )
    throw new Error(`unintended package file: ${path}`);
  if (
    path.startsWith("src/") ||
    path.startsWith("tests/") ||
    path.startsWith("scripts/") ||
    path.includes("node_modules/") ||
    path.endsWith(".log") ||
    path.includes(".env")
  )
    throw new Error(`forbidden package file: ${path}`);
}

for (const required of [
  "CONTEXT.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "README.md",
  "SECURITY.md",
  "dist/cli.js",
  "dist/catalog/index.js",
  "dist/catalog/index.d.ts",
  "dist/catalog/schema.js",
  "dist/catalog/schema.d.ts",
  "dist/index.d.ts",
  "dist/index.js",
  "dist/availability/types.d.ts",
  "dist/disabled-storage/types.d.ts",
  "dist/update/index.d.ts",
  "dist/planning/add-agent.d.ts",
  "dist/planning/add-agent.js",
  "dist/execution/add-agent.d.ts",
  "dist/execution/add-agent.js",
  "dist/tui/types.d.ts",
  "dist/testing/index.d.ts",
  "dist/testing/index.js",
  "docs/release.md",
  "docs/releases/0.8.1.md",
  "docs/availability.md",
  "docs/availability-controls.md",
  "docs/disabled-storage.md",
  "docs/update.md",
  "docs/execution.md",
  "docs/planning.md",
  "docs/cli.md",
  "docs/catalog.md",
  "docs/tui.md",
  "schemas/adapter-v1.schema.json",
  "schemas/adapter-v2.schema.json",
  "schemas/cli-v1.schema.json",
  "schemas/catalog-v1.schema.json",
]) {
  if (!files.has(required))
    throw new Error(`required package file missing: ${required}`);
}

// Load the compiled API and schemas through the public package exports.
const require = createRequire(import.meta.url);
const cliSchema = require(packageJson.name + "/cli-v1.schema.json");
const schema = require(packageJson.name + "/catalog-v1.schema.json");
const { parseCatalog, serializeCatalog } = await import(packageJson.name);
const example = readFileSync("docs/catalog.md", "utf8")
  .split(/```yaml\r?\n/u)[1]
  ?.split("```")[0];
if (!example) throw new Error("Catalog guide has no YAML example");
const document = parseCatalog(example);
const validate = new Ajv2020().compile(schema);
if (
  !validate(document) ||
  serializeCatalog(document) !==
    serializeCatalog(parseCatalog(serializeCatalog(document)))
)
  throw new Error(
    "The Catalog example does not round-trip through the package API and schema",
  );
for (const definition of [
  "catalogExportEnvelope",
  "catalogImportEnvelope",
  "availabilityPlan",
  "availabilityReport",
  "availabilityPlanEnvelope",
  "availabilityReportEnvelope",
  "updatePlan",
  "updateReport",
  "updatePlanEnvelope",
  "updateReportEnvelope",
  "updateConfirmationEnvelope",
  "addAgentPlan",
  "addAgentReport",
  "addAgentPlanEnvelope",
  "addAgentReportEnvelope",
  "addAgentConfirmationEnvelope",
]) {
  if (
    cliSchema.$defs === null ||
    typeof cliSchema.$defs !== "object" ||
    !(definition in cliSchema.$defs)
  )
    throw new Error(`Lifecycle CLI schema definition missing: ${definition}`);
}

for (const target of exportedTargets(packageJson.exports)) {
  const path = target.replace(/^\.\//u, "");
  if (!files.has(path))
    throw new Error(`package export is not packed: ${target}`);
}
for (const target of Object.values(packageJson.bin)) {
  const path = target.replace(/^\.\//u, "");
  if (!files.has(path))
    throw new Error(`package executable is not packed: ${target}`);
  if (
    !existsSync(path) ||
    !readFileSync(path, "utf8").startsWith("#!/usr/bin/env node\n")
  )
    throw new Error(`package executable has no Node.js shebang: ${target}`);
}

process.stdout.write(
  `Verified ${pack.id}: ${String(pack.entryCount)} intended files, ${String(pack.size)} packed bytes.\n`,
);

function exportedTargets(value) {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(exportedTargets);
}
