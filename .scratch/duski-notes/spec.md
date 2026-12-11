# Duski Notes: the todo notebook becomes a notes app

Status: implemented 2026-12-11, manual test pending

## Goal

Turn the Todo notebook into a notes app: many notes in folders, a real notebook editor, reminders in any note, and slash commands that ask Duski to explain or draw a diagram right inside the note. The files stay plain markdown that the chat agent and any editor can read and change.

Mockups: https://claude.ai/artifact/9YYLK3LhYqbaNS4auDcqHc (A current look, B the picked look, C `/explain` in a note).

## Decisions

| Topic | Decision |
|---|---|
| What a note is | A file. `todo.md` (agent root) is the pinned "Todo" note. Every `.md` under `notes/` is a note. New note = new file. |
| Grouping | Subfolders of `notes/` show as groups you can collapse. Pinned notes sit on top. |
| Layout | One window with a sidebar (search box at the top, `Ctrl+\` hides it, since `Ctrl+B` is bold in the editor) plus `Ctrl+P` to jump to a note. The search box searches inside notes, not only names. |
| Pop-out | Any note can pop out into its own small window with its own Pin. The same note open in two windows stays in sync through the file watch. |
| Editor | CodeMirror 6 with an Obsidian-style live preview. The file stays exactly the markdown typed. Markdown marks show only on the caret's line. Replaces the per-line contenteditable editor (and its uncommitted line selection work; CodeMirror selects across lines natively). |
| Editor features (v1) | Bullets and numbered lists with Tab to indent (nested to-dos too); bold, italic, inline code, strike, links; code blocks with syntax colors; pasted or dropped images saved to `notes/assets/`; quotes and dividers. Not tables. |
| To-dos and reminders | Same line format as today (`- [ ] Text @YYYY-MM-DD HH:MM done:…`) in every note. The reminder panel and chips move over as CodeMirror extensions. A reminder in any note fires a toast that opens that note at that line. |
| From other notes | The Todo note shows a computed section under its own to-dos: open to-dos with a reminder from other notes, sorted by time. The checkbox writes to the source file; the note name links to the line. Collapsible. Never saved into `todo.md`. |
| Names and delete | The title is the file name; renaming the title renames the file. Delete moves the file to the Recycle Bin (`shell.trashItem`) and shows an undo for a few seconds. Todo cannot be renamed or deleted. |
| Pie | Slice 4 becomes "Notes" and reopens the last note. |
| Chat agent | Its `CLAUDE.md` learns folders, `notes/assets/` and `@` reminders in any note. Duski watches the whole `notes/` tree, so agent edits show live. A "Chat about this note" button opens Chat with the note attached. |
| Look | Shapes from Skooy preset E (Manrope, soft 18 px cards, pill chips, a color dot per folder). Colors from Duski's own palette in `style.css` (blue accent, same grounds and status colors), changed from preset E's coral on 2026-12-11 so Notes matches the rest of the app. |
| Slash commands | `/explain`, `/diagram`, `/summarize`, `/fix grammar`, `/ask…`. Step 2 of v1, after the editor. Built on CodeMirror autocomplete, `runClaude` and the explain-mode prompt. |
| Command input | The selection, else the current line or block, plus the note title. `/summarize` reads the whole note when nothing is selected. |
| Command result | Streams into a draft block. Nothing is written to the file until Keep. Try again reruns, Discard removes it. Diagrams are saved as ```` ```mermaid ```` blocks and render in the live preview. |
| Diagram style | The report-builder style everywhere (Notes, Chat, Ask), in the shared `src/renderer/lib/markdown.ts`: Mermaid `handDrawn` look, Virgil labels, box fills by label words (step, storage, event, user, AI), `:::now` / `:::bad` / `:::good` markers, short labels, a small legend with only the kinds used. Replaces the Redux dark theme. The Virgil font ships with the app (the CSP blocks web fonts). The explain prompt in `src/main/claude.ts` follows the report-builder Mermaid rules. |

## Notes from the build

- The old line-selection work in `src/renderer/todo.ts` was never committed; its diff is kept in `line-selection.patch` here.
- The live agent folder's `CLAUDE.md` got the new starter text on 2026-12-11 (the old one is in the session scratchpad).
- The first diagram after Duski starts can take a few seconds: Mermaid (about 5 MB) loads on first use.

## Out of scope

- Tables.
- Restyling Chat, Ask, the pie and the popup.
- Tags, sync, sharing, note history.

## Estimate

About 4 to 6 days for the notes app, plus 1 to 2 days for slash commands.

## Notes

- `notes/` already exists: `loadConfig` creates it and the starter `CLAUDE.md` tells the agent to save notes there.
- Saving keeps today's rule per file: the whole file with the version it was based on; an outside change wins.
