// The okf-hook program on disk and the command line an agent runs to start it (ADR 0010).

import fs from "node:fs";
import path from "node:path";
import type { HookConfig } from "../hook/nudge";
import { okfDir, readText, type AgentEnv } from "./common";

/** The built src/cli/okf-hook.ts, defined by esbuild.config.mjs; absent in tests and dev type checks. */
declare const __OKF_HOOK_SOURCE__: string | undefined;

export const HOOK_FILE = "okf-hook.cjs";
export type HookEvent = "prompt" | "compact";

export const embeddedHook = (): string | null => (typeof __OKF_HOOK_SOURCE__ === "string" ? __OKF_HOOK_SOURCE__ : null);

export const hookScriptPath = (env: AgentEnv) => path.join(okfDir(env), HOOK_FILE);

/**
 * `node <program> <event>`. Forward slashes work for node in bash (Claude Code) and cmd.exe (Codex);
 * only a path with a space or a shell character is quoted, because cmd.exe handles quotes badly.
 */
export function hookCommand(env: AgentEnv, event: HookEvent): string {
  const file = hookScriptPath(env).replace(/\\/g, "/");
  return `node ${/[\s"'&|<>^%!()]/.test(file) ? `"${file}"` : file} ${event}`;
}

/** Is the program on disk the one this plugin carries? */
export function hookScriptIsCurrent(env: AgentEnv, source: string): boolean {
  return readText(hookScriptPath(env)) === source;
}

/** Write the program (atomically, no backup: it is the plugin's own file). */
export function ensureHookScript(env: AgentEnv, source: string): void {
  const file = hookScriptPath(env);
  if (readText(file) === source) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, source);
  fs.renameSync(`${file}.tmp`, file);
}

/** Remove the program, its settings and its per-session counters. */
export function removeHookFiles(env: AgentEnv): void {
  const dir = okfDir(env);
  fs.rmSync(path.join(dir, HOOK_FILE), { force: true });
  fs.rmSync(path.join(dir, "hook-config.json"), { force: true });
  fs.rmSync(path.join(dir, "hook-state"), { recursive: true, force: true });
}

/**
 * After a plugin update: give an installed okf-hook program the version this plugin carries. Writes only when a
 * program is already there and differs, so it never installs one by itself. Returns whether it wrote.
 */
export function refreshHookScript(env: AgentEnv, source: string): boolean {
  const current = readText(hookScriptPath(env));
  if (current === null || current === source) return false;
  ensureHookScript(env, source);
  return true;
}

/** The settings okf-hook reads from ~/.okf-wiki/hook-config.json; a missing or broken file means its defaults. */
export function writeHookConfig(env: AgentEnv, config: HookConfig): void {
  fs.mkdirSync(okfDir(env), { recursive: true });
  fs.writeFileSync(path.join(okfDir(env), "hook-config.json"), `${JSON.stringify(config, null, 2)}\n`);
}
