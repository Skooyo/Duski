import { COLORS, FONT, LINE_HEIGHT, STYLE, TEXT_PX, WIDTHS, fromSvg, markup, moved, pathOf, toSvg, type Color, type LineKind, type Shape, type Size } from './drawing-model';
import { errText } from './sidebar';

// The drawing window: a dialog over the note. Like a note, a drawing saves by itself after each change; Done only closes it.
// Every tool also works from the keyboard (Enter adds a shape, arrows move it), except the pen: a free stroke needs a pointer.

type Tool = 'select' | 'pen' | LineKind | 'text' | 'eraser';

const TOOLS: { id: Tool; name: string; key: string; hint: string; icon: string }[] = [
  { id: 'pen', name: 'Pen', key: 'p', hint: 'Drag to draw.', icon: '<path d="m3 13 .8-3L11 2.8 13.2 5 6 12.2z"/>' },
  { id: 'line', name: 'Line', key: 'l', hint: 'Drag to draw a line, or press Enter to add one.', icon: '<path d="M3 13 13 3"/>' },
  { id: 'arrow', name: 'Arrow', key: 'a', hint: 'Drag to draw an arrow, or press Enter to add one.', icon: '<path d="M3 13 13 3M7 3h6v6"/>' },
  { id: 'box', name: 'Box', key: 'b', hint: 'Drag to draw a box, or press Enter to add one.', icon: '<rect x="2.5" y="3.5" width="11" height="9" rx="1"/>' },
  { id: 'oval', name: 'Oval', key: 'o', hint: 'Drag to draw an oval, or press Enter to add one.', icon: '<ellipse cx="8" cy="8" rx="5.8" ry="4.6"/>' },
  { id: 'text', name: 'Text', key: 't', hint: 'Click where the text goes, or press Enter.', icon: '<path d="M3.5 4.5v-1h9v1M8 3.5v9M6.3 12.5h3.4"/>' },
  { id: 'select', name: 'Select', key: 'v', hint: 'Click a shape to move or recolor it. Page Down picks the next one, arrows move it, Delete removes it.', icon: '<path d="m4 2.5 8.5 5-3.8 1L6.8 12z"/>' },
  { id: 'eraser', name: 'Eraser', key: 'e', hint: 'Drag over what you want to remove.', icon: '<path d="m2.8 9.8 6.5-6.5 4 4-5.6 5.6H5.3zM6 6.6l4 4"/>' },
];
const SIZES = ['Thin', 'Medium', 'Thick'];
const NS = 'http://www.w3.org/2000/svg';

export interface DrawingTarget {
  noteId: string;
  /** The link of an existing drawing; null for a new one. */
  src: string | null;
  alt: string;
  /** Called once, when a new drawing has a file. */
  onCreate(src: string, alt: string): void;
  onAlt(src: string, alt: string): void;
  /** Done with nothing on the canvas. */
  onEmpty(src: string): void;
  onClose(): void;
}

const $ = <T extends Element>(sel: string) => dialog.querySelector(sel) as T;
const dialog = document.getElementById('draw') as HTMLDialogElement;
const canvas = $<SVGSVGElement>('.d-canvas');
const layer = $<SVGGElement>('.d-shapes');
const over = $<SVGGElement>('.d-over');
const hintEl = $<HTMLElement>('.d-hint');
const emptyEl = $<HTMLElement>('.d-empty');
const statusEl = $<HTMLElement>('.d-status');
const liveEl = $<HTMLElement>('.d-live');
const altEl = $<HTMLInputElement>('#d-alt');
const closeAnyway = $<HTMLButtonElement>('#d-abandon');

let target: DrawingTarget | null = null;
let shapes: Shape[] = [];
let past: Shape[][] = [];
let future: Shape[][] = [];
let tool: Tool = 'pen';
let color: Color = 0;
let size: Size = 1;
let selected = -1;
let view = { x: 0, y: 0, scale: 1 };
let saveTimer: number | undefined;
let dirty = false;
let saving: Promise<boolean> = Promise.resolve(true);
let typing: { el: HTMLTextAreaElement; index: number } | null = null; // index -1: a new text

// ---- open and close ----

export async function openDrawing(t: DrawingTarget): Promise<void> {
  if (target) return;
  target = t;
  let loaded: Shape[] = [];
  if (t.src) {
    const url = await window.duski.invoke<string | null>('notes:image', t.noteId, t.src).catch(() => null);
    const svg = url && new TextDecoder().decode(Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)));
    const found = svg ? fromSvg(svg) : null;
    if (!found) {
      target = null;
      throw new Error(svg ? 'this picture was not drawn in Duski' : 'the file is missing');
    }
    loaded = found;
  }
  shapes = loaded;
  past = [];
  future = [];
  selected = -1;
  dirty = false;
  altEl.value = t.alt === 'Drawing' ? '' : t.alt;
  closeAnyway.hidden = true;
  setStatus('');
  dialog.showModal();
  setTool('pen');
  fit();
  canvas.focus();
}

