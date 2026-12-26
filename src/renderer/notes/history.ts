import { errText } from './sidebar';

// Older versions of a note: pick a time on the left, see on the right what a restore would change.

const dialog = document.getElementById('history') as HTMLDialogElement;
const list = dialog.querySelector('ul')!;
const diffEl = dialog.querySelector<HTMLElement>('.h-diff')!;
const summary = dialog.querySelector<HTMLElement>('.h-summary')!;
const title = dialog.querySelector<HTMLElement>('h2')!;
const restoreBtn = dialog.querySelector<HTMLButtonElement>('#h-restore')!;
const MAX_CELLS = 4_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

let id = '';
let now = '';
let picked: number | null = null;
let onRestored: (at: string) => void = () => {};

export async function openHistory(noteId: string, name: string, restored: (at: string) => void): Promise<void> {
  const [times, text] = await Promise.all([window.duski.invoke<number[]>('notes:history', noteId), window.duski.invoke<string | null>('notes:read', noteId)]);
  if (dialog.open) return;
  id = noteId;
  now = text ?? '';
  onRestored = restored;
  title.textContent = `History of ${name}`;
  picked = null;
  restoreBtn.disabled = true;
  diffEl.replaceChildren();
  summary.textContent = times.length ? '' : 'No older versions yet. Duski keeps one while you edit, about every 10 minutes, and before each change by the chat agent.';
  list.replaceChildren(
    ...times.map((at) => {
      const li = document.createElement('li');
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: when(at) });
      b.dataset.at = String(at);
      li.append(b);
      return li;
    }),
  );
  dialog.showModal();
  if (times.length) {
    list.querySelector('button')!.focus();
    await show(times[0]);
  }
}

async function show(at: number): Promise<void> {
  picked = at;
  list.querySelectorAll('button').forEach((b) => (Number(b.dataset.at) === at ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
  const old = await window.duski.invoke<string | null>('notes:version', id, at);
  if (picked !== at) return; // another one was picked meanwhile
  if (old === null) return void (summary.textContent = 'This version is gone.');
  const lines = compare(now.split('\n'), old.split('\n'));
  const back = lines.filter((l) => l.kind === 'back').length;
  const gone = lines.filter((l) => l.kind === 'gone').length;
  restoreBtn.disabled = !back && !gone;
  const n = (k: number) => `${k} line${k === 1 ? '' : 's'}`;
  summary.textContent = back || gone ? `Restore brings back ${n(back)} and removes ${n(gone)}.` : 'This version is the same as the note now.';
  const SIGN = { same: ' ', back: '+', gone: '−' };
  const SAY = { same: '', back: 'Comes back: ', gone: 'Goes away: ' };
  diffEl.replaceChildren(
    ...lines.map((l) => {
      const p = document.createElement('p');
      p.className = `h-${l.kind}`;
      p.innerHTML = '<span aria-hidden="true"></span><span class="n-sr"></span><span></span>';
      p.children[0].textContent = SIGN[l.kind];
      p.children[1].textContent = SAY[l.kind];
      p.children[2].textContent = l.text || ' ';
      return p;
    }),
  );
  diffEl.scrollTop = Math.max(0, (diffEl.querySelector<HTMLElement>('.h-back, .h-gone')?.offsetTop ?? 0) - 40);
}

interface DiffLine {
  kind: 'same' | 'back' | 'gone';
  text: string;
}

/** `a` is the note now, `b` the old version: the longest common run of lines stays, the rest goes away or comes back. */
function compare(a: string[], b: string[]): DiffLine[] {
  const line = (kind: DiffLine['kind']) => (text: string) => ({ kind, text });
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const [x, y] = [a.slice(s, a.length - e), b.slice(s, b.length - e)];
  const mid: DiffLine[] = [];
  // ponytail: a table of all line pairs. Past 4 million pairs (two versions of 2,000 changed lines) it shows the whole part as replaced.
  if (x.length * y.length > MAX_CELLS) mid.push(...x.map(line('gone')), ...y.map(line('back')));
  else {
    const w = y.length + 1;
    const len = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    let [i, j] = [0, 0];
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) mid.push(line('same')(x[i++])), j++;
      else if (i < x.length && (j === y.length || len[(i + 1) * w + j] >= len[i * w + j + 1])) mid.push(line('gone')(x[i++]));
      else mid.push(line('back')(y[j++]));
    }
  }
  return [...a.slice(0, s).map(line('same')), ...mid, ...a.slice(a.length - e).map(line('same'))];
}

/** "Today 5:00 PM", "Yesterday 9:12 AM", "Sat 3 Oct 9:00 AM". */
function when(at: number): string {
  const d = new Date(at);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY_MS);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : ('numeric' as const);
  const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year });
  return `${day} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

list.addEventListener('click', (e) => {
  const at = (e.target as Element).closest<HTMLElement>('button')?.dataset.at;
  if (at) void show(Number(at));
});
list.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const all = [...list.querySelectorAll('button')];
  const to = all[all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  e.preventDefault();
  if (!to) return;
  to.focus();
  void show(Number(to.dataset.at));
});
restoreBtn.addEventListener('click', async () => {
  if (picked === null) return;
  const at = picked;
  try {
    await window.duski.invoke('notes:restore-version', id, at);
    dialog.close();
    onRestored(when(at));
  } catch (err) {
    summary.textContent = `Could not restore: ${errText(err)}`;
  }
});
dialog.querySelector('#h-close')!.addEventListener('click', () => dialog.close());
