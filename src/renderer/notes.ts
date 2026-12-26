import { HELP_ID, TODO_ID, noteName, type NoteInfo, type Reminder } from '../shared/notes';
import { relink } from '../shared/relink';
import { parseTodos, toDate } from '../shared/todo';
import { closeDrawing, drawingOpen } from './notes/drawing';
import { draw } from './notes/drawing-link';
import { createEditor, type NoteEditor } from './notes/editor';
import { helpText } from './notes/helper';
import { openHistory } from './notes/history';
import { errText, focusSearch, folderColor, initSidebar, pinned, renderSidebar, setPinned, showUndo } from './notes/sidebar';
import { slash } from './notes/slash';
import { openSwitcher } from './notes/switcher';

// The Notes window, and a pop-out when the URL has ?note=<id>. One note is open at a time. Saving keeps the old Todo
// rule per file: send the whole text with the version it was based on; an outside change wins.

const DAY_MS = 24 * 60 * 60 * 1000;
const popout = new URLSearchParams(location.search).get('note');

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $<HTMLElement>('status');
const alertEl = $<HTMLElement>('alert');
const titleEl = $<HTMLInputElement>('title');
const editorEl = $<HTMLElement>('editor');
const othersEl = $<HTMLElement>('others');
const toggleBtn = $<HTMLButtonElement>('side-toggle');
const pinBtn = $<HTMLButtonElement>('pin');

let notes: NoteInfo[] = [];
let reminders: Reminder[] = [];
let todoText = '';
let openId = '';
let editor: NoteEditor | null = null;
let base: string | null = null; // the open note's file as this window last loaded or saved it
let saveTimer: number | undefined;
let opening = 0; // the latest open() call; an older one that finishes later is dropped
let renaming = false;
let writing = false;
let status: { kind: 'ok' | 'mute' | 'warn' | 'bad'; text: string } = { kind: 'ok', text: 'Saved' };

// ---- status ----

function setStatus(kind: typeof status.kind, text: string): void {
  status = { kind, text };
  paintStatus();
}

function paintStatus(): void {
  const s = writing && status.kind !== 'bad' ? { kind: 'warn', text: 'Duski is writing' } : status;
  statusEl.dataset.kind = s.kind;
  statusEl.lastElementChild!.textContent = s.text;
  // Only problems are read out: "Saving" and "Saved" on each pause would talk over the typing.
  const said = s.kind === 'bad' || (s.kind === 'warn' && !writing) ? s.text : '';
  if (alertEl.textContent !== said) alertEl.textContent = said;
}

// ---- open, save, sync ----

async function open(id: string, line?: number): Promise<void> {
  if (!(await closeDrawing())) return; // it could not save: stay, so the drawing is not lost
  const my = ++opening;
  if (id !== openId || !editor) {
    const text = id === HELP_ID ? helpText() : await window.duski.invoke<string | null>('notes:read', id);
    if (my !== opening) return;
    if (text === null) return id === TODO_ID ? undefined : open(TODO_ID);
    flush();
    mount(id, text);
    if (id === HELP_ID) setStatus('mute', 'Practice page: changes here are not saved');
    else setStatus('ok', 'Saved');
    if (!popout) localStorage.setItem('duski.lastNote', id);
    if (innerWidth < 600 && !popout) showSidebar(false);
    renderSidebar();
    renderOthers();
  }
  if (line !== undefined) editor!.gotoLine(line);
}

function mount(id: string, text: string): void {
  editor?.destroy();
  openId = id;
  const help = id === HELP_ID;
  base = help ? null : text; // null: flush never saves the helper page
  $('chat').hidden = $('popout').hidden = $('draw-btn').hidden = help; // the main process knows no file for it
  if (id === TODO_ID) todoText = text;
  titleEl.value = noteName(id);
  titleEl.readOnly = !!popout || id === TODO_ID || help;
  if (popout) document.title = noteName(id);
  editor = createEditor({
    parent: editorEl,
    noteId: id,
    text,
    onChange: () => {
      if (help) return setStatus('mute', 'Practice page: changes here are not saved');
      setStatus('mute', 'Saving…');
      clearTimeout(saveTimer);
      saveTimer = window.setTimeout(flush, 400);
    },
    onError: (message) => setStatus('bad', message),
    extensions: [slash({ title: () => noteName(openId), onWriting: (on) => ((writing = on), paintStatus()), draw: (view) => void draw(view, id) })],
  });
}

function flush(): void {
  clearTimeout(saveTimer);
  if (!editor || base === null) return;
  const text = editor.getText();
  if (text === base) return void (status.text === 'Saving…' && setStatus('ok', 'Saved')); // typed and taken back: nothing to write
  window.duski.send('notes:save', openId, base, text);
  base = text;
  if (openId === TODO_ID) (todoText = text), renderSidebar();
  if (status.kind === 'mute') setStatus('ok', 'Saved');
}

