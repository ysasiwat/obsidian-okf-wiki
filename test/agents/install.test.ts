import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTERS, agentStatus, installAgent, uninstallAgent, type InstallContext } from "../../src/agents/install";
import { hookScriptPath } from "../../src/agents/hookScript";
import { hashToken, createTokenRecord, type TokenRecord } from "../../src/server/tokens";
import { HOOK_SOURCE, URL, makeEnv } from "./env";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

function setup(over: Partial<InstallContext> = {}) {
  const e = makeEnv();
  cleanups.push(e.cleanup);
  const tokens: TokenRecord[] = [];
  const ctx: InstallContext = {
    env: e.env,
    url: URL,
    tokens: () => tokens,
    addToken: async (r) => void tokens.push(r),
    removeToken: async (id) => void tokens.splice(0, tokens.length, ...tokens.filter((t) => t.id !== id)),
    hookSource: HOOK_SOURCE,
    nodeProblem: async () => null,
    ...over,
  };
  return { ...e, ctx, tokens };
}

const both = { mcp: true, hooks: true, bundles: ["Knowledge"] };

describe("installAgent", () => {
  it.each(["claude-code", "codex"] as const)("installs %s: a limited token with capture on, the connection and the hooks", async (id) => {
    const { ctx, tokens } = setup();
    const lines = await installAgent(ctx, id, both);
    expect(lines).toHaveLength(2);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ name: ADAPTERS[id].tokenName, kind: "agent", scopes: ["read", "write"], bundles: ["Knowledge"], capture: true });
    const s = agentStatus(ctx, id);
    expect(s.mcp.kind).toBe("installed");
    expect(s.hooks.kind).toBe(id === "codex" ? "waiting-trust" : "installed");
  });

  it("is a no-op the second time: no second token, no rewrite", async () => {
    const { ctx, tokens, calls } = setup();
    await installAgent(ctx, "claude-code", both);
    const before = calls.length;
    const lines = await installAgent(ctx, "claude-code", both);
    expect(lines.join(" ")).toMatch(/already installed/);
    expect(tokens).toHaveLength(1);
    expect(calls.length).toBe(before);
  });

  it("replaces the token and the entry when the port changed", async () => {
    const { ctx, tokens } = setup();
    await installAgent(ctx, "codex", { ...both, hooks: false });
    const oldHash = tokens[0]!.hash;
    const moved = { ...ctx, url: "http://127.0.0.1:28000/mcp/" };
    expect(agentStatus(moved, "codex").mcp.kind).toBe("outdated");
    await installAgent(moved, "codex", { ...both, hooks: false });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.hash).not.toBe(oldHash);
    expect(agentStatus(moved, "codex").mcp.kind).toBe("installed");
  });

  it("refuses a name another token already has, and needs at least one bundle", async () => {
    const { ctx, tokens } = setup();
    tokens.push(createTokenRecord({ name: "codex" }).record);
    await expect(installAgent(ctx, "codex", both)).rejects.toThrow(/already exists/);
    expect(tokens).toHaveLength(1);
    await expect(installAgent(setup().ctx, "codex", { ...both, bundles: [] })).rejects.toThrow(/at least one bundle/);
  });

  it("leaves a foreign connection alone unless told to replace it", async () => {
    const { ctx, tokens, claudeJson } = setup();
    const foreign = JSON.stringify({ mcpServers: { "okf-wiki": { type: "http", url: URL, headers: { Authorization: "Bearer okf_mine" } } } });
    writeFileSync(claudeJson(), foreign);
    await expect(installAgent(ctx, "claude-code", both)).rejects.toThrow(/Use Replace/);
    expect(readFileSync(claudeJson(), "utf8")).toBe(foreign);
    expect(tokens).toHaveLength(0);
    await installAgent(ctx, "claude-code", { ...both, replaceForeign: true });
    expect(agentStatus(ctx, "claude-code").mcp.kind).toBe("installed");
  });

  it("undoes the connection and the token when the hooks cannot be installed", async () => {
    const { ctx, tokens, env } = setup({ nodeProblem: async () => "Node.js 22 or later is needed" });
    await expect(installAgent(ctx, "codex", both)).rejects.toThrow(/Node\.js 22/);
    expect(tokens).toHaveLength(0);
    expect(agentStatus(ctx, "codex")).toEqual({ mcp: { kind: "missing" }, hooks: { kind: "missing" } });
    expect(existsSync(join(env.home, ".codex", "hooks.json"))).toBe(false);
  });

  it("undoes the token when writing the connection fails", async () => {
    const { ctx, tokens } = setup({ env: { ...setup().env, exec: async () => Promise.reject(new Error("boom")) } });
    await expect(installAgent(ctx, "claude-code", { ...both, hooks: false })).rejects.toThrow(/boom/);
    expect(tokens).toHaveLength(0);
  });

  it("needs a build that carries the hook program", async () => {
    const { ctx, tokens } = setup({ hookSource: null });
    await expect(installAgent(ctx, "codex", both)).rejects.toThrow(/does not include/);
    expect(tokens).toHaveLength(0);
  });
});

describe("uninstallAgent", () => {
  it("removes the connection and the hooks, revokes the token, and removes the program with the last hook", async () => {
    const { ctx, tokens, env } = setup();
    await installAgent(ctx, "claude-code", both);
    await installAgent(ctx, "codex", both);
    expect(tokens).toHaveLength(2);

    const first = await uninstallAgent(ctx, "claude-code", { mcp: true, hooks: true });
    expect(first.join(" ")).toMatch(/revoked/);
    expect(tokens.map((t) => t.name)).toEqual(["codex"]);
    expect(existsSync(hookScriptPath(env))).toBe(true);

    await uninstallAgent(ctx, "codex", { mcp: true, hooks: true });
    expect(tokens).toHaveLength(0);
    expect(existsSync(hookScriptPath(env))).toBe(false);
    for (const id of ["claude-code", "codex"] as const) expect(agentStatus(ctx, id)).toEqual({ mcp: { kind: "missing" }, hooks: { kind: "missing" } });
  });

  it("leaves a connection it did not write, and does nothing for what is not there", async () => {
    const { ctx, claudeJson } = setup();
    writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { "okf-wiki": { type: "http", url: URL, headers: { Authorization: "Bearer okf_mine" } } } }));
    const lines = await uninstallAgent(ctx, "claude-code", { mcp: true, hooks: true });
    expect(lines.join(" ")).toMatch(/left the okf-wiki connection alone/);
    expect(lines.join(" ")).toMatch(/no hooks to remove/);
    expect(JSON.parse(readFileSync(claudeJson(), "utf8")).mcpServers["okf-wiki"]).toBeDefined();
    expect(hashToken("x")).toHaveLength(64);
  });
});