export const drawingOpen = (): boolean => !!target;

/** Saves and closes. False when the save failed: the dialog stays, with the reason. */
export async function closeDrawing(): Promise<boolean> {
  if (!target) return true;
  commitText();
  if (!(await save())) return void (closeAnyway.hidden = false), false;
  const t = target;
  if (!t) return true; // a second Done while the first one saved
  if (!shapes.length && t.src) t.onEmpty(t.src);
  finish();
  return true;
}

function finish(): void {
  const t = target;
  clearTimeout(saveTimer);
  target = null;
  dirty = false;
  dialog.close();
  t?.onClose();
}

// ---- saving ----

function setStatus(text: string, bad = false): void {
  statusEl.textContent = text;
  statusEl.dataset.kind = bad ? 'bad' : '';
}

function changed(): void {
  dirty = true;
  setStatus('Saving…');
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 400);
}

/** One save at a time, so the first one makes the file and the next ones reuse it. */
function save(): Promise<boolean> {
  clearTimeout(saveTimer);
  return (saving = saving.then(async () => {
    const t = target;
    if (!t || !dirty) return true;
    dirty = false;
    if (!shapes.length && !t.src) return setStatus(''), true; // nothing drawn, nothing to make a file for
    const alt = altEl.value.trim().replace(/[[\]\\\n]/g, ' ') || 'Drawing';
    try {
      const src = await window.duski.invoke<string>('notes:save-drawing', t.noteId, t.src, toSvg(shapes, layer.getBBox()));
      if (!t.src) t.onCreate((t.src = src), (t.alt = alt));
      else if (alt !== t.alt) t.onAlt(src, (t.alt = alt));
      if (!dirty) setStatus('Saved');
      closeAnyway.hidden = true;
      return true;
    } catch (err) {
      dirty = true;
      setStatus(`Could not save: ${errText(err).replace(/\.$/, '')}. Your drawing stays here.`, true);
      return false;
    }
  }));
}

// ---- changes and undo ----

function commit(next: Shape[]): void {
  past.push(shapes);
  future = [];
  shapes = next;
  changed();
  render();
}

function step(from: Shape[][], to: Shape[][]): void {
  const next = from.pop();
  if (!next) return;
  to.push(shapes);
  shapes = next;
  selected = -1;
  changed();
  render();
}
const undo = () => step(past, future);
const redo = () => step(future, past);

const replaced = (i: number, s: Shape) => shapes.map((old, j) => (j === i ? s : old));
const say = (text: string) => (liveEl.textContent = text);
const nameOf = (s: Shape) => (s.t === 'text' ? `Text "${s.s}"` : TOOLS.find((t) => t.id === s.t)!.name);

function add(s: Shape, select: boolean): void {
  commit([...shapes, s]);
  if (select) {
    setTool('select');
    pick(shapes.length - 1);
  }
  say(`${nameOf(s)} added`);
}

function remove(i: number): void {
  if (!shapes[i]) return;
  say(`${nameOf(shapes[i])} removed`);
  selected = -1;
  commit(shapes.filter((_, j) => j !== i));
}

function pick(i: number): void {
  selected = i;
  if (shapes[i]) {
    ({ c: color, w: size } = shapes[i]);
    say(`${nameOf(shapes[i])} selected, ${i + 1} of ${shapes.length}`);
  }
  render();
}

// ---- drawing on screen ----

function render(draft?: Shape): void {
  const all = draft ? [...shapes, draft] : shapes;
  // The see-through path makes a thin line easy to hit.
  layer.innerHTML = all
    .map((s, i) => `<g data-i="${i}">${markup(s)}${s.t === 'text' ? '' : `<path class="d-hit" d="${pathOf(s)}" stroke-width="${Math.max(WIDTHS[s.w], 16 / view.scale)}"/>`}</g>`)
    .join('');
  if (typing && typing.index >= 0) (layer.children[typing.index] as SVGElement).style.visibility = 'hidden';
  over.replaceChildren();
  const s = shapes[selected];
  if (s) {
    const b = (layer.children[selected] as SVGGElement).getBBox();
    const pad = 6 / view.scale;
    over.append(svgEl('rect', { class: 'd-frame', x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 }));
    if ('x2' in s) for (const [x, y, end] of [[s.x, s.y, 1], [s.x2, s.y2, 2]]) over.append(svgEl('circle', { class: 'd-handle', cx: x, cy: y, r: 7 / view.scale, 'data-end': end }));
  }
  emptyEl.hidden = !!all.length || !!typing;
  $<HTMLButtonElement>('#d-undo').disabled = !past.length;
  $<HTMLButtonElement>('#d-redo').disabled = !future.length;
  $<HTMLButtonElement>('#d-delete').disabled = !s;
  dialog.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.tool === tool)));
  dialog.querySelectorAll('[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset.color) === color)));
  dialog.querySelectorAll('[data-size]').forEach((b) => b.setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset.size) === size)));
}

