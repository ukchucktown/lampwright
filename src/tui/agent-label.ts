/** Format a canonical agent ID for terminal display. */
export function agentLabel(agent: string): string {
  return agent === "claude-code" ? "claude" : agent;
}

/** Compact Skill rows only. Details and actions use every recorded agent ID. */
export function skillRowAgentIds(agents: readonly string[]): readonly string[] {
  const hasAntigravity = agents.includes("antigravity");
  const hasUniversal = agents.includes("universal");
  return agents.filter((agent) => {
    if (hasAntigravity && agent === "antigravity-cli") return false;
    if (hasUniversal && (agent === "junie" || agent === "pi")) return false;
    return true;
  });
}
