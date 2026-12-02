import { describe, expect, it } from "vitest";
import { parseConcept } from "../../src/core/document";
import { actionsFor } from "../../src/service/queueActions";
import { KnowledgeService } from "../../src/service/knowledgeService";
import type { TrustLedger } from "../../src/service/types";
import { ServiceError } from "../../src/service/types";
import { WriteService, type Writer } from "../../src/service/writeService";
import { MemoryAudit, MemoryFilePort, MemoryProvider, MemorySnapshots, principal } from "../helpers-service";

describe("actionsFor: a button only when pressing it clears a reason", () => {
  const cases: [string, string, string[], Partial<ReturnType<typeof actionsFor>>][] = [
    ["a draft", "curated", ["draft"], { approve: true }],
    ["a review request", "curated", ["draft", "review requested"], { approve: true }],
    ["changed since verified", "curated", ["changed since verified"], { approve: true }],
    ["a forged verification", "curated", ["unattested-verification"], { approve: true }],
    ["a publish done outside the plugin", "curated", ["unattested-publish"], { approve: true }],
    ["only stale: Renew, not Approve", "curated", ["stale"], { renew: true }],
    ["draft and stale: both", "curated", ["draft", "stale"], { approve: true, renew: true }],
    ["only a lint error: nothing a click can fix", "curated", ["language-not-english"], {}],
    ["an edited raw source", "raw", ["raw-modified"], { acceptRawEdit: true }],
    ["a raw source with an error", "raw", ["raw-language"], {}],
  ];
  it.each(cases)("%s", (_name, zone, reasons, want) => {
    expect(actionsFor({ zone, reasons })).toEqual({ approve: false, renew: false, acceptRawEdit: false, ...want });
  });
});

class MemoryTrust implements TrustLedger {
  map = new Map<string, string>();
  get(b: string, p: string) { return this.map.get(`${b}/${p}`); }
  set(b: string, p: string, fp: string | null) { if (fp === null) this.map.delete(`${b}/${p}`); else this.map.set(`${b}/${p}`, fp); }
}

const NOW = new Date("2026-10-20T08:00:00Z");
const ID = "concepts/remote-sensing";

function setup() {
  const provider = new MemoryProvider().set("K", new Map([[".okf.yaml", 'okf_version: "0.2"\n']]));
  const trust = new MemoryTrust();
  const snapshots = new MemorySnapshots();
  const writes = new WriteService(provider, new MemoryFilePort(provider), snapshots, new MemoryAudit(), { now: () => NOW, trust });
  const knowledge = new KnowledgeService(provider, () => NOW, trust);
  const agent: Writer = { kind: "token", principal: principal({ tokenName: "claude-code", scopes: new Set(["read", "write"]) }), actor: "claude-code/1" };
  const human: Writer = { kind: "human", actor: "human:ys" };
  const text = () => provider.files.get("K")!.get(`${ID}.md`)!;
  const fm = () => parseConcept(text()).frontmatter;
  const reasons = () => knowledge.reviewQueue().map((i) => i.reasons);
  return { provider, writes, knowledge, snapshots, agent, human, text, fm, reasons };
}

const create = (extra: Record<string, unknown> = {}) => ({ kind: "create" as const, conceptId: ID, frontmatter: { type: "Concept", title: "Remote sensing", ...extra }, body: "Observing Earth.\n", reason: "Draft." });

describe("renew", () => {
  it("clears a stale note: a person's verification and a new stale_after, content untouched", async () => {
    const t = setup();
    await t.writes.write(t.agent, "K", create({ stale_after: "2026-10-01T00:00:00Z" }), "okf_create");
    await t.writes.write(t.human, "K", { kind: "verify", conceptId: ID, approve: true }, "approve");
    // The case that made Approve the wrong button: it leaves the note stale.
    expect(t.reasons()).toEqual([["stale"]]);
    const body = parseConcept(t.text()).body;
    const generated = t.fm()["generated"];

    await t.writes.write(t.human, "K", { kind: "renew", conceptId: ID, days: 90 }, "renew");
    expect(t.reasons()).toEqual([]);
    expect(t.fm()["stale_after"]).toBe("2027-01-18T08:00:00Z");
    expect(parseConcept(t.text()).body).toBe(body);
    expect(t.fm()["generated"]).toEqual(generated);
    expect(t.knowledge.read(principal(), { concept_id: ID })).toMatchObject({ trust_tier: "human-reviewed", verification_outdated: false });
  });

  it("is for a person, and takes a whole number of days", async () => {
    const t = setup();
    await t.writes.write(t.agent, "K", create({ stale_after: "2026-10-01T00:00:00Z" }), "okf_create");
    const code = async (w: Writer, days: number) => t.writes.write(w, "K", { kind: "renew", conceptId: ID, days }, "renew").then(() => null, (e: { code?: string }) => e.code);
    expect(await code(t.agent, 90)).toBe("forbidden");
    expect(await code(t.human, 0)).toBe("invalid-argument");
    expect(await code(t.human, 1.5)).toBe("invalid-argument");
    expect(await code(t.human, 4000)).toBe("invalid-argument");
  });
});

describe("approving a note that was changed outside the plugin", () => {
  // These are why actionsFor offers Approve for `unattested-*`: it must really clear them.
  it.each([
    ["unattested-verification", "status: draft\nverified:\n  - { by: human:ys, at: 2026-10-20T07:00:00Z }"],
    ["unattested-publish", "status: stable"],
  ])("clears %s", async (code, replacement) => {
    const t = setup();
    await t.writes.write(t.agent, "K", create(), "okf_create");
    t.provider.applyLocal("K", new Map([[`${ID}.md`, t.text().replace("status: draft", replacement)]]));
    expect(t.reasons()[0]).toContain(code);
    await t.writes.write(t.human, "K", { kind: "verify", conceptId: ID, approve: true }, "approve");
    expect(t.reasons()).toEqual([]);
  });
});

describe("canReject", () => {
  it("is true only while an agent change to the note is still in the snapshots", async () => {
    const t = setup();
    expect(await t.writes.canReject("K", ID)).toBe(false);
    await t.writes.write(t.agent, "K", create(), "okf_create");
    expect(await t.writes.canReject("K", ID)).toBe(true);
    expect(await t.writes.canReject("Other", ID)).toBe(false);
    t.snapshots.records = [];
    expect(await t.writes.canReject("K", ID)).toBe(false);
    await expect(t.writes.reject("human:ys", "K", ID, "Why.")).rejects.toBeInstanceOf(ServiceError);
  });

  it("ignores a person's own commits", async () => {
    const t = setup();
    await t.writes.write(t.agent, "K", create(), "okf_create");
    t.snapshots.records = [];
    await t.writes.write(t.human, "K", { kind: "verify", conceptId: ID, approve: true }, "approve");
    expect(await t.writes.canReject("K", ID)).toBe(false);
  });
});
