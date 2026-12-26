<div align="center">

<img src="resources/duski-icon.png" alt="Duski" width="128" />

<sub>Dusk (Arknights) fan art by <a href="https://x.com/kuro_tofu">KuroTofu (@Kuro_Tofu)</a></sub>

# Duski

A radial pie menu for Windows. Press a hotkey to chat with Claude or translate anything on your screen.

<img src="demo/duski-demo.gif" alt="Duski tour: the pie menu opens at the cursor, Translate area paints the English over a Japanese sign, Ask about area explains a TypeError with a hand-drawn diagram, Notes /explain adds an answer with a diagram, the Todo note gathers reminders from every note, and Chat answers what is due today" width="720" />

</div>

Duski runs in the system tray. Press **Ctrl+Shift+Space**, and a pie menu opens at your cursor:

| Key | Action | What it does |
|---|---|---|
| `1` | **Chat** | Opens a chat with a Claude agent that can use tools (files, shell, web). |
| `2` | **Translate text** | Translates the text you selected to English, in a popup next to the cursor. |
| `3` | **Translate area** | Lets you drag a box on the screen (like Lightshot) and translates the text in it. |
| `4` | **Notes** | Opens your notes: `todo.md` and every markdown file in `notes/`, grouped by folder. Type `[] ` for a to-do, `@` for a reminder and `/` to ask Duski. Duski shows a toast when a reminder is due. |
| `5` | **Ask about text** | Asks Duski about the selected text: fix grammar, shorter, more formal, more casual, explain, or your own question. |
| `6` | **Ask about area** | Drag a box and ask about it: what is this, explain this error, extract the text, summarize, or your own question. |

Click a slice or press its number. Esc or a click outside the pie closes it.

## How it works

Duski is an Electron + TypeScript app. All AI work goes through the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI (`claude -p`). Duski uses your Claude subscription login, so it needs no API key.

- **Chat** runs `claude -p` in the agent folder with full tool access. Paste or drop images, or drop any file, to attach it. Attachments show in a band above the message box. Click an attachment to preview it. Claude gets dropped files as paths, so it reads them from disk. Replies stream in as markdown. The conversation continues until you click **New chat**.
- **Chat** and **Ask** replies use an ADHD-friendly structure in ASD-STE100 Simplified Technical English. The prompt is `REPLY_STYLE_ARGS` in `src/main/claude.ts`. Rewrites, translations, and extracted text keep the tone you ask for.
- **Translate text** sends Ctrl+C to the active app, reads the clipboard, and then restores your old clipboard.
- **Translate area** takes a screenshot, crops your box to a PNG, and lets Claude read the image. No OCR library is needed. Claude returns each text block with its position, and Duski paints the English over the original text (like Google Lens), in colors sampled from the screenshot. The popup shows the same text. Closing the popup removes the overlay. `translateArea` needs a model with exact text positions: Sonnet works well, Haiku's boxes are too loose.
- **Explain mode:** when you ask Duski to explain something in Chat or Ask, it starts with one plain sentence. When the idea has structure (a process, the parts of a system, cause and effect), it adds a hand-drawn diagram (boxes colored by kind, with a legend), then a short breakdown and the key terms. Click a diagram to open it in the viewer window: scroll to zoom, drag to pan, double-click to reset. Add "no diagram" to your question to turn the diagram off.
- **Reminders:** type `@` in a to-do in any note, or click its clock or chip, to open the reminder panel. Type a time such as `fri 3pm`, `in 2h` or `25/12 10am`, or pick a preset, a day from the next 3 weeks, and a time. The chip is green for today, amber for tomorrow, and red when the reminder is overdue. When the time comes, a toast opens that note at that line.
- **Notes** are plain markdown files, so the chat agent and any editor can read and change them. Duski picks up outside edits live. The editor shows markdown as you write it, like Obsidian: headings, lists, bold, links, code blocks, quotes, tables you edit cell by cell, and images you paste or drop (saved in `notes/assets/`). Press `Ctrl+P` to jump to a note, and `Ctrl+\` to hide the sidebar. Pop a note out into its own small window, or click **Chat about this note** to open Chat with the note attached. The Todo note also lists open to-dos with reminders from your other notes. **Note helper**, right under Todo, shows every format with what to type, on a practice page that is never saved.
- **Search and tags:** the sidebar search (`Ctrl+Shift+F`) looks in titles and text. A note must have every word you type; use `"two words"` for a phrase. Write `#idea` in a note to tag it, then click the tag under the search box to see its notes.
- **History:** Duski keeps older versions of each note, about every 10 minutes while you edit and before each change by the chat agent. Pick **History** in a note's three-dot menu (`Ctrl+Shift+H`) to compare and restore one. The versions are in `.history/` in the agent folder, at most 100 per note.
- **Copy a diagram as an image:** point at a diagram or drawing in a note and click **Copy image**, or use the button in the diagram viewer.
- **Slash commands:** type `/` in a note for Ask, Explain, Diagram, Summarize or Fix grammar, or to insert a drawing, a table, a to-do, a heading and other blocks. Type your question or topic, and Duski reads only that. Pick the line above or the whole note in the same box to let Duski read it too. You can also select text and press **Explain** or **Ask Duski** in the bar above it. The answer is a draft: nothing goes into the file until you click Keep.
- **Drawings:** click **Draw**, type `/drawing` or press `Ctrl+Shift+D` for a canvas with a pen, lines, arrows, boxes, ovals and text. Click a drawing in a note to edit it again. Each one is an SVG file in `notes/assets/`, so other markdown apps show it too.

