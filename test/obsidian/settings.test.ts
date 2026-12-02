import { describe, expect, it } from "vitest";
import { clientSnippets, DEFAULT_SETTINGS, sanitizeSettings } from "../../src/obsidian/settings";
import { createTokenRecord } from "../../src/server/tokens";

describe("sanitizeSettings", () => {
  it("returns defaults for missing or malformed data", () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings("nonsense")).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ port: 80, serverEnabled: "yes" })).toMatchObject({ port: DEFAULT_SETTINGS.port, serverEnabled: true });
  });

  it("keeps valid tokens and bundles and drops malformed ones", () => {
    const { record } = createTokenRecord({ name: "claude-code" });
    const s = sanitizeSettings({
      port: 28000,
      bundles: [{ path: "Knowledge" }, { path: "Old", enabled: false }, { nope: 1 }, null],
      tokens: [record, { ...record, hash: "not-a-hash" }, { name: "x" }, { ...record, scopes: ["read", "root"] }],
    });
    expect(s.port).toBe(28000);
    expect(s.bundles).toEqual([{ path: "Knowledge", enabled: true }, { path: "Old", enabled: false }]);
    expect(s.tokens).toHaveLength(2);
    expect(s.tokens[1]!.scopes).toEqual(["read"]);
  });

  it("keeps the capture flag only when it is exactly true", () => {
    const { record } = createTokenRecord({ name: "a", scopes: ["read", "write"], capture: true });
    const s = sanitizeSettings({ tokens: [record, { ...record, id: "2", capture: "yes" }, { ...record, id: "3", capture: undefined }] });
    expect(s.tokens.map((t) => t.capture)).toEqual([true, undefined, undefined]);
  });

  it("keeps the hook settings when they are valid and falls back to the defaults when they are not", () => {
    expect(sanitizeSettings({ hookNudgeMinutes: 0, hookPhraseMinutes: 10, hookPhrases: [" remember ", "", 3, "x".repeat(61)] })).toMatchObject({ hookNudgeMinutes: 0, hookPhraseMinutes: 10, hookPhrases: ["remember"] });
    expect(sanitizeSettings({ hookNudgeMinutes: -1, hookPhraseMinutes: "5", hookPhrases: "x" })).toMatchObject({
      hookNudgeMinutes: DEFAULT_SETTINGS.hookNudgeMinutes,
      hookPhraseMinutes: DEFAULT_SETTINGS.hookPhraseMinutes,
      hookPhrases: DEFAULT_SETTINGS.hookPhrases,
    });
    expect(sanitizeSettings({}).hookPhrases).not.toBe(DEFAULT_SETTINGS.hookPhrases);
  });

  it("keeps renewDays as a whole number of days up to ten years, else the default", () => {
    expect(DEFAULT_SETTINGS.renewDays).toBe(90);
    expect(sanitizeSettings({ renewDays: 30 }).renewDays).toBe(30);
    for (const bad of [0, -5, 1.5, 3651, "abc", null]) expect(sanitizeSettings({ renewDays: bad }).renewDays).toBe(90);
  });

  it("never stores a plaintext token in settings", () => {
    const { token, record } = createTokenRecord({ name: "a" });
    expect(JSON.stringify(sanitizeSettings({ tokens: [record] }))).not.toContain(token);
  });
});

describe("clientSnippets", () => {
  it("builds Claude Code and .mcp.json configuration", () => {
    const s = clientSnippets(27150, "okf_abc");
    expect(s.claudeCodeLocal).toBe('claude mcp add --transport http --scope local okf-wiki http://127.0.0.1:27150/mcp/ --header "Authorization: Bearer okf_abc"');
    expect(s.claudeCodeUser).toBe('claude mcp add --transport http --scope user okf-wiki http://127.0.0.1:27150/mcp/ --header "Authorization: Bearer okf_abc"');
    expect(JSON.parse(s.mcpJson).mcpServers["okf-wiki"]).toEqual({
      type: "http", url: "http://127.0.0.1:27150/mcp/", headers: { Authorization: "Bearer okf_abc" },
    });
  });
});
