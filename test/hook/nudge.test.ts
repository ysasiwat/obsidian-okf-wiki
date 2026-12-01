import { describe, expect, it } from "vitest";
import { COMPACT_NUDGE, DEFAULT_CONFIG, PHRASE_NUDGE, TIME_NUDGE, decide, phraseHit, render, sanitizeConfig, type HookState } from "../../src/hook/nudge";

const MIN = 60_000;
const T0 = 1_000_000_000_000;
const at = (minutes: number) => T0 + minutes * MIN;

describe("time nudge", () => {
  it("waits for the session to be 5 minutes old, then fires once per 15 minutes", () => {
    let state: HookState | null = null;
    const run = (minutes: number) => {
      const r = decide("prompt", { prompt: "hello" }, state, DEFAULT_CONFIG, at(minutes));
      state = r.state;
      return r.context;
    };
    expect(run(0)).toBeNull();
    expect(run(4)).toBeNull();
    expect(run(5)).toBe(TIME_NUDGE);
    expect(run(6)).toBeNull();
    expect(run(19)).toBeNull();
    expect(run(20)).toBe(TIME_NUDGE);
  });

  it("is off when timeMinutes is 0, and everything is off when both are 0", () => {
    const off = { ...DEFAULT_CONFIG, timeMinutes: 0 };
    expect(decide("prompt", { prompt: "hello" }, { firstSeen: T0 }, off, at(60)).context).toBeNull();
    const none = { ...off, phraseMinutes: 0 };
    expect(decide("prompt", { prompt: "no, wrong" }, { firstSeen: T0 }, none, at(60)).context).toBeNull();
    expect(decide("compact", { source: "compact" }, null, none, at(60)).context).toBeNull();
  });
});

describe("phrase nudge", () => {
  it("fires on a flagged prompt, at most once per 5 minutes, and counts as the time nudge too", () => {
    const first = decide("prompt", { prompt: "No, that is wrong" }, null, DEFAULT_CONFIG, at(0));
    expect(first.context).toBe(PHRASE_NUDGE);
    const second = decide("prompt", { prompt: "actually, never mind" }, first.state, DEFAULT_CONFIG, at(3));
    expect(second.context).toBeNull();
    const third = decide("prompt", { prompt: "actually, one more" }, second.state, DEFAULT_CONFIG, at(5));
    expect(third.context).toBe(PHRASE_NUDGE);
    // The phrase nudge reset the time cooldown: the session is old enough, but a nudge was just shown.
    expect(decide("prompt", { prompt: "hello" }, third.state, DEFAULT_CONFIG, at(9)).context).toBeNull();
  });

  it("gives the phrase nudge priority and never two nudges in one call", () => {
    const r = decide("prompt", { prompt: "remember this" }, { firstSeen: T0 }, DEFAULT_CONFIG, at(30));
    expect(r.context).toBe(PHRASE_NUDGE);
  });

  it("matches whole English words and Thai phrases with or without spaces", () => {
    expect(phraseHit("No, it is not", DEFAULT_CONFIG.phrases)).toBe(true);
    expect(phraseHit("Actually this works", DEFAULT_CONFIG.phrases)).toBe(true);
    expect(phraseHit("we don’t use that", DEFAULT_CONFIG.phrases)).toBe(true);
    expect(phraseHit("knowledge base", DEFAULT_CONFIG.phrases)).toBe(false);
    expect(phraseHit("reactually", DEFAULT_CONFIG.phrases)).toBe(false);
    expect(phraseHit("ไม่ใช่แบบนั้น", DEFAULT_CONFIG.phrases)).toBe(true);
    expect(phraseHit("จริง ๆ แล้ว ใช้ SQLite", ["จริงๆแล้ว"])).toBe(true);
    expect(phraseHit("ทำอย่างไรดี", DEFAULT_CONFIG.phrases)).toBe(false);
    expect(phraseHit("anything", [" ", ""])).toBe(false);
  });
});

describe("compact", () => {
  it("reminds after a compaction and not after other session starts", () => {
    const r = decide("compact", { source: "compact" }, null, DEFAULT_CONFIG, at(0));
    expect(r.context).toBe(COMPACT_NUDGE);
    expect(r.state.lastNudge).toBe(at(0));
    expect(decide("compact", { source: "startup" }, null, DEFAULT_CONFIG, at(0)).context).toBeNull();
    expect(decide("compact", {}, null, DEFAULT_CONFIG, at(0)).context).toBe(COMPACT_NUDGE);
  });
});

describe("sanitizeConfig", () => {
  it("falls back to the defaults for anything malformed and keeps valid values", () => {
    expect(sanitizeConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(sanitizeConfig({ timeMinutes: -1, phraseMinutes: "5", minSessionMinutes: 1.5, phrases: "x" })).toEqual(DEFAULT_CONFIG);
    expect(sanitizeConfig({ timeMinutes: 0, phraseMinutes: 10, minSessionMinutes: 2, phrases: ["ok", "", 3, "x".repeat(61)] })).toEqual({
      timeMinutes: 0,
      phraseMinutes: 10,
      minSessionMinutes: 2,
      phrases: ["ok"],
    });
  });
});

describe("render", () => {
  it("names the event the way the agent expects", () => {
    expect(JSON.parse(render("prompt", "x")).hookSpecificOutput).toEqual({ hookEventName: "UserPromptSubmit", additionalContext: "x" });
    expect(JSON.parse(render("compact", "x")).hookSpecificOutput.hookEventName).toBe("SessionStart");
  });
});
