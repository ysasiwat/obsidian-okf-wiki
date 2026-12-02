// Settings UI: server, bundles, tokens. Built only from Obsidian's Setting API and
// createEl, never innerHTML.

import { App, Modal, Notice, PluginSettingTab, Setting, TFolder, type SettingDefinition, type SettingDefinitionItem } from "obsidian";
import { describeAgent } from "../agents/describe";
import { ADAPTERS, agentStatus, installAgent, uninstallAgent } from "../agents/install";
import type { AgentId } from "../agents/common";
import { createTokenRecord, tokenNameErrors } from "../server/tokens";
import type OkfWikiPlugin from "../main";
import type { Scope } from "../service/types";
import { readDaemon } from "../node/handoff";
import type { BackgroundAction } from "./backgroundServer";
import { RevertModal } from "./revertModal";
import { clientSnippets, DEFAULT_SETTINGS, endpointUrl, USER_ID } from "./settings";
import { bundlePathErrors } from "./vaultBundleSource";

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Extra scopes a token may be given; read is always included. */
const EXTRA_SCOPES: { scope: Scope; name: string; desc: string }[] = [
  { scope: "write", name: "Write", desc: "Create, update, move and deprecate concepts and ingest raw sources. New concepts are drafts." },
  { scope: "publish", name: "Publish", desc: "Make drafts stable without a person's review. Only for trusted processes." },
  { scope: "raw:write", name: "Replace raw sources", desc: "Overwrite write-once raw sources." },
  { scope: "computations:write", name: "Edit computations", desc: "Author or change sanctioned Attested Computations." },
];

function blankToken(): { name: string; bundles: string; pathPrefixes: string; scopes: Set<Scope>; process: boolean; capture: boolean } {
  return { name: "", bundles: "", pathPrefixes: "", scopes: new Set<Scope>(), process: false, capture: false };
}

/**
 * One row, searchable by its name and description, whose controls are built imperatively so the
 * validation and side effects stay in one place. Name and description are set again on the row
 * because a render item draws its own content.
 */
function row(name: string, desc: string | undefined, add: (setting: Setting) => unknown = () => undefined): SettingDefinition {
  return {
    name,
    ...(desc ? { desc } : {}),
    render: (setting) => {
      setting.setName(name);
      if (desc) setting.setDesc(desc);
      add(setting);
    },
  };
}

/** A text box that commits on change (not on every keystroke) and rejects invalid input. */
function commitOnChange(setting: Setting, value: string, commit: (v: string) => Promise<boolean>, placeholder = ""): void {
  setting.addText((t) => {
    t.setPlaceholder(placeholder).setValue(value);
    t.inputEl.addEventListener("change", () => void (async () => {
      if (!(await commit(t.getValue()))) t.setValue(value);
    })());
  });
}

export class OkfWikiSettingTab extends PluginSettingTab {
  private newBundlePath = "";
  private newToken = blankToken();
  /** The agent whose install or uninstall is running, so only its line says so. */
  private agentBusy: AgentId | null = null;
  private agentWritesLoaded = false;
  private readonly agentWrites = new Map<string, number>();

  constructor(app: App, private readonly plugin: OkfWikiPlugin) {
    super(app, plugin);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [this.serverGroup(), this.backgroundGroup(), this.bundleGroup(), this.tokenGroup(), this.agentsGroup(), this.writesGroup(), this.autoApproveGroup(), this.advancedGroup()];
  }

  private async save(applyServer = false): Promise<void> {
    await this.plugin.saveSettings();
    if (applyServer) await this.plugin.applyServerState();
    this.update();
  }

