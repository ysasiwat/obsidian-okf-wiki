// Shared by the Claude Code and Codex installers (ADR 0010): the environment they run in, what they
// report, and how they write a file that belongs to someone else.

import fs from "node:fs";
import path from "node:path";
import { hashToken, type TokenRecord } from "../server/tokens";

export type AgentId = "claude-code" | "codex";

/** What one part (the MCP connection, or the hooks) of an agent looks like on disk now. */
export type ComponentState =
  | { kind: "missing" }
  /** The plugin wrote it and it is what Install would write now. */
  | { kind: "installed" }
  /** The plugin wrote it, but it differs from what Install would write now (port, path, program). */
  | { kind: "outdated"; why: string }
  /** An entry the plugin did not write is there. */
  | { kind: "foreign" }
  /** Codex only: the hook is written but the person has not yet trusted it in /hooks. */
  | { kind: "waiting-trust" }
  /** The plugin cannot manage it: the file is unreadable, or the agent's command is not found. */
  | { kind: "unavailable"; why: string };

export interface McpStatus {
  state: ComponentState;
  /** The token the entry holds, when it is one of the plugin's tokens for this agent. */
  tokenId?: string;
}

export type ExecFile = (file: string, args: string[], options: { cwd: string; env: Record<string, string | undefined>; windowsHide: boolean; timeout: number }) => Promise<{ stdout: string; stderr: string }>;

export interface AgentEnv {
  home: string;
  /** process.env, or a copy in tests. */
  env: Record<string, string | undefined>;
  exec: ExecFile;
  now: () => Date;
}

/** The plugin's own folder under the user's home, shared with the background server (ADR 0009). */
export const okfDir = (env: AgentEnv) => path.join(env.home, ".okf-wiki");

/** The text of a file, or null when it does not exist. */
export function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

const BACKUPS_KEPT = 3;

/** Copy `file` to `<file>.okf-wiki.bak-<time>` and drop all but the newest few of those copies. */
export function backupFile(file: string, now: Date): void {
  if (!fs.existsSync(file)) return;
  fs.copyFileSync(file, `${file}.okf-wiki.bak-${now.toISOString().replace(/\D/g, "").slice(0, 14)}`);
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.okf-wiki.bak-`;
  const old = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).sort().slice(0, -BACKUPS_KEPT);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
}

/**
 * Write `text` to `file`, which held `before` (null: no file) when the edit was worked out. If it holds
 * something else now, someone changed it meanwhile: write nothing. An existing file is copied first.
 * The new text goes to a temporary file and is renamed over the old one, so a reader never sees half.
 */
export function writeSafe(file: string, text: string, before: string | null, now: Date): void {
  const current = readText(file);
  if (current !== before) throw new Error(`${file} changed while the plugin was working on it, so nothing was written. Try again.`);
  if (current === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  backupFile(file, now);
  const tmp = `${file}.okf-wiki.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** The plugin's token for `name` that holds this bearer token, if any. */
export function matchToken(bearer: string | undefined, tokens: readonly TokenRecord[], name: string): TokenRecord | undefined {
  if (!bearer) return undefined;
  const hash = hashToken(bearer);
  return tokens.find((t) => t.name === name && t.hash === hash);
}

/** What each agent's installer offers. Everything except `exec` works on files only. */
export interface Adapter {
  id: AgentId;
  label: string;
  /** Name of the token Install creates for this agent. */
  tokenName: string;
  mcpStatus(env: AgentEnv, url: string, tokens: readonly TokenRecord[]): McpStatus;
  /** Write the connection. With `replace`, an entry that is there is removed first. */
  mcpInstall(env: AgentEnv, url: string, token: string, replace: boolean): Promise<void>;
  mcpRemove(env: AgentEnv): Promise<void>;
  hooksStatus(env: AgentEnv, source: string | null): ComponentState;
  hooksInstall(env: AgentEnv, source: string): void;
  hooksRemove(env: AgentEnv): void;
  /** The files Install changes for these parts, to show before it does. */
  files(env: AgentEnv, parts: { mcp: boolean; hooks: boolean }): string[];
}
