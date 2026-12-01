// Codex: the MCP connection as a marked table in ~/.codex/config.toml (the codex command has no flag
// for a header, so the plugin writes the table itself), and the hook in ~/.codex/hooks.json
// (ADR 0010). Codex skips a new hook until the person trusts it in /hooks; the plugin never writes
// that trust itself.

import path from "node:path";
import { matchToken, readText, writeSafe, type Adapter, type AgentEnv, type ComponentState, type McpStatus } from "./common";
import { ensureHookScript, hookCommand, hookScriptIsCurrent, hookScriptPath } from "./hookScript";
import { addHookGroup, hookGroups, removeHookGroups } from "./jsonEdit";
import { hasForeign, insertBlock, readBlock, removeBlock, removeForeign, renderBlock } from "./tomlBlock";

const TOKEN_NAME = "codex";
const EVENT = "UserPromptSubmit";

const codexDir = (env: AgentEnv) => env.env["CODEX_HOME"] ?? path.join(env.home, ".codex");
const configFile = (env: AgentEnv) => path.join(codexDir(env), "config.toml");
const hooksFile = (env: AgentEnv) => path.join(codexDir(env), "hooks.json");

const wantedGroup = (env: AgentEnv) => ({ hooks: [{ type: "command", command: hookCommand(env, "prompt"), timeout: 5 }] });
const isOurs = (group: unknown) => JSON.stringify(group).includes("okf-hook.cjs");
const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

function mcpStatus(env: AgentEnv, url: string, tokens: Parameters<Adapter["mcpStatus"]>[2]): McpStatus {
  let text: string | null;
  try {
    text = readText(configFile(env));
    if (text === null) return { state: { kind: "missing" } };
    const block = readBlock(text);
    if (!block) return { state: hasForeign(text) ? { kind: "foreign" } : { kind: "missing" } };
    const mine = matchToken(block.token, tokens, TOKEN_NAME);
    if (!mine) return { state: { kind: "outdated", why: "its token is no longer one of this plugin's tokens" } };
    return block.url === url ? { state: { kind: "installed" }, tokenId: mine.id } : { state: { kind: "outdated", why: `it points to ${block.url}, not ${url}` }, tokenId: mine.id };
  } catch (e) {
    return { state: { kind: "unavailable", why: `${configFile(env)}: ${(e as Error).message}` } };
  }
}

/**
 * Has the person trusted our hook? Codex records trust in config.toml as `[hooks.state.'<hooks.json>:<event>:<group>:<handler>']`
 * with a trusted_hash. The hash cannot be checked here, so a hook whose command changed after it was
 * trusted still reads as trusted until Codex asks again.
 */
function trusted(env: AgentEnv, group: number): boolean {
  const config = readText(configFile(env));
  if (config === null) return false;
  const want = `${hooksFile(env)}:user_prompt_submit:${group}:0`.replace(/\\/g, "/").toLowerCase();
  const tables = config.split(/\r?\n(?=\s*\[)/);
  return tables.some((t) => {
    const key = /^\s*\[hooks\.state\.(['"])(.*)\1\]/.exec(t)?.[2];
    return key !== undefined && key.replace(/\\/g, "/").toLowerCase() === want && /^\s*trusted_hash\s*=/m.test(t);
  });
}

function hooksStatus(env: AgentEnv, source: string | null): ComponentState {
  let text: string | null;
  try {
    text = readText(hooksFile(env));
  } catch (e) {
    return { kind: "unavailable", why: `could not read ${hooksFile(env)}: ${(e as Error).message}` };
  }
  if (text === null) return { kind: "missing" };
  let groups: unknown[];
  try {
    groups = hookGroups(text, EVENT);
  } catch {
    return { kind: "unavailable", why: `${hooksFile(env)} is not valid JSON` };
  }
  const ours = groups.filter(isOurs);
  if (ours.length === 0) return { kind: "missing" };
  const off: string[] = [];
  if (ours.length !== 1 || JSON.stringify(ours[0]) !== JSON.stringify(wantedGroup(env))) off.push("the hook command differs");
  if (source !== null && !hookScriptIsCurrent(env, source)) off.push("the okf-hook program is missing or old");
  if (off.length > 0) return { kind: "outdated", why: off.join("; ") };
  return trusted(env, groups.findIndex(isOurs)) ? { kind: "installed" } : { kind: "waiting-trust" };
}

export const codexAdapter: Adapter = {
  id: "codex",
  label: "Codex",
  tokenName: TOKEN_NAME,
  mcpStatus,
  async mcpInstall(env, url, token, replace) {
    const before = readText(configFile(env));
    let text = removeBlock(before ?? "");
    if (hasForeign(text)) {
      if (!replace) throw new Error("config.toml already has an okf-wiki entry the plugin did not write; use Replace to swap it");
      text = removeForeign(text);
    }
    writeSafe(configFile(env), insertBlock(text, renderBlock(url, token, eolOf(text))), before, env.now());
  },
  async mcpRemove(env) {
    const before = readText(configFile(env));
    if (before !== null) writeSafe(configFile(env), removeBlock(before), before, env.now());
  },
  hooksStatus,
  hooksInstall(env, source) {
    ensureHookScript(env, source);
    const before = readText(hooksFile(env));
    writeSafe(hooksFile(env), addHookGroup(removeHookGroups(before ?? "", EVENT, isOurs), EVENT, wantedGroup(env)), before, env.now());
  },
  hooksRemove(env) {
    const before = readText(hooksFile(env));
    if (before !== null) writeSafe(hooksFile(env), removeHookGroups(before, EVENT, isOurs), before, env.now());
  },
  files: (env, parts) => [...(parts.mcp ? [configFile(env)] : []), ...(parts.hooks ? [hooksFile(env), hookScriptPath(env)] : [])],
};
