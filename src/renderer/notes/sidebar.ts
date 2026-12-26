import { HELP_ID, TODO_ID, noteName, type NoteInfo, type SearchHit } from '../../shared/notes';
import { matches, parseQuery, type Query } from '../../shared/search';

// The notes list: search, Pinned (Todo first), notes at the notes/ root, then one collapsible group per folder.

export interface Host {
  notes(): NoteInfo[];
  current(): string;
  late(): number;
  open(id: string, line?: number): void;
  rename(id: string): void;
  trash(id: string): void;
  popout(id: string): void;
  history(id: string): void;
}

const ICON = {
  help: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="5.75"/><path d="M6.4 6.4a1.7 1.7 0 1 1 2.3 1.6c-.45.2-.7.55-.7 1v.3" stroke-linecap="round"/><circle cx="8" cy="11.2" r=".2" fill="currentColor"/></svg>',
  todo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="3"/><path d="m5.5 8 2 2 3-4"/></svg>',
  note: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 2.5h5.5L12 5v8.5H4z"/></svg>',
  pin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5"/></svg>',
  more: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>',
};

const list = document.getElementById('list') as HTMLElement;
const search = document.getElementById('search') as HTMLInputElement;
const clearBtn = document.getElementById('search-clear') as HTMLButtonElement;
const found = document.getElementById('found') as HTMLElement;
const tagsEl = document.getElementById('tags') as HTMLElement;
const menu = document.getElementById('more') as HTMLElement;
const newWrap = document.getElementById('new-wrap') as HTMLElement;
const undoBar = document.getElementById('undo') as HTMLElement;

let host: Host;
let hits: SearchHit[] | null = null; // null: no answer for the text in the box yet
let allTags = false;
let searchTimer: number | undefined;
let undoTimer: number | undefined;
let menuFrom: HTMLElement | null = null;

const stored = (key: string): string[] => JSON.parse(localStorage.getItem(key) ?? '[]');
export const pinned = (): string[] => stored('duski.pinned');
export const setPinned = (ids: string[]) => localStorage.setItem('duski.pinned', JSON.stringify(ids));

/** The color of a folder's dot: --n-c1 … --n-c7 by its top-level folder's sorted place, --n-c8 after that. */
export function folderColor(notes: NoteInfo[], folder: string): string {
  const tops = [...new Set(notes.filter((n) => n.folder).map((n) => n.folder.split('/')[0]))].sort((a, b) => a.localeCompare(b));
  const i = tops.indexOf(folder.split('/')[0]);
  return `var(--n-c${i >= 0 && i < 7 ? i + 1 : 8})`;
}

export function errText(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}

export function initSidebar(h: Host): void {
  host = h;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    if (search.value.trim()) searchTimer = window.setTimeout(runSearch, 150);
    else (hits = null), renderSidebar();
  });
  search.addEventListener('focus', runSearch); // the notes can have changed since the last search
  search.addEventListener('keydown', (e) => {
    const first = list.querySelector<HTMLElement>('.n-hit');
    if (e.key === 'Escape' && search.value) setSearch('');
    else if (e.key === 'ArrowDown' && first) first.focus();
    else if (e.key === 'Enter' && first) first.click();
    else return;
    e.preventDefault();
  });
  list.addEventListener('keydown', (e) => {
    const rows = [...list.querySelectorAll<HTMLElement>('.n-hit')];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    if (e.key === 'ArrowDown') rows[Math.min(i + 1, rows.length - 1)].focus();
    else if (e.key === 'ArrowUp') (rows[i - 1] ?? search).focus();
    else if (e.key === 'Escape') setSearch(''), search.focus();
    else return;
    e.preventDefault();
  });
  clearBtn.addEventListener('click', () => (setSearch(''), search.focus()));
  tagsEl.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.tag === undefined) (allTags = !allTags), renderTags();
    else setSearch(b.getAttribute('aria-pressed') === 'true' ? '' : `#${b.dataset.tag}`);
  });
  list.addEventListener('click', onListClick);
  menu.addEventListener('keydown', onMenuKey);
  menu.addEventListener('focusout', (e) => e.relatedTarget && !menu.contains(e.relatedTarget as Node) && closeMenu(false));
  addEventListener('mousedown', (e) => !menu.hidden && !menu.contains(e.target as Node) && closeMenu(false));
  showNewButton();
}

