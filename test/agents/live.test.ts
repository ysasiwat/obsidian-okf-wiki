// Checks against the real `claude` and `codex` commands, each in a temporary configuration folder, so
// nothing in the person's own ~/.claude or ~/.codex is read or written. Skipped where a command is
// missing (CI). `claude mcp add/remove` and `codex mcp get` make no network call; the tests never run
// `claude mcp get`, which connects to the server.

import { afterAll, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { claudeAdapter, findClaude } from "../../src/agents/claude";
import { codexAdapter } from "../../src/agents/codex";
import type { AgentEnv, ExecFile } from "../../src/agents/common";
import { createTokenRecord } from "../../src/server/tokens";
import { URL } from "./env";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "okf-live-"));
  dirs.push(d);
  return d;
};
const run = promisify(execFile);
const env = (extra: Record<string, string>): AgentEnv => {
  const home = tmp();
  // Never run a real command unless it is pointed at the temporary folder: the test must not touch the person's own configuration.
  const exec: ExecFile = async (file, args, options) => {
    if (extra["CLAUDE_CONFIG_DIR"] && options.env["CLAUDE_CONFIG_DIR"] !== extra["CLAUDE_CONFIG_DIR"]) throw new Error("refusing to run claude outside the temporary configuration folder");
    return run(file, args, options) as Promise<{ stdout: string; stderr: string }>;
  };
  return { home, env: { ...process.env, ...extra }, exec, now: () => new Date() };
};

const hasClaude = findClaude({ home: process.env["USERPROFILE"] ?? process.env["HOME"] ?? "", env: process.env } as AgentEnv) !== null;
const hasCodex = spawnSync("codex --version", { shell: true }).status === 0;

describe.skipIf(!hasClaude)("the real claude command", () => {
  it("adds and removes the connection in a temporary configuration folder, and the plugin reads it back", async () => {
    const config = tmp();
    const e = env({ CLAUDE_CONFIG_DIR: config });
    const { token, record } = createTokenRecord({ name: "claude-code", scopes: ["read", "write"] });
    expect(claudeAdapter.mcpStatus(e, URL, [record]).state.kind).toBe("missing");
    await claudeAdapter.mcpInstall(e, URL, token, false);
    expect(claudeAdapter.mcpStatus(e, URL, [record])).toEqual({ state: { kind: "installed" }, tokenId: record.id });
    await claudeAdapter.mcpRemove(e);
    expect(claudeAdapter.mcpStatus(e, URL, [record]).state.kind).toBe("missing");
  }, 120_000);
});

describe.skipIf(!hasCodex)("the real codex command", () => {
  it("parses the block the plugin writes, with the header and the url", async () => {
    const home = tmp();
    const e = env({ CODEX_HOME: home });
    const { token, record } = createTokenRecord({ name: "codex", scopes: ["read", "write"] });
    await codexAdapter.mcpInstall(e, URL, token, false);
    expect(codexAdapter.mcpStatus(e, URL, [record]).state.kind).toBe("installed");
    const r = spawnSync("codex mcp get okf-wiki --json", { shell: true, env: { ...process.env, CODEX_HOME: home }, encoding: "utf8" });
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
    expect(json.enabled).toBe(true);
    expect(json.transport).toMatchObject({ type: "streamable_http", url: URL, http_headers: { Authorization: `Bearer ${token}` } });
  }, 120_000);
});
