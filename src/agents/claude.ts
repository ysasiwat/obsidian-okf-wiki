// Claude Code: the MCP connection through `claude mcp add/remove` (user scope), and the hooks in
// ~/.claude/settings.json (ADR 0010). ~/.claude.json is written by Claude Code itself, so the plugin
// only reads it and leaves every change to the claude command.

import fs from "node:fs";
import path from "node:path";
import { backupFile, matchToken, readText, writeSafe, type Adapter, type AgentEnv, type ComponentState, type McpStatus } from "./common";
import { ensureHookScript, hookCommand, hookScriptIsCurrent, hookScriptPath, type HookEvent } from "./hookScript";
import { addHookGroup, hookGroups, removeHookGroups } from "./jsonEdit";

const SERVER = "okf-wiki";
const TOKEN_NAME = "claude-code";

/** Where Claude Code keeps its settings: CLAUDE_CONFIG_DIR if set (the same one the claude command uses), else ~/.claude. */
const configDir = (env: AgentEnv) => env.env["CLAUDE_CONFIG_DIR"] ?? path.join(env.home, ".claude");
const settingsFile = (env: AgentEnv) => path.join(configDir(env), "settings.json");
export const claudeJsonFile = (env: AgentEnv) => (env.env["CLAUDE_CONFIG_DIR"] ? path.join(env.env["CLAUDE_CONFIG_DIR"], ".claude.json") : path.join(env.home, ".claude.json"));

/** The claude executable: on PATH, else where its installer puts it. Only a real executable: a .cmd shim cannot be run safely with a token in its arguments. */
export function findClaude(env: AgentEnv): string | null {
  const names = process.platform === "win32" ? ["claude.exe"] : ["claude"];
  const dirs = (env.env["PATH"] ?? env.env["Path"] ?? "").split(path.delimiter).filter(Boolean);
  dirs.push(path.join(env.home, ".local", "bin"));
  for (const dir of dirs) for (const n of names) if (fs.existsSync(path.join(dir, n))) return path.join(dir, n);
  return null;
}

const GROUPS: { event: string; hook: HookEvent; matcher?: string }[] = [
  { event: "UserPromptSubmit", hook: "prompt" },
  { event: "SessionStart", hook: "compact", matcher: "compact" },
];

const wantedGroup = (env: AgentEnv, g: (typeof GROUPS)[number]) => ({
  ...(g.matcher ? { matcher: g.matcher } : {}),
  hooks: [{ type: "command", command: hookCommand(env, g.hook), timeout: 5 }],
});
// A group is the plugin's when it runs okf-hook.cjs.
const isOurs = (group: unknown) => JSON.stringify(group).includes("okf-hook.cjs");

function mcpStatus(env: AgentEnv, url: string, tokens: Parameters<Adapter["mcpStatus"]>[2]): McpStatus {
  let raw: string | null;
  try {
    raw = readText(claudeJsonFile(env));
  } catch (e) {
    return { state: { kind: "unavailable", why: `could not read ${claudeJsonFile(env)}: ${(e as Error).message}` } };
  }
  if (raw === null) return { state: { kind: "missing" } };
  let entry: { url?: unknown; headers?: { Authorization?: unknown } } | undefined;
  try {
    entry = (JSON.parse(raw) as { mcpServers?: Record<string, typeof entry> }).mcpServers?.[SERVER];
  } catch {
    return { state: { kind: "unavailable", why: `${claudeJsonFile(env)} is not valid JSON` } };
  }
  if (!entry) return { state: { kind: "missing" } };
  const auth = entry.headers?.Authorization;
  const mine = matchToken(typeof auth === "string" ? /^Bearer (.+)$/.exec(auth)?.[1] : undefined, tokens, TOKEN_NAME);
  if (!mine) return { state: { kind: "foreign" } };
  return entry.url === url ? { state: { kind: "installed" }, tokenId: mine.id } : { state: { kind: "outdated", why: `it points to ${String(entry.url)}, not ${url}` }, tokenId: mine.id };
}

async function claude(env: AgentEnv, args: string[]): Promise<void> {
  const bin = findClaude(env);
  if (!bin) throw new Error("Claude Code (claude.exe) was not found on PATH or in ~/.local/bin; use the command from a new token's dialog instead");
  try {
    // env is passed on so the claude command reads the same CLAUDE_CONFIG_DIR this module reads.
    await env.exec(bin, args, { cwd: env.home, env: env.env, windowsHide: true, timeout: 60_000 });
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    throw new Error(`claude ${args.slice(0, 2).join(" ")} failed: ${(err.stderr ?? "").trim().split(/\r?\n/)[0] || err.message || String(e)}`);
  }
}

function hooksStatus(env: AgentEnv, source: string | null): ComponentState {
  let text: string | null;
  try {
    text = readText(settingsFile(env));
  } catch (e) {
    return { kind: "unavailable", why: `could not read ${settingsFile(env)}: ${(e as Error).message}` };
  }
  if (text === null) return { kind: "missing" };
  const found: string[] = [];
  const off: string[] = [];
  try {
    for (const g of GROUPS) {
      const ours = hookGroups(text, g.event).filter(isOurs);
      if (ours.length === 0) continue;
      found.push(g.event);
      if (ours.length !== 1 || JSON.stringify(ours[0]) !== JSON.stringify(wantedGroup(env, g))) off.push(`${g.event} differs`);
    }
  } catch {
    return { kind: "unavailable", why: `${settingsFile(env)} is not valid JSON` };
  }
  if (found.length === 0) return { kind: "missing" };
  if (found.length < GROUPS.length) off.push("a hook is missing");
  if (source !== null && !hookScriptIsCurrent(env, source)) off.push("the okf-hook program is missing or old");
  return off.length === 0 ? { kind: "installed" } : { kind: "outdated", why: off.join("; ") };
}

export const claudeAdapter: Adapter = {
  id: "claude-code",
  label: "Claude Code",
  tokenName: TOKEN_NAME,
  mcpStatus,
  async mcpInstall(env, url, token, replace) {
    // The claude command does not back anything up, and a replaced entry cannot be restored from a hash.
    if (replace) {
      backupFile(claudeJsonFile(env), env.now());
      await claude(env, ["mcp", "remove", SERVER, "--scope", "user"]);
    }
    await claude(env, ["mcp", "add", "--transport", "http", "--scope", "user", SERVER, url, "--header", `Authorization: Bearer ${token}`]);
  },
  mcpRemove: (env) => claude(env, ["mcp", "remove", SERVER, "--scope", "user"]),
  hooksStatus,
  hooksInstall(env, source) {
    ensureHookScript(env, source);
    const before = readText(settingsFile(env));
    let text = before ?? "";
    for (const g of GROUPS) text = addHookGroup(removeHookGroups(text, g.event, isOurs), g.event, wantedGroup(env, g));
    writeSafe(settingsFile(env), text, before, env.now());
  },
  hooksRemove(env) {
    const before = readText(settingsFile(env));
    if (before === null) return;
    let text = before;
    for (const g of GROUPS) text = removeHookGroups(text, g.event, isOurs);
    writeSafe(settingsFile(env), text, before, env.now());
  },
  files: (env, parts) => [...(parts.mcp ? [claudeJsonFile(env)] : []), ...(parts.hooks ? [settingsFile(env), hookScriptPath(env)] : [])],
};
