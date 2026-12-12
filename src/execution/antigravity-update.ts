import { mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInventoryScanner } from "../inventory/scanner.js";
import { effectGitBlock } from "../update/marketplace.js";
import { antigravityCheckout } from "../inventory/antigravity-checkout.js";
import type { InventoryCommandRunner } from "../inventory/types.js";
import { inspectSource } from "../inventory/antigravity-source.js";
import { hashSkillDirectory } from "../inventory/content-hash.js";
import { stringifyModel } from "../model/json.js";
import type { Inventory, ManagedUpdateEvidence } from "../model/types.js";
import type { ExecutionModuleOptions } from "./types.js";
import { records } from "./antigravity.js";
import { commitAvailabilityMutation } from "./availability-documents.js";
import {
  ensureStateDirectory,
  prepareIsolatedExecutionWorkingDirectory,
} from "./state.js";

function privateEnvironment(home: string) {
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_CACHE_HOME: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    GIT_CONFIG_GLOBAL: join(home, "empty-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.followRedirects",
    GIT_CONFIG_VALUE_0: "false",
    DO_NOT_TRACK: "1",
    DISABLE_TELEMETRY: "1",
  };
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "PATHEXT"])
    if (process.env[key]) env[key] = process.env[key];
  return env;
}

function findTarget(inventory: Inventory, operation: ManagedUpdateEvidence) {
  const selected = inventory.plugins.find(
    (item) =>
      item.antigravity?.scope.kind === "user" &&
      item.pluginId === operation.externalId,
  );
  if (
    !selected?.antigravity ||
    selected.update.kind !== "managed" ||
    selected.update.operation.antigravity?.binding !==
      operation.antigravity?.binding
  )
    throw new Error(
      "The selected Antigravity Plugin or its association changed",
    );
  return selected;
}

