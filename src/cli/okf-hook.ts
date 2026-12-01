// okf-hook: the command an agent's hook runs (ADR 0010). `okf-hook prompt` on UserPromptSubmit,
// `okf-hook compact` on SessionStart after a compaction. It reads the hook's JSON from stdin and may
// print JSON with a reminder. It holds no token, reads no vault and uses no network. It keeps only
// counters and times per session in ~/.okf-wiki/hook-state, never prompt text, and always exits 0: a
// broken hook must not get in the way of the person's work.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide, render, sanitizeConfig, type HookEvent, type HookInput, type HookState } from "../hook/nudge";

const STATE_KEEP_MS = 7 * 24 * 3600_000;

export interface HookRun {
  event: string;
  stdin: string;
  /** The ~/.okf-wiki folder. */
  dir: string;
  now: number;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Forget sessions not seen for a week. Best effort: a failure here is not worth reporting. */
function prune(stateDir: string, now: number): void {
  try {
    for (const f of fs.readdirSync(stateDir)) {
      const p = path.join(stateDir, f);
      if (now - fs.statSync(p).mtimeMs > STATE_KEEP_MS) fs.rmSync(p, { force: true });
    }
  } catch {
    // Nothing to prune, or not allowed to.
  }
}

/** The text to print ("" for silence). Never throws. */
export function runHook(run: HookRun): string {
  try {
    if (run.event !== "prompt" && run.event !== "compact") return "";
    const event: HookEvent = run.event;
    const raw = JSON.parse(run.stdin) as Record<string, unknown>;
    // Without a session id the cooldown cannot work, and nudging on every prompt would be worse than silence.
    const id = typeof raw["session_id"] === "string" ? raw["session_id"].replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) : "";
    if (!id) return "";
    const input: HookInput = {
      ...(typeof raw["prompt"] === "string" ? { prompt: raw["prompt"] } : {}),
      ...(typeof raw["source"] === "string" ? { source: raw["source"] } : {}),
    };

    const stateDir = path.join(run.dir, "hook-state");
    const file = path.join(stateDir, `${id}.json`);
    const saved = readJson(file) as Partial<HookState> | null;
    const state = saved && typeof saved.firstSeen === "number" ? (saved as HookState) : null;
    if (!state) prune(stateDir, run.now);

    const { context, state: next } = decide(event, input, state, sanitizeConfig(readJson(path.join(run.dir, "hook-config.json"))), run.now);
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next));
    return context ? render(event, context) : "";
  } catch {
    return "";
  }
}

function readStdin(): string {
  // A terminal has nothing to read, and a blocking read of it would hang.
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

const invokedDirectly = process.argv[1] && /okf-hook(\.[cm]?[jt]s)?$/.test(process.argv[1]);
if (invokedDirectly) {
  const dir = process.env["OKF_HOOK_DIR"] ?? path.join(os.homedir(), ".okf-wiki");
  const out = runHook({ event: process.argv[2] ?? "", stdin: readStdin(), dir, now: Date.now() });
  if (out) process.stdout.write(out);
}
