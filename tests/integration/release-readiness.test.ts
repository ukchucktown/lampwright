import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import process from "node:process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../support/cli-fixture.js";

const execFileAsync = promisify(execFile);

async function sourceFiles(root: string): Promise<readonly string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) paths.push(...(await sourceFiles(path)));
    else if (entry.isFile() && entry.name.endsWith(".ts")) paths.push(path);
  }
  return paths;
}

function supportsTrustedPublishingRuntime(): boolean {
  const [major = 0, minor = 0] = process.versions.node
    .split(".")
    .map((part) => Number(part));
  return major > 22 || (major === 22 && minor >= 14);
}

describe("release readiness", () => {
  it("fails closed unless exact public tag publication authority is present", async () => {
    const command = join(repositoryRoot, "scripts", "verify-release.mjs");
    const authority = {
      ...process.env,
      GITHUB_REF_NAME: "v0.8.1",
      GITHUB_REF_TYPE: "tag",
      GITHUB_REPOSITORY: "ukchucktown/lampwright",
      RELEASE_CONFIRMATION: "lampwright@0.8.1",
      GITHUB_RELEASE_CONFIRMATION: "v0.8.1",
      REPOSITORY_PRIVATE: "false",
    };

    const exactAuthority = execFileAsync(process.execPath, [command], {
      env: authority,
    });
    if (supportsTrustedPublishingRuntime())
      await expect(exactAuthority).resolves.toMatchObject({
        stdout: expect.stringContaining(
          "Release authority verified for lampwright@0.8.1",
        ),
      });
    else
      await expect(exactAuthority).rejects.toMatchObject({
        stderr: expect.stringContaining("Node.js 22.14.0 or newer"),
      });
    await expect(
      execFileAsync(process.execPath, [command], {
        env: { ...authority, REPOSITORY_PRIVATE: "true" },
      }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("visibility") });
    await expect(
      execFileAsync(process.execPath, [command], {
        env: { ...authority, GITHUB_REF_NAME: "main" },
      }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("Git tag") });
    await expect(
      execFileAsync(process.execPath, [command], {
        env: { ...authority, GITHUB_RELEASE_CONFIRMATION: undefined },
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("GitHub release confirmation"),
    });
    await expect(
      execFileAsync(process.execPath, [command], {
        env: { ...authority, GITHUB_RELEASE_CONFIRMATION: "v0.1.0" },
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("GitHub release confirmation"),
    });
  });

  it("keeps candidate and publication workflows manual and pins every action", async () => {
    const workflows = await Promise.all(
      ["release-candidate.yml", "publish.yml"].map(async (name) => ({
        name,
        content: await readFile(
          join(repositoryRoot, ".github", "workflows", name),
          "utf8",
        ),
      })),
    );

    for (const workflow of workflows) {
      expect(workflow.content).toMatch(/^on:\n\s{2}workflow_dispatch:/mu);
      expect(workflow.content).not.toMatch(
        /^(?:\s{2})(?:push|pull_request|release|schedule):/mu,
      );
      const actionReferences = [
        ...workflow.content.matchAll(/uses:\s+\S+@(\S+)/gu),
      ];
      expect(actionReferences.length).toBeGreaterThan(0);
      for (const reference of actionReferences)
        expect(reference[1]).toMatch(/^[a-f\d]{40}$/u);
    }
    const publish = workflows.find(
      (workflow) => workflow.name === "publish.yml",
    )!.content;
    expect(publish).toContain("github_release:");
    expect(publish).toContain(
      "GITHUB_RELEASE_CONFIRMATION: ${{ inputs.github_release }}",
    );
    expect(publish).toContain("environment: npm-production");
    expect(publish).toContain("id-token: write");
    expect(publish).toContain("npm install --global npm@11.15.0");
    expect(publish).toContain("npm publish --provenance --access public");
    expect(publish).toContain("node scripts/verify-release.mjs");
    const config = parse(publish) as {
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          permissions?: Record<string, string>;
          environment?: string;
          needs?: string;
          strategy?: object;
          steps: object[];
        }
      >;
    };
    const smoke = config.jobs["verify-published"]!;
    expect(smoke.needs).toBe("publish");
    expect(smoke.permissions ?? config.permissions).toEqual({
      contents: "read",
    });
    expect(smoke.environment).toBeUndefined();
    expect(smoke.strategy).toMatchObject({
      matrix: { os: ["ubuntu-latest", "macos-latest", "windows-latest"] },
    });
    expect(smoke.steps).toContainEqual({
      name: expect.any(String),
      run: "npm run verify:published",
    });
    expect(JSON.stringify(smoke)).not.toContain("secrets.");
  });

  it("confines runtime network access to the approved Catalog revision lookup", async () => {
    const files = await sourceFiles(join(repositoryRoot, "src"));
    const sources = await Promise.all(
      files.map((path) => readFile(path, "utf8")),
    );
    const source = sources.join("\n");
    const fetchSites = sources.flatMap((text, index) =>
      [...text.matchAll(/\bfetch\s*\(/gu)].map(() => files[index]),
    );
    expect(fetchSites).toEqual([
      join(repositoryRoot, "src", "execution", "catalog-github.ts"),
    ]);
    expect(source).not.toMatch(
      /from\s+["']node:(?:http|https|http2|net|tls|dgram)["']/u,
    );
    expect(source).not.toMatch(/\b(?:WebSocket|EventSource|XMLHttpRequest)\b/u);
  });

  it("keeps the supported platform and Node matrix explicit", async () => {
    const workflow = await readFile(
      join(repositoryRoot, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    expect(workflow).toContain(
      "os: [ubuntu-latest, macos-latest, windows-latest]",
    );
    expect(workflow).toContain("node: [20.x, 22.x, 24.x]");
    expect(workflow).toContain("run: npm run pack:check");
    expect(workflow).not.toMatch(/\brun:\s+(?:bash|sh|pwsh|cmd)\b/u);
  });
});
