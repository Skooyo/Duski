import type { NoteInfo, SearchHit } from '../../shared/notes';
import { parseQuery } from '../../shared/search';
import { mark } from './sidebar';

// Ctrl+P: jump to a note by name or folder, then by a line inside it.

type Item = { id: string; line?: number; name: string; sub: string };

const dialog = document.getElementById('switcher') as HTMLDialogElement;
const input = document.getElementById('sw-input') as HTMLInputElement;
const listEl = document.getElementById('sw-list') as HTMLElement;

let notes: NoteInfo[] = [];
let go: (id: string, line?: number) => void = () => {};
let items: Item[] = [];
let hits: SearchHit[] | null = null; // null: no answer yet
let active = 0;
let timer: number | undefined;
let returnTo: HTMLElement | null = null;

input.addEventListener('input', () => {
  hits = null;
  render();
  clearTimeout(timer);
  const q = input.value.trim();
  if (q)
    timer = window.setTimeout(async () => {
      const found = await window.duski.invoke<SearchHit[]>('notes:search', q);
      if (input.value.trim() === q) (hits = found), render();
    }, 150);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (items.length) active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    render();
  } else if (e.key === 'Enter') pick(active);
  else return;
  e.preventDefault();
});
listEl.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
listEl.addEventListener('click', (e) => {
  const i = Number((e.target as HTMLElement).closest<HTMLElement>('[role=option]')?.dataset.i);
  if (!Number.isNaN(i)) pick(i);
});
dialog.addEventListener('click', (e) => e.target === dialog && dialog.close()); // a click on the backdrop
dialog.addEventListener('close', () => returnTo?.focus());

export function openSwitcher(all: NoteInfo[], open: (id: string, line?: number) => void): void {
  if (dialog.open) return;
  notes = all;
  go = open;
  returnTo = document.activeElement as HTMLElement | null;
  input.value = '';
  hits = null;
  render();
  dialog.showModal();
  input.focus();
}

function render(): void {
  const q = input.value.trim().toLowerCase();
  const query = parseQuery(q);
  const info = (id: string) => notes.find((n) => n.id === id);
  items = hits
    ? hits.flatMap((h) => {
        const name = info(h.id)?.name ?? h.id;
        const lines = h.lines.map((l) => ({ id: h.id, line: l.line, name, sub: l.text }));
        return h.inTitle || !lines.length ? [{ id: h.id, name, sub: info(h.id)?.folder ?? '' }, ...lines] : lines;
      })
    : notes.filter((n) => `${n.folder}/${n.name}`.toLowerCase().includes(q)).map((n) => ({ id: n.id, name: n.name, sub: n.folder }));
  active = Math.min(active, Math.max(0, items.length - 1));
  if (!q) active = 0;
  listEl.replaceChildren(
    ...items.map((it, i) => {
      const o = document.createElement('li');
      o.id = `sw-${i}`;
      o.dataset.i = String(i);
      o.setAttribute('role', 'option');
      o.setAttribute('aria-selected', String(i === active));
      o.innerHTML = '<span class="n-sw-name"></span><span class="n-sw-sub"></span>';
      mark(o.children[0], it.name, query);
      mark(o.children[1], it.sub, query);
      return o;
    }),
  );
  if (!items.length) listEl.innerHTML = '<li class="n-empty" role="presentation">No note matches</li>';
  input.setAttribute('aria-activedescendant', items.length ? `sw-${active}` : '');
  listEl.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
}

function pick(i: number): void {
  const it = items[i];
  if (!it) return;
  returnTo = null; // the note takes the focus
  dialog.close();
  go(it.id, it.line);
}