function setSearch(text: string): void {
  search.value = text;
  clearTimeout(searchTimer);
  if (text) return void runSearch();
  hits = null;
  renderSidebar();
}

async function runSearch(): Promise<void> {
  const q = search.value.trim();
  if (!q) return;
  const answer = await window.duski.invoke<SearchHit[]>('notes:search', q);
  if (search.value.trim() === q) (hits = answer), renderSidebar();
}

export function focusSearch(): void {
  search.focus();
  search.select();
}

/** Writes `text` with the words of the search marked. */
export function mark(el: Element, text: string, q: Query): void {
  let at = 0;
  el.replaceChildren();
  for (const [from, to] of matches(text, q)) {
    el.append(text.slice(at, from), Object.assign(document.createElement('mark'), { textContent: text.slice(from, to) }));
    at = to;
  }
  el.append(text.slice(at));
}

const TAGS_SHOWN = 8;

/** The tags of all notes as filters, the most used first. */
function renderTags(): void {
  const count = new Map<string, { tag: string; n: number }>();
  for (const { tags } of host.notes())
    for (const tag of tags) {
      const c = count.get(tag.toLowerCase());
      if (c) c.n++;
      else count.set(tag.toLowerCase(), { tag, n: 1 });
    }
  const on = parseQuery(search.value).tags;
  const all = [...count.values()].sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));
  const shown = allTags ? all : all.filter((t, i) => i < TAGS_SHOWN || on.includes(t.tag.toLowerCase()));
  const focused = tagsEl.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.tag : null;
  tagsEl.hidden = !all.length;
  tagsEl.replaceChildren(
    ...shown.map(({ tag, n }) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'n-tag', textContent: `#${tag}`, title: `${n} note${n === 1 ? '' : 's'}` });
      b.dataset.tag = tag;
      b.setAttribute('aria-pressed', String(on.includes(tag.toLowerCase())));
      return b;
    }),
  );
  if (all.length > TAGS_SHOWN) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'n-tag n-tag-more', textContent: allTags ? 'Fewer' : `${all.length - shown.length} more` });
    b.setAttribute('aria-expanded', String(allTags));
    tagsEl.append(b);
  }
  if (focused !== null) [...tagsEl.querySelectorAll('button')].find((b) => b.dataset.tag === focused)?.focus();
}

/** One note per block: its title and folder, then its matching lines. A title opens the note, a line opens it there. */
function renderHits(): void {
  const q = parseQuery(search.value);
  const notes = host.notes();
  const help = q.words.length && !q.tags.length && q.words.every((w) => noteName(HELP_ID).toLowerCase().includes(w));
  const all: SearchHit[] = [...hits!, ...(help ? [{ id: HELP_ID, inTitle: true, lines: [], more: 0 }] : [])];
  found.textContent = all.length ? `${all.length === 50 ? 'First 50' : all.length} note${all.length === 1 ? '' : 's'}` : 'Nothing found. Try fewer or shorter words.';
  list.replaceChildren(
    ...all.map((h) => {
      const sec = document.createElement('section');
      sec.className = 'n-found';
      const open = button('n-hit n-hit-title', `hit:${h.id}`);
      open.dataset.open = h.id;
      if (h.id === host.current()) open.setAttribute('aria-current', 'page');
      open.innerHTML = '<span></span><span class="n-hit-text"></span>';
      mark(open.children[0], noteName(h.id), q);
      mark(open.children[1], notes.find((n) => n.id === h.id)?.folder ?? '', q);
      sec.append(open);
      for (const l of h.lines) {
        const b = button('n-hit n-hit-line', `hit:${h.id}:${l.line}`);
        b.dataset.open = h.id;
        b.dataset.line = String(l.line);
        mark(b.appendChild(document.createElement('span')), l.text, q);
        sec.append(b);
      }
      if (h.more) sec.append(Object.assign(document.createElement('p'), { className: 'n-hit-more', textContent: `${h.more} more line${h.more === 1 ? '' : 's'}` }));
      return sec;
    }),
  );
}

