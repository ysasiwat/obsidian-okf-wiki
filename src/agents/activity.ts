// How much an agent has written lately, from the audit log (DESIGN.md §6.7): the plain measure of
// whether capturing facts is doing anything (ADR 0010).

import type { AuditEntry } from "../service/types";

/** Writes by `token` that reached disk at or after `since` (ms since the epoch), in audit.jsonl text. */
export function countRecentWrites(jsonl: string, token: string, since: number): number {
  let n = 0;
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Partial<AuditEntry>;
      if (e.token === token && e.outcome === "written" && Date.parse(e.at ?? "") >= since) n++;
    } catch {
      // A torn last line after a crash: not a write.
    }
  }
  return n;
}
