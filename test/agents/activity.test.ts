import { describe, expect, it } from "vitest";
import { countRecentWrites } from "../../src/agents/activity";

const line = (o: Record<string, unknown>) => JSON.stringify({ outcome: "written", tool: "okf_create", bundle: "K", concept_id: "a", actor: "x", ...o });
const DAY = 24 * 3600_000;
const now = Date.parse("2026-11-30T12:00:00Z");

describe("countRecentWrites", () => {
  it("counts only this token's writes that reached disk in the last 7 days", () => {
    const log = [
      line({ token: "codex", at: "2026-11-30T11:00:00Z" }),
      line({ token: "codex", at: "2026-11-24T13:00:00Z" }),
      line({ token: "codex", at: "2026-11-23T11:00:00Z" }),
      line({ token: "codex", at: "2026-11-30T11:00:00Z", outcome: "refused" }),
      line({ token: "codex", at: "2026-11-30T11:00:00Z", outcome: "unchanged" }),
      line({ token: "claude-code", at: "2026-11-30T11:00:00Z" }),
      line({ token: null, at: "2026-11-30T11:00:00Z" }),
    ].join("\n");
    expect(countRecentWrites(log, "codex", now - 7 * DAY)).toBe(2);
    expect(countRecentWrites(log, "claude-code", now - 7 * DAY)).toBe(1);
    expect(countRecentWrites(log, "nobody", now - 7 * DAY)).toBe(0);
  });

  it("skips blank, torn and malformed lines, and entries without a usable date", () => {
    const log = ["", "{ torn", "not json", line({ token: "codex" }), line({ token: "codex", at: "yesterday" }), line({ token: "codex", at: "2026-11-30T11:00:00Z" }), '{"token":"codex"'].join("\n");
    expect(countRecentWrites(log, "codex", now - 7 * DAY)).toBe(1);
    expect(countRecentWrites("", "codex", 0)).toBe(0);
  });
});