```
src/main/        tray, hotkey, pie, popup, chat, notes, region capture, claude runner
src/main/actions one file per pie slice
src/renderer/    UI for the pie, popup, region overlay, chat, and notes (CodeMirror)
static/          HTML, CSS and fonts
```

## Setup

### Requirements

- Windows 11
- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and logged in. Run `claude` once in a terminal to log in.
- [Node.js](https://nodejs.org) 24 or later (only to build from source)

### Install

```bash
git clone <this repo> Duski
cd Duski
npm install
npm run dist
```

Run `release\Duski-Setup-<version>.exe`, for example `Duski-Setup-0.1.3.exe`. It asks for the install folder, so you can install Duski on any drive. It installs for your user only, with no admin rights. It adds a Start menu shortcut and a desktop shortcut.

> [!NOTE]
> The installer has no code signature, so Windows SmartScreen shows a warning. Click **More info → Run anyway**.

To start Duski with Windows, right-click the tray icon and select **Start with Windows**.

### Updates

Duski checks GitHub Releases at startup. A new version downloads in the background and installs when Duski quits. To check now, right-click the tray icon and select **Check for updates**.

| Command | What it does |
|---|---|
| `npm run deploy` | Builds the installer and installs it silently on this PC, into the current install folder. Duski restarts. |
| `npm run release` | Raises the patch version, builds, and publishes a GitHub release. Needs a GitHub token in `GH_TOKEN`. Commit `package.json` after. |

> [!IMPORTANT]
> Each update deletes the install folder. Keep the agent folder outside it (see [Configuration](#configuration)).

### Run from source

```bash
npm start
```

## Configuration

On first start, Duski creates the agent folder. The default is `D:\Duski\` if it already exists, else `%USERPROFILE%\Duski\`.

To use another folder or drive, right-click the tray icon and select **Change agent folder…**. Duski can copy your files to the new folder. The old folder stays as it is. Then Duski restarts.

The agent folder holds:

| File | Purpose |
|---|---|
| `config.json` | Duski settings (see below). Restart Duski after you change it. |
| `CLAUDE.md` | Rules and persona for the chat agent. |
| `.mcp.json` | MCP servers for the chat agent, for example Notion. |
| `notes\` | A place for the agent to save notes and reminders. |

`config.json`:

```json
{
  "hotkey": "Ctrl+Shift+Space",
  "claudePath": "claude",
  "models": { "chat": "sonnet", "translate": "sonnet", "translateArea": "sonnet" },
  "translateTimeoutSec": 60
}
```

> [!WARNING]
> The chat agent runs with `--dangerously-skip-permissions`. It can run any command and change any file that your user account can access.

## Add a pie action

1. Create a file in `src/main/actions/` that exports a `PieAction` (`id`, `label`, `icon`, `run(ctx)`).
2. Add it to the list in `src/main/actions/index.ts`. The list order sets the number keys.

The pie holds up to 8 actions.
