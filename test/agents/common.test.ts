import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupFile, writeSafe } from "../../src/agents/common";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "okf-common-"));
  dirs.push(d);
  return d;
};
const NOW = new Date("2026-11-30T10:00:00Z");

describe("writeSafe", () => {
  it("writes a new file, and replaces an old one after copying it", () => {
    const dir = tmp();
    const file = join(dir, "sub", "a.json");
    writeSafe(file, "one", null, NOW);
    expect(readFileSync(file, "utf8")).toBe("one");
    writeSafe(file, "two", "one", NOW);
    expect(readFileSync(file, "utf8")).toBe("two");
    expect(readFileSync(join(dir, "sub", "a.json.okf-wiki.bak-20261130100000"), "utf8")).toBe("one");
    expect(readdirSync(join(dir, "sub")).some((f) => f.endsWith(".tmp"))).toBe(false);
  });

  it("writes nothing when the file is not what the edit was worked out from", () => {
    const dir = tmp();
    const file = join(dir, "a.json");
    writeFileSync(file, "changed by someone else");
    expect(() => writeSafe(file, "new", "what we read", NOW)).toThrow(/changed while the plugin was working/);
    expect(readFileSync(file, "utf8")).toBe("changed by someone else");
    expect(() => writeSafe(join(dir, "b.json"), "new", "expected a file", NOW)).toThrow(/changed while/);
  });

  it("does nothing, not even a backup, when the text is the same", () => {
    const dir = tmp();
    const file = join(dir, "a.json");
    writeFileSync(file, "same");
    writeSafe(file, "same", "same", NOW);
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });
});

describe("backupFile", () => {
  it("keeps the newest three copies", () => {
    const dir = tmp();
    const file = join(dir, "a.json");
    writeFileSync(file, "x");
    for (let m = 0; m < 5; m++) backupFile(file, new Date(Date.UTC(2026, 10, 30, 10, m)));
    expect(readdirSync(dir).filter((f) => f.includes(".bak-")).sort()).toEqual([
      "a.json.okf-wiki.bak-20261130100200",
      "a.json.okf-wiki.bak-20261130100300",
      "a.json.okf-wiki.bak-20261130100400",
    ]);
  });

  it("ignores a file that does not exist", () => {
    expect(() => backupFile(join(tmp(), "nothing"), NOW)).not.toThrow();
  });
});
