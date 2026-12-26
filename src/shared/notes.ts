/**
 * Duski Notes: the contract between the main process (src/main/notes.ts) and the notes windows (src/renderer/notes.ts).
 *
 * A note is a markdown file. Its id is its path relative to the agent folder, with '/':
 * - 'todo.md': the pinned Todo note, at the agent folder root. It cannot be renamed or deleted.
 * - 'notes/<folders>/<name>.md': every other note. Files under 'notes/assets/' are images, never notes.
 * Texts cross IPC with '\n' line ends. Lines are 0-based.
 *
 * Channels. "invoke" = window.duski.invoke (returns a promise), "send" = window.duski.send, "event" = main → window.
 * - send   'notes:ready'                          → main answers with event 'notes:goto' when a note must open (toast click).
 * - invoke 'notes:list'                           → NoteInfo[]: Todo first, then by folder, then by name.
 * - event  'notes:list' (NoteInfo[])              → to every notes window when a note is added, removed or renamed, or its tags change.
 * - invoke 'notes:read' (id)                      → string, or null when the note does not exist.
 * - send   'notes:save' (id, base, text)          → writes `text` if the file still equals `base`. Else the outside change
 *                                                   wins: event 'notes:file' (id, current text) goes to the sender.
 * - event  'notes:file' (id, text)                → to every notes window when a note's text changed (a save from any
 *                                                   window, the chat agent, a hand edit). A window ignores it when
 *                                                   `text` equals its own base for that note (its own save).
 * - event  'notes:save-failed' (id, base, message)→ to the sender; the window keeps its text and retries on the next edit.
 * - invoke 'notes:create' (path)                  → new id. `path` is 'Name' or 'Folder/Name' (relative to notes/, no .md).
 *                                                   Rejects with a plain-words message when it exists or the name is bad.
 * - invoke 'notes:rename' (id, path)              → new id. Same `path` form; can move the note to another folder.
 * - invoke 'notes:trash' (id)                     → the text the file had. The file goes to the Recycle Bin.
 * - invoke 'notes:restore' (id, text)             → id. Writes the file again (the undo of a trash).
 * - invoke 'notes:search' (query)                 → SearchHit[]: the notes that have every word in the title or the text, best first, at most
 *                                                   50. '#work' finds a tag, "two words" a phrase (src/shared/search.ts).
 * - invoke 'notes:history' (id)                   → number[]: the times of the kept older versions, newest first.
 * - invoke 'notes:version' (id, time)             → the text of that version, or null.
 * - invoke 'notes:restore-version' (id, time)     → puts that text back. The text it replaces is kept as a version too.
 * - invoke 'notes:reminders'                      → Reminder[].
 * - event  'notes:reminders' (Reminder[])         → to every notes window when the list changes.
 * - send   'notes:check' (id, line, raw, done)    → checks or unchecks the to-do on `line` when that line still equals
 *                                                   `raw` (sets or drops the done: stamp). Used by "From other notes".
 * - invoke 'notes:save-image' (id, dataUrl)       → the image saved under notes/assets/, as a markdown link target
 *                                                   relative to the note's folder ('assets/x.png', '../assets/x.png',
 *                                                   'notes/assets/x.png' for todo.md).
 * - invoke 'notes:save-drawing' (id, src, svg)   → the link target. `src` null makes a new notes/assets/drawing-*.svg; a link
 *                                                   target replaces that drawing.
 * - event  'notes:drawing' (file name)            → to every notes window when a drawing was replaced.
 * - invoke 'notes:image' (id, src)                → a data: URL for an image link in that note, or null. Only files
 *                                                   inside the agent folder are served.
 * - invoke 'notes:lesson' (id, src)               → the duski-lesson:// URL of an interactive lesson linked as an image whose
 *                                                   target ends in .html, or null when the file is missing or not under
 *                                                   notes/assets/. The note shows it in a sandboxed frame (src/main/lesson.ts).
 * - send   'notes:open-lesson' (id, src)          → opens that lesson file in the default app (the browser).
 * - send   'notes:pin' (on)                       → the sender window stays on top.
 * - send   'notes:popout' (id)                    → opens the note in its own small window.
 * - send   'notes:open-file' (id)                 → opens the file in the default editor.
 * - send   'notes:chat' (id)                      → opens Chat with the note's file attached.
 * - send   'notes:ask' (reqId, AskRequest)        → runs a slash command. Events 'notes:ask-event' (reqId, NoteAskEvent).
 * - send   'notes:ask-stop' (reqId)               → cancels it.
 *
 * Windows: the main notes window loads static/notes.html. A pop-out loads static/notes.html?note=<encodeURIComponent(id)>
 * and shows only that note (no sidebar).
 */

