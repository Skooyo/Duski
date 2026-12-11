import { parseWhen, stamp, toDate } from '../../shared/todo';

// ---- reminder panel (typed @, the clock button or the due chip) ----
// A typed field, presets with their day, the next 3 weeks, time chips and an hour picker.
// Every pick sets the reminder and closes the panel. Ported from src/renderer/todo.ts.

export interface ReminderPanelOptions {
  /** What the panel opens next to: the caret after a typed '@', or the button. */
  anchor: DOMRect;
  /** The to-do's reminder now, 'YYYY-MM-DD HH:MM'. */
  due: string | null;
  /** Opened by a typed '@': the caret stays in the text, arrows and Enter pick, any other key closes the panel. */
  typed: boolean;
  /** A 'YYYY-MM-DD HH:MM', or null to remove the reminder. The panel is already closed. */
  onChoose(due: string | null): void;
  /** Closed without a choice. `refocus`: closed with Escape, so focus goes back to the text. */
  onClose(refocus: boolean): void;
}

type Option = { icon: string; color?: string; name: string; when?: string; due?: Date | null; kind?: 'typed' | 'bad' | 'remove' };

const DAY_MS = 24 * 60 * 60 * 1000;
const ICON: Record<string, string> = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  cup: '<path d="M4 8h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M16 9h2a3 3 0 0 1 0 6h-2"/><path d="M8 2v3M12 2v3"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  enter: '<path d="M9 10l-5 5 5 5"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
};
// The color goes in style: a var() in an SVG presentation attribute is not resolved.
const icon = (name: string, color = 'currentColor') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style="color:${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const menu = el('div', '');
menu.id = 'n-remind';
menu.setAttribute('role', 'dialog');
menu.setAttribute('aria-label', 'Reminder');
menu.hidden = true;
const query = Object.assign(document.createElement('input'), { id: 'n-when', placeholder: 'Type a date: fri 3pm, in 2h, 20 nov…', autocomplete: 'off' });
const list = el('div', 'r-list');
const calSec = el('div', 'r-section');
const timeSec = el('div', 'r-section');
const foot = el('div', 'r-foot');
{
  const search = el('div', 'r-search');
  search.innerHTML = icon('search');
  query.setAttribute('role', 'combobox');
  query.setAttribute('aria-label', 'Reminder date and time');
  query.setAttribute('aria-controls', 'n-r-list');
  query.setAttribute('aria-expanded', 'true');
  list.id = 'n-r-list';
  list.setAttribute('role', 'listbox');
  search.append(query);
  menu.append(search, list, calSec, timeSec, foot);
  query.addEventListener('input', () => {
    active = 0;
    paintList();
    positionMenu(menuAnchor);
  });
}
addEventListener('keydown', onMenuKey, true); // capture: the panel gets arrows and Enter before the editor does
addEventListener('mousedown', (e) => cur && !menu.contains(e.target as Node) && close(false));
// Not 'scroll': the editor scrolls the caret into view right after a typed '@'.
addEventListener('wheel', (e) => cur && !menu.contains(e.target as Node) && close(false), { passive: true });
addEventListener('resize', () => close(false));
// Tab out of the panel closes it. No relatedTarget means the window lost focus: keep the panel for when the user comes back.
menu.addEventListener('focusout', (e) => e.relatedTarget && !menu.contains(e.relatedTarget as Node) && close(false));

let cur: ReminderPanelOptions | null = null;
let active = 0; // highlighted option
let menuAnchor = new DOMRect(); // what the panel opened next to; it is placed again when its height changes
let presets: Option[] = [];
let now = new Date(); // the panel's "now": set when it opens, so its days are never stale
let pickDay: Date | null = null; // a day clicked in the calendar
let otherTime = false; // the hour picker is open
let pm = false;
let pickHour: number | null = null; // 1..12 in the hour picker

