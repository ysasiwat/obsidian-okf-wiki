// Install and remove OKF in one agent (ADR 0010): a token for it, the MCP connection and the hooks.
// Nothing here imports obsidian; the settings tab supplies the token store and the environment.

import { createTokenRecord, type TokenRecord } from "../server/tokens";
import { claudeAdapter } from "./claude";
import { codexAdapter } from "./codex";
import type { Adapter, AgentEnv, AgentId, ComponentState } from "./common";
import { removeHookFiles } from "./hookScript";

export const ADAPTERS: Record<AgentId, Adapter> = { "claude-code": claudeAdapter, codex: codexAdapter };

export interface InstallContext {
  env: AgentEnv;
  /** The MCP endpoint the agents are given, e.g. http://127.0.0.1:27150/mcp/. */
  url: string;
  tokens: () => readonly TokenRecord[];
  addToken(record: TokenRecord): Promise<void>;
  removeToken(id: string): Promise<void>;
  /** The okf-hook program text this plugin carries, or null in a build without one. */
  hookSource: string | null;
  /** Why Node.js 22 or later cannot be used to run the hook, or null. */
  nodeProblem(): Promise<string | null>;
}

export interface Want {
  mcp: boolean;
  hooks: boolean;
  /** Bundles the new token may use. At least one when mcp is true. */
  bundles: string[];
  /** Swap an okf-wiki entry the plugin did not write. */
  replaceForeign?: boolean;
}

export interface AgentStatus {
  mcp: ComponentState;
  hooks: ComponentState;
}

export function agentStatus(ctx: InstallContext, id: AgentId): AgentStatus {
  const a = ADAPTERS[id];
  return { mcp: a.mcpStatus(ctx.env, ctx.url, ctx.tokens()).state, hooks: a.hooksStatus(ctx.env, ctx.hookSource) };
}

// An unreadable settings file counts as in use: the program is only removed when no agent can still call it.
const present = (s: ComponentState) => s.kind !== "missing";

/**
 * Install what `want` asks for. Returns one line per part saying what was done. If anything fails, what this
 * call already did is undone and the error is thrown.
 */
export async function installAgent(ctx: InstallContext, id: AgentId, want: Want): Promise<string[]> {
  const a = ADAPTERS[id];
  const done: string[] = [];
  const undo: (() => Promise<void>)[] = [];
  try {
    if (want.mcp) {
      if (want.bundles.length === 0) throw new Error("Choose at least one bundle for the agent to use.");
      const mcp = a.mcpStatus(ctx.env, ctx.url, ctx.tokens());
      if (mcp.state.kind === "unavailable") throw new Error(mcp.state.why);
      if (mcp.state.kind === "installed") done.push(`${a.label}: the connection is already installed.`);
      else {
        if (mcp.state.kind === "foreign" && !want.replaceForeign) throw new Error(`${a.label} already has an okf-wiki connection that this plugin did not write. Use Replace to swap it.`);
        // The token name is unique, and a token this install did not come from belongs to something else.
        if (ctx.tokens().some((t) => t.name === a.tokenName && t.id !== mcp.tokenId)) throw new Error(`A token named '${a.tokenName}' already exists. Revoke it under Access tokens first.`);
        if (mcp.tokenId) await ctx.removeToken(mcp.tokenId);
        const { token, record } = createTokenRecord({ name: a.tokenName, scopes: ["read", "write"], bundles: want.bundles, capture: true });
        await ctx.addToken(record);
        undo.push(() => ctx.removeToken(record.id));
        await a.mcpInstall(ctx.env, ctx.url, token, mcp.state.kind !== "missing");
        undo.push(() => a.mcpRemove(ctx.env));
        const after = a.mcpStatus(ctx.env, ctx.url, ctx.tokens()).state;
        if (after.kind !== "installed") throw new Error(`${a.label}: the connection was written but does not read back as installed.`);
        done.push(`${a.label}: connection installed with a new token '${a.tokenName}' (read and write, capture on).`);
      }
    }
    if (want.hooks) {
      const problem = await ctx.nodeProblem();
      if (problem) throw new Error(problem);
      if (!ctx.hookSource) throw new Error("This build of the plugin does not include the okf-hook program.");
      const hooks = a.hooksStatus(ctx.env, ctx.hookSource);
      if (hooks.kind === "unavailable") throw new Error(hooks.why);
      if (hooks.kind === "installed" || hooks.kind === "waiting-trust") done.push(`${a.label}: the hooks are already installed.`);
      else {
        a.hooksInstall(ctx.env, ctx.hookSource);
        undo.push(async () => a.hooksRemove(ctx.env));
        const after = a.hooksStatus(ctx.env, ctx.hookSource);
        if (after.kind !== "installed" && after.kind !== "waiting-trust") throw new Error(`${a.label}: the hooks were written but do not read back as installed.`);
        done.push(`${a.label}: hooks installed.`);
      }
    }
    return done;
  } catch (e) {
    for (const u of undo.reverse()) await u().catch(() => undefined);
    throw e;
  }
}

/**
 * Remove what the plugin installed and nothing else: an entry it did not write is left alone. The token of a removed
 * connection is revoked. The okf-hook program goes when no agent uses it any more.
 */
export async function uninstallAgent(ctx: InstallContext, id: AgentId, parts: { mcp: boolean; hooks: boolean }): Promise<string[]> {
  const a = ADAPTERS[id];
  const done: string[] = [];
  if (parts.mcp) {
    const mcp = a.mcpStatus(ctx.env, ctx.url, ctx.tokens());
    if (mcp.state.kind === "foreign") done.push(`${a.label}: left the okf-wiki connection alone, because this plugin did not write it.`);
    else if (mcp.state.kind === "unavailable") throw new Error(mcp.state.why);
    else if (mcp.state.kind === "missing") done.push(`${a.label}: no connection to remove.`);
    else {
      await a.mcpRemove(ctx.env);
      if (mcp.tokenId) await ctx.removeToken(mcp.tokenId);
      done.push(`${a.label}: connection removed${mcp.tokenId ? ` and token '${a.tokenName}' revoked` : ""}.`);
    }
  }
  if (parts.hooks) {
    const hooks = a.hooksStatus(ctx.env, ctx.hookSource);
    if (hooks.kind === "unavailable") throw new Error(hooks.why);
    if (hooks.kind === "missing") done.push(`${a.label}: no hooks to remove.`);
    else {
      a.hooksRemove(ctx.env);
      done.push(`${a.label}: hooks removed.`);
    }
    if (!Object.values(ADAPTERS).some((x) => present(x.hooksStatus(ctx.env, ctx.hookSource)))) removeHookFiles(ctx.env);
  }
  return done;
}
