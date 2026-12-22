import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createIsolatedTestEnvironmentFixture } from "../support/isolated-test-environment-fixture.js";
import { describe, expect, it } from "vitest";

import {
  name,
  version,
  entry,
} from "../support/published-availability-fixture.js";

const createEnvironment = createIsolatedTestEnvironmentFixture();

describe("published CLI verification", () => {
  it.each([
    ["install", "fixture install failure", ["GET", "HEAD", "install"]],
    [
      "versionCheck",
      "Expected 1.2.3",
      ["GET", "HEAD", "install", "versionCheck"],
    ],
    [
      "helpCheck",
      "did not return help",
      ["GET", "HEAD", "install", "versionCheck", "helpCheck"],
    ],
  ] as const)(
    "preserves a %s failure after readiness without retrying any npm operation",
    async (fail, reason, expected) => {
      const env = await createEnvironment();
      const verifier = join(
        process.cwd(),
        "scripts",
        "verify-published-package.mjs",
      );
      const preload = join(env.workspace, "registry.mjs");
      const npmCli = join(env.workspace, "fixture-npm.cjs");
      const calls = join(env.workspace, "calls.log");
      await writeFile(
        join(env.workspace, "package.json"),
        JSON.stringify({ name, version }),
      );
      await writeFile(
        preload,
        `
      import {appendFileSync} from "node:fs";
      globalThis.fetch=async (_url,options)=>{
        appendFileSync(process.env.FIXTURE_CALLS,options.method+"\\n");
        return options.method==="HEAD" ? new Response(null,{status:200}) : Response.json(${JSON.stringify({ name, versions: { [version]: entry } })});
      };
    `,
      );
      await writeFile(
        npmCli,
        `
      const {appendFileSync}=require("node:fs");
      const command=process.argv[2]==="install" ? "install" : process.argv.at(-1);
      appendFileSync(process.env.FIXTURE_CALLS,command+"\\n");
      if(command==="install" && process.env.FIXTURE_FAIL==="install") {console.error("fixture install failure");process.exit(1);}
      if(command==="versionCheck") console.log(process.env.FIXTURE_FAIL==="versionCheck" ? "9.9.9" : ${JSON.stringify(version)});
      if(command==="helpCheck") console.log("unexpected help");
    `,
      );
      await expect(
        promisify(execFile)(
          process.execPath,
          ["--import", pathToFileURL(preload).href, verifier],
          {
            cwd: env.workspace,
            env: {
              ...env.environmentVariables,
              GITHUB_REF_TYPE: "tag",
              GITHUB_REF_NAME: `v${version}`,
              npm_execpath: npmCli,
              FIXTURE_CALLS: calls,
              FIXTURE_FAIL: fail,
            },
          },
        ),
      ).rejects.toMatchObject({ stderr: expect.stringContaining(reason) });
      expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual(
        expected,
      );
    },
  );
});
