import { describe, expect, it } from "vitest";
import { describeAgent } from "../../src/agents/describe";
import type { ComponentState } from "../../src/agents/common";

const st = (kind: ComponentState["kind"]): ComponentState =>
  kind === "outdated" ? { kind, why: "port changed" } : kind === "unavailable" ? { kind, why: "no file" } : ({ kind } as ComponentState);
const s = (mcp: ComponentState["kind"], hooks: ComponentState["kind"]) => ({ mcp: st(mcp), hooks: st(hooks) });

describe("describeAgent", () => {
  it("offers Install when nothing of the plugin's is there, and no Uninstall", () => {
    expect(describeAgent(s("missing", "missing"))).toMatchObject({ installLabel: "Install…", canUninstall: false, foreignConnection: false, text: "Connection: not installed. Hooks: not installed." });
  });

  it("offers nothing to install when everything is current, and Uninstall", () => {
    expect(describeAgent(s("installed", "installed"))).toMatchObject({ installLabel: null, canUninstall: true });
  });

  it("offers Update when something of the plugin's is there but not current", () => {
    const v = describeAgent(s("outdated", "installed"));
    expect(v.installLabel).toBe("Update…");
    expect(v.text).toContain("needs an update (port changed)");
    expect(describeAgent(s("installed", "missing")).installLabel).toBe("Update…");
  });

  it("flags a connection the plugin did not write, and does not offer Uninstall for it alone", () => {
    const v = describeAgent(s("foreign", "missing"));
    expect(v).toMatchObject({ foreignConnection: true, canUninstall: false, installLabel: "Install…" });
    expect(v.text).toContain("an okf-wiki entry you added yourself is there");
  });

  it("says a Codex hook waits for the person to trust it, in the words it is given", () => {
    const v = describeAgent(s("installed", "waiting-trust"), "waiting for you to trust it: type /hooks in Codex");
    expect(v.text).toContain("Hooks: installed, but waiting for you to trust it: type /hooks in Codex.");
    expect(v.installLabel).toBeNull();
    expect(v.canUninstall).toBe(true);
  });

  it("shows why a part cannot be managed and offers nothing for it", () => {
    const v = describeAgent(s("unavailable", "unavailable"));
    expect(v.text).toBe("Connection: cannot be managed (no file). Hooks: cannot be managed (no file).");
    expect(v).toMatchObject({ installLabel: null, canUninstall: false });
  });
});
