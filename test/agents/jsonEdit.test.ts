import { describe, expect, it } from "vitest";
import { addHookGroup, hookGroups, removeHookGroups } from "../../src/agents/jsonEdit";
import { onlyInserted } from "./helpers";

const group = { hooks: [{ type: "command", command: "node C:/Users/x/.okf-wiki/okf-hook.cjs prompt", timeout: 5 }] };
const ours = (g: unknown) => JSON.stringify(g).includes("okf-hook.cjs");

const other = { hooks: [{ type: "command", command: "other-tool prompt" }] };
const settings = (eol = "\n", indent = "  ") =>
  JSON.stringify({ model: "x", hooks: { Stop: [other], UserPromptSubmit: [other] }, theme: "dark" }, null, indent).replace(/\n/g, eol) + eol;

describe("addHookGroup", () => {
  it("appends to an existing event and leaves every other byte alone", () => {
    const text = settings();
    const out = addHookGroup(text, "UserPromptSubmit", group);
    expect(onlyInserted(text, out)).toBe(true);
    expect(hookGroups(out, "UserPromptSubmit")).toEqual([other, group]);
    expect(hookGroups(out, "Stop")).toEqual([other]);
  });

  it("adds a missing event, a missing hooks object and an empty file", () => {
    const noEvent = JSON.stringify({ hooks: { Stop: [other] } }, null, 2);
    const a = addHookGroup(noEvent, "SessionStart", { matcher: "compact", ...group });
    expect(onlyInserted(noEvent, a)).toBe(true);
    expect(hookGroups(a, "SessionStart")).toEqual([{ matcher: "compact", ...group }]);

    const noHooks = JSON.stringify({ model: "x" }, null, 2) + "\n";
    const b = addHookGroup(noHooks, "UserPromptSubmit", group);
    expect(onlyInserted(noHooks, b)).toBe(true);
    expect(JSON.parse(b)).toEqual({ model: "x", hooks: { UserPromptSubmit: [group] } });

    expect(JSON.parse(addHookGroup("", "UserPromptSubmit", group))).toEqual({ hooks: { UserPromptSubmit: [group] } });
    expect(JSON.parse(addHookGroup("{}", "UserPromptSubmit", group))).toEqual({ hooks: { UserPromptSubmit: [group] } });
  });

  it("keeps CRLF, a BOM, tabs and a one-line file in their own style", () => {
    const crlf = settings("\r\n");
    const a = addHookGroup(crlf, "UserPromptSubmit", group);
    expect(onlyInserted(crlf, a)).toBe(true);
    expect(a.replace(/\r\n/g, "")).not.toContain("\n");

    const bom = "\uFEFF" + settings();
    const b = addHookGroup(bom, "UserPromptSubmit", group);
    expect(b.startsWith("\uFEFF{")).toBe(true);
    expect(onlyInserted(bom, b)).toBe(true);

    const tabs = settings("\n", "\t");
    expect(onlyInserted(tabs, addHookGroup(tabs, "Stop", group))).toBe(true);

    const oneLine = '{"hooks":{"Stop":[]}}';
    const c = addHookGroup(oneLine, "Stop", group);
    expect(c).not.toContain("\n");
    expect(JSON.parse(c).hooks.Stop).toEqual([group]);
  });

  it("fills an empty array that spans lines", () => {
    const text = '{\n  "hooks": {\n    "Stop": [\n    ]\n  }\n}\n';
    const out = addHookGroup(text, "Stop", group);
    expect(JSON.parse(out).hooks.Stop).toEqual([group]);
  });

  it("refuses a file it cannot read or shape it does not expect, without returning text", () => {
    expect(() => addHookGroup("{ nope", "Stop", group)).toThrow(/not valid JSON/);
    expect(() => addHookGroup("[1]", "Stop", group)).toThrow(/not a JSON object/);
    expect(() => addHookGroup('{"hooks": []}', "Stop", group)).toThrow(/not an object/);
    expect(() => addHookGroup('{"hooks": {"Stop": {}}}', "Stop", group)).toThrow(/not an array/);
    expect(() => addHookGroup('{"a": 1} trailing', "Stop", group)).toThrow(/not valid JSON/);
  });
});

describe("removeHookGroups", () => {
  it("undoes an add exactly, for every style", () => {
    for (const text of [settings(), settings("\r\n"), settings("\n", "\t"), "\uFEFF" + settings(), JSON.stringify({ hooks: { UserPromptSubmit: [other] } })]) {
      const added = addHookGroup(text, "UserPromptSubmit", group);
      const removed = removeHookGroups(added, "UserPromptSubmit", ours);
      expect(JSON.parse(removed.replace(/^\uFEFF/, ""))).toEqual(JSON.parse(text.replace(/^\uFEFF/, "")));
      expect(onlyInserted(removed, added)).toBe(true);
    }
  });

  it("drops the array and the hooks object it emptied, but not ones it did not touch", () => {
    const only = addHookGroup('{"model": "x"}', "UserPromptSubmit", group);
    expect(JSON.parse(removeHookGroups(only, "UserPromptSubmit", ours))).toEqual({ model: "x" });

    const mixed = addHookGroup(settings(), "SessionStart", group);
    expect(Object.keys(JSON.parse(removeHookGroups(mixed, "SessionStart", ours)).hooks).sort()).toEqual(["Stop", "UserPromptSubmit"]);

    const untouched = '{"hooks": {"Stop": []}}';
    expect(removeHookGroups(untouched, "UserPromptSubmit", ours)).toBe(untouched);
  });

  it("leaves a file alone when there is nothing of ours, even an unreadable one's absence", () => {
    const text = settings();
    expect(removeHookGroups(text, "UserPromptSubmit", ours)).toBe(text);
    expect(removeHookGroups("", "UserPromptSubmit", ours)).toBe("");
    expect(() => removeHookGroups("{ nope", "UserPromptSubmit", ours)).toThrow(/not valid JSON/);
  });

  it("removes the first, middle and last of several", () => {
    let text = JSON.stringify({ hooks: { E: [group, other, group] } }, null, 2);
    text = removeHookGroups(text, "E", ours);
    expect(hookGroups(text, "E")).toEqual([other]);
  });
});
