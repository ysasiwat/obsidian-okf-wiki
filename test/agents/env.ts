import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEnv, ExecFile } from "../../src/agents/common";

export const URL = "http://127.0.0.1:27150/mcp/";
export const HOOK_SOURCE = "// fake okf-hook program\n";

/**
 * A home folder in a temporary place, with a fake `claude` that does what the real one does to
 * ~/.claude.json (checked against claude 2.1.332: mcp add writes {type, url, headers}, mcp remove deletes the entry).
 * Nothing here touches the real ~/.claude or ~/.codex.
 */
export function makeEnv(extraEnv: Record<string, string | undefined> = {}, withClaude = true) {
  const home = mkdtempSync(join(tmpdir(), "okf-agents-"));
  const calls: string[][] = [];
  if (withClaude) {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"), "");
  }
  const file = () => join(extraEnv["CLAUDE_CONFIG_DIR"] ?? home, extraEnv["CLAUDE_CONFIG_DIR"] ? ".claude.json" : ".claude.json");
  const read = (): { mcpServers?: Record<string, unknown> } => {
    try {
      return JSON.parse(readFileSync(file(), "utf8"));
    } catch {
      return {};
    }
  };
  const exec: ExecFile = async (_bin, args) => {
    calls.push(args);
    const json = read();
    json.mcpServers ??= {};
    const name = args[args.indexOf("--scope") + 2]!;
    if (args[1] === "add") json.mcpServers[name] = { type: "http", url: args[args.indexOf(name) + 1], headers: { Authorization: args[args.indexOf("--header") + 1]!.replace(/^Authorization: /, "") } };
    else if (args[1] === "remove") delete json.mcpServers[args[2]!];
    mkdirSync(join(file(), ".."), { recursive: true });
    writeFileSync(file(), JSON.stringify(json, null, 2));
    return { stdout: "", stderr: "" };
  };
  const env: AgentEnv = { home, env: { PATH: "", ...extraEnv }, exec, now: () => new Date("2026-11-30T10:00:00Z") };
  return { env, home, calls, claudeJson: file, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}