const today = () => new Date(now.getFullYear(), now.getMonth(), now.getDate());
const dayAt = (plus: number, hour = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + plus, hour);
const hourLabel = (d: Date) => d.toLocaleTimeString([], d.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
const dayLabel = (d: Date) => d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/** "Today 5 PM", "Tomorrow 9:30 AM", "Sat 3 Oct 9 AM". Lowercase after "Overdue, ". */
export function whenLabel(d: Date, lower: boolean): string {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const start = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const names: Record<number, string> = { [-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow' };
  const name = names[Math.round((day - start) / DAY_MS)];
  if (!name) return `${dayLabel(d)} ${hourLabel(d)}`;
  return `${lower ? name.toLowerCase() : name} ${hourLabel(d)}`;
}

/** A time on the picked day. With no day picked: its next occurrence, today or tomorrow. */
function timeAt(hour: number, min: number): Date {
  const d = new Date(pickDay ?? today());
  d.setHours(hour, min, 0, 0);
  if (!pickDay && d <= now) d.setDate(d.getDate() + 1);
  return d;
}

export function openReminderPanel(o: ReminderPanelOptions): void {
  if (cur) close(false);
  if (!menu.isConnected) document.body.append(menu);
  cur = o;
  menuAnchor = o.anchor;
  now = new Date();
  const toSat = (6 - now.getDay() + 7) % 7 || 7;
  const toMon = (8 - now.getDay()) % 7 || 7;
  const inHour = new Date(Math.ceil((now.getTime() + 3_600_000) / 60_000) * 60_000); // rounded up: never fires early
  presets = [
    { icon: 'clock', color: 'var(--n-c2)', name: 'In 1 hour', due: inHour },
    ...(now.getHours() < 20 ? [{ icon: 'moon', color: 'var(--n-c3)', name: 'Tonight', due: dayAt(0, 20) }] : []),
    { icon: 'sun', color: 'var(--n-warn)', name: 'Tomorrow', due: dayAt(1, 9) },
    { icon: 'cup', color: 'var(--n-c6)', name: 'This weekend', due: dayAt(toSat, 10) },
    { icon: 'next', color: 'var(--n-c7)', name: 'Next week', due: dayAt(toMon, 9) },
  ];
  for (const p of presets) p.when = p === presets[0] ? hourLabel(p.due!) : `${p.due!.toLocaleDateString([], { weekday: 'short' })} ${hourLabel(p.due!)}`;
  const due = o.due ? toDate(o.due) : null;
  pickDay = due && due > now ? new Date(due.getFullYear(), due.getMonth(), due.getDate()) : null;
  otherTime = false;
  pm = now.getHours() >= 11;
  pickHour = null;
  query.value = '';
  active = 0;
  paintList();
  paintCal();
  paintTimes();
  paintFoot();
  menu.hidden = false;
  positionMenu(o.anchor);
  if (!o.typed) query.focus(); // opened by a button: type right away. After a typed '@' the caret stays in the text.
}

export function closeReminderPanel(): void {
  close(false);
}

function close(refocus: boolean): void {
  if (!cur) return;
  const was = cur;
  cur = null;
  menu.hidden = true;
  was.onClose(refocus);
}

function choose(due: string | null): void {
  const was = cur;
  cur = null;
  menu.hidden = true;
  was?.onChoose(due);
}

function options(): Option[] {
  const q = query.value.trim().toLowerCase();
  if (!q) return presets;
  if (/^(no( due)? date|none|remove|clear)$/.test(q)) return cur?.due ? [{ icon: 'x', color: 'var(--n-bad)', name: 'Remove reminder', due: null, kind: 'remove' }, ...presets] : presets;
  const d = parseWhen(q, now);
  if (!d) return [{ icon: 'search', name: 'Not understood. Try "fri 3pm".', kind: 'bad' }, ...presets];
  if (d <= now) return [{ icon: 'search', name: `${dayLabel(d)}, ${hourLabel(d)} has passed.`, kind: 'bad' }, ...presets];
  return [{ icon: 'enter', color: 'var(--n-accent)', name: dayLabel(d), when: hourLabel(d), due: d, kind: 'typed' }, ...presets];
}

function pickOption(o: Option | undefined): void {
  if (o && o.kind !== 'bad') choose(o.due ? stamp(o.due) : null);
}

function paintList(): void {
  const opts = options();
  active = Math.min(active, opts.length - 1);
  list.replaceChildren(
    ...opts.map((o, i) => {
      const b = el('button', `r-row${o.kind ? ` ${o.kind}` : ''}${i === active ? ' active' : ''}`) as HTMLButtonElement;
      b.type = 'button';
      b.tabIndex = -1;
      b.id = `n-opt${i}`;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === active));
      b.innerHTML = icon(o.icon, o.color);
      b.append(el('span', 'name', o.name));
      if (o.when) b.append(el('span', 'when', o.when));
      if (o.kind === 'typed') b.append(el('kbd', '', 'Enter'));
      // Only a real move: Chromium also fires mousemove when the list repaints under a still pointer.
      b.addEventListener('mousemove', (e) => (e.movementX || e.movementY) && active !== i && setActive(i));
      b.addEventListener('click', () => pickOption(o));
      return b;
    }),
  );
  query.setAttribute('aria-activedescendant', `n-opt${active}`);
}

function setActive(i: number): void {
  active = i;
  paintList();
}

/** This week and the next two, from Monday. Past days are disabled. The 1st of a month shows the month's name. */
function paintCal(): void {
  const start = today();
  const monday = dayAt(-((now.getDay() + 6) % 7));
  const cells = Array.from({ length: 21 }, (_, n) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n));
  const months = [...new Set(cells.filter((d) => d >= start).map((d) => d.toLocaleDateString([], { month: 'long' })))].join(' – ');
  const head = el('div', 'r-head');
  head.append(el('span', '', 'Pick a day'), el('span', '', months));
  const cal = el('div', 'r-cal');
  for (const w of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) cal.append(el('span', 'wd', w));
  for (const d of cells) {
    const b = el('button', '', d.getDate() === 1 ? d.toLocaleDateString([], { month: 'short' }) : String(d.getDate())) as HTMLButtonElement;
    b.type = 'button';
    b.disabled = d < start;
    b.classList.toggle('today', +d === +start);
    b.classList.toggle('weekend', d.getDay() % 6 === 0);
    b.classList.toggle('on', !!pickDay && +d === +pickDay);
    b.setAttribute('aria-label', d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }));
    b.setAttribute('aria-pressed', String(!!pickDay && +d === +pickDay));
    b.addEventListener('click', () => {
      pickDay = d;
      paintCal();
      paintTimes();
      paintFoot();
      (calSec.querySelector('.on') as HTMLElement | null)?.focus(); // the old button is gone; keep keyboard focus here
    });
    cal.append(b);
  }
  calSec.replaceChildren(head, cal);
}

