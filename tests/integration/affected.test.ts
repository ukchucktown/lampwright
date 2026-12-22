import { execFile } from "node:child_process";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { repositoryRoot } from "../support/cli-fixture.js";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";

const environment = createIsolatedTestEnvironmentFixture();
const exec = promisify(execFile);

it("selects transitive, committed, staged, unstaged and untracked work and falls back on renames", async () => {
  const { workspace: cwd, environmentVariables: env } = await environment();
  const git = (...args: string[]) =>
    exec(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, env },
    );
  const write = (file: string, text = "export {}") =>
    writeFile(join(cwd, file), text);
  const select = async (...args: string[]) =>
    (
      await exec(
        process.execPath,
        [
          join(repositoryRoot, "scripts", "test-affected.mjs"),
          ...args,
          "--list",
        ],
        { cwd, env },
      )
    ).stdout.replaceAll("\\", "/");
  await git("init", "-q");
  await mkdir(join(cwd, "tests", "unit"), { recursive: true });
  await mkdir(join(cwd, "src"));
  await write("src/helper.ts", "export const a=1");
  await write("src/api.ts", 'export {a} from "./helper.js"');
  await write(
    "tests/unit/a.test.ts",
    'import {a} from "../../src/api.js";export {a}',
  );
  await write("tests/unit/b.test.ts");
  await write("tests/unit/c.test.ts");
  await write("tests/unit/unrelated.test.ts");
  await git("add", ".");
  await git("commit", "-qm", "base");
  expect(await select()).toContain("Full test run");
  await expect(select("--base")).rejects.toThrow(/Expected/);
  await write("src/helper.ts", "export const a=2");
  await git("commit", "-qam", "change");
  await write("tests/unit/b.test.ts", "export const b=2");
  await git("add", "tests/unit/b.test.ts");
  await write("tests/unit/c.test.ts", "export const c=2");
  await write("tests/unit/new.test.ts");
  const local = await select();
  expect(local).not.toContain("a.test.ts");
  expect(await select("--base", "missing-base")).toContain("Full test run");
  const pr = await select("--base", "HEAD~1", "--ci");
  for (const test of ["a", "b", "c", "new"])
    expect(pr).toContain("tests/unit/" + test + ".test.ts");
  expect(pr).toContain("tests/e2e/");
  expect(pr).not.toContain("unrelated.test.ts");
  await rename(join(cwd, "src", "api.ts"), join(cwd, "src", "other.ts"));
  expect(await select()).toContain("Full test run");
});
