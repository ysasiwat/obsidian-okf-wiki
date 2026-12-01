// When okf-hook reminds an agent to save facts (ADR 0010). Pure: the caller reads and writes the
// per-session state, so the rules are tested without files or a clock.
//
// Two nudges, both a hint the agent may ignore, never a forced extra turn:
//   time    once per timeMinutes per session, after the session is minSessionMinutes old (the cooldown
//           also stops an agent with nothing to save from being nudged on every prompt, as engram found);
//   phrase  when the prompt holds a phrase that suggests a correction or "remember this", at most once
//           per phraseMinutes. A phrase only flags: base found its list flags about a quarter of all
//           prompts, so the agent decides, and a wrong flag costs one line.
// Plus one reminder after Claude Code compacts the conversation.

export interface HookConfig {
  /** Minutes between time nudges; 0 turns them off. */
  timeMinutes: number;
  /** A session must be this old before the first time nudge. */
  minSessionMinutes: number;
  /** Minutes between phrase nudges; 0 turns them off. */
  phraseMinutes: number;
  phrases: string[];
}

// Thai has no spaces between words, so a Thai phrase is matched as a substring with spaces ignored; the
// phrases are chosen so they do not sit inside common words (อย่า alone would match อย่างไร, "how").
export const DEFAULT_PHRASES: readonly string[] = [
  "no,", "wrong", "that's not", "that is not", "actually", "don't", "do not", "never", "remember", "from now on", "note that", "instead of", "should be", "must be",
  "ไม่ใช่", "ไม่ถูก", "ผิด", "จำไว้", "ต่อไปนี้", "ห้าม", "อย่าทำ", "อย่าใช้", "จริงๆแล้ว",
];

export const DEFAULT_CONFIG: HookConfig = { timeMinutes: 15, minSessionMinutes: 5, phraseMinutes: 5, phrases: [...DEFAULT_PHRASES] };

export interface HookState {
  /** When this session was first seen, ms since the epoch. */
  firstSeen: number;
  lastNudge?: number;
  lastPhraseNudge?: number;
}

export interface HookInput {
  prompt?: string;
  /** SessionStart only: startup, resume, clear or compact. */
  source?: string;
}

export type HookEvent = "prompt" | "compact";

export const TIME_NUDGE =
  "OKF wiki: if this session produced a durable, reusable fact (a decision with its reason, a real constraint, a project convention, a correction from the person, a hard-to-find root cause), save it as a cited draft now, following okf://capture. If nothing qualifies, do nothing and do not mention this reminder. If you have no okf_create tool, ignore it.";

export const PHRASE_NUDGE =
  "OKF wiki: this prompt may be a correction or a request to remember something. After you answer, if it holds a durable, reusable fact, save it as a cited draft following okf://capture (search first, update an existing concept, say in one line what you saved). If it does not, ignore this reminder and do not mention it. If you have no okf_create tool, ignore it.";

export const COMPACT_NUDGE =
  "OKF wiki: the conversation was just compacted. If the summary holds a durable, reusable fact that is not saved yet (a decision with its reason, a real constraint, a project convention, a correction, a hard-to-find root cause), save it now as a cited draft, following okf://capture. If nothing qualifies, do nothing and do not mention this reminder. If you have no okf_create tool, ignore it.";

const MINUTE = 60_000;

/** A config from whatever the file held: anything malformed falls back to the default. */
export function sanitizeConfig(raw: unknown): HookConfig {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const minutes = (v: unknown, fallback: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1440 ? v : fallback);
  const phrases = Array.isArray(o["phrases"])
    ? o["phrases"].filter((p): p is string => typeof p === "string" && p.trim().length > 0 && p.length <= 60).slice(0, 100)
    : null;
  return {
    timeMinutes: minutes(o["timeMinutes"], DEFAULT_CONFIG.timeMinutes),
    minSessionMinutes: minutes(o["minSessionMinutes"], DEFAULT_CONFIG.minSessionMinutes),
    phraseMinutes: minutes(o["phraseMinutes"], DEFAULT_CONFIG.phraseMinutes),
    phrases: phrases ?? [...DEFAULT_PHRASES],
  };
}

const normalize = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'");
const hasThai = (s: string) => /[฀-๿]/.test(s);
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/** Does the text hold any phrase? Latin phrases match whole words; Thai phrases match with spaces ignored. */
export function phraseHit(text: string, phrases: readonly string[]): boolean {
  const t = normalize(text);
  const compact = t.replace(/\s+/g, "");
  for (const raw of phrases) {
    const p = normalize(raw.trim());
    if (!p) continue;
    if (hasThai(p)) {
      if (compact.includes(p.replace(/\s+/g, ""))) return true;
      continue;
    }
    const checkBefore = isWordChar(p[0]);
    const checkAfter = isWordChar(p[p.length - 1]);
    for (let from = 0; ; ) {
      const at = t.indexOf(p, from);
      if (at < 0) break;
      const before = [...t.slice(0, at)].pop();
      const after = t[at + p.length];
      if ((!checkBefore || !isWordChar(before)) && (!checkAfter || !isWordChar(after))) return true;
      from = at + 1;
    }
  }
  return false;
}

/** What to say now (null: nothing) and the state to keep. At most one nudge per call. */
export function decide(event: HookEvent, input: HookInput, state: HookState | null, config: HookConfig, now: number): { context: string | null; state: HookState } {
  const s: HookState = state ? { ...state } : { firstSeen: now };
  if (config.timeMinutes === 0 && config.phraseMinutes === 0) return { context: null, state: s };

  if (event === "compact") {
    if (input.source !== undefined && input.source !== "compact") return { context: null, state: s };
    s.lastNudge = now;
    return { context: COMPACT_NUDGE, state: s };
  }

  const due = (last: number | undefined, minutes: number) => minutes > 0 && (last === undefined || now - last >= minutes * MINUTE);
  if (input.prompt && due(s.lastPhraseNudge, config.phraseMinutes) && phraseHit(input.prompt, config.phrases)) {
    s.lastPhraseNudge = s.lastNudge = now;
    return { context: PHRASE_NUDGE, state: s };
  }
  if (now - s.firstSeen >= config.minSessionMinutes * MINUTE && due(s.lastNudge, config.timeMinutes)) {
    s.lastNudge = now;
    return { context: TIME_NUDGE, state: s };
  }
  return { context: null, state: s };
}

/** The hook's stdout: JSON that both Claude Code and Codex read as extra context. */
export function render(event: HookEvent, context: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event === "compact" ? "SessionStart" : "UserPromptSubmit", additionalContext: context } });
}