function svgEl(name: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function applyView(): void {
  const r = canvas.getBoundingClientRect();
  canvas.setAttribute('viewBox', `${view.x} ${view.y} ${r.width / view.scale} ${r.height / view.scale}`);
  render();
}

/** Shows the whole drawing, never larger than its real size. */
function fit(): void {
  commitText();
  view = { x: 0, y: 0, scale: 1 };
  applyView();
  if (!shapes.length) return;
  const r = canvas.getBoundingClientRect();
  const b = layer.getBBox();
  const scale = Math.min(1, (r.width - 48) / Math.max(1, b.width), (r.height - 48) / Math.max(1, b.height));
  view = { scale, x: b.x + b.width / 2 - r.width / scale / 2, y: b.y + b.height / 2 - r.height / scale / 2 };
  applyView();
}

function zoom(by: number, cx?: number, cy?: number): void {
  commitText();
  const r = canvas.getBoundingClientRect();
  const [px, py] = [cx === undefined ? r.width / 2 : cx - r.left, cy === undefined ? r.height / 2 : cy - r.top];
  const scale = Math.min(4, Math.max(0.1, view.scale * by));
  view = { scale, x: view.x + px / view.scale - px / scale, y: view.y + py / view.scale - py / scale };
  applyView();
}

const toCanvas = (e: { clientX: number; clientY: number }): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [view.x + (e.clientX - r.left) / view.scale, view.y + (e.clientY - r.top) / view.scale];
};
const shapeAt = (e: { clientX: number; clientY: number }): number =>
  Number(document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>('.d-shapes [data-i]')?.dataset.i ?? -1);

function setTool(t: Tool): void {
  commitText();
  tool = t;
  if (t !== 'select') selected = -1;
  canvas.dataset.tool = t;
  hintEl.textContent = TOOLS.find((x) => x.id === t)!.hint;
  render();
}

// ---- pointer ----

let drag: { id: number; move(e: PointerEvent): void; up(): void } | null = null;

