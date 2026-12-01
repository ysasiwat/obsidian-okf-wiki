// Add and remove hook entries in an agent's JSON settings file (~/.claude/settings.json,
// ~/.codex/hooks.json) as text, so every other byte of the file stays as it was (ADR 0010). The file
// is the owner's: other tools put their own hooks in it, so it is never parsed and written back.
//
// The edit is proved before it is returned: the new text is parsed again and must equal the parsed
// original with exactly the intended change. If it does not, this throws and nothing is written.
// Pure: no files, no node imports.

interface Member {
  key: string;
  /** Start of the key string. */
  start: number;
  node: JNode;
}

interface JNode {
  kind: "object" | "array" | "other";
  start: number;
  end: number;
  members: Member[];
  elements: JNode[];
}

/** The tree of spans of a JSON text. Throws on a syntax error, including trailing text. */
function scan(text: string): JNode {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (): never => {
    throw new Error(`not valid JSON near position ${i}`);
  };
  const ws = () => {
    while (i < text.length && /[ \t\r\n]/.test(text[i]!)) i++;
  };
  const str = (): string => {
    const start = i;
    if (text[i] !== '"') fail();
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    if (i >= text.length) fail();
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (): JNode => {
    ws();
    const start = i;
    const c = text[i];
    if (c === "{") {
      i++;
      const members: Member[] = [];
      ws();
      if (text[i] === "}") i++;
      else
        for (;;) {
          ws();
          const keyStart = i;
          const key = str();
          ws();
          if (text[i++] !== ":") fail();
          members.push({ key, start: keyStart, node: value() });
          ws();
          if (text[i] === ",") i++;
          else if (text[i] === "}") {
            i++;
            break;
          } else fail();
        }
      return { kind: "object", start, end: i, members, elements: [] };
    }
    if (c === "[") {
      i++;
      const elements: JNode[] = [];
      ws();
      if (text[i] === "]") i++;
      else
        for (;;) {
          elements.push(value());
          ws();
          if (text[i] === ",") i++;
          else if (text[i] === "]") {
            i++;
            break;
          } else fail();
        }
      return { kind: "array", start, end: i, members: [], elements };
    }
    if (c === '"') str();
    else {
      while (i < text.length && !/[,\]}\s]/.test(text[i]!)) i++;
      if (i === start) fail();
    }
    return { kind: "other", start, end: i, members: [], elements: [] };
  };
  const root = value();
  ws();
  if (i < text.length) fail();
  return root;
}

/** JSON.parse takes the last of two equal keys; so does this. */
const member = (obj: JNode, key: string): Member | undefined => [...obj.members].reverse().find((m) => m.key === key);