  private serverGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const status = this.plugin.serverError
      ? `Error: ${this.plugin.serverError}`
      : this.plugin.server
        ? `Running in Obsidian at ${endpointUrl(s.port)} (loopback only), ${this.plugin.source?.bundles().length ?? 0} bundle(s).${this.plugin.backgroundState?.installed ? " The background server takes over when Obsidian closes." : ""}`
        : s.serverEnabled
          ? "Stopped: create a token to start the server."
          : "Stopped.";
    return {
      type: "group",
      heading: "MCP server",
      items: [
        row("Status", status),
        row("Enable server", "Serve the MCP endpoint on 127.0.0.1. It never listens on other interfaces.", (setting) =>
          setting.addToggle((t) =>
            t.setValue(s.serverEnabled).onChange(async (v) => {
              s.serverEnabled = v;
              await this.save(true);
            }),
          ),
        ),
        row("Port", "1024-65535. Restarts the server.", (setting) =>
          commitOnChange(setting, String(s.port), async (v) => {
            const port = Number(v);
            if (!Number.isInteger(port) || port < 1024 || port > 65535) {
              new Notice("Port must be a whole number from 1024 to 65535.");
              return false;
            }
            s.port = port;
            await this.save(true);
            return true;
          }),
        ),
      ],
    };
  }

  private bundleGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const items: SettingDefinition[] = [row("Served folders", "Folders served as OKF bundles. Agents see nothing outside them.")];
    if (s.bundles.length === 0) items.push(row("No bundles yet", "Add a folder below."));
    for (const b of s.bundles) {
      const model = this.plugin.source.bundles().find((h) => h.name === b.path)?.model;
      items.push(row(b.path, model ? `${model.concepts.size} concepts` : b.enabled ? "Loading…" : "Disabled", (setting) =>
        setting
          .addToggle((t) =>
            t.setValue(b.enabled).onChange(async (v) => {
              b.enabled = v;
              await this.plugin.saveSettings();
              await this.plugin.reloadBundles();
              this.update();
            }),
          )
          .addExtraButton((x) =>
            x.setIcon("trash").setTooltip("Stop serving this folder (files are not touched)").onClick(async () => {
              s.bundles = s.bundles.filter((y) => y !== b);
              await this.plugin.saveSettings();
              await this.plugin.reloadBundles();
              this.update();
            }),
          ),
      ));
    }
    for (const d of this.plugin.discovered.filter((x) => !s.bundles.some((b) => b.path === x))) {
      items.push(row(`Found: ${d}`, "This folder declares itself an OKF bundle.", (setting) =>
        setting
          .addButton((btn) => btn.setButtonText("Enable").setCta().onClick(() => this.addBundle(d)))
          .addButton((btn) =>
            btn.setButtonText("Dismiss").onClick(async () => {
              s.dismissedBundles.push(d);
              this.plugin.discovered = this.plugin.discovered.filter((x) => x !== d);
              await this.save();
            }),
          ),
      ));
    }
    items.push(row("Add a folder", "Vault-relative folder path, such as Knowledge. Nothing in the folder is changed.", (setting) =>
      setting
        .addText((t) => t.setPlaceholder("Knowledge").setValue(this.newBundlePath).onChange((v) => (this.newBundlePath = v)))
        .addButton((btn) => btn.setButtonText("Add").onClick(() => this.addBundle(this.newBundlePath))),
    ));
    return { type: "group", heading: "Bundles", items };
  }

  private async addBundle(path: string): Promise<void> {
    const s = this.plugin.settings;
    const clean = path.trim().replace(/^\/+|\/+$/g, "");
    const errors = bundlePathErrors(clean, s.bundles.map((b) => b.path), {
      configDir: this.app.vault.configDir,
      isFolder: (p) => this.app.vault.getAbstractFileByPath(p) instanceof TFolder,
    });
    if (errors.length > 0) {
      new Notice(errors.join(" "));
      return;
    }
    s.bundles.push({ path: clean, enabled: true });
    this.newBundlePath = "";
    await this.plugin.saveSettings();
    await this.plugin.reloadBundles();
    this.update();
  }

  private tokenGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const items: SettingDefinition[] = [
      row("About tokens", "Each agent gets its own token. Only a hash is stored, so a token is shown once, when it is created. Every token can read; give write access only to agents you trust to draft."),
    ];
    for (const t of s.tokens) {
      const where = t.bundles === "*" ? "all bundles" : t.bundles.join(", ") || "no bundles";
      const paths = t.pathPrefixes.length ? `; paths: ${t.pathPrefixes.join(", ")}` : "";
      const used = t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString()}` : "never used";
      items.push(row(t.name, `${t.scopes.join(", ")}${t.capture ? " · captures facts" : ""} · ${where}${paths} · created ${new Date(t.createdAt).toLocaleDateString()} · ${used}`, (setting) =>
        setting.addButton((btn) =>
          btn.setButtonText("Revoke").setDestructive().onClick(() => {
            new ConfirmModal(this.app, `Revoke token '${t.name}'? Agents using it lose access immediately.`, async () => {
              await this.plugin.revokeToken(t.id);
              this.update();
            }).open();
          }),
        ),
      ));
    }
    items.push(row("New token", "Create a token for an agent or a process. It is shown once.", (setting) =>
      setting.addButton((btn) => btn.setButtonText("Create token…").setCta().onClick(() => this.openNewToken())),
    ));
    return { type: "group", heading: "Access tokens", items };
  }

  /** The new-token form, in a dialog rather than a section that is always open. */
  private openNewToken(): void {
    this.newToken = blankToken();
    new FormModal(this.app, "New token", (el, close) => {
      new Setting(el).setName("Name").setDesc("Lowercase letters, digits, '.', '_' or '-'. It identifies the agent in logs, such as claude-code.").addText((t) =>
        t.setPlaceholder("claude-code").onChange((v) => (this.newToken.name = v.trim())),
      );
      new Setting(el).setName("Limit to bundles").setDesc("Comma-separated bundle folders. Empty means all bundles.").addText((t) => t.onChange((v) => (this.newToken.bundles = v)));
      new Setting(el).setName("Limit to paths").setDesc("Comma-separated folders inside the bundles, such as concepts and decisions. Empty means everything.").addText((t) => t.onChange((v) => (this.newToken.pathPrefixes = v)));
      for (const x of EXTRA_SCOPES) {
        new Setting(el).setName(`Scope: ${x.name}`).setDesc(x.desc).addToggle((t) =>
          t.onChange((v) => {
            if (v) this.newToken.scopes.add(x.scope);
            else this.newToken.scopes.delete(x.scope);
          }),
        );
      }
      new Setting(el).setName("Automated process").setDesc("Writes are stamped process:<name> instead of <name>/<version>.").addToggle((t) => t.onChange((v) => (this.newToken.process = v)));
      new Setting(el)
        .setName("Capture facts")
        .setDesc("Tell this agent to save durable facts as cited drafts on its own while you work. Needs the write scope and cannot be an automated process. Drafts wait in your review queue.")
        .addToggle((t) => t.onChange((v) => (this.newToken.capture = v)));
      new Setting(el)
        .addButton((b) => b.setButtonText("Cancel").onClick(close))
        .addButton((b) =>
          b.setButtonText("Create token").setCta().onClick(async () => {
            if (await this.createToken()) close();
          }),
        );
    }).open();
  }

  /** Claude Code and Codex: put the connection and the hooks in, and take them out again (ADR 0010). */
  private agentsGroup(): SettingDefinitionItem {
    const p = this.plugin;
    const s = p.settings;
    const ctx = p.agentContext();
    if (!this.agentWritesLoaded) void this.loadAgentWrites();
    const items: SettingDefinition[] = [
      row("About agents", "Puts the OKF connection and a reminder hook into Claude Code or Codex for you, and takes them out again. Install makes a token for the agent, limited to the bundles you choose, and tells the agent to save durable facts as cited drafts. Only the files listed in the dialog are changed."),
    ];
    for (const a of Object.values(ADAPTERS)) {
      const view = describeAgent(agentStatus(ctx, a.id), a.id === "codex" ? "waiting for you to trust it: type /hooks in Codex" : undefined);
      const n = this.agentWrites.get(a.tokenName);
      const writes = n === undefined ? "" : ` ${n} write${n === 1 ? "" : "s"} by its token in the last 7 days.`;
      items.push(row(a.label, this.agentBusy === a.id ? "Working…" : `${view.text}${writes}`, (setting) => {
        if (this.agentBusy !== null) return;
        const label = view.installLabel;
        if (label) setting.addButton((b) => b.setButtonText(label).setCta().onClick(() => this.openInstallAgent(a.id)));
        if (view.canUninstall) {
          setting.addButton((b) =>
            b.setButtonText("Uninstall").setDestructive().onClick(() =>
              new ConfirmModal(
                this.app,
                `Uninstall OKF from ${a.label}? This removes the connection and the hooks the plugin installed and revokes the token '${a.tokenName}'. Anything you added yourself is left alone.`,
                () => this.runAgent(a.id, () => uninstallAgent(p.agentContext(), a.id, { mcp: true, hooks: true })),
                "Uninstall",
              ).open(),
            ),
          );
        }
      }));
    }
    const minutesRow = (name: string, desc: string, get: () => number, set: (n: number) => void) =>
      row(name, desc, (setting) =>
        commitOnChange(setting, String(get()), async (v) => {
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0 || n > 1440) {
            new Notice(`${name}: a whole number of minutes from 0 to 1440.`);
            return false;
          }
          set(n);
          await this.save();
          p.syncHookConfig();
          return true;
        }),
      );
    items.push(
      minutesRow("Reminder interval (minutes)", "How often the hook reminds an agent to save facts, after a session is 5 minutes old. 0 turns these reminders off.", () => s.hookNudgeMinutes, (n) => (s.hookNudgeMinutes = n)),
      minutesRow("Phrase reminder interval (minutes)", "How often a phrase in your prompt may trigger a reminder. 0 turns these reminders off.", () => s.hookPhraseMinutes, (n) => (s.hookPhraseMinutes = n)),
      row("Reminder phrases", "Comma-separated. A prompt with one of them gets a reminder after the agent answers. Leave empty for the default list, in English and Thai.", (setting) =>
        commitOnChange(setting, s.hookPhrases.join(", "), async (v) => {
          const phrases = list(v);
          s.hookPhrases = phrases.length > 0 ? phrases : [...DEFAULT_SETTINGS.hookPhrases];
          await this.save();
          p.syncHookConfig();
          return true;
        }),
      ),
    );
    return { type: "group", heading: "Agents", items };
  }

  private async loadAgentWrites(): Promise<void> {
    this.agentWritesLoaded = true;
    for (const a of Object.values(ADAPTERS)) this.agentWrites.set(a.tokenName, await this.plugin.recentAgentWrites(a.tokenName).catch(() => 0));
    this.update();
  }

  /** Run an install or uninstall with the buttons off, and say what happened. */
  private async runAgent(id: AgentId, work: () => Promise<string[]>, after = ""): Promise<void> {
    this.agentBusy = id;
    this.update();
    try {
      new Notice(`OKF Wiki: ${[...(await work()), after].filter(Boolean).join(" ")}`, 12_000);
    } catch (e) {
      console.error("[okf-wiki]", "agent install or uninstall failed", e);
      new Notice(`OKF Wiki: ${(e as Error).message}`, 12_000);
    } finally {
      this.agentBusy = null;
      try {
        this.plugin.syncHookConfig();
      } catch (e) {
        console.warn("[okf-wiki]", "could not write the hook settings", e);
      }
      await this.loadAgentWrites();
    }
  }

  private openInstallAgent(id: AgentId): void {
    const a = ADAPTERS[id];
    const ctx = this.plugin.agentContext();
    const st = agentStatus(ctx, id);
    const enabled = this.plugin.settings.bundles.filter((b) => b.enabled).map((b) => b.path);
    const needMcp = st.mcp.kind === "missing" || st.mcp.kind === "outdated" || st.mcp.kind === "foreign";
    const needHooks = st.hooks.kind === "missing" || st.hooks.kind === "outdated";
    // One bundle is ticked for you; with several, the choice is yours.
    const want = { mcp: needMcp, hooks: needHooks, replace: false, bundles: new Set<string>(enabled.length === 1 ? enabled : []) };
    new FormModal(this.app, `Install OKF into ${a.label}`, (el, close) => {
      const files = el.createEl("pre", { cls: "okf-wiki-snippet" });
      const showFiles = () => {
        const home = ctx.env.home;
        const names = a.files(ctx.env, want).map((f) => (f.startsWith(home) ? `~${f.slice(home.length)}` : f));
        files.setText(names.length > 0 ? names.join("\n") : "Nothing is selected.");
      };
      el.createEl("p", { text: "Files that will change. A copy of each existing file is kept next to it as <name>.okf-wiki.bak-<time>." });
      el.appendChild(files);
      if (needMcp) {
        new Setting(el).setName("Connection").setDesc(`Creates a token named '${a.tokenName}' (read and write, capture facts on) and writes it into ${a.label}'s configuration.`).addToggle((t) =>
          t.setValue(want.mcp).onChange((v) => {
            want.mcp = v;
            showFiles();
          }),
        );
      }
      if (st.mcp.kind === "foreign") {
        new Setting(el).setName("Replace your own connection").setDesc("A connection that you added yourself is there. Replacing it keeps a copy of the file first.").addToggle((t) => t.onChange((v) => (want.replace = v)));
      }
      if (needHooks) {
        new Setting(el).setName("Hooks").setDesc(`Reminds ${a.label} to save facts. Runs a small program before each prompt (needs Node.js 22); it reads nothing from your vault.`).addToggle((t) =>
          t.setValue(want.hooks).onChange((v) => {
            want.hooks = v;
            showFiles();
          }),
        );
      }
      if (needMcp) {
        el.createEl("p", { text: enabled.length > 0 ? "Bundles the agent may use (choose at least one):" : "No bundle is enabled yet. Add a folder under Bundles first." });
        for (const b of enabled) {
          new Setting(el).setName(b).addToggle((t) =>
            t.setValue(want.bundles.has(b)).onChange((v) => {
              if (v) want.bundles.add(b);
              else want.bundles.delete(b);
            }),
          );
        }
      }
      showFiles();
      new Setting(el)
        .addButton((b) => b.setButtonText("Cancel").onClick(close))
        .addButton((b) =>
          b.setButtonText("Install").setCta().onClick(() => {
            if (!want.mcp && !want.hooks) return void new Notice("Choose something to install.");
            if (want.mcp && want.bundles.size === 0) return void new Notice("Choose at least one bundle for the agent to use.");
            if (want.mcp && st.mcp.kind === "foreign" && !want.replace) return void new Notice("Turn on the replace switch, or turn off the connection.");
            close();
            void this.runAgent(
              id,
              () => installAgent(this.plugin.agentContext(), id, { mcp: want.mcp, hooks: want.hooks, bundles: [...want.bundles], replaceForeign: want.replace }),
              id === "codex" && want.hooks ? "Open Codex and type /hooks to trust the new hook." : "",
            );
          }),
        );
    }).open();
  }

  private writesGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const num = (name: string, desc: string, get: () => number, set: (n: number) => void, max: number) =>
      row(name, desc, (setting) =>
        commitOnChange(setting, String(get()), async (v) => {
          const n = Number(v);
          if (!Number.isInteger(n) || n < 1 || n > max) {
            new Notice(`${name}: a whole number from 1 to ${max}.`);
            return false;
          }
          set(n);
          await this.save();
          return true;
        }),
      );
    return {
      type: "group",
      heading: "Agent writes",
      items: [
        row("Pause agent writes", "Refuse every write from agents at once. Reads keep working. Also a command and shown in the status bar.", (setting) =>
          setting.addToggle((t) => t.setValue(s.agentWritesPaused).onChange((v) => void this.plugin.setWritesPaused(v))),
        ),
        num("Writes per minute", "Per token.", () => s.writesPerMinute, (n) => (s.writesPerMinute = n), 1000),
        num("Writes per day", "Per token.", () => s.writesPerDay, (n) => (s.writesPerDay = n), 100_000),
        row("Your ID", "Recorded as human:<id> when you approve notes, revert changes and edit notes. Letters, digits, . _ @ + -", (setting) =>
          commitOnChange(setting, s.userId, async (raw) => {
            const v = raw.trim();
            if (v && !USER_ID.test(v)) {
              new Notice("Your ID: letters, digits and . _ @ + - only, starting with a letter or digit.");
              return false;
            }
            s.userId = v;
            await this.save();
            return true;
          }, "your-name"),
        ),
        num("Renew stale notes (days)", "What Renew in the review queue does to a stale note: you verify it and its stale date moves this many days from today.", () => s.renewDays, (n) => (s.renewDays = n), 3650),
        row("Record your edits", "When you edit a note in a bundle, record you in its generated field once you leave the note or stop typing for a minute. Needs your ID.", (setting) =>
          setting.addToggle((t) =>
            t.setValue(s.stampHumanEdits).onChange(async (v) => {
              s.stampHumanEdits = v;
              await this.save();
            }),
          ),
        ),
        row("Snapshots and audit", `Kept in ${this.plugin.manifest.dir ?? "the plugin folder"}/state for 7 days. If your vault's .obsidian folder is in git, add that folder to .gitignore.`, (setting) =>
          setting.addButton((b) => b.setButtonText("Revert a change…").onClick(() => new RevertModal(this.app, this.plugin.snapshots, (id) => this.plugin.revert(id)).open())),
        ),
      ],
    };
  }

  private async refreshBackground(): Promise<void> {
    const p = this.plugin;
    if (!p.background) return;
    try {
      p.backgroundState = await p.background.state();
    } catch (e) {
      const message = `Could not check the background server: ${e instanceof Error ? e.message : String(e)}`;
      console.error("[okf-wiki]", message, e);
      new Notice(`OKF Wiki: ${message}`);
      p.backgroundState = { unavailable: message, installed: false, running: false, version: null };
    }
    this.update();
  }

  /** okf serve: the same server while Obsidian is closed (ADR 0009). */
  private backgroundGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const p = this.plugin;
    const intro = "Keeps this server answering agents while Obsidian is closed: a task starts it at logon, and it hands the server back whenever Obsidian opens this vault.";
    const bg = p.background;
    if (!bg) {
      return {
        type: "group",
        heading: "Background server",
        items: [row("Not available here", `${intro} The buttons work on Windows. On macOS and Linux, start okf serve with your service manager; see "Serve agents while Obsidian is closed" in the user manual.`)],
      };
    }
    const st = p.backgroundState;
    if (!st && !p.backgroundBusy) void this.refreshBackground();
    const d = p.stateAbs ? readDaemon(p.stateAbs) : null;
    const report = d ? ` Last report: ${d.state}${d.error ? ` (${d.error})` : ""} at ${new Date(d.at).toLocaleString()}.` : "";
    const status = p.backgroundBusy
      ? "Working…"
      : !st
        ? "Checking…"
        : st.unavailable
          ? st.unavailable
          : !st.installed
            ? "Not installed."
            : `Installed (${st.version ?? "unknown version"}), ${st.running ? "running" : "not running"}.${report}`;
    const act = (action: BackgroundAction, done: string) => async () => {
      p.backgroundBusy = true;
      this.update();
      try {
        await bg.act(action);
        new Notice(`OKF Wiki: ${done}`);
      } catch (e) {
        new Notice(`OKF Wiki: could not ${action} the background server: ${(e as Error).message}`);
      } finally {
        p.backgroundBusy = false;
        await this.refreshBackground();
      }
    };
    const confirm = (message: string, label: string, run: () => Promise<void>) => () => new ConfirmModal(this.app, message, run, label).open();
    const buttons = (setting: Setting): void => {
      if (!st || st.unavailable || p.backgroundBusy) {
        if (st?.unavailable) setting.addButton((b) => b.setButtonText("Get Node.js").onClick(() => window.open("https://nodejs.org/")));
        return;
      }
      if (!st.installed) {
        setting.addButton((b) =>
          b.setButtonText("Install").setCta().onClick(confirm(
            `Install the background server? This writes okf.cjs to your user folder (.okf-wiki) and adds a Task Scheduler task that runs it with Node.js each time you log on to Windows. Remove both with Uninstall.`,
            "Install",
            act("install", "background server installed and started."),
          )),
        );
        return;
      }
      if (st.running) setting.addButton((b) => b.setButtonText("Stop").onClick(act("stop", "background server stopped until the next logon.")));
      else setting.addButton((b) => b.setButtonText("Start").setCta().onClick(act("start", "background server started.")));
      setting.addButton((b) =>
        b.setButtonText("Uninstall").setDestructive().onClick(confirm(
          "Uninstall the background server? This stops it and removes its logon task. Agents can then reach this vault only while Obsidian is open.",
          "Uninstall",
          act("uninstall", "background server removed."),
        )),
      );
    };
    return {
      type: "group",
      heading: "Background server",
      items: [
        row("Background server", `${intro} ${status}`, (setting) => {
          buttons(setting);
          setting.addExtraButton((b) => b.setIcon("refresh-cw").setTooltip("Check again").onClick(() => void this.refreshBackground()));
        }),
        row("Serve while Obsidian is closed", "On: an installed okf serve answers agents while Obsidian is closed. Off: it stays running but serves nothing. Takes effect the next time Obsidian closes.", (setting) =>
          setting.addToggle((t) =>
            t.setValue(s.headlessEnabled).onChange(async (v) => {
              s.headlessEnabled = v;
              await this.save();
            }),
          ),
        ),
        row("Allow agent writes while Obsidian is closed", "Off: the background server only reads. On: agents can write, but nothing sees you typing in another editor and new notes wait for your approval here. Takes effect the next time the background server takes over.", (setting) =>
          setting.addToggle((t) =>
            t.setValue(s.headlessWrites).onChange(async (v) => {
              s.headlessWrites = v;
              await this.save();
            }),
          ),
        ),
      ],
    };
  }

  private autoApproveGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    const a = s.autoApprove;
    return {
      type: "group",
      heading: "Auto approve",
      items: [
        row("Approve clean agent writes", "When a listed token creates or updates a note that has sources cited in footnotes, no lint warnings and no review request, approve it at once as process:auto-approve (machine-confirmed, not human-reviewed). Notes you approved yourself always come back to you.", (setting) =>
          setting.addToggle((t) =>
            t.setValue(a.enabled).onChange(async (v) => {
              a.enabled = v;
              await this.save();
            }),
          ),
        ),
        ...(s.tokens.length === 0 ? [row("Tokens", "No tokens yet.")] : []),
        ...s.tokens.map((t) => this.listToggle(`Token: ${t.name}`, "Approve this token's clean writes.", a.tokens, t.name)),
        ...s.bundles.map((b) => this.listToggle(`Bundle: ${b.path}`, "Limit approval to the bundles you tick. None ticked means every bundle.", a.bundles, b.path)),
      ],
    };
  }

  /** A toggle for whether `value` is in `list`, saved at once. */
  private listToggle(name: string, desc: string, list: string[], value: string): SettingDefinition {
    return row(name, desc, (setting) =>
      setting.addToggle((t) =>
        t.setValue(list.includes(value)).onChange(async (on) => {
          const i = list.indexOf(value);
          if (on && i < 0) list.push(value);
          if (!on && i >= 0) list.splice(i, 1);
          await this.save();
        }),
      ),
    );
  }

  /** True once the token exists; false (with a Notice) when the form needs fixing. */
  private async createToken(): Promise<boolean> {
    const s = this.plugin.settings;
    const name = this.newToken.name;
    const errors = tokenNameErrors(name);
    const fail = (m: string) => (new Notice(m), false);
    if (errors.length > 0) return fail(`Token name: ${errors.join(" ")}`);
    if (s.tokens.some((t) => t.name === name)) return fail(`A token named '${name}' already exists.`);
    const bundles = list(this.newToken.bundles);
    const unknown = bundles.filter((b) => !s.bundles.some((x) => x.path === b));
    if (unknown.length > 0) return fail(`Not a bundle: ${unknown.join(", ")}`);
    if (this.newToken.capture && (this.newToken.process || !this.newToken.scopes.has("write"))) return fail("Capture facts needs Scope: Write and cannot be an automated process.");
    const { token, record } = createTokenRecord({
      name,
      kind: this.newToken.process ? "process" : "agent",
      scopes: ["read", ...this.newToken.scopes],
      bundles: bundles.length ? bundles : "*",
      pathPrefixes: list(this.newToken.pathPrefixes).map((p) => p.replace(/^\/+|\/+$/g, "")),
      capture: this.newToken.capture,
    });
    s.tokens.push(record);
    this.newToken = blankToken();
    await this.save(!this.plugin.server);
    new TokenCreatedModal(this.app, name, token, s.port).open();
    return true;
  }

  private advancedGroup(): SettingDefinitionItem {
    const s = this.plugin.settings;
    return {
      type: "group",
      heading: "Advanced",
      items: [
        row("Allowed browser origins", "Comma-separated hostnames whose web pages may call the server. Leave empty: MCP clients do not send an origin header, and any page that does is refused.", (setting) =>
          commitOnChange(setting, s.allowedOrigins.join(", "), async (v) => {
            s.allowedOrigins = list(v);
            await this.save(true);
            return true;
          }),
        ),
      ],
    };
  }
}

