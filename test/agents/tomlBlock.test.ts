import { describe, expect, it } from "vitest";
import { BEGIN, END, hasForeign, insertBlock, readBlock, removeBlock, removeForeign, renderBlock } from "../../src/agents/tomlBlock";
import { onlyInserted } from "./helpers";

const URL = "http://127.0.0.1:27150/mcp/";
const block = (eol = "\n") => renderBlock(URL, "okf_abc-DEF_123", eol);
const config = `model = "gpt"\n\n[mcp_servers.engram]\ncommand = "engram"\n\n[hooks.state.'C:\\x\\hooks.json:stop:0:0']\ntrusted_hash = "sha256:aa"\n`;

describe("the plugin's block", () => {
  it("is added at the end, found, read back and removed, leaving the rest as it was", () => {
    const out = insertBlock(config, block());
    expect(onlyInserted(config, out)).toBe(true);
    expect(out.startsWith(config)).toBe(true);
    expect(readBlock(out)).toEqual({ url: URL, token: "okf_abc-DEF_123" });
    expect(removeBlock(out)).toBe(config);
  });

  it("keeps CRLF files CRLF, and handles a file with no final newline or no content", () => {
    const crlf = config.replace(/\n/g, "\r\n");
    const out = insertBlock(crlf, block("\r\n"));
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
    expect(removeBlock(out)).toBe(crlf);

    const noFinal = 'model = "gpt"';
    const a = insertBlock(noFinal, block());
    expect(a.startsWith(noFinal + "\n\n[mcp_servers.okf-wiki]") || a.startsWith(noFinal + "\n\n" + BEGIN)).toBe(true);
    // The newline the file lacked stays: the cost of ending the last line.
    expect(removeBlock(a)).toBe(noFinal + "\n");

    expect(insertBlock("", block())).toBe(block());
    expect(removeBlock(insertBlock("", block()))).toBe("");
  });

  it("is refused a second time and when its end marker is missing", () => {
    expect(() => insertBlock(insertBlock(config, block()), block())).toThrow(/already/);
    expect(() => readBlock(`${BEGIN}\n[mcp_servers.okf-wiki]\n`)).toThrow(/not its end/);
  });

  it("refuses text that cannot sit inside a TOML string", () => {
    expect(() => renderBlock(URL, 'bad"token')).toThrow(/cannot go into/);
    expect(() => renderBlock('http://x/"\n', "t")).toThrow(/cannot go into/);
  });

  it("returns nothing and changes nothing when there is no block", () => {
    expect(readBlock(config)).toBeNull();
    expect(removeBlock(config)).toBe(config);
  });
});

describe("a table the plugin did not write", () => {
  const foreign = `model = "x"\n\n[mcp_servers.okf-wiki]\nurl = "http://127.0.0.1:27150/mcp/"\nbearer_token_env_var = "OKF_WIKI_TOKEN"\n\n[mcp_servers.engram]\ncommand = "engram"\n`;

  it("is detected, in any quoting, with its subtables", () => {
    expect(hasForeign(foreign)).toBe(true);
    expect(hasForeign(foreign.replace("okf-wiki", '"okf-wiki"'))).toBe(true);
    expect(hasForeign(foreign.replace("[mcp_servers.okf-wiki]", "[mcp_servers.okf-wiki.env]"))).toBe(true);
    expect(hasForeign(config)).toBe(false);
    expect(hasForeign("[mcp_servers.okf-wiki-other]\n")).toBe(false);
  });

  it("is not confused with the plugin's own block", () => {
    expect(hasForeign(insertBlock(config, block()))).toBe(false);
    expect(hasForeign(insertBlock(foreign, block()))).toBe(true);
  });

  it("is cut out with its own lines only", () => {
    const out = removeForeign(foreign);
    expect(out).toBe(`model = "x"\n\n[mcp_servers.engram]\ncommand = "engram"\n`);
    expect(removeForeign(config)).toBe(config);
  });

  it("keeps its subtables together with it", () => {
    const text = `[mcp_servers.okf-wiki]\nurl = "u"\n[mcp_servers.okf-wiki.env]\nA = "1"\n[other]\nb = 2\n`;
    expect(removeForeign(text)).toBe(`[other]\nb = 2\n`);
  });
});

describe("markers", () => {
  it("are comments, so Codex ignores them", () => {
    expect(BEGIN.startsWith("#")).toBe(true);
    expect(END.startsWith("#")).toBe(true);
  });
});