const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
const multiline = (text: string, node: JNode) => text.slice(node.start, node.end).includes("\n");
const lineStart = (text: string, pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
const indentAt = (text: string, pos: number) => /^[ \t]*/.exec(text.slice(lineStart(text, pos)))![0];
/** Indentation of the first child if it begins its own line, else one level deeper than the container's line. */
function childIndent(text: string, container: JNode, firstChildStart: number | undefined): string {
  if (firstChildStart !== undefined && /^[ \t]*$/.test(text.slice(lineStart(text, firstChildStart), firstChildStart))) return indentAt(text, firstChildStart);
  const unit = indentAt(text, container.start).includes("\t") ? "\t" : "  ";
  return indentAt(text, container.start) + unit;
}

/** `item` with every line after the first indented by `indent`, lines joined with `eol`. */
function pretty(item: unknown, indent: string, eol: string): string {
  return JSON.stringify(item, null, 2).split("\n").map((l, n) => (n === 0 ? l : indent + l)).join(eol);
}

/** Insert one array element or object member (`render` gives its text) as the last child of `container`. */
function appendChild(text: string, container: JNode, children: { start: number; end: number }[], render: (indent: string, eol: string) => string): string {
  const open = container.start + 1;
  const close = container.end - 1;
  if (!multiline(text, container)) {
    const item = render("", "\n").replace(/\s*\n\s*/g, " ");
    return children.length === 0 ? text.slice(0, open) + item + text.slice(close) : text.slice(0, children.at(-1)!.end) + ", " + item + text.slice(children.at(-1)!.end);
  }
  const eol = eolOf(text);
  const indent = childIndent(text, container, children[0]?.start);
  const item = indent + render(indent, eol);
  if (children.length === 0) return text.slice(0, open) + eol + item + eol + indentAt(text, container.start) + text.slice(close);
  return text.slice(0, children.at(-1)!.end) + "," + eol + item + text.slice(children.at(-1)!.end);
}

/** Remove child `i`, with its comma. Removing the only child leaves an empty container. */
function removeChild(text: string, container: JNode, children: { start: number; end: number }[], i: number): string {
  if (children.length === 1) return text.slice(0, container.start + 1) + text.slice(container.end - 1);
  if (i < children.length - 1) return text.slice(0, children[i]!.start) + text.slice(children[i + 1]!.start);
  return text.slice(0, children[i - 1]!.end) + text.slice(children[i]!.end);
}

const spans = (m: Member[]) => m.map((x) => ({ start: x.start, end: x.node.end }));

type Json = Record<string, unknown>;

function parse(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function prove(before: string, after: string, change: (root: Json) => void): string {
  const expected = structuredClone(parse(before)) as Json;
  change(expected);
  if (JSON.stringify(parse(after)) !== JSON.stringify(expected)) throw new Error("refused: the edit would change something other than the hook entry");
  return after;
}

function hooksOf(root: JNode): Member | undefined {
  const hooks = member(root, "hooks");
  if (hooks && hooks.node.kind !== "object") throw new Error('"hooks" is not an object');
  return hooks;
}

function rootOf(text: string): JNode {
  const root = scan(text);
  if (root.kind !== "object") throw new Error("the file is not a JSON object");
  return root;
}

/** Add `group` (e.g. {matcher, hooks: [...]}) to the array hooks[event], creating what is missing. */
export function addHookGroup(text: string, event: string, group: unknown): string {
  if (text.trim() === "") return JSON.stringify({ hooks: { [event]: [group] } }, null, 2) + "\n";
  const root = rootOf(text);
  const hooks = hooksOf(root);
  let out: string;
  if (!hooks) out = appendChild(text, root, spans(root.members), (ind, eol) => `"hooks": ${pretty({ [event]: [group] }, ind, eol)}`);
  else {
    const list = member(hooks.node, event);
    if (list && list.node.kind !== "array") throw new Error(`hooks.${event} is not an array`);
    out = list
      ? appendChild(text, list.node, list.node.elements, (ind, eol) => pretty(group, ind, eol))
      : appendChild(text, hooks.node, spans(hooks.node.members), (ind, eol) => `${JSON.stringify(event)}: ${pretty([group], ind, eol)}`);
  }
  return prove(text, out, (r) => {
    const h = ((r["hooks"] ??= {}) as Json);
    ((h[event] ??= []) as unknown[]).push(group);
  });
}

/**
 * Remove every group of hooks[event] for which `ours` is true, and the array and the "hooks" object
 * if that leaves them empty. Returns the text unchanged when there is nothing to remove.
 */
export function removeHookGroups(text: string, event: string, ours: (group: unknown) => boolean): string {
  if (text.trim() === "") return text;
  let out = text;
  for (;;) {
    const root = rootOf(out);
    const hooks = hooksOf(root);
    const list = hooks && member(hooks.node, event);
    if (!hooks || !list || list.node.kind !== "array") break;
    const i = list.node.elements.findIndex((e) => ours(parse(out.slice(e.start, e.end))));
    if (i < 0) break;
    if (list.node.elements.length > 1) out = removeChild(out, list.node, list.node.elements, i);
    else if (hooks.node.members.length > 1) out = removeChild(out, hooks.node, spans(hooks.node.members), hooks.node.members.indexOf(list));
    else out = removeChild(out, root, spans(root.members), root.members.indexOf(hooks));
  }
  if (out === text) return text;
  return prove(text, out, (r) => {
    const h = r["hooks"] as Json | undefined;
    const arr = h?.[event];
    if (!h || !Array.isArray(arr)) return;
    const kept = arr.filter((g) => !ours(g));
    if (kept.length > 0) h[event] = kept;
    else delete h[event];
    if (Object.keys(h).length === 0) delete r["hooks"];
  });
}

/** The groups of hooks[event], parsed; empty when there are none or the file is empty. */
export function hookGroups(text: string, event: string): unknown[] {
  if (text.trim() === "") return [];
  const list = ((parse(text) as Json)["hooks"] as Json | undefined)?.[event];
  return Array.isArray(list) ? list : [];
}
