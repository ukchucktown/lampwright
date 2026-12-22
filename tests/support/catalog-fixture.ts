export const skill = {
  kind: "skill",
  name: "lint",
  source: { repository: "example/engineering", directory: "skills/lint" },
  targets: { project: ["claude-code", "universal"] },
} as const;
export const plugin = {
  kind: "plugin",
  name: "review",
  source: { repository: "example/review", marketplace: "team-tools" },
  targets: { user: ["antigravity", "claude-code", "codex"] },
} as const;
