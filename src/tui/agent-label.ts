/** Format a canonical agent ID for terminal display. */
export function agentLabel(agent: string): string {
  return agent === "claude-code" ? "claude" : agent;
}
