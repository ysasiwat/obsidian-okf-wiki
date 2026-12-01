# Install OKF into Claude Code or Codex

Use this when you want the plugin to put the OKF connection and a reminder hook into Claude Code or Codex
for you, instead of copying commands by hand, and to take them out again.

## Before you start

- At least one folder is served under **Settings → OKF Wiki → Bundles**.
- The agent runs on the same computer as Obsidian.
- For Claude Code, the `claude` program must be on `PATH` or in `~/.local/bin` (`claude.exe` on Windows). A
  `claude.cmd` file from an npm install cannot be used: use the commands in
  [Connect an agent](connect-an-agent.md) instead.
- For hooks, Node.js 22 or later.

## Steps

1. Open **Settings → OKF Wiki** and go to **Agents**. Each agent has a line that says what is installed:
   the connection and the hooks.
2. Select **Install…** next to the agent.
3. Read the list of files the dialog says will change. Turn off **Connection** or **Hooks** if you want
   only one. Tick the bundles the agent may use; one is needed for the connection. If only one bundle is
   enabled, it is ticked for you.
4. Select **Install**. A notice says what was done.
5. Codex only: open Codex and type `/hooks` to trust the new hook. Until you do, the line says it is
   waiting for you.
6. Check that it worked: ask the agent "Which OKF bundles can you use?". It calls `okf_bundles` and
   lists your bundles.

## What Install changes

| Agent | Files | Change |
| ----- | ----- | ------ |
| Claude Code | `~/.claude.json` | The connection, added with `claude mcp add`. |
| Claude Code | `~/.claude/settings.json` | Two hook entries: one at each prompt, one after a compaction. |
| Codex | `~/.codex/config.toml` | A block between `# >>> okf-wiki` and `# <<< okf-wiki <<<` comment lines. |
| Codex | `~/.codex/hooks.json` | One hook entry, at each prompt. |
| Both | `~/.okf-wiki/okf-hook.cjs` | The small program the hooks run. It reads no vault and uses no network. |

Where an agent has its own folder set (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), that folder is used.

Every existing file is copied first, next to it, as `<name>.okf-wiki.bak-<time>`; the newest three copies
are kept. Entries that other tools put in the same files are left as they are. If a file changes while
the plugin works on it, nothing is written.

## What the agent gets

- A token named `claude-code` or `codex`. It can read and write, only in the bundles you ticked, and
  **Capture facts** is on: the agent saves durable, cited facts as drafts without being asked each time.
  The drafts wait in your review queue. See [Limit what a token can do](limit-what-a-token-can-do.md) and
  [Review and approve agent drafts](review-and-approve-agent-drafts.md).
- Reminders from the hook. At the next prompt, once every 15 minutes in a session older than 5 minutes,
  and when your prompt holds a phrase that suggests a correction or "remember this" (English and
  Thai), at most once every 5 minutes. Claude Code is also reminded after it compacts a conversation. A
  reminder is a hint: the agent saves nothing if nothing qualifies. Change the times and phrases under
  **Agents** in the settings; 0 turns a kind of reminder off.
- The line for each agent shows how many writes its token made in the last 7 days.

## Update after a change

If you change the server port, the line says the connection needs an update. Select **Update…**: the
plugin makes a new token, rewrites the entry and revokes the old token. After a plugin update, the hook
program is replaced by itself.

## Replace a connection you added yourself

If an `okf-wiki` connection that you added yourself is there, the line says so and Install does not touch it.
Select **Install…**, turn on **Replace your own connection**, and select **Install**. A copy of the file is
kept first.

## Uninstall

1. Select **Uninstall** next to the agent and confirm.

This removes the connection and the hooks the plugin installed, and revokes the token. A connection you
added yourself is left alone. The hook program is removed together with the last hook.

## See also

- [Connect an agent](connect-an-agent.md): copy the commands by hand instead.
- [Configuration](../reference/configuration.md): the Agents settings.
- [Troubleshooting](../troubleshooting.md): `claude` not found, Node.js 22, a hook Codex does not run.
