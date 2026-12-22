import { parseManifestJson } from "../inventory/plugin-discovery.js";
import { isRecord } from "../model/json.js";

async function github(url: string, optional = false) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (optional && response.status === 404) return null;
  if (!response.ok || !response.body)
    throw new Error("GitHub source unavailable");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 2 * 1024 * 1024) throw new Error("GitHub response too large");
    chunks.push(Buffer.from(chunk));
  }
  const value = parseManifestJson(Buffer.concat(chunks));
  if (!isRecord(value)) throw new Error("Invalid GitHub response");
  return value;
}

export async function resolveGithubRevision(repository: string) {
  const head = await github(
    "https://api.github.com/repos/" + repository + "/commits/HEAD",
  );
  if (typeof head?.sha !== "string" || !/^[0-9a-f]{40}$/.test(head.sha))
    throw new Error("Invalid commit");
  return head.sha;
}

export async function pluginSource(
  repository: string,
  commit: string,
  target = "claude-code",
) {
  const manifest = await github(
    "https://raw.githubusercontent.com/" +
      repository +
      "/" +
      commit +
      "/.claude-plugin/plugin.json",
    true,
  );

  const tree = await github(
    "https://api.github.com/repos/" +
      repository +
      "/git/trees/" +
      commit +
      "?recursive=1",
  );
  if (
    tree?.sha !== commit ||
    tree?.truncated !== false ||
    !Array.isArray(tree?.tree)
  )
    throw new Error("Incomplete Plugin tree");
  const codex =
    target === "codex" &&
    tree.tree.some(
      (file) => isRecord(file) && file.path === ".codex-plugin/plugin.json",
    )
      ? await github(
          "https://raw.githubusercontent.com/" +
            repository +
            "/" +
            commit +
            "/.codex-plugin/plugin.json",
        )
      : null;
  const resources: { path: string; sha: string }[] = [];
  const declared: string[] = [];
  for (const key of [
    "skills",
    "agents",
    "commands",
    "hooks",
    "outputStyles",
    "mcpServers",
    "lspServers",
  ]) {
    for (const value of [codex?.[key], manifest?.[key]]) {
      for (const entry of Array.isArray(value) ? value : [value])
        if (typeof entry === "string")
          declared.push(entry.replace(/^\.\//, "").replace(/\/\*?$/, ""));
    }
  }
  for (const file of tree.tree) {
    if (!isRecord(file) || typeof file.path !== "string")
      throw new Error("Invalid Plugin tree");
    const path = file.path;
    if (!manifest && path === ".claude-plugin/plugin.json")
      throw new Error("Missing Plugin manifest");
    if (file.type === "tree") continue;
    if (
      !/^(skills|commands|agents|hooks|output-styles)\//.test(path) &&
      ![".mcp.json", ".lsp.json"].includes(path) &&
      !declared.some((dir) => path === dir || path.startsWith(dir + "/"))
    )
      continue;
    if (
      path.startsWith("/") ||
      path.includes("\\") ||
      path.includes(":") ||
      path.split("/").some((part) => [".", "..", ""].includes(part)) ||
      file.type !== "blob" ||
      file.mode === "120000" ||
      typeof file.sha !== "string" ||
      !/^[0-9a-f]{40}$/.test(file.sha)
    )
      throw new Error("Unsafe Plugin resource");
    resources.push({ path, sha: file.sha });
  }
  if (
    declared.some(
      (dir) =>
        !resources.some(
          (file) => file.path === dir || file.path.startsWith(dir + "/"),
        ),
    )
  )
    throw new Error("Missing declared resource");
  const root = tree.tree.some((f) => f.path === "plugin.json")
    ? await github(
        "https://raw.githubusercontent.com/" +
          repository +
          "/" +
          commit +
          "/plugin.json",
      )
    : null;
  if (
    !manifest &&
    !codex &&
    !root &&
    !resources.some((r) => r.path.endsWith("/SKILL.md"))
  )
    throw new Error("No Plugin resources");
  const main = await github(
    "https://api.github.com/repos/" + repository + "/commits/main",
    true,
  );
  return { manifest, codex, root, resources, main: main?.sha === commit };
}