/** Run the exact owner conversion in a private home first. Import may transform the source manifest. */
export async function refreshAntigravity(
  operation: ManagedUpdateEvidence,
  options: ExecutionModuleOptions,
  attempt: () => void,
) {
  const evidence = operation.antigravity;
  if (
    !evidence ||
    operation.invocation.kind !== "direct" ||
    !operation.effects.some(
      (effect) =>
        effect.path === evidence.receiptPath &&
        effect.kind === "configuration-path",
    )
  )
    throw new Error("Incomplete Antigravity Update evidence");
  const command = operation.invocation.command;
  const temp = await prepareIsolatedExecutionWorkingDirectory();
  try {
    const cwd = await realpath(temp.cwd);
    const home = join(cwd, "home");
    await mkdir(home);
    const environment = privateEnvironment(home);
    attempt();
    if (evidence.acquisition) {
      const clone = await options.processRunner.run({
        command: evidence.acquisition,
        cwd,
        environment,
        isolatedEnvironment: true,
      });
      if (clone.exitCode !== 0)
        throw new Error("The public GitHub source could not be staged");
    }
    const readOnlyGit: InventoryCommandRunner = {
      run: async ({ executable, arguments: args, environment: overrides }) => {
        if (executable !== "git") return { exitCode: 1, stdout: "" };
        return options.processRunner.run({
          command: { executable, arguments: args },
          environment: { ...environment, ...overrides },
          isolatedEnvironment: true,
          cwd,
        });
      },
    };
    const input = join(cwd, "input", operation.externalId);
    const checkout = evidence.checkout;
    const stagedCheckout = checkout
      ? await antigravityCheckout(input, readOnlyGit)
      : null;
    if (typeof stagedCheckout === "string") throw new Error(stagedCheckout);
    if (checkout) {
      if (
        !stagedCheckout ||
        stagedCheckout.origin !== checkout.origin ||
        stagedCheckout.branch !== checkout.branch
      )
        throw new Error(
          "The staged GitHub clone does not match the approved origin and branch",
        );
      const ancestor = await options.processRunner.run({
        command: {
          executable: "git",
          arguments: ["merge-base", "--is-ancestor", checkout.head, "HEAD"],
        },
        cwd: input,
        environment,
        isolatedEnvironment: true,
      });
      if (ancestor.exitCode !== 0)
        throw new Error(
          "The installed Antigravity revision is absent from the published branch history",
        );
    }
    const source = checkout
      ? input
      : evidence.acquisition
        ? join(cwd, "repository", evidence.subdirectory ?? "")
        : operation.source.id;
    const hash = await inspectSource(
      source,
      operation.externalId,
      evidence.method,
      checkout ? undefined : input,
    );
    if (evidence.sourceHash !== null && evidence.sourceHash !== hash)
      throw new Error("The approved local source changed");
    const staged = await options.processRunner.run({
      command,
      cwd,
      environment,
      isolatedEnvironment: true,
    });
    if (staged.exitCode !== 0)
      throw new Error(
        "Antigravity could not prepare the selected Plugin in isolation",
      );
    const preview = await createInventoryScanner({
      environment: { homeDirectory: home, workspaceDirectory: cwd },
      now: options.now,
      commandRunner: checkout
        ? readOnlyGit
        : {
            async run() {
              return { exitCode: 1, stdout: "" };
            },
          },
      executablePresent: async (name) => name === "agy",
    }).scan({});
    const expected = preview.plugins[0];
    const pluginRoot = join(home, ".gemini", "config", "plugins");
    const stagedNames = await readdir(pluginRoot);
    if (
      preview.plugins.length !== 1 ||
      stagedNames.length !== 1 ||
      stagedNames[0] !== operation.externalId ||
      expected?.pluginId !== operation.externalId ||
      !expected.antigravity?.treeHash ||
      expected.availability.status === "unresolved" ||
      stringifyModel(expected.antigravity.checkout ?? null, 0) !==
        stringifyModel(stagedCheckout, 0) ||
      (await hashSkillDirectory(input, [".git"])) !== hash
    )
      throw new Error(
        "The isolated owner result does not identify exactly one safe Antigravity Plugin",
      );
    const current = await options.scan();
    const selected = findTarget(current, operation);
    if (
      selected.update.kind !== "managed" ||
      stringifyModel(selected.update.operation, 0) !==
        stringifyModel(operation, 0)
    )
      throw new Error(
        "The reviewed Antigravity Plugin or Update source changed while staging",
      );
    const control = selected.availability.control;
    const original =
      control.kind === "native" ? control.layers[0]?.selectorValue : null;
    const stagedControl = expected.availability.control;
    const converted =
      stagedControl.kind === "native"
        ? stagedControl.layers[0]?.selectorValue
        : null;
    if (
      original?.kind !== "antigravity-plugin-enabled" ||
      converted?.kind !== "antigravity-plugin-enabled" ||
      ((original.enabled ?? !converted.requiresSetup)
        ? "enabled"
        : "disabled") !== selected.availability.status
    )
      throw new Error(
        "The replacement Plugin would change availability. Review the required configuration in Antigravity first.",
      );
    if (
      selected.antigravity!.treeHash === expected.antigravity.treeHash &&
      checkout?.head === stagedCheckout?.head
    )
      return {
        adapterId: operation.adapterId,
        operationId: operation.operationId,
        verifiedTreeHash: expected.antigravity.treeHash,
        replacementSkipped: true,
      };
    const configRoot = dirname(dirname(selected.antigravity!.root));
    const config = join(configRoot, "config.json");
    const imports = join(configRoot, "import_manifest.json");
    const read = () => records(config, imports, operation.externalId);
    const before = await read();
    const previous = await readdir(join(configRoot, "plugins"));
    for (const effect of operation.effects)
      if (
        effectGitBlock(
          operation,
          effect,
          await options.inspectGitProtection(
            effect.path,
            effect.kind === "antigravity-plugin-checkout"
              ? { kind: "directory" }
              : undefined,
          ),
        )
      )
        throw new Error("An Antigravity effect became Git-protected");
    const actual = await options.processRunner.run({
      command,
      cwd,
      environment: { DO_NOT_TRACK: "1", DISABLE_TELEMETRY: "1" },
    });
    if (actual.exitCode !== 0)
      throw new Error("Antigravity failed to refresh the selected Plugin");
    const after = await read();
    const finalInventory = await options.scan();
    const installed = findTarget(finalInventory, operation);
    const otherCopies = (inventory: Inventory) =>
      inventory.plugins
        .filter((plugin) => plugin.antigravity && plugin.id !== selected.id)
        .map((plugin) => ({
          id: plugin.id,
          hash: plugin.antigravity!.treeHash,
          status: plugin.availability.status,
        }));
    const names = await readdir(join(configRoot, "plugins"));
    if (
      stringifyModel(otherCopies(current), 0) !==
        stringifyModel(otherCopies(finalInventory), 0) ||
      before.config !== after.config ||
      before.contents !== after.contents ||
      after.selectedImport?.source !==
        (evidence.method === "install" ? "antigravity" : "claude-code") ||
      stringifyModel(previous.sort(), 0) !== stringifyModel(names.sort(), 0) ||
      installed.id !== selected.id ||
      installed.availability.status !== selected.availability.status ||
      stringifyModel(installed.antigravity?.checkout ?? null, 0) !==
        stringifyModel(stagedCheckout, 0) ||
      installed.antigravity?.treeHash !== expected.antigravity.treeHash
    )
      throw new Error(
        "Antigravity did not preserve the selected Plugin identity, staged content, availability, or unrelated records",
      );
    if (
      (await options.inspectGitProtection(evidence.receiptPath)).kind ===
      "protected"
    )
      throw new Error("The Update receipt became Git-protected");
    await ensureStateDirectory(dirname(dirname(evidence.receiptPath)), [
      "antigravity-v1",
    ]);
    await commitAvailabilityMutation(
      {
        path: evidence.receiptPath,
        exists: evidence.receiptHash !== null,
        expectedPreimageHash: evidence.receiptHash
          ? { algorithm: "sha256", digest: evidence.receiptHash }
          : null,
      },
      Buffer.from(
        stringifyModel({
          binding: evidence.binding,
          head: stagedCheckout?.head ?? null,
          treeHash: expected.antigravity.treeHash,
        }) + "\n",
      ),
    );
    return {
      adapterId: operation.adapterId,
      operationId: operation.operationId,
      exitCode: actual.exitCode,
      verifiedTreeHash: expected.antigravity.treeHash,
    };
  } finally {
    await temp.cleanup();
  }
}