window.duski.on('notes:file', (id: string, text: string) => {
  if (id === TODO_ID) (todoText = text), renderSidebar();
  if (id !== openId || text === base || !editor) return;
  clearTimeout(saveTimer); // an outside change (chat agent, another window, a hand edit) wins over unsaved keystrokes
  base = text;
  editor.setText(text);
  setStatus('ok', 'Saved');
});
window.duski.on('notes:save-failed', (id: string, failedBase: string, message: string) => {
  if (id === openId) base = failedBase; // the next edit tries again
  setStatus('bad', `Could not save ${noteName(id)}: ${message}. Your text stays here.`);
});
window.duski.on('notes:list', (list: NoteInfo[]) => {
  notes = list;
  if (openId && openId !== HELP_ID && !renaming && !list.some((n) => n.id === openId)) {
    const name = noteName(openId);
    base = null; // nothing to save into a file that is gone
    open(TODO_ID).then(() => setStatus('warn', `${name} was deleted outside Duski.`));
  }
  renderSidebar();
});
window.duski.on('notes:reminders', (list: Reminder[]) => {
  reminders = list;
  renderSidebar();
  renderOthers();
});
window.duski.on('notes:goto', (id: string, line: number) => open(id, line));
addEventListener('beforeunload', flush);

// ---- title (the file name) ----

titleEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') titleEl.blur();
  else if (e.key === 'Escape') (titleEl.value = noteName(openId)), titleEl.blur();
});
titleEl.addEventListener('blur', async () => {
  const name = titleEl.value.trim();
  if (titleEl.readOnly || !name || name === noteName(openId)) return void (titleEl.value = noteName(openId));
  const old = openId;
  const folder = notes.find((n) => n.id === old)?.folder;
  flush();
  renaming = true;
  try {
    const id = await window.duski.invoke<string>('notes:rename', old, folder ? `${folder}/${name}` : name);
    if (openId === old) {
      // The editor keeps the id for its image paths. The main process changed the links in the file the same way.
      const saved = relink(base ?? '', old, id);
      mount(id, relink(editor!.getText(), old, id));
      base = saved; // typed while the file was renamed: the flush saves it
      flush();
    }
    if (pinned().includes(old)) setPinned(pinned().map((p) => (p === old ? id : p)));
    if (!popout) localStorage.setItem('duski.lastNote', id);
    renderSidebar();
  } catch (err) {
    titleEl.value = noteName(openId);
    setStatus('bad', `Could not rename: ${errText(err)}`);
  } finally {
    renaming = false;
  }
});

// ---- top bar ----

pinBtn.addEventListener('click', () => {
  const on = pinBtn.getAttribute('aria-pressed') !== 'true';
  pinBtn.setAttribute('aria-pressed', String(on));
  window.duski.send('notes:pin', on);
});
$('draw-btn').addEventListener('click', () => editor && draw(editor.view, openId));
$('chat').addEventListener('click', () => (flush(), window.duski.send('notes:chat', openId)));
$('popout').addEventListener('click', () => (flush(), window.duski.send('notes:popout', openId)));
toggleBtn.addEventListener('click', () => showSidebar(document.body.classList.contains('side-hidden')));

function showSidebar(on: boolean): void {
  document.body.classList.toggle('side-hidden', !on);
  toggleBtn.setAttribute('aria-expanded', String(on));
  toggleBtn.setAttribute('aria-label', on ? 'Hide sidebar' : 'Show sidebar');
  if (innerWidth >= 600) localStorage.setItem('duski.sidebar', on ? 'shown' : 'hidden'); // the narrow overlay is not a choice to keep
}

addEventListener(
  'keydown',
  (e) => {
    if (!e.ctrlKey || e.altKey || drawingOpen()) return;
    if (e.shiftKey && e.key.toLowerCase() === 'h') showHistory(openId);
    else if (popout) return;
    else if (e.shiftKey && e.key.toLowerCase() === 'f') showSidebar(true), focusSearch();
    else if (e.key === '\\') showSidebar(document.body.classList.contains('side-hidden'));
    else if (e.key.toLowerCase() === 'p') openSwitcher(notes, (id, line) => open(id, line).then(() => line === undefined && editor?.focus()));
    else return;
    e.preventDefault();
    e.stopPropagation();
  },
  true, // before the editor's own keys
);

function showHistory(id: string): void {
  if (id === HELP_ID) return setStatus('mute', 'This page has no history: changes here are not saved');
  if (id === openId) flush();
  openHistory(id, noteName(id), (at) => setStatus('ok', `Restored ${at}. The text from before is in History too.`)).catch((err) =>
    setStatus('bad', `Could not open the history: ${errText(err)}`),
  );
}

// ---- From other notes (Todo only) ----

