import { BrowserWindow, ipcMain, shell, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { assetLink, noteName, pathProblem, TODO_ID, type AskRequest, type NoteAskEvent, type NoteInfo, type Reminder, type SearchHit, type SlashCommand } from '../shared/notes';
import { formatBlock, parseBlock, stamp, toDate, type TodoBlock } from '../shared/todo';
import { attachToChat } from './chat';
import { lastLines, REPLY_STYLE_ARGS, runClaude, type ClaudeRun } from './claude';
import { AGENT_HOME, getConfig } from './config';
import { lessonFile, lessonUrl } from './lesson';
import { savedWindow } from './saved-window';
import { appIcon, toast } from './tray';

const NOTES_DIR = path.join(AGENT_HOME, 'notes');
const ASSETS_DIR = path.join(NOTES_DIR, 'assets');
const NOTES_HTML = path.join(__dirname, '..', 'static', 'notes.html');
// ponytail: polls every 15 s, so a toast can be up to 15 s late. A timer per todo would be exact but must be rebuilt on every file change.
const CHECK_MS = 15_000;
const IMAGE_URL = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/;
const IMAGE_TYPES: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp' };
const INSTRUCTIONS: Record<Exclude<SlashCommand, 'ask'>, string> = {
  explain: 'Explain this text in simple words.',
  diagram: 'Draw one diagram of this text. Reply with only one ```mermaid code block.',
  summarize: 'Summarize this text in at most 5 points.',
  fix: 'Fix the grammar and spelling in this text. Keep the meaning and the tone. Reply with only the corrected text.',
};

interface Note {
  text: string; // '\n' line ends; the windows see the same form
  mtime: number;
  todos: { line: number; raw: string; b: TodoBlock }[];
}

// ponytail: reads every note into memory at start, for search and reminders. Fine for a few thousand notes; an index would be the upgrade.
const notes = new Map<string, Note>();
const windows = new Set<BrowserWindow>();
const timers = new Map<string, NodeJS.Timeout>();
const runs = new Map<string, ClaudeRun>(); // key: `${webContents id}/${reqId}`
let win: BrowserWindow | null = null; // the main notes window
let ready = false; // its script listens for 'notes:goto'
let goto: [id: string, line: number] | null = null;
let listDirty = false;
let lastReminders = '';

/** Loads every note, watches them, and shows reminders for open to-dos whose time passes. */
export function initNotes(): void {
  load(TODO_ID);
  rescan();
  lastReminders = JSON.stringify(reminders());

  ipcMain.on('notes:ready', (e) => {
    if (e.sender !== win?.webContents) return;
    ready = true;
    if (goto) e.sender.send('notes:goto', ...goto);
    goto = null;
  });
  ipcMain.handle('notes:list', () => list());
  ipcMain.handle('notes:read', (_e, id: unknown) => (known(id) ? notes.get(id)!.text : null));
  ipcMain.on('notes:save', (e, id: unknown, base: unknown, text: unknown) => {
    if (known(id) && typeof base === 'string' && typeof text === 'string') save(e.sender, id, base, text);
  });
  ipcMain.handle('notes:create', (_e, p: unknown) => {
    const id = toId(p);
    writeNew(id, '');
    return id;
  });
  ipcMain.handle('notes:rename', (_e, id: unknown, p: unknown) => rename(id, p));
  ipcMain.handle('notes:trash', async (_e, id: unknown) => {
    if (!known(id) || id === TODO_ID) throw new Error('The Todo note cannot be deleted.');
    load(id);
    const text = notes.get(id)?.text ?? '';
    await shell.trashItem(fileOf(id));
    notes.delete(id);
    listDirty = true;
    flush();
    return text;
  });
  ipcMain.handle('notes:restore', (_e, id: unknown, text: unknown) => {
    const m = typeof id === 'string' ? /^notes\/(.+)\.md$/.exec(id) : null;
    if (!m || pathProblem(m[1]) || typeof text !== 'string') throw new Error('This note cannot be restored.');
    writeNew(m[0], text);
    return m[0];
  });
  ipcMain.handle('notes:search', (_e, query: unknown) => search(String(query ?? '')));
  ipcMain.handle('notes:reminders', () => reminders());
  ipcMain.on('notes:check', (e, id: unknown, line: unknown, raw: unknown, done: unknown) => {
    if (!known(id) || typeof line !== 'number' || typeof raw !== 'string') return;
    load(id);
    const base = notes.get(id)?.text;
    const lines = base?.split('\n') ?? [];
    const b = parseBlock(raw);
    if (base === undefined || lines[line] !== raw || b.kind !== 'todo') return flush(); // the line changed since
    lines[line] = formatBlock({ ...b, done: !!done, doneAt: done ? stamp(new Date()) : null });
    save(e.sender, id, base, lines.join('\n'));
  });
  ipcMain.handle('notes:save-image', (_e, id: unknown, dataUrl: unknown) => {
    const m = typeof dataUrl === 'string' ? IMAGE_URL.exec(dataUrl) : null;
    if (!known(id) || !m) throw new Error('Only PNG, JPEG, GIF and WebP images can be saved.');
    fs.mkdirSync(ASSETS_DIR, { recursive: true });
    const d = new Date();
    const name = `${stamp(d).replace(' ', '-').replace(':', '')}${String(d.getSeconds()).padStart(2, '0')}`;
    for (let n = 0; ; n++) {
      const file = `${name}${n ? `-${n}` : ''}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
      try {
        fs.writeFileSync(path.join(ASSETS_DIR, file), Buffer.from(m[2], 'base64'), { flag: 'wx' });
        return assetLink(id, file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
  });
  ipcMain.handle('notes:image', (_e, id: unknown, src: unknown) => image(id, src));
  ipcMain.handle('notes:lesson', (_e, id: unknown, src: unknown) => lesson(id, src)?.url ?? null);
  ipcMain.on('notes:open-lesson', (_e, id: unknown, src: unknown) => {
    const hit = lesson(id, src);
    if (hit) void shell.openPath(hit.file);
  });
  ipcMain.on('notes:pin', (e, on: unknown) => BrowserWindow.fromWebContents(e.sender)?.setAlwaysOnTop(!!on));
  ipcMain.on('notes:popout', (_e, id: unknown) => known(id) && popout(id));
  ipcMain.on('notes:open-file', (_e, id: unknown) => known(id) && void shell.openPath(fileOf(id)));
  ipcMain.on('notes:chat', (_e, id: unknown) => known(id) && attachToChat(fileOf(id)));
  ipcMain.on('notes:ask', (e, reqId: unknown, req: AskRequest) => ask(e.sender, String(reqId), req));
  ipcMain.on('notes:ask-stop', (e, reqId: unknown) => runs.get(`${e.sender.id}/${reqId}`)?.cancel());

  // Editors save by writing a new file and renaming it, which ends a watch on the file itself. Watch the folders.
  fs.watch(AGENT_HOME, (_event, name) => name === TODO_ID && later(TODO_ID, () => load(TODO_ID)));
  fs.watch(NOTES_DIR, { recursive: true }, (_event, name) => {
    const id = name && `notes/${name.replace(/\\/g, '/')}`;
    if (id && /^notes\/assets\//i.test(id)) return;
    // Known notes reload alone. Anything else (a new file, a folder rename, a case change) rereads the folder list.
    if (id && notes.has(id)) later(id, () => load(id));
    else later('', rescan);
  });

  const overdue = openTodos().filter((t) => dueMs(t.b) <= Date.now());
  if (overdue.length) {
    const one = overdue.length === 1 ? overdue[0] : null;
    toast('Duski', `${overdue.length} overdue todo${one ? '' : 's'}`, () => (one ? openNotes(one.id, one.line) : openNotes(TODO_ID)));
  }
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    for (const t of openTodos()) {
      const due = dueMs(t.b);
      if (due > last && due <= now) toast('Duski reminder', t.id === TODO_ID ? t.b.text : `${t.b.text}\n${noteName(t.id)}`, () => openNotes(t.id, t.line));
    }
    last = now;
  }, CHECK_MS);
}

/** Shows the main notes window. With `id`, it opens that note at `line` once the window listens. */
export function openNotes(id?: string, line = 0): void {
  if (win) {
    win.show();
    win.focus();
  } else {
    const w = savedWindow('todoWindow', 'Duski Notes'); // the key keeps the bounds saved by the old Todo window
    win = w;
    ready = false;
    goto = null;
    track(w);
    w.on('closed', () => {
      if (win === w) win = null;
    });
    void w.loadFile(NOTES_HTML);
  }
  if (id === undefined) return;
  if (ready) win.webContents.send('notes:goto', id, line);
  else goto = [id, line];
}

function popout(id: string): void {
  const w = new BrowserWindow({
    width: 420,
    height: 520,
    minWidth: 320,
    minHeight: 320,
    title: noteName(id),
    icon: appIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  track(w);
  w.once('ready-to-show', () => w.show());
  void w.loadFile(NOTES_HTML, { query: { note: id } });
}

/** Adds a window to the broadcasts. Its slash command runs stop when it closes. */
function track(w: BrowserWindow): void {
  windows.add(w);
  const prefix = `${w.webContents.id}/`;
  w.on('closed', () => {
    windows.delete(w);
    for (const [key, run] of runs) {
      if (!key.startsWith(prefix)) continue;
      runs.delete(key);
      run.cancel();
    }
  });
}

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of windows) if (!w.isDestroyed()) w.webContents.send(channel, ...args);
}

/** Only notes Duski listed are real: the renderer never picks a file path. */
function known(id: unknown): id is string {
  return typeof id === 'string' && notes.has(id);
}

function fileOf(id: string): string {
  return path.join(AGENT_HOME, ...id.split('/'));
}

/** A typed 'Name' or 'Folder/Name' → note id. Throws a plain-words message when the path is bad. */
function toId(p: unknown): string {
  const problem = typeof p === 'string' ? pathProblem(p) : 'The name is missing.';
  if (problem) throw new Error(problem);
  return `notes/${p}.md`;
}

/** Creates a note file. It never replaces a file that exists (also with other letter case). */
function writeNew(id: string, text: string): void {
  const file = fileOf(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, text, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`A note named "${noteName(id)}" already exists there.`);
    throw err;
  }
  load(id);
  flush();
}

function rename(id: unknown, p: unknown): string {
  if (!known(id) || id === TODO_ID) throw new Error('The Todo note cannot be renamed.');
  const to = toId(p);
  if (to === id) return id;
  const dst = fileOf(to);
  // A change of letter case only is the same file on Windows, so it does not exist "already".
  if (to.toLowerCase() !== id.toLowerCase() && fs.existsSync(dst)) throw new Error(`A note named "${noteName(to)}" already exists there.`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(fileOf(id), dst);
  notes.delete(id);
  listDirty = true;
  load(to);
  flush();
  return to;
}

/** Writes `text` if the file still equals `base`. Else the outside change wins and goes back to the sender. */
function save(sender: WebContents, id: string, base: string, text: string): void {
  load(id);
  const cur = notes.get(id);
  if (!cur) return flush(); // deleted outside Duski; the list event tells the windows
  if (cur.text !== base) return void sender.send('notes:file', id, cur.text);
  const file = fileOf(id);
  try {
    fs.writeFileSync(file, read(file)?.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
  } catch (err) {
    return void sender.send('notes:save-failed', id, base, (err as Error).message); // the window keeps the text and retries
  }
  load(id);
  flush();
}

/** Returns null only when the file does not exist. Any other read error throws, so a write can never replace unread content. */
function read(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Rereads one note. Tells the windows only when the content changed, so their own saves do not echo back. */
function load(id: string): void {
  const file = fileOf(id);
  let raw: string | null;
  let mtime = 0;
  try {
    raw = read(file);
    if (raw !== null) mtime = fs.statSync(file).mtimeMs;
  } catch {
    return; // file locked by an editor; keep the last content, the next change event retries
  }
  const old = notes.get(id);
  if (raw === null && id !== TODO_ID) {
    if (old) {
      notes.delete(id);
      listDirty = true;
    }
    return;
  }
  const text = (raw ?? '').replace(/\r\n/g, '\n');
  const todos = text.split('\n').flatMap((line, i) => {
    const b = parseBlock(line);
    return b.kind === 'todo' ? [{ line: i, raw: line, b }] : [];
  });
  notes.set(id, { text, mtime, todos });
  if (!old) listDirty = true;
  else if (old.text !== text) broadcast('notes:file', id, text);
}

/** Matches the notes in memory to the files on disk: drops the gone ones, loads the new ones. */
function rescan(): void {
  let found: Set<string>;
  try {
    found = new Set(
      fs.readdirSync(NOTES_DIR, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile() && /\.md$/i.test(d.name))
        .map((d) => path.relative(AGENT_HOME, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
        .filter((id) => !/^notes\/assets\//i.test(id)),
    );
  } catch {
    return; // notes/ is missing or locked; keep what is known
  }
  for (const id of notes.keys()) {
    if (id === TODO_ID || found.has(id)) continue;
    notes.delete(id);
    listDirty = true;
  }
  for (const id of found) if (!notes.has(id)) load(id);
}

/** Tells the windows about a changed note list or reminder list. */
function flush(): void {
  if (listDirty) broadcast('notes:list', list());
  listDirty = false;
  const r = reminders();
  const json = JSON.stringify(r);
  if (json !== lastReminders) broadcast('notes:reminders', r);
  lastReminders = json;
}

/** One watch event per save is not enough: one save fires several. Run `fn` 100 ms after the last event for `key`. */
function later(key: string, fn: () => void): void {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    fn();
    flush();
  }, 100));
}

function list(): NoteInfo[] {
  return [...notes]
    .map(([id, n]) => ({ id, name: noteName(id), folder: id === TODO_ID ? '' : id.slice(6, id.lastIndexOf('/')), mtime: n.mtime }))
    .sort((a, b) => Number(b.id === TODO_ID) - Number(a.id === TODO_ID) || a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
}

function openTodos(): { id: string; line: number; raw: string; b: TodoBlock }[] {
  return [...notes].flatMap(([id, n]) => n.todos.filter((t) => !t.b.done).map((t) => ({ id, ...t })));
}

function reminders(): Reminder[] {
  return openTodos()
    .filter((t) => t.id !== TODO_ID && t.b.due)
    .map((t) => ({ id: t.id, line: t.line, raw: t.raw, text: t.b.text, due: t.b.due! }))
    .sort((a, b) => a.due.localeCompare(b.due));
}

function dueMs(t: TodoBlock): number {
  return (t.due && toDate(t.due)?.getTime()) || Infinity;
}

function search(query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  const hits: SearchHit[] = [];
  if (!q) return hits;
  for (const { id } of list()) {
    const lines = notes.get(id)!.text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(q)) continue;
      hits.push({ id, line: i, text: lines[i].trim().slice(0, 200) });
      if (hits.length === 50) return hits;
    }
  }
  return hits;
}

/** A link target in a note → the file it means. Only a plain relative path inside the agent folder; never a URL with a scheme (no remote content). */
function linkedFile(id: unknown, src: unknown): string | null {
  if (!known(id) || typeof src !== 'string') return null;
  let rel: string;
  try {
    rel = decodeURIComponent(src);
  } catch {
    return null; // a bad % escape
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(rel)) return null; // http:, file:, data:, and C:\ too
  const file = path.resolve(path.dirname(fileOf(id)), rel);
  const inside = path.relative(AGENT_HOME, file);
  return !inside || inside.startsWith('..') || path.isAbsolute(inside) ? null : file;
}

/** An image link in a note → data: URL. Only image files inside the agent folder. */
async function image(id: unknown, src: unknown): Promise<string | null> {
  const file = linkedFile(id, src);
  const type = file && IMAGE_TYPES[path.extname(file).slice(1).toLowerCase()];
  if (!file || !type) return null;
  try {
    return `data:image/${type};base64,${(await fs.promises.readFile(file)).toString('base64')}`;
  } catch {
    return null;
  }
}

/** A lesson link in a note → its duski-lesson:// URL and its file. Only an existing .html file under notes/assets/. */
function lesson(id: unknown, src: unknown): { url: string; file: string } | null {
  const file = linkedFile(id, src);
  const rel = file && path.relative(ASSETS_DIR, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/\.html$/i.test(rel)) return null;
  const url = lessonUrl(rel);
  const hit = lessonFile(url, NOTES_DIR);
  return hit && { url, file: hit.file };
}

/** A slash command: runs claude on the text and streams the whole reply so far to the sender. */
function ask(sender: WebContents, reqId: string, req: AskRequest): void {
  const key = `${sender.id}/${reqId}`;
  const send = (e: NoteAskEvent) => !sender.isDestroyed() && sender.send('notes:ask-event', reqId, e);
  const instruction =
    req?.command === 'ask' ? String(req.question ?? '').trim() : Object.hasOwn(INSTRUCTIONS, req?.command) ? INSTRUCTIONS[req.command as keyof typeof INSTRUCTIONS] : '';
  if (!instruction || typeof req.input !== 'string' || typeof req.title !== 'string') return void send({ kind: 'error', message: 'This command is not valid.' });
  runs.get(key)?.cancel();
  const cfg = getConfig();
  let text = '';
  let resultError = '';
  const run: ClaudeRun = runClaude({
    claudePath: cfg.claudePath,
    cwd: AGENT_HOME,
    prompt: `${instruction}\n\nThe text is from my note "${req.title}":\n\n<text>\n${req.input}\n</text>`,
    args: ['--dangerously-skip-permissions', '--model', cfg.models.chat, ...REPLY_STYLE_ARGS],
    onEvent: (e) => {
      if (runs.get(key) !== run) return; // replaced, stopped by a window close
      if (e.type === 'text') send({ kind: 'text', text: (text += e.text) });
      else if (e.type === 'result' && e.isError) resultError = e.text;
    },
  });
  runs.set(key, run);
  void run.done.then((r) => {
    if (runs.get(key) !== run) return;
    runs.delete(key);
    if (r.cancelled) send({ kind: 'error', message: 'Stopped.' });
    else if (resultError) send({ kind: 'error', message: resultError });
    else if (r.code !== 0) send({ kind: 'error', message: lastLines(r.stderr, 1) || `Claude stopped with exit code ${r.code}.` });
    else send({ kind: 'done', text: text.trim() });
  });
}