function paintTimes(): void {
  const head = el('div', 'r-head');
  const chip = (cls: string, text: string, run: () => void) => {
    const b = el('button', cls, text) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };
  if (!otherTime) {
    head.append(el('span', '', pickDay ? 'Then a time' : 'Time'), el('span', '', pickDay ? pickDay.toLocaleDateString([], { weekday: 'long' }) : 'the next one'));
    const row = el('div', 'r-times');
    for (const h of [9, 12, 15, 18, 20]) {
      const d = timeAt(h, 0);
      const b = chip(pickDay ? 'ready' : '', hourLabel(d), () => choose(stamp(d)));
      b.title = whenLabel(d, false);
      b.disabled = d <= now;
      row.append(b);
    }
    row.append(chip('more', 'Other time…', () => setOtherTime(true)));
    return timeSec.replaceChildren(head, row);
  }
  // Hour picker: AM/PM, a 12-hour grid, then the minutes. The minute click sets the reminder.
  head.append(el('span', '', pickHour === null ? 'Pick an hour' : 'Then the minutes'), chip('back', '‹ Back', () => setOtherTime(false)));
  const to24 = (h: number) => (h % 12) + (pm ? 12 : 0);
  const ampm = el('div', 'r-ampm');
  for (const [label, isPm] of [['AM', false], ['PM', true]] as const) {
    const b = chip(pm === isPm ? 'on' : '', label, () => {
      pm = isPm;
      paintTimes();
      paintFoot();
    });
    b.setAttribute('aria-pressed', String(pm === isPm));
    ampm.append(b);
  }
  const hours = el('div', 'r-hours');
  for (const h of [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    const b = chip(pickHour === h ? 'on' : '', String(h), () => {
      pickHour = h;
      paintTimes();
      paintFoot();
      (timeSec.querySelector('.r-mins button:not(:disabled)') as HTMLElement | null)?.focus();
    });
    b.setAttribute('aria-label', `${h} ${pm ? 'PM' : 'AM'}`);
    b.disabled = !!pickDay && timeAt(to24(h), 45) <= now; // all four minutes of this hour have passed on the picked day
    hours.append(b);
  }
  const mins = el('div', 'r-mins');
  for (const m of [0, 15, 30, 45]) {
    const d = pickHour === null ? null : timeAt(to24(pickHour), m);
    const b = chip(d ? 'ready' : '', `:${String(m).padStart(2, '0')}`, () => d && choose(stamp(d)));
    b.disabled = !d || d <= now;
    if (d) b.title = whenLabel(d, false);
    mins.append(b);
  }
  const grid = el('div', 'r-clock');
  grid.append(ampm, hours, mins);
  timeSec.replaceChildren(head, grid);
}

function setOtherTime(on: boolean): void {
  otherTime = on;
  pickHour = null;
  paintTimes();
  paintFoot();
  positionMenu(menuAnchor);
  (timeSec.querySelector(on ? '.r-ampm .on' : '.more') as HTMLElement | null)?.focus();
}

function paintFoot(): void {
  const due = cur?.due ? toDate(cur.due) : null;
  const text = el('span', 'grow');
  const b = el('b', '');
  if (otherTime && pickHour !== null) text.append(b, ' · pick the minutes');
  else if (pickDay) text.append(b, ' · pick a time');
  else if (due) text.append('Now: ', b);
  b.textContent =
    otherTime && pickHour !== null ? `${pickDay ? `${dayLabel(pickDay)}, ` : ''}${pickHour}:__ ${pm ? 'PM' : 'AM'}` : pickDay ? dayLabel(pickDay) : due ? whenLabel(due, false) : '';
  foot.hidden = !b.textContent; // nothing to show: the panel stays short
  foot.replaceChildren(text);
  if (due) {
    const rm = el('button', 'remove', 'Remove') as HTMLButtonElement;
    rm.type = 'button';
    rm.addEventListener('click', () => choose(null));
    foot.append(rm);
  }
}

/** Below the anchor, or above it when there is no room; always inside the window. */
function positionMenu(anchor: DOMRect): void {
  const left = Math.min(anchor.left, innerWidth - menu.offsetWidth - 8);
  let top = anchor.bottom + 4;
  if (top + menu.offsetHeight > innerHeight - 8) top = anchor.top - menu.offsetHeight - 4;
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8))}px`;
}

function onMenuKey(e: KeyboardEvent): void {
  if (!cur) return;
  const target = e.target as HTMLElement;
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (e.key === 'Escape') {
    stop();
    close(true);
  } else if (menu.contains(target) && target !== query) {
    // calendar and time buttons: native Tab, Enter and Space
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    stop();
    const n = options().length;
    setActive((active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
  } else if (e.key === 'Enter') {
    stop();
    pickOption(options()[active]);
  } else if (target !== query && cur.typed && !['Shift', 'Control', 'Alt'].includes(e.key)) {
    close(false); // typing after '@' goes on in the text; the '@' stays as plain text
  }
}
