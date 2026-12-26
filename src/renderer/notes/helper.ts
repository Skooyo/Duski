import { stamp } from '../../shared/todo';

/** The built-in "Note helper" page under Todo: every format a note supports, each with what to type. Never saved. */
export function helpText(now = new Date()): string {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
  return `Everything a note can do, with what to type. Try it here: changes on this page are not saved.

## Text

**Bold**: type \`**Bold**\` or press \`Ctrl+B\`
*Italic*: type \`*Italic*\` or press \`Ctrl+I\`
~~Strike~~: type \`~~Strike~~\`
\`code\`: type a backtick on each side
[A link](https://github.com/Skooyo/Duski): type \`[text](https://…)\`

## Headings

Start a line with \`# \`, \`## \` or \`### \`.

### A small heading

## Lists

- A bullet: start the line with \`- \`
- \`Tab\` indents an item, \`Shift+Tab\` moves it back
  - A nested bullet
1. A numbered list: start the line with \`1. \`
2. \`Enter\` continues a list, \`Enter\` on an empty item ends it

## To-dos and reminders

- [ ] A to-do: type \`[] \` at the start of a line
- [x] Done: click the box, or press \`Ctrl+Enter\`
- [ ] A reminder: type \`@\` in a to-do and pick a time @${stamp(tomorrow)}

You can type a time after \`@\` too: \`fri 3pm\`, \`in 2h\`, \`25/12 10am\`. A toast shows when the time comes, in any note. Checked to-dos hide after 24 hours, and the file keeps them.

## Tables

| Do this | Press |
| --- | --- |
| Go to the next cell | \`Tab\` |
| Go to the cell below | \`Enter\` |
| Leave the table | \`Esc\` |

Type \`/table\` to add one. Click a cell to edit it. The buttons under a table add and delete rows and columns.

## Tags and search

Write a word with \`#\` in front, like #idea or #work/clients. Every tag shows up under the search box: click it to see its notes.

The search box finds words in titles and in the text. More than one word means a note must have all of them, \`"two words"\` finds a phrase, and \`#idea\` finds a tag.

## Older versions

Open the three-dot menu next to a note and pick **History**, or press \`Ctrl+Shift+H\`. Duski keeps a version about every 10 minutes while you edit, and before each change by the chat agent. Restore puts one back.

## Quotes and dividers

> A quote: start the line with \`> \`

Three dashes on their own line make a divider:

---

## Code

Type three backticks and a language name: ts, js, python, json, css, html, sql, rust, c, cpp, java, bash, powershell, yaml or toml.

\`\`\`ts
const hello = 'Duski'; // colored by language
\`\`\`

## Diagrams

A \`mermaid\` code block draws a hand-drawn diagram. Boxes get their color from their names, and \`:::now\` marks the one to look at. Click the diagram to edit its source, or point at it and press **Copy image**.

\`\`\`mermaid
flowchart LR
  A[Your note] --> B[Claude]:::now --> C[Diagram]
\`\`\`

## Drawings

Press **Draw** at the top, type \`/drawing\`, or press \`Ctrl+Shift+D\`. Draw with a pen, shapes and text, then press Done. Click a drawing in a note to edit it. A drawing saves by itself as a picture in \`notes/assets/\`.

## Images

Paste or drop an image into a note. Duski saves it in \`notes/assets/\` and shows it in place.

## Ask Duski

Type \`/\` for commands: Ask, Explain, Diagram, Summarize and Fix grammar. Type your question or topic, and Duski reads only that. To let it read your note, pick the line above or the whole note in the same box.

Or select some text and press **Explain** or **Ask Duski** in the bar above it, and Duski reads the selection. Keep puts the answer in the note, Discard drops it.

## Shortcuts

- \`Ctrl+P\`: jump to a note
- \`Ctrl+Shift+F\`: search titles and text
- \`Ctrl+Shift+H\`: older versions of this note
- \`Ctrl+\\\`: hide or show the sidebar
- \`Ctrl+Shift+D\`: draw, or edit the drawing on this line
- \`Ctrl+K\`: make the selection a link
- \`Alt+F10\`: go to the bar above the selection
- \`Esc\`, then \`Tab\`: leave the text and go to the next button
- \`Ctrl+Z\` and \`Ctrl+Y\`: undo and redo
`;
}
