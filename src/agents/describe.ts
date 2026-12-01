// What the Agents settings say about one agent, and which buttons make sense (ADR 0010). Pure, so the
// wording and the button rules are tested without Obsidian.

import type { ComponentState } from "./common";
import type { AgentStatus } from "./install";

export interface AgentView {
  /** One line, e.g. "Connection: installed. Hooks: not installed." */
  text: string;
  /** "Install…" when nothing of the plugin's is there, "Update…" when something is but not current. */
  installLabel: "Install…" | "Update…" | null;
  canUninstall: boolean;
  /** An okf-wiki connection the plugin did not write is there. */
  foreignConnection: boolean;
}

const OURS = (s: ComponentState) => s.kind === "installed" || s.kind === "outdated" || s.kind === "waiting-trust";

function say(s: ComponentState, trustHint: string): string {
  switch (s.kind) {
    case "missing":
      return "not installed";
    case "installed":
      return "installed";
    case "outdated":
      return `needs an update (${s.why})`;
    case "foreign":
      return "an okf-wiki entry you added yourself is there";
    case "waiting-trust":
      return `installed, but ${trustHint}`;
    case "unavailable":
      return `cannot be managed (${s.why})`;
  }
}

export function describeAgent(status: AgentStatus, trustHint = "waiting for you to trust it in the agent"): AgentView {
  const { mcp, hooks } = status;
  const anyOurs = OURS(mcp) || OURS(hooks);
  const anyOff = mcp.kind === "missing" || mcp.kind === "outdated" || mcp.kind === "foreign" || hooks.kind === "missing" || hooks.kind === "outdated";
  return {
    text: `Connection: ${say(mcp, trustHint)}. Hooks: ${say(hooks, trustHint)}.`,
    installLabel: !anyOff ? null : anyOurs ? "Update…" : "Install…",
    canUninstall: anyOurs,
    foreignConnection: mcp.kind === "foreign",
  };
}
