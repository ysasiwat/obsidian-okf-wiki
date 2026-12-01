import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codexAdapter } from "../../src/agents/codex";
import { createTokenRecord } from "../../src/server/tokens";
import { onlyInserted } from "./helpers";
import { HOOK_SOURCE, URL, makeEnv } from "./env";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
function setup() {
  const e = makeEnv();
  cleanups.push(e.cleanup);
  const dir = join(e.home, ".codex");
  mkdirSync(dir);
  return { ...e, config: join(dir, "config.toml"), hooks: join(dir, "hooks.json") };
}

const config = `model = "gpt"\n\n[mcp_servers.engram]\ncommand = "engram"\n`;

describe("Codex MCP connection", () => {
  it("is written as a marked block at the end of config.toml, read back, and removed to the original", async () => {
    const { env, config: file } = setup();
    writeFileSync(file, config);
    const { token, record } = createTokenRecord({ name: "codex", scopes: ["read", "write"] });
    expect(codexAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("missing");
    await codexAdapter.mcpInstall(env, URL, token, false);
    const out = readFileSync(file, "utf8");
    expect(onlyInserted(config, out)).toBe(true);
    expect(out).toContain(`http_headers = { Authorization = "Bearer ${token}" }`);
    expect(codexAdapter.mcpStatus(env, URL, [record])).toEqual({ state: { kind: "installed" }, tokenId: record.id });
    await codexAdapter.mcpRemove(env);
    expect(readFileSync(file, "utf8")).toBe(config);
  });

  it("creates config.toml when there is none, and updates its own block in place", async () => {
    const { env, config: file } = setup();
    const first = createTokenRecord({ name: "codex", scopes: ["read", "write"] });
    await codexAdapter.mcpInstall(env, URL, first.token, false);
    const second = createTokenRecord({ name: "codex", scopes: ["read", "write"] });
    await codexAdapter.mcpInstall(env, "http://127.0.0.1:28000/mcp/", second.token, true);
    const text = readFileSync(file, "utf8");
    expect(text.match(/\[mcp_servers\.okf-wiki\]/g)).toHaveLength(1);
    expect(text).toContain("28000");
    expect(text).not.toContain(first.token);
    expect(codexAdapter.mcpStatus(env, URL, [second.record]).state).toMatchObject({ kind: "outdated" });
    expect(codexAdapter.mcpStatus(env, "http://127.0.0.1:28000/mcp/", [first.record]).state).toMatchObject({ kind: "outdated" });
  });

  it("refuses to touch an okf-wiki entry it did not write, until told to replace it", async () => {
    const { env, config: file } = setup();
    const foreign = `${config}\n[mcp_servers.okf-wiki]\nurl = "http://127.0.0.1:27150/mcp/"\nbearer_token_env_var = "OKF_WIKI_TOKEN"\n`;
    writeFileSync(file, foreign);
    const { token, record } = createTokenRecord({ name: "codex", scopes: ["read", "write"] });
    expect(codexAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("foreign");
    await expect(codexAdapter.mcpInstall(env, URL, token, false)).rejects.toThrow(/did not write/);
    expect(readFileSync(file, "utf8")).toBe(foreign);

    await codexAdapter.mcpInstall(env, URL, token, true);
    const out = readFileSync(file, "utf8");
    expect(out).not.toContain("OKF_WIKI_TOKEN");
    expect(out).toContain("[mcp_servers.engram]");
    expect(codexAdapter.mcpStatus(env, URL, [record]).state.kind).toBe("installed");
  });

  it("reads as unavailable when the plugin's block has lost its end", () => {
    const { env, config: file } = setup();
    writeFileSync(file, "# >>> okf-wiki (written by the OKF Wiki plugin; remove it with Uninstall in Obsidian) >>>\n[mcp_servers.okf-wiki]\n");
    expect(codexAdapter.mcpStatus(env, URL, []).state).toMatchObject({ kind: "unavailable" });
  });
});

describe("Codex hook", () => {
  const hooks = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "C:/Users/x/.orca/agent-hooks/codex-hook.cmd", timeout: 10 }] }] } }, null, 2) + "\n";

  it("is added after another tool's, waits for the person to trust it, and is removed to the original", () => {
    const { env, hooks: file, config: cfg } = setup();
    writeFileSync(file, hooks);
    expect(codexAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("missing");
    codexAdapter.hooksInstall(env, HOOK_SOURCE);
    const out = readFileSync(file, "utf8");
    expect(onlyInserted(hooks, out)).toBe(true);
    expect(JSON.parse(out).hooks.UserPromptSubmit).toHaveLength(2);
    expect(codexAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("waiting-trust");

    // Codex records trust under <hooks.json>:<event>:<group>:<handler>; our group is the second.
    writeFileSync(cfg, `[hooks.state.'${file}:user_prompt_submit:1:0']\nenabled = true\ntrusted_hash = "sha256:abc"\n`);
    expect(codexAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("installed");
    writeFileSync(cfg, `[hooks.state.'${file}:user_prompt_submit:0:0']\ntrusted_hash = "sha256:abc"\n`);
    expect(codexAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("waiting-trust");
    writeFileSync(cfg, `[hooks.state."${file.replace(/\\/g, "/")}:user_prompt_submit:1:0"]\ntrusted_hash = "sha256:abc"\n`);
    expect(codexAdapter.hooksStatus(env, HOOK_SOURCE).kind).toBe("installed");

    codexAdapter.hooksRemove(env);
    expect(readFileSync(file, "utf8")).toBe(hooks);
  });

  it("reads as outdated when the program is old, and is rewritten once", () => {
    const { env, hooks: file } = setup();
    codexAdapter.hooksInstall(env, HOOK_SOURCE);
    expect(codexAdapter.hooksStatus(env, "// newer\n")).toMatchObject({ kind: "outdated" });
    codexAdapter.hooksInstall(env, "// newer\n");
    expect(JSON.parse(readFileSync(file, "utf8")).hooks.UserPromptSubmit).toHaveLength(1);
  });

  it("is never marked as trusted by the plugin", () => {
    const { env, config: cfg } = setup();
    codexAdapter.hooksInstall(env, HOOK_SOURCE);
    expect(() => readFileSync(cfg, "utf8")).toThrow();
  });
});