canvas.addEventListener('pointerdown', (e) => {
  if (drag || e.button !== 0) return; // a second finger or the palm does not start a stroke
  if (typing) return void (e.preventDefault(), commitText(), canvas.focus());
  const [x, y] = toCanvas(e);
  canvas.setPointerCapture(e.pointerId);
  const look = { c: color, w: size };
  const begin = (move: (e: PointerEvent) => void, up: () => void) => (drag = { id: e.pointerId, move, up });

  if (tool === 'pen') {
    // ponytail: one width per stroke; pen pressure would need outline shapes instead of lines.
    const p = [x, y];
    const s: Shape = { t: 'pen', ...look, p };
    render(s);
    const line = layer.lastElementChild!.firstElementChild!;
    begin(
      (m) => {
        for (const c of m.getCoalescedEvents().length ? m.getCoalescedEvents() : [m]) {
          const [cx, cy] = toCanvas(c);
          if (Math.hypot(cx - p[p.length - 2], cy - p[p.length - 1]) * view.scale >= 2) p.push(cx, cy);
        }
        line.setAttribute('d', pathOf(s)); // only this path: a full render on each move is slow on a big drawing
      },
      () => add({ ...s, p: p.map((v) => Math.round(v * 10) / 10) }, false),
    );
  } else if (tool === 'text') {
    e.preventDefault(); // the new text field keeps the focus
    const i = shapeAt(e);
    canvas.releasePointerCapture(e.pointerId);
    startText(shapes[i]?.t === 'text' ? i : -1, x, y - (TEXT_PX[size] * LINE_HEIGHT) / 2);
  } else if (tool === 'eraser') {
    const gone = new Set<number>();
    const rub = (m: { clientX: number; clientY: number }) => {
      const i = shapeAt(m);
      if (i < 0 || gone.has(i)) return;
      gone.add(i);
      (layer.children[i] as SVGElement).style.display = 'none';
    };
    rub(e);
    begin((m) => m.getCoalescedEvents().concat(m).forEach(rub), () => gone.size && (commit(shapes.filter((_, i) => !gone.has(i))), say(`${gone.size} removed`)));
  } else if (tool === 'select') {
    const end = (e.target as SVGElement).dataset.end;
    const i = end ? selected : shapeAt(e);
    pick(i);
    const old = shapes[i];
    if (!old) return;
    const before = shapes;
    let next = old;
    begin(
      (m) => {
        const [mx, my] = toCanvas(m);
        next = !end || !('x2' in old) ? moved(old, mx - x, my - y) : end === '1' ? { ...old, x: mx, y: my } : { ...old, x2: mx, y2: my };
        shapes = replaced(i, next);
        render();
      },
      () => {
        shapes = before;
        if (next !== old) commit(replaced(i, next));
      },
    );
  } else {
    let s: Shape & { x2: number; y2: number } = { t: tool, ...look, x, y, x2: x, y2: y };
    const kind = tool;
    begin(
      (m) => {
        const [mx, my] = toCanvas(m);
        s = { ...s, x2: mx, y2: my };
        render(s);
      },
      // A click without a drag adds a shape of a normal size, so no tool needs a drag.
      () => add(Math.hypot(s.x2 - x, s.y2 - y) * view.scale < 6 ? standard(kind, x, y) : s, true),
    );
  }
});
canvas.addEventListener('pointermove', (e) => e.pointerId === drag?.id && drag.move(e));
const endDrag = (e: PointerEvent) => {
  if (e.pointerId !== drag?.id) return;
  const d = drag;
  drag = null;
  d.up();
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('dblclick', (e) => {
  const i = shapeAt(e);
  const s = shapes[i];
  if (tool === 'select' && s?.t === 'text') startText(i, s.x, s.y);
});
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    if (drag) return;
    if (e.ctrlKey) return zoom(Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    commitText();
    view.x += (e.shiftKey ? e.deltaY : e.deltaX) / view.scale;
    view.y += (e.shiftKey ? 0 : e.deltaY) / view.scale;
    applyView();
  },
  { passive: false },
);

/** A shape of a normal size around a point. */
function standard(t: LineKind, x: number, y: number): Shape {
  const flat = t === 'line' || t === 'arrow';
  return { t, c: color, w: size, x: x - 60, y: y - (flat ? 0 : 40), x2: x + 60, y2: y + (flat ? 0 : 40) };
}

// ---- text ----

function startText(index: number, x: number, y: number): void {
  commitText();
  const s = shapes[index];
  const old = s?.t === 'text' ? s : null;
  if (old) [x, y, size, color] = [old.x, old.y, old.w, old.c];
  const el = document.createElement('textarea');
  el.className = 'd-text';
  el.setAttribute('aria-label', 'Text. Press Enter to add it, Shift and Enter for a new line.');
  el.value = old?.s ?? '';
  el.rows = 1;
  el.dataset.x = String(x);
  el.dataset.y = String(y);
  const px = TEXT_PX[size] * view.scale;
  Object.assign(el.style, { left: `${(x - view.x) * view.scale}px`, top: `${(y - view.y) * view.scale}px`, font: `${px}px/${LINE_HEIGHT} ${FONT}` });
  el.classList.add(`dk${color}`);
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
      e.preventDefault();
      commitText();
      canvas.focus();
    }
  });
  el.addEventListener('blur', () => typing?.el === el && commitText());
  typing = { el, index: old ? index : -1 };
  canvas.parentElement!.append(el);
  selected = -1;
  render();
  el.focus();
}

function commitText(): void {
  const t = typing;
  if (!t) return;
  typing = null;
  const s = t.el.value.trimEnd();
  const [x, y] = [Number(t.el.dataset.x), Number(t.el.dataset.y)];
  t.el.remove();
  if (t.index >= 0) {
    const old = shapes[t.index];
    if (!s.trim()) return remove(t.index);
    if (old.t === 'text' && old.s !== s) return commit(replaced(t.index, { ...old, s }));
  } else if (s.trim()) return add({ t: 'text', c: color, w: size, x, y, s }, false);
  render();
}

// ---- buttons and keys ----

const iconBtn = (attrs: string, label: string, inner: string, key = '') =>
  `<button type="button" class="d-btn" ${attrs} aria-label="${label}" title="${label}${key ? ` (${key})` : ''}"${key ? ` aria-keyshortcuts="${key}"` : ''}>${inner}</button>`;
