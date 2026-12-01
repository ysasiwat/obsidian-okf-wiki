import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../../src/agents/claude";
import { codexAdapter } from "../../src/agents/codex";
import { ensureHookScript, hookCommand, hookScriptPath, refreshHookScript, removeHookFiles, writeHookConfig } from "../../src/agents/hookScript";
import { DEFAULT_CONFIG, sanitizeConfig } from "../../src/hook/nudge";
import { HOOK_SOURCE, makeEnv } from "./env";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
const setup = (extra: Record<string, string | undefined> = {}) => {
  const e = makeEnv(extra);
  cleanups.push(e.cleanup);
  return e;
};

describe("hookCommand", () => {
  it("uses forward slashes, and quotes only a path that needs it", () => {
    const { env } = setup();
    expect(hookCommand(env, "prompt")).toBe(`node ${hookScriptPath(env).replace(/\\/g, "/")} prompt`);
    const spaced = { ...env, home: join(env.home, "a b") };
    expect(hookCommand(spaced, "compact")).toMatch(/^node ".*a b\/\.okf-wiki\/okf-hook\.cjs" compact$/);
  });
});

describe("refreshHookScript", () => {
  it("rewrites an old program, and never installs one that is not there", () => {
    const { env } = setup();
    expect(refreshHookScript(env, HOOK_SOURCE)).toBe(false);
    expect(existsSync(hookScriptPath(env))).toBe(false);
    ensureHookScript(env, "// old\n");
    expect(refreshHookScript(env, HOOK_SOURCE)).toBe(true);
    expect(readFileSync(hookScriptPath(env), "utf8")).toBe(HOOK_SOURCE);
    expect(refreshHookScript(env, HOOK_SOURCE)).toBe(false);
  });
});

describe("hook settings file", () => {
  it("is read back by okf-hook as the same settings, and removed with the program", () => {
    const { env } = setup();
    writeHookConfig(env, { ...DEFAULT_CONFIG, timeMinutes: 30, phrases: ["remember", "จำไว้"] });
    const file = join(env.home, ".okf-wiki", "hook-config.json");
    expect(sanitizeConfig(JSON.parse(readFileSync(file, "utf8")))).toEqual({ ...DEFAULT_CONFIG, timeMinutes: 30, phrases: ["remember", "จำไว้"] });
    mkdirSync(join(env.home, ".okf-wiki", "hook-state"));
    ensureHookScript(env, HOOK_SOURCE);
    removeHookFiles(env);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(hookScriptPath(env))).toBe(false);
    expect(existsSync(join(env.home, ".okf-wiki", "hook-state"))).toBe(false);
  });
});

describe("files shown before Install", () => {
  it("name every file each agent changes, per part", () => {
    const { env } = setup();
    const rel = (files: string[]) => files.map((f) => f.slice(env.home.length + 1).replace(/\\/g, "/"));
    expect(rel(claudeAdapter.files(env, { mcp: true, hooks: true }))).toEqual([".claude.json", ".claude/settings.json", ".okf-wiki/okf-hook.cjs"]);
    expect(rel(codexAdapter.files(env, { mcp: true, hooks: true }))).toEqual([".codex/config.toml", ".codex/hooks.json", ".okf-wiki/okf-hook.cjs"]);
    expect(rel(codexAdapter.files(env, { mcp: false, hooks: true }))).toEqual([".codex/hooks.json", ".okf-wiki/okf-hook.cjs"]);
    expect(claudeAdapter.files(env, { mcp: false, hooks: false })).toEqual([]);
  });

  it("follow CLAUDE_CONFIG_DIR and CODEX_HOME", () => {
    const { env } = setup({ CLAUDE_CONFIG_DIR: "/x/claude", CODEX_HOME: "/x/codex" });
    expect(claudeAdapter.files(env, { mcp: true, hooks: true }).slice(0, 2).map((f) => f.replace(/\\/g, "/"))).toEqual(["/x/claude/.claude.json", "/x/claude/settings.json"]);
    expect(codexAdapter.files(env, { mcp: true, hooks: false }).map((f) => f.replace(/\\/g, "/"))).toEqual(["/x/codex/config.toml"]);
  });
});
