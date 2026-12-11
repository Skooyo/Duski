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

A \`mermaid\` code block draws a hand-drawn diagram. Boxes get their color from their names, and \`:::now\` marks the one to look at. Click the diagram to edit its source.

\`\`\`mermaid
flowchart LR
  A[Your note] --> B[Claude]:::now --> C[Diagram]
\`\`\`

## Images

Paste or drop an image into a note. Duski saves it in \`notes/assets/\` and shows it in place.

## Ask Duski

Type \`/\` for commands: Explain, Diagram, Summarize, Fix grammar and Ask. Duski reads the selection, or the current block, and writes a draft under it. Keep puts the draft in the note, Discard drops it.

## Shortcuts

- \`Ctrl+P\`: jump to a note
- \`Ctrl+\\\`: hide or show the sidebar
- \`Ctrl+Z\` and \`Ctrl+Y\`: undo and redo
`;
}