class TokenCreatedModal extends Modal {
  constructor(app: App, private readonly name: string, private readonly token: string, private readonly port: number) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    this.setTitle(`Token '${this.name}' created`);
    contentEl.createEl("p", { text: "Copy it now. Only a hash is kept, so it cannot be shown again; if you lose it, revoke it and create another." });
    const snippets = clientSnippets(this.port, this.token);
    this.block(contentEl, "Token", this.token);
    this.block(contentEl, "Claude Code, this project folder (run it there)", snippets.claudeCodeLocal);
    this.block(contentEl, "Claude Code, all your projects", snippets.claudeCodeUser);
    this.block(contentEl, ".mcp.json", snippets.mcpJson);
  }

  private block(el: HTMLElement, label: string, text: string): void {
    new Setting(el).setName(label).addButton((b) =>
      b.setButtonText("Copy").onClick(async () => {
        await navigator.clipboard.writeText(text);
        new Notice(`${label} copied.`);
      }),
    );
    el.createEl("pre", { text, cls: "okf-wiki-snippet" });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

class FormModal extends Modal {
  constructor(
    app: App,
    private readonly title: string,
    private readonly build: (el: HTMLElement, close: () => void) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.title);
    this.build(this.contentEl, () => this.close());
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly message: string,
    private readonly onConfirm: () => Promise<void>,
    /** A label for the confirming button; without one it is a red "Confirm". */
    private readonly action?: string,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.contentEl.createEl("p", { text: this.message });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => {
        b.setButtonText(this.action ?? "Confirm").onClick(async () => {
          this.close();
          await this.onConfirm();
        });
        if (this.action) b.setCta();
        else b.setDestructive();
      });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
