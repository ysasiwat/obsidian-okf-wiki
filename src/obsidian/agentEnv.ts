// The environment the agent installers run in, inside Obsidian (ADR 0010).

import os from "node:os";
import type { AgentEnv } from "../agents/common";
import { MIN_NODE_MAJOR } from "./backgroundServer";

export function agentEnv(): AgentEnv {
  // Loaded when needed, like the background server does: import() of a built-in fails in Obsidian's renderer (see backgroundServer.ts).
  /* eslint-disable @typescript-eslint/no-require-imports -- import() breaks in the renderer */
  const cp = require("node:child_process") as typeof import("node:child_process");
  const util = require("node:util") as typeof import("node:util");
  /* eslint-enable @typescript-eslint/no-require-imports -- only these lines need require */
  return { home: os.homedir(), env: process.env, exec: util.promisify(cp.execFile), now: () => new Date() };
}

/**
 * Why the hook cannot run, or null. Windows uses the background server's search (it also looks in the installer's folders);
 * elsewhere `node` must answer on PATH.
 */
export async function nodeProblem(env: AgentEnv, background: { findNode(): Promise<string | null>; nodeProblem: string } | null): Promise<string | null> {
  const need = `Node.js ${MIN_NODE_MAJOR} or later is needed to run the hook`;
  if (background) return (await background.findNode()) ? null : `${need}${background.nodeProblem ? ` (${background.nodeProblem})` : ""}.`;
  try {
    const { stdout } = await env.exec("node", ["--version"], { cwd: env.home, env: env.env, windowsHide: true, timeout: 10_000 });
    return Number(/^v(\d+)/.exec(stdout.trim())?.[1] ?? 0) >= MIN_NODE_MAJOR ? null : `${need}; found ${stdout.trim()}.`;
  } catch {
    return `${need}; node was not found on PATH.`;
  }
}
