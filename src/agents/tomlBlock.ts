// The [mcp_servers.okf-wiki] table in Codex's config.toml, kept between marker comments so the
// plugin can find, update and remove exactly what it wrote and nothing else (ADR 0010). There is no
// TOML parser here: the file is the owner's, so the only edits are inserting one block at the end and
// cutting out whole lines, and a table the plugin did not write is detected, never edited unasked.
// Pure: no files, no node imports.
//
// shortcut: a foreign okf-wiki entry written with dotted keys or an inline table is not recognised as
// a table; install then writes a second definition, which Codex refuses with a clear TOML error.
// Upgrade to a real TOML parser if that ever happens in practice.

export const BEGIN = "# >>> okf-wiki (written by the OKF Wiki plugin; remove it with Uninstall in Obsidian) >>>";
export const END = "# <<< okf-wiki <<<";

const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
/** Lines with their offsets, each including its line ending. */
function lines(text: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < text.length; ) {
    const nl = text.indexOf("\n", i);
    const end = nl < 0 ? text.length : nl + 1;
    out.push({ start: i, end, text: text.slice(i, end).replace(/\r?\n$/, "") });
    i = end;
  }
  return out;
}

export function renderBlock(url: string, token: string, eol = "\n"): string {
  // Both end up inside a TOML basic string, so only characters that need no escaping are allowed.
  if (!/^[A-Za-z0-9_\-.:/]+$/.test(url) || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("the URL or token holds a character that cannot go into the Codex configuration");
  return [BEGIN, "[mcp_servers.okf-wiki]", `url = "${url}"`, `http_headers = { Authorization = "Bearer ${token}" }`, END, ""].join(eol);
}

/** The block's span, from the start of its first line to the end of its last, or null. */
function blockSpan(text: string): { start: number; end: number } | null {
  const ls = lines(text);
  const b = ls.findIndex((l) => l.text.trim() === BEGIN);
  if (b < 0) return null;
  const e = ls.findIndex((l, i) => i > b && l.text.trim() === END);
  if (e < 0) throw new Error("found the start of the plugin's block in config.toml but not its end; fix it by hand");
  return { start: ls[b]!.start, end: ls[e]!.end };
}

/** What the plugin wrote: the URL and the token inside its block, or null if there is no block. */
export function readBlock(text: string): { url: string; token: string } | null {
  const span = blockSpan(text);
  if (!span) return null;
  const body = text.slice(span.start, span.end);
  const url = /^url\s*=\s*"([^"]*)"/m.exec(body)?.[1];
  const token = /Authorization\s*=\s*"Bearer ([^"]*)"/.exec(body)?.[1];
  return url && token ? { url, token } : null;
}

const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:"okf-wiki"|'okf-wiki'|okf-wiki)\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;

/** The span of a `[mcp_servers.okf-wiki]` table (and its subtables) outside the plugin's block, or null. */
function foreignSpan(text: string): { start: number; end: number } | null {
  const block = blockSpan(text);
  const ls = lines(text).filter((l) => !block || l.end <= block.start || l.start >= block.end);
  const first = ls.findIndex((l) => HEADER.test(l.text));
  if (first < 0) return null;
  let last = first;
  for (let i = first + 1; i < ls.length; i++) {
    if (ANY_HEADER.test(ls[i]!.text) && !HEADER.test(ls[i]!.text)) break;
    last = i;
  }
  return { start: ls[first]!.start, end: ls[last]!.end };
}

export const hasForeign = (text: string) => foreignSpan(text) !== null;

/** Put the block at the end of the file, after a blank line. */
export function insertBlock(text: string, block: string): string {
  if (blockSpan(text)) throw new Error("config.toml already has the plugin's block");
  const eol = eolOf(text);
  const gap = text === "" || text.endsWith(eol + eol) ? "" : text.endsWith("\n") ? eol : eol + eol;
  return text + gap + block;
}

/** Remove the plugin's block and the blank line before it. Returns the text unchanged when there is none. */
export function removeBlock(text: string): string {
  const span = blockSpan(text);
  if (!span) return text;
  const eol = eolOf(text);
  // insertBlock put a blank line before the block; take it away again.
  const start = text.slice(0, span.start).endsWith(eol + eol) ? span.start - eol.length : span.start;
  return text.slice(0, start) + text.slice(span.end);
}

/** Remove a table the plugin did not write (the owner confirmed Replace; the caller made a backup). */
export function removeForeign(text: string): string {
  const span = foreignSpan(text);
  return span ? text.slice(0, span.start) + text.slice(span.end) : text;
}
