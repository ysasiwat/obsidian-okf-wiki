// Which buttons a Review Queue item gets (DESIGN.md §9). Derived from the reasons the item is
// listed for, so a button never appears when pressing it would leave the item where it was.
// Reject is always offered: it undoes the agent's latest change, and says so when there is none.

/** Reasons Approve clears: it adds a person's verification, publishes a draft and drops the review request. */
const APPROVE_CLEARS = new Set(["draft", "review requested", "changed since verified"]);

export interface QueueActions {
  approve: boolean;
  /** Verify and push `stale_after` out: Approve does not touch it, so a stale note stays listed. */
  renew: boolean;
  /** A raw source whose text a person edited on purpose. */
  acceptRawEdit: boolean;
}

export function actionsFor(item: { zone: string; reasons: readonly string[] }): QueueActions {
  return {
    // Raw sources have no draft to publish and are not verified by hand.
    approve: item.zone === "curated" && item.reasons.some((r) => APPROVE_CLEARS.has(r) || r.startsWith("unattested-")),
    renew: item.zone === "curated" && item.reasons.includes("stale"),
    acceptRawEdit: item.reasons.includes("raw-modified"),
  };
}
