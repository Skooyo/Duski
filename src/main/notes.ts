import { BrowserWindow, ipcMain, shell, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { assetLink, DRAWING, noteName, pathProblem, TODO_ID, type AskRequest, type NoteAskEvent, type NoteInfo, type Reminder, type SearchHit, type SlashCommand } from '../shared/notes';
import { relink } from '../shared/relink';
import { matches, parseQuery, tagsOf } from '../shared/search';
import { formatBlock, parseBlock, stamp, toDate, type TodoBlock } from '../shared/todo';
import { attachToChat } from './chat';
import { lastLines, REPLY_STYLE_ARGS, runClaude, type ClaudeRun } from './claude';
import { AGENT_HOME, getConfig } from './config';
import { lessonFile, lessonUrl } from './lesson';
import { keepVersion, moveVersions, readVersion, versions } from './note-history';
import { savedWindow } from './saved-window';
import { appIcon, toast } from './tray';

const NOTES_DIR = path.join(AGENT_HOME, 'notes');
const ASSETS_DIR = path.join(NOTES_DIR, 'assets');
const NOTES_HTML = path.join(__dirname, '..', 'static', 'notes.html');
// ponytail: polls every 15 s, so a toast can be up to 15 s late. A timer per todo would be exact but must be rebuilt on every file change.
const CHECK_MS = 15_000;
const IMAGE_URL = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/;
const IMAGE_TYPES: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', svg: 'svg+xml' };
const DRAWING_SVG = /^<svg [^>]*\bdata-duski="/;
/** What to do with the text from the note. Explain and Diagram also take a topic the user typed. */
const INSTRUCTIONS: Record<Exclude<SlashCommand, 'ask'>, string> = {
  explain: 'Explain this in simple words.',
  diagram: 'Draw one diagram of this. Reply with only one ```mermaid code block.',
  summarize: 'Summarize this text in at most 5 points.',
  fix: 'Fix the grammar and spelling in this text. Keep the meaning and the tone. Reply with only the corrected text.',
};

interface Note {
  text: string; // '\n' line ends; the windows see the same form
  mtime: number;
  tags: string[];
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
  ipcMain.handle('notes:history', (_e, id: unknown) => (known(id) ? versions(id) : []));
  ipcMain.handle('notes:version', (_e, id: unknown, at: unknown) => (known(id) ? readVersion(id, at) : null));
  ipcMain.handle('notes:restore-version', (_e, id: unknown, at: unknown) => {
    if (!known(id)) throw new Error('This note is gone.');
    load(id);
    const cur = notes.get(id);
    const text = readVersion(id, at);
    if (!cur || text === null) throw new Error('This version is gone.');
    keepVersion(id, cur, text, true);
    write(id, text);
    load(id, true);
    flush();
  });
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
    return assetLink(id, newAsset('', m[1] === 'jpeg' ? 'jpg' : m[1], Buffer.from(m[2], 'base64')));
  });
  ipcMain.handle('notes:save-drawing', (_e, id: unknown, src: unknown, svg: unknown) => {
    if (!known(id) || typeof svg !== 'string' || !DRAWING_SVG.test(svg)) throw new Error('This is not a drawing.');
    if (src === null) return assetLink(id, newAsset('drawing-', 'svg', svg));
    const file = linkedFile(id, src);
    // Only a drawing directly in notes/assets/ can be replaced, never another file a note links to.
    if (!file || path.dirname(file) !== ASSETS_DIR || !DRAWING.test(path.basename(file))) throw new Error('This link is not a Duski drawing.');
    fs.writeFileSync(file, svg);
    broadcast('notes:drawing', path.basename(file));
    return src;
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

/** Writes a new file under notes/assets/ with the time as its name. Returns the name. */
function newAsset(prefix: string, ext: string, data: string | Buffer): string {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const d = new Date();
  const name = `${prefix}${stamp(d).replace(' ', '-').replace(':', '')}${String(d.getSeconds()).padStart(2, '0')}`;
  for (let n = 0; ; n++) {
    const file = `${name}${n ? `-${n}` : ''}.${ext}`;
    try {
      fs.writeFileSync(path.join(ASSETS_DIR, file), data, { flag: 'wx' });
      return file;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

function rename(id: unknown, p: unknown): string {
  if (!known(id) || id === TODO_ID) throw new Error('The Todo note cannot be renamed.');
  const to = toId(p);
  if (to === id) return id;
  const dst = fileOf(to);
  // A change of letter case only is the same file on Windows, so it does not exist "already".
  if (to.toLowerCase() !== id.toLowerCase() && fs.existsSync(dst)) throw new Error(`A note named "${noteName(to)}" already exists there.`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  load(id);
  const text = notes.get(id)?.text ?? '';
  const moved = relink(text, id, to);
  fs.renameSync(fileOf(id), dst);
  try {
    if (moved !== text) write(to, moved);
  } catch (err) {
    fs.renameSync(dst, fileOf(id)); // the links are not changed, so the note stays where they work
    throw err;
  }
  moveVersions(id, to);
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
  try {
    write(id, text);
  } catch (err) {
    return void sender.send('notes:save-failed', id, base, (err as Error).message); // the window keeps the text and retries
  }
  load(id, true);
  flush();
}

/** Keeps the line ends the file has. */
function write(id: string, text: string): void {
  const file = fileOf(id);
  fs.writeFileSync(file, read(file)?.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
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

/** Rereads one note. Tells the windows only when the content changed, so their own saves do not echo back. `own`: Duski just wrote it. */
function load(id: string, own = false): void {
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
  const tags = tagsOf(text);
  if (old && old.text !== text) keepVersion(id, old, text, !own);
  notes.set(id, { text, mtime, tags, todos });
  if (!old || old.tags.join() !== tags.join()) listDirty = true;
  if (old && old.text !== text) broadcast('notes:file', id, text);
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
    .map(([id, n]) => ({ id, name: noteName(id), folder: id === TODO_ID ? '' : id.slice(6, id.lastIndexOf('/')), mtime: n.mtime, tags: n.tags }))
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
  const q = parseQuery(query);
  if (!q.words.length && !q.tags.length) return [];
  const infos = list();
  const all = new Set(infos.flatMap((n) => n.tags.map((t) => t.toLowerCase())));
  // '#work' means that tag and the ones under it (#work/clients). While it is not a whole tag yet, any tag that starts with it.
  const hasTag = (n: NoteInfo, t: string) => n.tags.some((x) => ((x = x.toLowerCase()), all.has(t) ? x === t || x.startsWith(`${t}/`) : x.startsWith(t)));
  const found: { hit: SearchHit; rank: number; mtime: number }[] = [];
  for (const n of infos) {
    const { text } = notes.get(n.id)!;
    const name = n.name.toLowerCase();
    const title = `${n.folder}/${n.name}`.toLowerCase();
    const lower = text.toLowerCase();
    if (!q.words.every((w) => title.includes(w) || lower.includes(w)) || !q.tags.every((t) => hasTag(n, t))) continue;
    const lines = text.split('\n').flatMap((l, line) => {
      const at = matches(l, q);
      return at.length ? [{ line, text: snippet(l, at[0][0]), score: new Set(at.map(([a, b]) => l.slice(a, b).toLowerCase())).size }] : [];
    });
    const best = [...lines].sort((a, b) => b.score - a.score || a.line - b.line).slice(0, 3).sort((a, b) => a.line - b.line);
    const whole = q.words.join(' ');
    const rank = !whole ? 3 : name === whole ? 0 : name.startsWith(whole) ? 1 : q.words.every((w) => name.includes(w)) ? 2 : 3;
    found.push({ hit: { id: n.id, inTitle: q.words.some((w) => title.includes(w)), lines: best.map(({ line, text }) => ({ line, text })), more: lines.length - best.length }, rank, mtime: n.mtime });
  }
  return found.sort((a, b) => a.rank - b.rank || b.mtime - a.mtime).slice(0, 50).map((f) => f.hit);
}

/** At most 160 characters of a line, with the match inside. */
function snippet(line: string, at: number): string {
  const from = at > 30 ? at - 20 : 0; // the sidebar is narrow: the match must be in the first lines
  const text = line.slice(from, from + 160).trim();
  return (from ? '…' : '') + text + (from + 160 < line.length ? '…' : '');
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

/** The prompt for a slash command: only what the user picked, so a question without note text says nothing about the note. */
function askPrompt(req: AskRequest): string | null {
  if (typeof req?.input !== 'string' || typeof req.title !== 'string') return null;
  const typed = String(req.question ?? '').trim();
  const input = req.input.trim();
  if (!typed && !input) return null;
  let task: string;
  if (req.command === 'ask') task = typed;
  else if (Object.hasOwn(INSTRUCTIONS, req.command)) task = INSTRUCTIONS[req.command] + (typed && `\n\n${typed}`);
  else return null;
  if (!task) return null;
  const from = input && `\n\nUse this text from my note "${req.title}":\n\n<text>\n${input}\n</text>`;
  return `${task}${from}\n\nThe reply goes into my note as it is. Do not create or change files.`;
}

/** A slash command: runs claude on the text and streams the whole reply so far to the sender. */
function ask(sender: WebContents, reqId: string, req: AskRequest): void {
  const key = `${sender.id}/${reqId}`;
  const send = (e: NoteAskEvent) => !sender.isDestroyed() && sender.send('notes:ask-event', reqId, e);
  const prompt = askPrompt(req);
  if (!prompt) return void send({ kind: 'error', message: 'This command is not valid.' });
  runs.get(key)?.cancel();
  const cfg = getConfig();
  let text = '';
  let resultError = '';
  const run: ClaudeRun = runClaude({
    claudePath: cfg.claudePath,
    cwd: AGENT_HOME,
    prompt,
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
