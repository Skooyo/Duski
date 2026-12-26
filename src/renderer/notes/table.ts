import { redo, undo } from '@codemirror/commands';
import { EditorView, WidgetType } from '@codemirror/view';
import { formatTable, parseTable, type TableData } from '../../shared/table';
import { renderInline } from '../lib/markdown';
import { diff } from './todos';

// A markdown table as a real table. Each cell is a small text field: it shows its markdown while you edit it, and every
// change goes straight into the note's text. Tab goes to the next cell, Enter to the one below, Escape leaves the table.

interface Shown {
  src: string;
  data: TableData;
  at: [row: number, col: number]; // the cell that has or last had the focus
}
const shown = new WeakMap<HTMLElement, Shown>();

export class TableWidget extends WidgetType {
  constructor(readonly src: string) {
    super();
  }
  eq(o: TableWidget): boolean {
    return o.src === this.src;
  }
  get estimatedHeight(): number {
    return this.src.split('\n').length * 38 + 30;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-n-table';
    box.innerHTML = `<div class="cm-n-table-scroll"><table></table></div><div class="cm-n-table-acts" role="group" aria-label="Table">
      <button type="button" data-act="row">Add row</button><button type="button" data-act="col">Add column</button><span></span>
      <button type="button" data-act="del-row">Delete row</button><button type="button" data-act="del-col">Delete column</button><button type="button" data-act="del">Delete table</button></div>`;
    shown.set(box, { src: '', data: { aligns: [], rows: [] }, at: [0, 0] });
    this.fill(box);
    listen(box, view);
    new ResizeObserver(() => box.isConnected && view.requestMeasure()).observe(box);
    return box;
  }
  /** Keeps the cells, and so the focus and the caret, when the text changed. */
  updateDOM(box: HTMLElement): boolean {
    if (!shown.has(box)) return false;
    this.fill(box);
    return true;
  }
  fill(box: HTMLElement): void {
    const s = shown.get(box)!;
    const data = parseTable(this.src);
    const same = data.rows.length === s.data.rows.length && data.aligns.length === s.data.aligns.length;
    const focused = box.contains(document.activeElement) && document.activeElement!.matches('.cm-n-cell');
    Object.assign(s, { src: this.src, data });
    if (!same) {
      box.querySelector('table')!.innerHTML = data.rows
        .map((r, i) => {
          const tag = i ? 'td' : 'th scope="col"';
          const row = `<tr>${r.map(() => `<${tag}><div class="cm-n-cell" contenteditable="plaintext-only" role="textbox" spellcheck="true"></div></${tag.slice(0, 2)}>`).join('')}</tr>`;
          return i === 0 ? `<thead>${row}</thead><tbody>` : row;
        })
        .join('');
    }
    for (const [i, cell] of cellsOf(box).entries()) {
      const [r, c] = [Math.floor(i / data.aligns.length), i % data.aligns.length];
      cell.style.textAlign = data.aligns[c];
      cell.setAttribute('aria-label', r ? `${data.rows[0][c] || `Column ${c + 1}`}, row ${r}` : `Header of column ${c + 1}`);
      paintCell(cell, data.rows[r][c]);
    }
    if (!same && focused) focusCell(box, ...s.at);
    paintActs(box);
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const cellsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('.cm-n-cell')];

/** The markdown in the cell being edited, else the formatted text. */
function paintCell(cell: HTMLElement, raw: string): void {
  if (cell !== document.activeElement) renderInline(cell, raw);
  else if (cell.textContent!.trim() !== raw) cell.textContent = raw; // not after each key: that would move the caret
}

function paintActs(box: HTMLElement): void {
  const { data, at } = shown.get(box)!;
  box.querySelector<HTMLButtonElement>('[data-act=del-row]')!.disabled = at[0] === 0; // the header stays
  box.querySelector<HTMLButtonElement>('[data-act=del-col]')!.disabled = data.aligns.length === 1;
}

function focusCell(box: HTMLElement, r: number, c: number): void {
  const { data } = shown.get(box)!;
  const cell = cellsOf(box)[Math.min(r, data.rows.length - 1) * data.aligns.length + Math.min(c, data.aligns.length - 1)];
  cell.focus();
  getSelection()!.selectAllChildren(cell);
  getSelection()!.collapseToEnd();
}

/** Writes the cells into the note. The view then calls fill() with the new text. */
function commit(box: HTMLElement, view: EditorView, data: TableData): void {
  const { src } = shown.get(box)!;
  const from = view.posAtDOM(box);
  if (view.state.sliceDoc(from, from + src.length) !== src) return; // the note changed under the table; the next draw shows it
  view.dispatch({ changes: diff(from, src, formatTable(data)), userEvent: 'input.table' });
}

/** Puts the caret on the line after the table. */
function leave(box: HTMLElement, view: EditorView): void {
  const end = view.posAtDOM(box) + shown.get(box)!.src.length;
  const last = end === view.state.doc.length;
  view.dispatch({ changes: last ? { from: end, insert: '\n' } : [], selection: { anchor: end + 1 }, scrollIntoView: true });
  view.focus();
}

function listen(box: HTMLElement, view: EditorView): void {
  const s = shown.get(box)!;
  const place = (cell: Element): [number, number] => {
    const i = cellsOf(box).indexOf(cell as HTMLElement);
    return [Math.floor(i / s.data.aligns.length), i % s.data.aligns.length];
  };
  const cellOf = (e: Event) => (e.target as Element).closest<HTMLElement>('.cm-n-cell');
  /** A copy of the cells with one change. */
  const edit = (fn: (d: TableData) => void) => {
    const d: TableData = { aligns: [...s.data.aligns], rows: s.data.rows.map((r) => [...r]) };
    fn(d);
    commit(box, view, d);
  };
  const addRow = (at: number) => edit((d) => d.rows.splice(at, 0, d.aligns.map(() => '')));

  box.addEventListener('focusin', (e) => {
    const cell = cellOf(e);
    if (!cell) return;
    s.at = place(cell);
    const raw = s.data.rows[s.at[0]][s.at[1]];
    if (cell.childElementCount || cell.textContent !== raw) {
      cell.textContent = raw;
      getSelection()!.selectAllChildren(cell);
      getSelection()!.collapseToEnd();
    }
    paintActs(box);
  });
  box.addEventListener('focusout', (e) => {
    const cell = cellOf(e);
    if (!cell) return;
    const [r, c] = place(cell);
    if (r >= 0) renderInline(cell, s.data.rows[r]?.[c] ?? '');
  });
  box.addEventListener('input', (e) => {
    const cell = cellOf(e);
    if (!cell || (e as InputEvent).isComposing) return;
    const [r, c] = place(cell);
    edit((d) => (d.rows[r][c] = cell.textContent!));
  });
  // A cell is one line in markdown, so a pasted line break becomes a space.
  box.addEventListener('paste', (e) => {
    if (!cellOf(e)) return;
    e.preventDefault();
    document.execCommand('insertText', false, (e.clipboardData?.getData('text/plain') ?? '').trim().replace(/\s*\n\s*/g, ' '));
  });
  box.addEventListener('compositionend', (e) => {
    const cell = cellOf(e);
    if (!cell) return;
    const [r, c] = place(cell);
    edit((d) => (d.rows[r][c] = cell.textContent!));
  });
  box.addEventListener('keydown', (e) => {
    const cell = cellOf(e);
    if (!cell || e.isComposing) return;
    const [r, c] = place(cell);
    const [rows, cols] = [s.data.rows.length, s.data.aligns.length];
    const key = e.key.toLowerCase();
    if (e.ctrlKey && (key === 'z' || key === 'y')) (key === 'y' || e.shiftKey ? redo : undo)(view);
    else if (e.key === 'Tab') {
      const i = r * cols + c + (e.shiftKey ? -1 : 1);
      if (i < 0) return;
      if (i === rows * cols) addRow(rows); // like Word: Tab in the last cell starts a new row
      focusCell(box, Math.floor(i / cols), i % cols);
    } else if (e.key === 'Enter') r + 1 < rows ? focusCell(box, r + 1, c) : leave(box, view);
    else if (e.key === 'ArrowDown' && r + 1 < rows) focusCell(box, r + 1, c);
    else if (e.key === 'ArrowUp' && r > 0) focusCell(box, r - 1, c);
    else if (e.key === 'Escape') leave(box, view);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  box.querySelector('.cm-n-table-acts')!.addEventListener('mousedown', (e) => e.preventDefault()); // the cell keeps the focus
  box.addEventListener('click', (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act) return;
    const [r, c] = s.at;
    if (act === 'del') {
      const from = view.posAtDOM(box);
      const to = from + s.src.length;
      view.dispatch({ changes: { from, to: Math.min(to + 1, view.state.doc.length) }, selection: { anchor: from }, userEvent: 'delete' });
      return view.focus();
    }
    if (act === 'row') {
      // Under the cell in use; at the end when the table is not in use.
      const at = box.contains(document.activeElement) ? r + 1 : s.data.rows.length;
      addRow(at);
      return focusCell(box, at, c);
    }
    if (act === 'col') {
      const at = box.contains(document.activeElement) ? c + 1 : s.data.aligns.length;
      edit((d) => (d.aligns.splice(at, 0, ''), d.rows.forEach((row) => row.splice(at, 0, ''))));
      return focusCell(box, 0, at);
    }
    if (act === 'del-row') edit((d) => d.rows.splice(r, 1));
    if (act === 'del-col') edit((d) => (d.aligns.splice(c, 1), d.rows.forEach((row) => row.splice(c, 1))));
    focusCell(box, r, c);
  });
}

/** The first cell of the table that starts at `pos`, once it is on screen. */
export function focusTable(view: EditorView, pos: number): void {
  setTimeout(() => {
    const box = [...view.dom.querySelectorAll<HTMLElement>('.cm-n-table')].find((b) => view.posAtDOM(b) === pos);
    if (box) focusCell(box, 0, 0);
  });
}
