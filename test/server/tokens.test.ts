import { describe, expect, it } from "vitest";
import { createTokenRecord, toPrincipal } from "../../src/server/tokens";

describe("capture flag (ADR 0010)", () => {
  it("is stored only when asked for, and reaches the principal of an agent token with write", () => {
    expect(createTokenRecord({ name: "a", scopes: ["read", "write"] }).record.capture).toBeUndefined();
    const { record } = createTokenRecord({ name: "a", scopes: ["read", "write"], capture: true });
    expect(record.capture).toBe(true);
    expect(toPrincipal(record).capture).toBe(true);
  });

  it("is refused for a process token or a token without write", () => {
    expect(() => createTokenRecord({ name: "a", scopes: ["read", "write"], kind: "process", capture: true })).toThrow(/agent token/);
    expect(() => createTokenRecord({ name: "a", capture: true })).toThrow(/write scope/);
  });

  it("is ignored on the principal when a hand-edited record has it without write or as a process", () => {
    const { record } = createTokenRecord({ name: "a", scopes: ["read", "write"], capture: true });
    expect(toPrincipal({ ...record, scopes: ["read"] }).capture).toBeUndefined();
    expect(toPrincipal({ ...record, kind: "process" }).capture).toBeUndefined();
  });
});