const icon = (d: string) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${d}</svg>`;

$('.d-style').textContent = STYLE;
$('#d-tools').innerHTML = TOOLS.map((t) => iconBtn(`data-tool="${t.id}"`, t.name, icon(t.icon), t.key.toUpperCase())).join('');
$('#d-colors').innerHTML = COLORS.map((c, i) => iconBtn(`data-color="${i}"`, c.name, `<span class="d-swatch dk${i}"></span>`)).join('');
$('#d-sizes').innerHTML = SIZES.map((s, i) => iconBtn(`data-size="${i}"`, s, `<span class="d-weight" style="height:${WIDTHS[i]}px"></span>`)).join('');
$('#d-edit').innerHTML =
  iconBtn('id="d-undo"', 'Undo', icon('<path d="M6 3 3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6"/>'), 'Ctrl+Z') +
  iconBtn('id="d-redo"', 'Redo', icon('<path d="m10 3 3 3-3 3M13 6H6.5a3.5 3.5 0 0 0 0 7H10"/>'), 'Ctrl+Y') +
  iconBtn('id="d-delete"', 'Delete shape', icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'), 'Delete');
$('#d-zoom').innerHTML =
  iconBtn('data-zoom="0.8"', 'Zoom out', icon('<path d="M3.5 8h9"/>')) + iconBtn('data-zoom="1.25"', 'Zoom in', icon('<path d="M3.5 8h9M8 3.5v9"/>')) +
  iconBtn('id="d-fit"', 'Show the whole drawing', icon('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'));

/** A new color or size also changes the selected shape. */
function restyle(): void {
  const s = shapes[selected];
  if (s && (s.c !== color || s.w !== size)) commit(replaced(selected, { ...s, c: color, w: size }));
  else render();
}

dialog.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('button');
  if (!b) return;
  const d = b.dataset;
  if (d.tool) setTool(d.tool as Tool);
  else if (d.color) (color = Number(d.color) as Color), restyle();
  else if (d.size) (size = Number(d.size) as Size), restyle();
  else if (d.zoom) zoom(Number(d.zoom));
  else if (b.id === 'd-undo') undo();
  else if (b.id === 'd-redo') redo();
  else if (b.id === 'd-delete') remove(selected), canvas.focus();
  else if (b.id === 'd-fit') fit();
  else if (b.id === 'd-done') void closeDrawing();
  else if (b === closeAnyway) finish();
});
altEl.addEventListener('input', changed);
altEl.addEventListener('keydown', (e) => e.key === 'Enter' && void closeDrawing());

dialog.addEventListener('cancel', (e) => {
  e.preventDefault(); // Escape: first lets go of the shape, then closes
  if (selected >= 0) pick(-1);
  else void closeDrawing();
});
dialog.addEventListener('keydown', (e) => {
  if (e.target === altEl) return;
  const key = e.key.toLowerCase();
  const onCanvas = document.activeElement === canvas;
  const arrows: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
  const s = shapes[selected];
  if (e.ctrlKey && key === 'z') e.shiftKey ? redo() : undo();
  else if (e.ctrlKey && key === 'y') redo();
  else if (e.ctrlKey || e.altKey || e.metaKey) return;
  else if (TOOLS.some((t) => t.key === key)) setTool(TOOLS.find((t) => t.key === key)!.id);
  else if ((key === 'delete' || key === 'backspace') && s) remove(selected);
  else if (!onCanvas) return;
  else if ((key === 'pagedown' || key === 'pageup') && shapes.length) {
    if (tool !== 'select') setTool('select');
    pick(selected < 0 ? (key === 'pagedown' ? 0 : shapes.length - 1) : (selected + (key === 'pagedown' ? 1 : -1) + shapes.length) % shapes.length);
  } else if (arrows[key] && s) {
    const [dx, dy] = arrows[key].map((v) => v * 10);
    commit(replaced(selected, e.shiftKey && 'x2' in s ? { ...s, x2: s.x2 + dx, y2: s.y2 + dy } : moved(s, dx, dy)));
  } else if (key === 'enter') {
    const r = canvas.getBoundingClientRect();
    const [x, y] = toCanvas({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    if (s?.t === 'text') startText(selected, s.x, s.y);
    else if (tool === 'text') startText(-1, x - 60, y);
    else if (tool === 'line' || tool === 'arrow' || tool === 'box' || tool === 'oval') add(standard(tool, x, y), true);
    else return;
  } else return;
  e.preventDefault();
});
addEventListener('resize', () => target && (commitText(), applyView()));
addEventListener('beforeunload', () => target && (commitText(), void save())); // the message goes out before the window is gone