export const TODO_ID = 'todo.md';
/** The built-in Note helper page (src/renderer/notes/helper.ts): not a file, never saved, unknown to the main process. */
export const HELP_ID = 'help';

/** The file name of a drawing under notes/assets/. The SVG holds its shapes, so Duski can edit it again. */
export const DRAWING = /(?:^|\/)drawing-[\w-]+\.svg$/i;

export interface NoteInfo {
  id: string;
  /** File name without '.md'. */
  name: string;
  /** Folder under notes/ with '/', '' for none. Always '' for Todo. */
  folder: string;
  /** Last change, ms since epoch. */
  mtime: number;
  /** The note's #tags, without '#', as first written. */
  tags: string[];
}

/** An open to-do with a reminder, in a note other than Todo. */
export interface Reminder {
  id: string;
  line: number;
  /** The whole line as it is in the file, for 'notes:check'. */
  raw: string;
  text: string;
  /** 'YYYY-MM-DD HH:MM' */
  due: string;
}

/** One note that matches a search. */
export interface SearchHit {
  id: string;
  /** The title or the folder has one of the words. */
  inTitle: boolean;
  /** The best matching lines, at most 3, cut around the match. */
  lines: { line: number; text: string }[];
  /** Matching lines that are not in `lines`. */
  more: number;
}

export type SlashCommand = 'explain' | 'diagram' | 'summarize' | 'fix' | 'ask';

export interface AskRequest {
  command: SlashCommand;
  /** The part of the note the user picked. '' when Duski reads only the typed text. */
  input: string;
  /** The note's name. */
  title: string;
  /** What the user typed: the question for 'ask', the topic for 'explain' and 'diagram'. */
  question?: string;
}

export type NoteAskEvent =
  | { kind: 'text'; text: string } // the whole reply so far (not a delta)
  | { kind: 'done'; text: string }
  | { kind: 'error'; message: string };

/** 'notes/Work/Clients.md' → 'Clients'. 'todo.md' → 'Todo'. */
export function noteName(id: string): string {
  if (id === TODO_ID) return 'Todo';
  if (id === HELP_ID) return 'Note helper';
  return id.slice(id.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

/**
 * A note path typed by the user ('Name' or 'Folder/Name', relative to notes/, no .md) → what is wrong with it in plain
 * words, or null when it is a good path. Windows refuses these names, and '..' or an empty part would leave notes/.
 */
export function pathProblem(p: string): string | null {
  const parts = p.split('/');
  if (parts.some((s) => !s)) return 'A name or folder cannot be empty.';
  for (const s of parts) {
    if (/[\\:*?"<>|\x00-\x1f]/.test(s)) return 'A name cannot contain \\ : * ? " < > |';
    if (/^[\s.]|[\s.]$/.test(s)) return 'A name cannot start or end with a space or a dot.';
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) return `Windows does not allow the name "${s}".`;
  }
  if (parts.length > 1 && parts[0].toLowerCase() === 'assets') return 'The assets folder is only for images.';
  return null;
}

/** The markdown link target, from note `id`, of `file` in notes/assets/. URI-encoded, so spaces work in a link. */
export function assetLink(id: string, file: string): string {
  const depth = id.split('/').length - 2; // folders below notes/; -1 for todo.md at the agent folder root
  const target = depth < 0 ? `notes/assets/${file}` : `${'../'.repeat(depth)}assets/${file}`;
  return target.split('/').map(encodeURIComponent).join('/');
}