export function renderSidebar(): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset.key; // kept across the rebuild
  const notes = host.notes();
  const q = search.value.trim();
  clearBtn.hidden = !q;
  renderTags();
  found.hidden = !q || !hits;
  if (q) {
    if (hits) renderHits(); // else the list stays as it is until the answer comes
    if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    return;
  }
  const pins = pinned();
  const collapsed = stored('duski.collapsed');
  const parts: HTMLElement[] = [];

  const top = notes.filter((n) => n.id === TODO_ID || pins.includes(n.id));
  top.sort((a, b) => (a.id === TODO_ID ? -1 : b.id === TODO_ID ? 1 : a.name.localeCompare(b.name)));
  const helper: NoteInfo = { id: HELP_ID, name: noteName(HELP_ID), folder: '', mtime: 0, tags: [] };
  top.splice(top[0]?.id === TODO_ID ? 1 : 0, 0, helper); // always right under Todo
  if (top.length) parts.push(group(null, 'Pinned', top));
  const rest = notes.filter((n) => n.id !== TODO_ID && !pins.includes(n.id)).sort((a, b) => a.name.localeCompare(b.name));
  const root = rest.filter((n) => !n.folder);
  if (root.length) parts.push(group(null, 'Notes', root));
  const folders = [...new Set(rest.map((n) => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  for (const f of folders) parts.push(group(f, f, rest.filter((n) => n.folder === f), collapsed.includes(f)));

  if (notes.length <= 1) parts.push(note('Your notes show up here. Press New note to write one.'));
  list.replaceChildren(...parts);
  if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function note(text: string): HTMLElement {
  return Object.assign(document.createElement('p'), { className: 'n-empty', textContent: text });
}

function button(cls: string, key: string): HTMLButtonElement {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: cls });
  b.dataset.key = key;
  return b;
}

/** `folder` null: a group without a folder header (Pinned, root notes). */
function group(folder: string | null, label: string, notes: NoteInfo[], closed = false): HTMLElement {
  const sec = document.createElement('section');
  sec.className = 'n-group';
  const ul = document.createElement('ul');
  ul.setAttribute('aria-label', label);
  if (folder !== null) {
    const head = button('n-group-head n-folder', `group:${folder}`);
    head.setAttribute('aria-expanded', String(!closed));
    head.innerHTML = `<span class="n-dot"></span><span></span>${ICON.chevron}`;
    (head.firstChild as HTMLElement).style.background = folderColor(host.notes(), folder);
    head.children[1].textContent = label;
    head.dataset.folder = folder;
    sec.append(head);
    ul.hidden = closed;
  }
  for (const n of notes) ul.append(row(n, folder !== null));
  sec.append(ul);
  return sec;
}

function row(n: NoteInfo, inFolder: boolean): HTMLElement {
  const li = document.createElement('li');
  li.className = 'n-row' + (inFolder ? ' n-indent' : '');
  const open = button('n-open', `open:${n.id}`);
  open.dataset.open = n.id;
  if (n.id === host.current()) open.setAttribute('aria-current', 'page');
  if (!inFolder) open.innerHTML = n.id === TODO_ID ? ICON.todo : n.id === HELP_ID ? ICON.help : pinned().includes(n.id) ? ICON.pin : ICON.note;
  open.append(Object.assign(document.createElement('span'), { className: 'n-name', textContent: n.name }));
  if (n.folder && !inFolder) open.title = `${n.folder}/${n.name}`;
  const late = n.id === TODO_ID ? host.late() : 0;
  if (late) open.append(Object.assign(document.createElement('span'), { className: 'n-late', textContent: `${late} late` }));
  const more = button('n-more', `more:${n.id}`);
  more.dataset.more = n.id;
  more.innerHTML = ICON.more;
  more.setAttribute('aria-label', `More for ${n.name}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  li.append(open);
  if (n.id !== HELP_ID) li.append(more); // the helper is built in: nothing to rename, pin, pop out or delete
  return li;
}

function onListClick(e: MouseEvent): void {
  const t = (e.target as HTMLElement).closest<HTMLElement>('button');
  if (!t) return;
  if (t.dataset.open) host.open(t.dataset.open, t.dataset.line ? Number(t.dataset.line) : undefined);
  else if (t.dataset.more) openMenu(t, t.dataset.more);
  else if (t.dataset.folder !== undefined) {
    const f = t.dataset.folder;
    const c = stored('duski.collapsed');
    localStorage.setItem('duski.collapsed', JSON.stringify(c.includes(f) ? c.filter((x) => x !== f) : [...c, f]));
    renderSidebar();
  }
}

// ---- the More menu ----

function openMenu(from: HTMLElement, id: string): void {
  closeMenu(false);
  const isPinned = pinned().includes(id);
  const items: [string, () => void][] =
    id === TODO_ID
      ? [['History', () => host.history(id)], ['Pop out', () => host.popout(id)]]
      : [
          ['Rename', () => host.rename(id)],
          [isPinned ? 'Unpin' : 'Pin', () => (setPinned(isPinned ? pinned().filter((x) => x !== id) : [...pinned(), id]), renderSidebar())],
          ['History', () => host.history(id)],
          ['Pop out', () => host.popout(id)],
          ['Delete', () => host.trash(id)],
        ];
  menu.replaceChildren(
    ...items.map(([label, act]) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      b.setAttribute('role', 'menuitem');
      if (label === 'Delete') b.className = 'n-bad';
      b.addEventListener('click', () => (closeMenu(label === 'Pin' || label === 'Unpin'), act()));
      return b;
    }),
  );
  menu.setAttribute('aria-label', `${host.notes().find((n) => n.id === id)?.name ?? ''} actions`);
  menu.hidden = false;
  const r = from.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${r.bottom + menu.offsetHeight + 4 < innerHeight ? r.bottom + 4 : r.top - menu.offsetHeight - 4}px`;
  from.setAttribute('aria-expanded', 'true');
  menuFrom = from;
  (menu.firstElementChild as HTMLElement).focus();
}

/** `refocus`: put focus back on the ⋯ button (Escape, or an action that keeps the row). */
function closeMenu(refocus: boolean): void {
  if (menu.hidden) return;
  menu.hidden = true;
  menuFrom?.setAttribute('aria-expanded', 'false');
  const key = menuFrom?.dataset.key;
  if (refocus && key) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  menuFrom = null;
}

function onMenuKey(e: KeyboardEvent): void {
  const items = [...menu.querySelectorAll<HTMLElement>('[role=menuitem]')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  else if (e.key === 'Home' || e.key === 'End') items[e.key === 'Home' ? 0 : items.length - 1].focus();
  else if (e.key === 'Escape') closeMenu(true);
  else return;
  e.preventDefault();
}

// ---- New note and the delete undo ----

function showNewButton(): void {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'n-btn n-new', id: 'new' });
  b.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>New note';
  b.addEventListener('click', showNewField);
  newWrap.replaceChildren(b);
}

function showNewField(): void {
  newWrap.innerHTML = `<label class="n-field"><span class="n-sr">New note name</span>
    <input type="text" placeholder="Name or Folder/Name" aria-describedby="new-error" /></label>
    <div class="n-new-acts"><button type="button" class="n-btn n-accent">Create</button><button type="button" class="n-btn">Cancel</button></div>
    <p id="new-error" class="n-field-error" aria-live="polite"></p>`;
  const input = newWrap.querySelector('input')!;
  const error = newWrap.querySelector('p')!;
  input.focus();
  const cancel = () => (showNewButton(), document.getElementById('new')!.focus());
  const create = async () => {
    if (!input.value.trim()) return void ((error.textContent = 'Type a name first.'), input.focus());
    try {
      const id = await window.duski.invoke<string>('notes:create', input.value.trim().replace(/\.md$/i, ''));
      showNewButton();
      host.open(id, 0); // a line puts the caret in the new note, ready to type
    } catch (err) {
      error.textContent = errText(err);
      input.focus();
    }
  };
  const [ok, no] = newWrap.querySelectorAll('button');
  ok.addEventListener('click', create);
  no.addEventListener('click', cancel);
  input.addEventListener('keydown', (e) => (e.key === 'Escape' ? cancel() : e.key === 'Enter' && void create()));
  input.addEventListener('blur', () => setTimeout(() => !newWrap.contains(document.activeElement) && !input.value.trim() && showNewButton()));
}

export function showUndo(id: string, name: string, text: string): void {
  clearTimeout(undoTimer);
  undoBar.innerHTML = '<span></span><button type="button" class="n-btn">Undo</button>';
  undoBar.firstChild!.textContent = `Deleted "${name}".`;
  undoBar.querySelector('button')!.addEventListener('click', () => {
    undoBar.hidden = true;
    window.duski.invoke('notes:restore', id, text);
  });
  undoBar.hidden = false;
  // Stays while the pointer or the focus is on it, so nobody has to race the timer.
  const arm = () => void (undoTimer = window.setTimeout(() => (undoBar.matches(':hover, :focus-within') ? arm() : (undoBar.hidden = true)), 10_000));
  arm();
}
