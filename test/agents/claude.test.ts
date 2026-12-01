import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter, findClaude } from "../../src/agents/claude";
import { hookScriptPath } from "../../src/agents/hookScript";
import { createTokenRecord } from "../../src/server/tokens";
import { onlyInserted } from "./helpers";
import { HOOK_SOURCE, URL, makeEnv } from "./env";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
const setup = (extra: Record<string, string | undefined> = {}, withClaude = true) => {
  const e = makeEnv(extra, withClaude);
  cleanups.push(e.cleanup);
  return e;
};

describe("Claude Code MCP connection", () => {
  it("is added with the claude command and read back as the plugin's own", async () => {
    const { env, calls } = setup();
    const { token, record } = createTokenRecord({ name: "claude-code", scopes: ["read", "write"] });
    expect(claudeAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("missing");
    await claudeAdapter.mcpInstall(env, URL, token, false);
    expect(calls[0]).toEqual(["mcp", "add", "--transport", "http", "--scope", "user", "okf-wiki", URL, "--header", `Authorization: Bearer ${token}`]);
    expect(claudeAdapter.mcpStatus(env, URL, [record])).toEqual({ state: { kind: "installed" }, tokenId: record.id });
  });

  it("is outdated after a port change and foreign when the token is not the plugin's", async () => {
    const { env } = setup();
    const { token, record } = createTokenRecord({ name: "claude-code", scopes: ["read", "write"] });
    await claudeAdapter.mcpInstall(env, URL, token, false);
    expect(claudeAdapter.mcpStatus(env, "http://127.0.0.1:28000/mcp/", [record]).state).toMatchObject({ kind: "outdated" });
    expect(claudeAdapter.mcpStatus(env, URL, []).state.kind).toBe("foreign");
    const other = createTokenRecord({ name: "someone-else" }).record;
    expect(claudeAdapter.mcpStatus(env, URL, [other]).state.kind).toBe("foreign");
  });

  it("is replaced after a backup, and removed", async () => {
    const { env, calls, home, claudeJson } = setup();
    writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { "okf-wiki": { type: "http", url: URL, headers: { Authorization: "Bearer okf_old" } } } }));
    const { token, record } = createTokenRecord({ name: "claude-code", scopes: ["read", "write"] });
    await claudeAdapter.mcpInstall(env, URL, token, true);
    expect(calls.map((c) => c[1])).toEqual(["remove", "add"]);
    expect(readdirSync(home).some((f) => f.startsWith(".claude.json.okf-wiki.bak-"))).toBe(true);
    expect(claudeAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("installed");
    await claudeAdapter.mcpRemove(env);
    expect(claudeAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("missing");
  });

  it("says so when claude is not there, and finds it on PATH or in ~/.local/bin", async () => {
    const none = setup({}, false);
    await expect(claudeAdapter.mcpInstall(none.env, URL, "t", false)).rejects.toThrow(/was not found/);
    expect(findClaude(none.env)).toBeNull();
    const onPath = setup({}, false);
    const dir = join(onPath.home, "bin");
    mkdirSync(dir);
    writeFileSync(join(dir, process.platform === "win32" ? "claude.exe" : "claude"), "");
    onPath.env.env["PATH"] = dir;
    expect(findClaude(onPath.env)).toBe(join(dir, process.platform === "win32" ? "claude.exe" : "claude"));
    expect(findClaude(setup().env)).not.toBeNull();
  });

  it("reports an unreadable ~/.claude.json instead of guessing, and follows CLAUDE_CONFIG_DIR", () => {
    const { env, claudeJson } = setup();
    writeFileSync(claudeJson(), "{ nope");
    expect(claudeAdapter.mcpStatus(env, URL, []).state).toMatchObject({ kind: "unavailable" });

    const custom = setup();
    const elsewhere = join(custom.home, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, ".claude.json"), JSON.stringify({ mcpServers: { "okf-wiki": { type: "http", url: URL, headers: { Authorization: "Bearer x" } } } }));
    // The entry is only in CLAUDE_CONFIG_DIR, where the claude command would put it too.
    expect(claudeAdapter.mcpStatus(custom.env, URL, []).state.kind).toBe("missing");
    expect(claudeAdapter.mcpStatus({ ...custom.env, env: { CLAUDE_CONFIG_DIR: elsewhere } }, URL, []).state.kind).toBe("foreign");
  });
});

describe("Claude Code hooks", () => {
  const settings = JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }], SessionStart: [{ hooks: [{ type: "command", command: "engram" }] }] }, theme: "dark" }, null, 2) + "\n";

  it("are added next to another tool's hooks, change nothing else, and are removed again", () => {
    const { env, home } = setup();
    const file = join(home, ".claude", "settings.json");
    mkdirSync(join(home, ".claude"));
    writeFileSync(file, settings);
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("missing");

    claudeAdapter.hooksInstall(env, HOOK_SOURCE);
    const added = readFileSync(file, "utf8");
    expect(onlyInserted(settings, added)).toBe(true);
    const parsed = JSON.parse(added);
    expect(parsed.hooks.UserPromptSubmit[0].hooks[0].command).toMatch(/okf-hook\.cjs prompt$/);
    expect(parsed.hooks.SessionStart).toHaveLength(2);
    expect(parsed.hooks.SessionStart[1]).toMatchObject({ matcher: "compact" });
    expect(readFileSync(hookScriptPath(env), "utf8")).toBe(HOOK_SOURCE);
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("installed");
    expect(readdirSync(join(home, ".claude")).some((f) => f.startsWith("settings.json.okf-wiki.bak-"))).toBe(true);

    claudeAdapter.hooksRemove(env);
    expect(readFileSync(file, "utf8")).toBe(settings);
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("missing");
  });

  it("create the file when there is none, and read as outdated when the program is old or a hook was edited", () => {
    const { env, home } = setup();
    claudeAdapter.hooksInstall(env, HOOK_SOURCE);
    const file = join(home, ".claude", "settings.json");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hooks).sort()).toEqual(["SessionStart", "UserPromptSubmit"]);

    expect(claudeAdapter.hooksStatus(env, "// a newer program\n")).toMatchObject({ kind: "outdated" });
    const edited = readFileSync(file, "utf8").replace("timeout\": 5", "timeout\": 9");
    writeFileSync(file, edited);
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE)).toMatchObject({ kind: "outdated" });
    claudeAdapter.hooksInstall(env, HOOK_SOURCE);
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("installed");
    expect(JSON.parse(readFileSync(file, "utf8")).hooks.UserPromptSubmit).toHaveLength(1);
  });

  it("refuse a settings file that is not JSON and write nothing", () => {
    const { env, home } = setup();
    mkdirSync(join(home, ".claude"));
    const file = join(home, ".claude", "settings.json");
    writeFileSync(file, "{ nope");
    expect(claudeAdapter.hooksStatus(env, HOOK_SOURCE)).toMatchObject({ kind: "unavailable" });
    expect(() => claudeAdapter.hooksInstall(env, HOOK_SOURCE)).toThrow(/not valid JSON/);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
    expect(existsSync(`${file}.okf-wiki.tmp`)).toBe(false);
  });
});