const othersList = othersEl.querySelector('ul')!;
const othersToggle = othersEl.querySelector('button')!;
othersToggle.addEventListener('click', () => {
  localStorage.setItem('duski.othersCollapsed', othersToggle.getAttribute('aria-expanded') === 'true' ? '1' : '');
  renderOthers();
});
othersList.addEventListener('change', (e) => {
  const r = reminders[Number((e.target as HTMLElement).closest<HTMLElement>('li')?.dataset.i)];
  if (r) window.duski.send('notes:check', r.id, r.line, r.raw, true);
});
othersList.addEventListener('click', (e) => {
  const r = reminders[Number((e.target as HTMLElement).closest<HTMLElement>('.n-source')?.closest('li')?.dataset.i)];
  if (r) open(r.id, r.line);
});

function renderOthers(): void {
  othersEl.hidden = openId !== TODO_ID || !reminders.length;
  if (othersEl.hidden) return;
  reminders.sort((a, b) => a.due.localeCompare(b.due));
  const shut = !!localStorage.getItem('duski.othersCollapsed');
  othersToggle.setAttribute('aria-expanded', String(!shut));
  othersToggle.setAttribute('aria-label', shut ? 'Show reminders from other notes' : 'Hide reminders from other notes');
  othersEl.querySelector('.n-count')!.textContent = `${reminders.length} reminder${reminders.length === 1 ? '' : 's'}`;
  othersList.hidden = shut;
  othersList.replaceChildren(
    ...reminders.map((r, i) => {
      const li = document.createElement('li');
      li.dataset.i = String(i);
      li.innerHTML = `<input type="checkbox" /><span class="n-text"></span><span class="n-chip"></span><span class="n-spacer"></span>
        <button type="button" class="n-source"><span class="n-dot"></span><span></span></button>`;
      li.querySelector('input')!.setAttribute('aria-label', `Done: ${r.text}`);
      li.querySelector('.n-text')!.textContent = r.text;
      const chip = li.querySelector<HTMLElement>('.n-chip')!;
      const d = toDate(r.due);
      if (d) [chip.dataset.kind, chip.textContent] = dueLabel(d);
      else chip.remove();
      const src = li.querySelector<HTMLElement>('.n-source')!;
      const note = notes.find((n) => n.id === r.id);
      (src.firstElementChild as HTMLElement).style.background = note?.folder ? folderColor(notes, note.folder) : 'var(--n-c8)';
      src.lastElementChild!.textContent = noteName(r.id);
      src.setAttribute('aria-label', `Open ${noteName(r.id)} at this to-do`);
      return li;
    }),
  );
}

/** Same rules as the old Todo window: overdue is red, today green, tomorrow amber, later muted. */
function dueLabel(d: Date): [string, string] {
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY_MS);
  if (d.getTime() <= Date.now()) return ['bad', `Overdue, ${whenLabel(d, true)}`];
  return [days === 0 ? 'ok' : days === 1 ? 'warn' : 'mute', whenLabel(d, false)];
}

/** "Today 5:00 PM", "Tomorrow 9:00 AM", "Sat 3 Oct 9:00 AM". Lowercase after "Overdue, ". */
function whenLabel(d: Date, lower: boolean): string {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const names: Record<number, string> = { [-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow' };
  const name = names[Math.round((day - today) / DAY_MS)];
  const clock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (!name) return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${clock}`;
  return `${lower ? name.toLowerCase() : name} ${clock}`;
}

/** Overdue open to-dos in Todo and in "From other notes", for the "N late" on Todo's row. */
function late(): number {
  const now = Date.now();
  const past = (due: string | null) => !!due && (toDate(due)?.getTime() ?? Infinity) <= now;
  return parseTodos(todoText).filter((t) => !t.done && past(t.due)).length + reminders.filter((r) => past(r.due)).length;
}

// ---- start ----

initSidebar({
  notes: () => notes,
  current: () => openId,
  late,
  open: (id, line) => void open(id, line),
  rename: (id) => void open(id).then(() => (titleEl.focus(), titleEl.select())),
  history: showHistory,
  popout: (id) => (id === openId && flush(), window.duski.send('notes:popout', id)),
  trash: async (id) => {
    if (id === openId) await open(TODO_ID);
    try {
      const text = await window.duski.invoke<string>('notes:trash', id);
      showUndo(id, noteName(id), text);
    } catch (err) {
      setStatus('bad', `Could not delete ${noteName(id)}: ${errText(err)}`);
    }
  },
});

if (popout) document.body.classList.add('popout');
else showSidebar(innerWidth >= 600 && localStorage.getItem('duski.sidebar') !== 'hidden');
setInterval(() => (renderSidebar(), renderOthers()), 30_000); // to-dos turn late while the window is open

(async () => {
  [notes, reminders, todoText] = await Promise.all([
    window.duski.invoke<NoteInfo[]>('notes:list'),
    window.duski.invoke<Reminder[]>('notes:reminders'),
    window.duski.invoke<string | null>('notes:read', TODO_ID).then((t) => t ?? ''),
  ]);
  renderSidebar();
  await open(popout ?? localStorage.getItem('duski.lastNote') ?? TODO_ID);
  window.duski.send('notes:ready'); // after the first open, so a toast's 'notes:goto' wins over the last note
})();
