/** Format a canonical agent ID for terminal display. */
export function agentLabel(agent: string): string {
  return agent === "claude-code" ? "claude" : agent;
}

/** Compact Skill rows only. Details and actions use every recorded agent ID. */
export function skillRowAgentIds(agents: readonly string[]): readonly string[] {
  const hasUniversal = agents.includes("universal");
  return hasUniversal
    ? agents.filter((agent) => agent !== "junie" && agent !== "pi")
    : agents;
}

/** Keep both canonical IDs for search, controls and action reviews. */
export function antigravityDetail(agents: readonly string[]): string | null {
  const app = agents.includes("antigravity");
  const cli = agents.includes("antigravity-cli");
  if (app) return cli ? "Antigravity App + CLI" : "Antigravity App";
  return cli ? "Antigravity CLI" : null;
}

export function inventoryAgentLabels(
  agents: readonly string[],
  mode: "compact" | "detail",
): readonly string[] {
  const detail = antigravityDetail(agents);
  if (!detail) return agents.map(agentLabel);
  const labels: string[] = [];
  const label = mode === "compact" ? "agy" : detail;
  for (const id of agents) {
    if (id !== "antigravity" && id !== "antigravity-cli")
      labels.push(agentLabel(id));
    else if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}
