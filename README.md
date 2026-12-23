# Project Activity — Live Sidebar for OpenCode Desktop

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![OpenCode Desktop](https://img.shields.io/badge/OpenCode%20Desktop-plugin-0a7f5a.svg)](https://opencode.ai/docs/build/plugins/gui)
[![Plugin contract](https://img.shields.io/badge/contract-1.22-6b46c1.svg)](https://opencode.ai/docs/build/plugins/gui)
[![Languages](https://img.shields.io/badge/UI-English%20%7C%20%E4%B8%AD%E6%96%87-orange.svg)](#-localization)

A GUI plugin for **OpenCode Desktop** that adds a live **Project Activity** sidebar to every session. See what the agent is actually doing while it works - streaming phase, reasoning snippets, tool calls, files touched, subagents, permissions, errors, cost, and token usage - in real time. Shell tool calls and Assistant response rows stay hidden from the sidebar feed so it focuses on Thinking, file activity, and other tools.

No external services, no privileged capabilities, no telemetry. The plugin only reads the local OpenCode server and renders in the app's own UI.

---

## Screenshots

All screenshots below were captured from the real plugin running in OpenCode Desktop against a small demo project.

### Live activity while the agent works

Newest activity appears at the top, with a live “Now” card, session status, and a stats dashboard. The search field sits directly above the feed.

![Project Activity live activity feed](screenshots/panel-activity.png)

### In context

The panel opens in the session’s side region beside the conversation.

![Project Activity beside the session](screenshots/in-context.png)

### Idle / completed summary

When a turn finishes, the Now card keeps the latest summary and the feed remains browsable.

![Project Activity idle state](screenshots/panel-idle.png)

### Expand a tool call

Click any tool row to inspect its full input, error, and output.

![Expanded tool details](screenshots/panel-expanded.png)

### Files touched

Every file read or edited by the agent (including subagents), with edit/read badges and last-touched time.

![Files tab](screenshots/panel-files.png)

### Subagents

Subagents started by the session, with live status and the tool each one is currently running.

![Subagents tab](screenshots/panel-agents.png)

---

## Features

### Live session timeline

- **Newest-first activity feed** — new tool calls and events appear at the top, so the latest work is always in view.
- **Full, wrapped activity rows** — titles and details wrap across as many lines as needed instead of truncating with an ellipsis, so Thinking snippets and tool details are readable in full.
- **Live status for every tool call** — running tools show a spinner and elapsed time; completed and failed tools keep their duration and status color.
- **Tool-aware summaries** for `read`, `edit`, `write`, `multiedit`, `patch`/`apply_patch`, `grep`, `glob`, `webfetch`, `websearch`, `task`/subagents, `todowrite`, `question`, `skill`, and unknown tools.
- **Shell calls stay hidden** — shell tool calls (`shell`/`bash`) and raw shell events are filtered out of every sidebar view (Activity feed, Now card, stats, and search), so the panel stays focused on Thinking, files, edits, subagents, and other tools. The normal Desktop chat timeline is unaffected.
- **Assistant response rows stay hidden** — completed assistant text is used only for the Now card snippet; it never appears as an “Assistant” row in the Activity feed.
- **Jump to the chat message** — click any activity row that belongs to a message (Thinking, tool calls, retries, failures) to scroll the session timeline to that message with a highlight pulse. Rows for subagents switch to the subagent's session when available.
- **Expand any tool row** — use the chevron button on the right to see formatted JSON input, error output, or tool output; click again to collapse.
- **Recent history hydration** — opening the panel mid-session loads the latest 40 messages from the server so previous tool calls appear immediately, then stays live through server events.

### “Now” card

- Current **phase pill**: Working, Thinking, Writing response, Running `<tool>`, Running N tools, Waiting for permission, Waiting for your answer, Compacting context, Idle, or Error.
- **Elapsed time** for the current turn.
- **Active tool rows** with live detail (path, pattern, URL, and more).
- **Live streaming snippet** from the current reasoning block or assistant response.
- **Permission request** details when the agent needs approval.
- **Error banner** when a step or turn fails.
- Calm idle message when there is no active work.

### Stats dashboard

| Tile | What it shows |
| :--- | :--- |
| **Tools** | Total tool calls, running count, failed count; accent color while tools run, danger color when any failed |
| **Files** | Number of unique files touched, edited count, read count |
| **Subagents** | Number of descendant sessions, active count |
| **Cost** | Session spend in USD and total tokens from the last step |

### Search

- Search box with leading search icon and built-in clear button.
- **Case-insensitive** matching across:
  - tool display names and raw tool names
  - tool details (file paths, patterns, URLs, queries)
  - full JSON tool inputs
  - error messages and tool outputs
  - event titles and details
  - subagent/agent labels
- **Multi-word AND search** — all words in the query must match.
- **Live match count** and a dedicated “No matching activity” empty state.
- Search clears automatically when switching to another session.

### Files tab

- Union of files read or edited by the session **and its subagents**.
- Paths are normalized and shown relative to the workspace directory when possible.
- Edit/read operation badges, deduplicated per file, with last-touched timestamp.
- Sources: tool inputs from live events and hydrated history, plus file lists from `session.step.ended`.

### Agents (subagents) tab

- Discovers child sessions from `session.created` events and the app's session list.
- Shows each subagent's title, agent name, live busy status, waiting state, and current running tool with its detail.

### Fast access everywhere

- **Header button** — an activity/pulse icon in the session header toggles the panel. It turns accent blue and spins while the session is busy, and shows a tooltip.
- **Panel launcher** — available in the side panel’s `+` / New tab menu and as the first tab when opened.
- **Slash command** — type `/activity` in the composer.
- **Command palette** — search for “Project Activity: Toggle panel”.

### Native look and feel

- Built with OpenCode Desktop’s native `ui.*` nodes: semantic color tokens follow the app theme and light/dark mode automatically.
- Works as a resizable side panel (default width 340 pt) and offers a narrow-window mobile tab.
- Uses `view.Memo` with precise versions so unchanged frames do no work.
- Bilingual labels: **English** and **简体中文**, with locale catalogs under `locales/`.

---

## Capabilities & permissions

Project Activity is deliberately minimal in what it touches:

**Declared privileged capabilities: none.** `plugin.toml` declares no `capabilities` entries. The plugin does not request `network`, `process`, `workspace-write`, `terminal`, `server-write`, `server-rpc`, `secrets`, `embeds`, `windows`, or any other privileged capability.

**What it uses (all read-only):**

| Service / API | Purpose |
| :--- | :--- |
| `Server.OnEvent("session.")` | Live session lifecycle, steps, reasoning, text, tools, shell, compaction, retries |
| `Server.OnEvent("permission.")` | Permission requested/replied notifications |
| `Server.Resource("GET /api/session/{id}/message?limit=40&order=desc", …)` | Cached history hydration of recent tool calls and assistant text |
| `Sessions.Get`, `Sessions.List`, `Sessions.RoutedChanged` | Session title, agent, model, busy/status, cost, usage, subagent tree |
| `Layout.TogglePanel` | Open/close the panel from the header button and command |
| `I18n` | Localized labels, placeholders, plurals |
| `ctx.CreateEditor` | Host-owned search field with undo/clear |
| `ctx.AddPanel`, `ctx.AddSlot`, `ctx.AddCommand` | UI contributions |
| `ui.*` nodes | All rendering |

**Privacy and security:**

- No outbound network requests from the plugin itself; it only talks to the OpenCode server the window is already using.
- No files are written by the plugin and no data is persisted to disk by the plugin (state is in-memory per window; the search field is host-owned).
- No tool inputs are sent anywhere; they are only displayed in the sidebar.
- No secrets are read. The plugin does not call `Secrets`, `Process`, `Http`, or `Workspace`.
- The full implementation is a single readable `init.js` file (~60 KB) plus two small locale catalogs.

---

## Requirements & compatibility

- **OpenCode Desktop** with GUI plugin support for contract **1.22+** (tested with OpenCode Desktop **2.6.4** on Windows).
- Plugin API contract targeted: `1.22`. Newer 1.x hosts load it unchanged; a newer 1.x minor only adds features.
- Works on Windows, macOS, and Linux desktop builds.
- No runtime dependencies, no build step, no npm packages.

---

## Installation

### Option 1 — Copy the plugin folder (recommended)

Clone this repository, then copy it into your OpenCode config plugins directory as `project-activity`.

**Windows (PowerShell):**

```powershell
git clone https://github.com/kingoring19-ops/opencode-project-activity.git
cd opencode-project-activity
.\install.ps1
```

**macOS / Linux:**

```bash
git clone https://github.com/kingoring19-ops/opencode-project-activity.git
cd opencode-project-activity
chmod +x install.sh
./install.sh
```

The scripts copy `plugin.toml`, `init.js`, `locales/`, and `icons/` to:

- Windows: `%USERPROFILE%\.config\opencode\plugins\project-activity\`
- macOS / Linux: `${XDG_CONFIG_HOME:-~/.config}/opencode/plugins/project-activity/`

Manual copy works the same way:

```bash
mkdir -p ~/.config/opencode/plugins/project-activity
cp plugin.toml init.js ~/.config/opencode/plugins/project-activity/
cp -R locales icons ~/.config/opencode/plugins/project-activity/
```

### Option 2 — Point `opencode.json` at a clone

Keep the repository anywhere and add the folder path to your global OpenCode config (`~/.config/opencode/opencode.json` or `opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-project-activity"]
}
```

Relative paths resolve from the config file containing the entry.

### Enable and verify

1. Open (or reload) **OpenCode Desktop**. In **Settings → Extensions → Plugins**, find **Project Activity** and click **Reload** if it is not active yet.
2. The first time a local plugin runs, OpenCode Desktop may ask you to approve it. Approve **Project Activity**.
3. Open any session. A pulse/activity icon appears in the session header.
4. Click the pulse icon, run `/activity`, or open the side-panel **+** menu → **Project Activity**.

> After editing any plugin file, approve the new version if prompted, or click **Reload** in Settings → Extensions → Plugins.

---

## Usage

| Action | How |
| :--- | :--- |
| Toggle panel | Click the pulse icon in the session header, run `/activity`, or search “Project Activity” in the command palette |
| Switch panels | Use the **Activity**, **Files**, and **Agents** tabs |
| Search activity | Focus **Search activity…** in the Activity tab; type words; clear with the × button |
| Jump to activity | Click an activity row (Thinking, tool call, retry, failure) to scroll the chat timeline to its message and highlight it |
| Inspect a tool call | Click the chevron button at the right of a tool row to expand its input, error, and output; click again to collapse |
| Follow live work | Watch the **Now** card and the top of the Activity feed; new items appear at the top |
| Check files | Open **Files** to see every path read or edited with badges |
| Check subagents | Open **Agents** to see child sessions and their current tool |

The panel follows the window’s active server and the routed session. It aggregates the session plus all of its descendants (subagents).

---

## How it works

```text
OpenCode server events (session.*, permission.*) ──┐
                                                    ├─▶ in-memory activity state ──▶ ui.* render (panel)
GET /api/session/{id}/message (recent history) ────┘         (events + hydration)
Sessions service (title, status, cost, usage, children) ─────┘
```

1. **Event tracking** - `handleEvent` listens to `session.*` and `permission.*` events. It keeps per-session state: phase, busy timer, current step, tool records keyed by tool-call id, message/reasoning streams, pending permissions, files, errors, and a capped feed (80 events). Shell tools and shell feed items are filtered out before rendering. Updates are throttled through a `ScriptSignal` so high-frequency token deltas redraw smoothly.
2. **History hydration** — the panel uses `Server.Resource` to read the latest 40 messages (`GET /api/session/{id}/message?limit=40&order=desc`) and turns tool parts into feed rows. Live tool state overlays hydrated records by tool-call id, so status is always current.
3. **Subagent aggregation** — parent/child links come from `session.created` (`parentID`) and the `Sessions` service; every view aggregates the root session and its descendants.
4. **Rendering** — one memoized `ui.col` tree contains the header, 2×2 stats grid, Now card, tabs, search field, feed/list body, and footer. `view.Memo` uses a version built from the changed signal, session version/messages version/status, resource generation, and child session versions; unchanged frames skip JavaScript entirely.
5. **Search** — query text comes from a host-owned `Editor`; items are matched case-insensitively with AND semantics over a prebuilt haystack of titles, details, inputs, errors, outputs, and agent labels.

### Events consumed

`session.created`, `session.renamed`, `session.agent.selected`, `session.execution.started`, `session.execution.succeeded`, `session.execution.failed`, `session.execution.interrupted`, `session.idle`, `session.step.started`, `session.step.ended`, `session.step.failed`, `session.text.started`, `session.text.delta`, `session.text.ended`, `session.reasoning.started`, `session.reasoning.delta`, `session.reasoning.ended`, `session.tool.input.started`, `session.tool.input.delta`, `session.tool.input.ended`, `session.tool.called`, `session.tool.progress`, `session.tool.success`, `session.tool.failed`, `session.shell.started`, `session.shell.ended`, `session.retry.scheduled`, `session.compaction.started`, `session.compaction.ended`, `session.synthetic`, `session.usage.updated`, `session.deleted`, `permission.asked`, `permission.replied`.

Shell tool calls and `session.shell.*` events are observed for lifecycle accuracy but filtered out of every sidebar view.

---

## Localization

Two flat catalogs are included:

- `locales/en.json` — English
- `locales/zh.json` — 简体中文

The plugin follows the app's interface language through the `I18n` service. To add a language, copy `locales/en.json` to `locales/<lang>.json`, translate the values (keep `{{placeholders}}` intact), and reload the plugin.

---

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| No pulse icon in the session header | Check **Settings → Extensions → Plugins** that Project Activity is enabled; click **Reload**; make sure the folder is named `project-activity` under `~/.config/opencode/plugins/` and contains `plugin.toml` and `init.js` |
| Plugin asks for approval | Approve it; trust is tied to the plugin files, so editing files may ask again |
| Panel opens but is empty | Send a prompt so the session produces events; the panel also loads recent messages when opened |
| No subagents listed | Subagents appear after they are created in the current or a recent turn; the Agents tab counts only descendants of the current session |
| Search shows no matches | Matching is case-insensitive and requires all words to appear in tool names, inputs, details, errors, outputs, events, or agent labels |
| After editing the plugin nothing changes | Click **Reload** for Project Activity in Settings → Extensions → Plugins (or restart the app) |
| Contract warning in logs | Your OpenCode Desktop build is older than contract 1.22; update OpenCode Desktop |

---

## Repository layout

```text
opencode-project-activity/
├── plugin.toml          # GUI plugin manifest (id: project-activity, contract 1.22)
├── init.js              # Window half: panel, header button, /activity command, state, rendering
├── icons/activity.svg   # Custom pulse icon
├── locales/
│   ├── en.json          # English messages
│   └── zh.json          # Chinese messages
├── screenshots/         # README screenshots
├── install.ps1          # Windows installer script
├── install.sh           # macOS/Linux installer script
├── LICENSE              # MIT
└── README.md
```

## Development

- No build step. `init.js` is CommonJS JavaScript using `require("@opencode/plugin")` and `require("@opencode/ui")`; reload happens in place when the file is saved (development build or `--plugin-hot`), or via **Reload** in Settings.
- Syntax check:

  ```bash
  node --check init.js
  ```

- API reference: [OpenCode plugin API (GUI / Rune)](https://opencode.ai/docs/build/plugins/gui) and the [writing guide](https://github.com/anomalyco/opencode/blob/dev/packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md).
- When changing labels, update both locale catalogs. Keep `{{placeholders}}` identical across languages.
- UI colors use semantic tokens (`bg-base`, `surface-1`, `text-weak`, `status-success`, `status-warning`, `status-danger`, `accent`, …) so the plugin stays theme-aware.

## License

[MIT](LICENSE) © 2026 kingoring19-ops
