import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { runHook } from "../../src/cli/okf-hook";

let work: string;
let bundle: string;
beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "okf-hook-"));
  bundle = join(work, "okf-hook.cjs");
  // The same kind of bundle the plugin will install, so the test covers what agents really run.
  await build({ entryPoints: ["src/cli/okf-hook.ts"], bundle: true, platform: "node", format: "cjs", target: "node22", minify: true, outfile: bundle, logLevel: "silent" });
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const NOW = 1_000_000_000_000;
const run = (dir: string, event: string, stdin: unknown, now = NOW) => runHook({ event, stdin: typeof stdin === "string" ? stdin : JSON.stringify(stdin), dir, now });
const freshDir = () => mkdtempSync(join(work, "home-"));

describe("runHook", () => {
  it("prints a reminder for a flagged prompt and stores counters, never the prompt", () => {
    const dir = freshDir();
    const out = run(dir, "prompt", { session_id: "s1", prompt: "No, the secret zebrafish is wrong" });
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toMatch(/okf:\/\/capture/);
    const stored = readFileSync(join(dir, "hook-state", "s1.json"), "utf8");
    expect(JSON.parse(stored)).toEqual({ firstSeen: NOW, lastNudge: NOW, lastPhraseNudge: NOW });
    expect(stored).not.toContain("zebrafish");
  });

  it("stays silent and exits clean on bad input", () => {
    const dir = freshDir();
    expect(run(dir, "prompt", "not json")).toBe("");
    expect(run(dir, "prompt", "")).toBe("");
    expect(run(dir, "prompt", { prompt: "no, wrong" })).toBe("");
    expect(run(dir, "stop", { session_id: "s1", prompt: "no, wrong" })).toBe("");
    expect(existsSync(join(dir, "hook-state"))).toBe(false);
  });

  it("stays silent when the state folder cannot be written", () => {
    const dir = freshDir();
    writeFileSync(join(dir, "hook-state"), "a file where the folder should be");
    expect(run(dir, "prompt", { session_id: "s1", prompt: "no, wrong" })).toBe("");
  });

  it("keeps the session id from escaping the state folder", () => {
    const dir = freshDir();
    run(dir, "prompt", { session_id: "../../evil", prompt: "hello" });
    expect(readdirSync(join(dir, "hook-state"))).toEqual(["______evil.json"]);
    expect(existsSync(join(dir, "..", "evil.json"))).toBe(false);
  });

  it("uses the config file when there is one, and ignores a broken one", () => {
    const dir = freshDir();
    writeFileSync(join(dir, "hook-config.json"), JSON.stringify({ phrases: ["zebra"] }));
    expect(run(dir, "prompt", { session_id: "a", prompt: "no, wrong" })).toBe("");
    expect(run(dir, "prompt", { session_id: "b", prompt: "a zebra" })).not.toBe("");
    writeFileSync(join(dir, "hook-config.json"), "{ broken");
    expect(run(dir, "prompt", { session_id: "c", prompt: "no, wrong" })).not.toBe("");
  });

  it("forgets sessions not seen for a week when a new one starts", () => {
    const dir = freshDir();
    mkdirSync(join(dir, "hook-state"));
    const old = join(dir, "hook-state", "old.json");
    writeFileSync(old, "{}");
    const eightDays = new Date(NOW - 8 * 24 * 3600_000);
    utimesSync(old, eightDays, eightDays);
    // The file times are real, so run with the real clock for this one.
    runHook({ event: "prompt", stdin: JSON.stringify({ session_id: "new", prompt: "hi" }), dir, now: Date.now() });
    expect(readdirSync(join(dir, "hook-state"))).toEqual(["new.json"]);
  });
});

describe("the built okf-hook.cjs", () => {
  const exec = (dir: string, args: string[], input: string) =>
    spawnSync(process.execPath, [bundle, ...args], { input, env: { ...process.env, OKF_HOOK_DIR: dir }, encoding: "utf8", timeout: 10_000 });

  it("prints JSON for the agent and exits 0", () => {
    const r = exec(freshDir(), ["prompt"], JSON.stringify({ session_id: "s", prompt: "remember: we use SQLite" }));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
  });

  it("exits 0 with no output for garbage, an unknown event and no arguments", () => {
    for (const args of [["prompt"], ["nope"], []]) {
      const r = exec(freshDir(), args, "}{");
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
    }
  });

  it("reminds after a compaction", () => {
    const r = exec(freshDir(), ["compact"], JSON.stringify({ session_id: "s", source: "compact" }));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("SessionStart");
  });
});
