import { HELP_ID, TODO_ID, noteName, type NoteInfo, type SearchHit } from '../../shared/notes';

// The notes list: search, Pinned (Todo first), notes at the notes/ root, then one collapsible group per folder.

export interface Host {
  notes(): NoteInfo[];
  current(): string;
  late(): number;
  open(id: string, line?: number): void;
  rename(id: string): void;
  trash(id: string): void;
  popout(id: string): void;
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
const menu = document.getElementById('more') as HTMLElement;
const newWrap = document.getElementById('new-wrap') as HTMLElement;
const undoBar = document.getElementById('undo') as HTMLElement;

let host: Host;
let hits: SearchHit[] = [];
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
    const q = search.value.trim();
    if (!q) hits = [];
    renderSidebar();
    if (q)
      searchTimer = window.setTimeout(async () => {
        const found = await window.duski.invoke<SearchHit[]>('notes:search', q);
        if (search.value.trim() === q) (hits = found), renderSidebar();
      }, 150);
  });
  search.addEventListener('keydown', (e) => e.key === 'Escape' && search.value && ((search.value = ''), search.dispatchEvent(new Event('input'))));
  list.addEventListener('click', onListClick);
  menu.addEventListener('keydown', onMenuKey);
  menu.addEventListener('focusout', (e) => e.relatedTarget && !menu.contains(e.relatedTarget as Node) && closeMenu(false));
  addEventListener('mousedown', (e) => !menu.hidden && !menu.contains(e.target as Node) && closeMenu(false));
  showNewButton();
}

export function renderSidebar(): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset.key; // kept across the rebuild
  const notes = host.notes();
  const q = search.value.trim().toLowerCase();
  const match = (n: NoteInfo) => !q || n.name.toLowerCase().includes(q);
  const pins = pinned();
  const collapsed = stored('duski.collapsed');
  const parts: HTMLElement[] = [];

  const top = notes.filter((n) => (n.id === TODO_ID || pins.includes(n.id)) && match(n));
  top.sort((a, b) => (a.id === TODO_ID ? -1 : b.id === TODO_ID ? 1 : a.name.localeCompare(b.name)));
  const helper: NoteInfo = { id: HELP_ID, name: noteName(HELP_ID), folder: '', mtime: 0 };
  if (match(helper)) top.splice(top[0]?.id === TODO_ID ? 1 : 0, 0, helper); // always right under Todo
  if (top.length) parts.push(group(null, 'Pinned', top));
  const rest = notes.filter((n) => n.id !== TODO_ID && !pins.includes(n.id) && match(n)).sort((a, b) => a.name.localeCompare(b.name));
  const root = rest.filter((n) => !n.folder);
  if (root.length) parts.push(group(null, 'Notes', root));
  const folders = [...new Set(rest.map((n) => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  for (const f of folders) parts.push(group(f, f, rest.filter((n) => n.folder === f), !q && collapsed.includes(f)));

  if (notes.length <= 1 && !q) parts.push(note('Your notes show up here. Press New note to write one.'));
  else if (q && !parts.length && !hits.length) parts.push(note('No note has that name.'));
  if (hits.length) {
    const h = document.createElement('section');
    h.className = 'n-group';
    h.innerHTML = '<h2 class="n-group-head">In notes</h2><ul></ul>';
    for (const hit of hits) {
      const li = document.createElement('li');
      const b = button('n-hit', `hit:${hit.id}:${hit.line}`);
      b.dataset.open = hit.id;
      b.dataset.line = String(hit.line);
      b.innerHTML = '<span class="n-hit-name"></span><span class="n-hit-text"></span>';
      b.firstChild!.textContent = notes.find((n) => n.id === hit.id)?.name ?? hit.id;
      b.lastChild!.textContent = hit.text.trim();
      li.append(b);
      h.lastElementChild!.append(li);
    }
    parts.push(h);
  }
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
      ? [['Pop out', () => host.popout(id)]]
      : [
          ['Rename', () => host.rename(id)],
          [isPinned ? 'Unpin' : 'Pin', () => (setPinned(isPinned ? pinned().filter((x) => x !== id) : [...pinned(), id]), renderSidebar())],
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
    <p id="new-error" class="n-field-error" aria-live="polite"></p>`;
  const input = newWrap.querySelector('input')!;
  const error = newWrap.querySelector('p')!;
  input.focus();
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') return showNewButton(), document.getElementById('new')!.focus();
    if (e.key !== 'Enter' || !input.value.trim()) return;
    try {
      const id = await window.duski.invoke<string>('notes:create', input.value.trim().replace(/\.md$/i, ''));
      showNewButton();
      host.open(id, 0); // a line puts the caret in the new note, ready to type
    } catch (err) {
      error.textContent = errText(err);
    }
  });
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
  undoTimer = window.setTimeout(() => (undoBar.hidden = true), 6000);
}
