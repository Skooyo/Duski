import type { NoteInfo, SearchHit } from '../../shared/notes';

// Ctrl+P: jump to a note by name or folder, then by a line inside it.

type Item = { id: string; line?: number; name: string; sub: string };

const dialog = document.getElementById('switcher') as HTMLDialogElement;
const input = document.getElementById('sw-input') as HTMLInputElement;
const listEl = document.getElementById('sw-list') as HTMLElement;

let notes: NoteInfo[] = [];
let go: (id: string, line?: number) => void = () => {};
let items: Item[] = [];
let hits: SearchHit[] = [];
let active = 0;
let timer: number | undefined;
let returnTo: HTMLElement | null = null;

input.addEventListener('input', () => {
  hits = [];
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
  hits = [];
  render();
  dialog.showModal();
  input.focus();
}

function render(): void {
  const q = input.value.trim().toLowerCase();
  items = [
    ...notes.filter((n) => `${n.folder}/${n.name}`.toLowerCase().includes(q)).map((n) => ({ id: n.id, name: n.name, sub: n.folder })),
    ...hits.map((h) => ({ id: h.id, line: h.line, name: notes.find((n) => n.id === h.id)?.name ?? h.id, sub: h.text.trim() })),
  ];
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
      o.firstChild!.textContent = it.name;
      o.lastChild!.textContent = it.line === undefined ? it.sub : `Line ${it.line + 1}: ${it.sub}`;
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
