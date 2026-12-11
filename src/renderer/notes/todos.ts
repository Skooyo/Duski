import { EditorSelection, EditorState, type Line, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type Command } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import type { Tree } from '@lezer/common';
import { formatBlock, parseBlock, shown, stamp, toDate, type TodoBlock } from '../../shared/todo';
import { closeReminderPanel, openReminderPanel, whenLabel } from './reminder-panel';

// To-dos in any note: `- [ ] Text @YYYY-MM-DD HH:MM done:YYYY-MM-DD HH:MM` (src/shared/todo.ts).
// The marker is a checkbox and the tags are a chip, both always. The caret never sits inside either,
// and never on a hidden line (checked more than 24 h ago): a transaction filter moves it out.

const DAY_MS = 24 * 60 * 60 * 1000;
const TAGS = /(?:\s+(?:@|done:)\d{4}-\d{2}-\d{2} \d{2}:\d{2})+$/;
const CODE = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock']);
const CLOCK_SVG =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.5V8l2.5 1.5" stroke-linecap="round"/></svg>';

export interface TodoLine {
  b: TodoBlock;
  /** The bullet, after the indent. */
  mark: number;
  /** Where the text starts. */
  text: number;
  /** Where the hidden tags start; the line end when there are none. Never before `text`. */
  tags: number;
}

export function inCode(tree: Tree, pos: number): boolean {
  for (let n: { name: string; parent: any } | null = tree.resolveInner(pos, 1); n; n = n.parent) if (CODE.has(n.name)) return true;
  return false;
}

/** Offsets in a to-do line: [text, tags]. */
function offsets(raw: string, b: TodoBlock): [number, number] {
  const text = b.prefix.length + 2 + (raw[b.prefix.length + 2] === ' ' ? 1 : 0);
  const t = b.due || b.doneAt ? TAGS.exec(raw) : null;
  return [text, t ? Math.max(t.index, text) : raw.length];
}

/** `treePos`: line.from in the tree's document, when the tree is older than the line. */
export function todoLine(line: Line, tree: Tree, treePos = line.from): TodoLine | null {
  const b = parseBlock(line.text);
  if (b.kind !== 'todo' || inCode(tree, treePos)) return null;
  const [text, tags] = offsets(line.text, b);
  return { b, mark: line.from + b.prefix.search(/\S/), text: line.from + text, tags: line.from + tags };
}

/** Checked more than 24 h ago. The last line always shows, so the caret always has a line to go to. */
export function isHidden(t: TodoLine | null, line: Line, doc: Text, now: Date): boolean {
  return !!t && line.number < doc.lines && !shown(t.b, now);
}

/** The smallest change that turns `a` (at `from`) into `b`: the rest of the document, and the undo history, stay mapped. */
export function diff(from: number, a: string, b: string): { from: number; to: number; insert: string } {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { from: from + s, to: from + a.length - e, insert: b.slice(s, b.length - e) };
}

// ---- decorations (called by live-preview.ts for each visible to-do line) ----

class CheckWidget extends WidgetType {
  constructor(readonly done: boolean) {
    super();
  }
  eq(o: CheckWidget): boolean {
    return o.done === this.done;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'cm-n-check', checked: this.done });
    box.setAttribute('aria-label', 'Done');
    box.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays where it was
    box.addEventListener('click', (e) => {
      e.preventDefault(); // the redrawn widget shows the new state
      toggle(view, view.state.doc.lineAt(view.posAtDOM(box)).number);
    });
    return box;
  }
}

class DueWidget extends WidgetType {
  label: string;
  cls: string;
  constructor(b: TodoBlock) {
    super();
    // The rules of fillDue in the old Todo window.
    const d = toDate(b.due!)!;
    const overdue = !b.done && d.getTime() <= Date.now();
    const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY_MS);
    this.cls = overdue ? 'overdue' : b.done ? '' : days === 0 ? 'today' : days === 1 ? 'tomorrow' : '';
    this.label = (overdue ? 'Overdue, ' : '') + whenLabel(d, overdue);
  }
  eq(o: DueWidget): boolean {
    return o.label === this.label && o.cls === this.cls;
  }
  toDOM(view: EditorView): HTMLElement {
    const b = reminderButton(view, `cm-n-due ${this.cls}`, `Reminder: ${this.label}. Change`);
    b.textContent = this.label;
    return b;
  }
}

class ClockWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(view: EditorView): HTMLElement {
    const b = reminderButton(view, 'cm-n-clock', 'Set reminder');
    b.innerHTML = CLOCK_SVG;
    b.title = 'Set reminder';
    return b;
  }
}

function reminderButton(view: EditorView, cls: string, label: string): HTMLButtonElement {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: cls });
  b.setAttribute('aria-label', label);
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => openReminder(view, view.posAtDOM(b), false, b.getBoundingClientRect()));
  return b;
}

/** `out` gets every decoration, `atomic` the ones the caret jumps over. */
export function todoDecos(t: TodoLine, line: Line, caret: boolean, out: Range<Decoration>[], atomic: Range<Decoration>[]): void {
  const box = Decoration.replace({ widget: new CheckWidget(t.b.done) }).range(t.mark, t.text);
  out.push(box);
  atomic.push(box);
  if (t.b.done && t.text < t.tags) out.push(Decoration.mark({ class: 'cm-n-done' }).range(t.text, t.tags));
  out.push(Decoration.line({ class: `cm-n-todo${t.b.done ? ' cm-n-checked' : ''}${caret ? ' cm-n-caret' : ''}` }).range(line.from));
  const widget = t.b.due ? new DueWidget(t.b) : new ClockWidget();
  if (t.tags === line.to) return void out.push(Decoration.widget({ widget, side: 1 }).range(line.to));
  const tags = Decoration.replace({ widget }).range(t.tags, line.to);
  out.push(tags);
  atomic.push(tags);
}

// ---- editing ----

function toggle(view: EditorView, lineNo: number): boolean {
  const line = view.state.doc.line(lineNo);
  const b = parseBlock(line.text);
  if (b.kind !== 'todo') return false;
  b.done = !b.done;
  b.doneAt = b.done ? stamp(new Date()) : null;
  view.dispatch({ changes: diff(line.from, line.text, formatBlock(b)), userEvent: 'input.todo' });
  return true;
}

/** Ctrl+Enter: check or uncheck the to-do on the caret's line. */
export const toggleAtCaret: Command = (view) => toggle(view, view.state.doc.lineAt(view.state.selection.main.head).number);

/**
 * Backspace at a line start, or Delete at the end of a line's text, when a hidden line or a to-do's tags are in the way:
 * joins the two visible lines and leaves the hidden lines and the tags where they are, like the old Todo window did.
 */
export function joinLines(forward: boolean): Command {
  return (view) => {
    const { state } = view;
    const { doc } = state;
    const r = state.selection.main;
    if (!r.empty || state.selection.ranges.length > 1) return false;
    const tree = syntaxTree(state);
    const now = new Date();
    const visible = (n: number, step: number) => {
      for (; n >= 1 && n <= doc.lines; n += step) {
        const l = doc.line(n);
        const t = todoLine(l, tree);
        if (!isHidden(t, l, doc, now)) return { l, end: t ? t.tags : l.to };
      }
      return null;
    };
    const at = doc.lineAt(r.head);
    const t = todoLine(at, tree);
    const here = { l: at, end: t ? t.tags : at.to };
    if (r.head !== (forward ? here.end : at.from)) return false;
    const a = forward ? here : visible(at.number - 1, -1);
    const b = forward ? visible(at.number + 1, 1) : here;
    if (!a) return at.number > 1; // only hidden lines above: nothing to join with
    if (!b) return false;
    if (b.l.number === a.l.number + 1 && a.end === a.l.to) return false; // nothing in the way: the default join
    view.dispatch({
      changes: [{ from: a.end, insert: b.l.text }, { from: b.l.from - 1, to: b.l.to }],
      selection: { anchor: a.end },
      userEvent: forward ? 'delete.forward' : 'delete.backward',
      scrollIntoView: true,
    });
    return true;
  };
}

/** Enter at the end of a to-do's text: the new line starts after the hidden tags, so they stay on this line. */
export const enterAfterTags: Command = (view) => {
  const r = view.state.selection.main;
  if (!r.empty) return false;
  const line = view.state.doc.lineAt(r.head);
  const t = todoLine(line, syntaxTree(view.state));
  if (!t || t.tags === line.to || r.head !== t.tags) return false;
  view.dispatch({ selection: { anchor: line.to }, filter: false });
  return insertNewlineContinueMarkup(view);
};

/** Keeps the caret out of the checkbox, the tags and hidden lines. */
const keepCaretOut = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr;
  const doc = tr.newDoc;
  const tree = syntaxTree(tr.startState);
  const back = tr.docChanged ? tr.changes.invert(tr.startState.doc) : null; // the tree is the old document's
  const now = new Date();
  const todo = (l: Line) => todoLine(l, tree, back ? back.mapPos(l.from) : l.from);
  const sel = tr.newSelection;
  const dir = tr.isUserEvent('select.pointer') || sel.main.head >= tr.startState.selection.main.head ? 1 : -1;
  const fix = (p: number, dir: number): number => {
    const line = doc.lineAt(p);
    const t = todo(line);
    if (isHidden(t, line, doc, now)) {
      for (let n = line.number + dir; n >= 1 && n <= doc.lines; n += dir) {
        const l = doc.line(n);
        const u = todo(l);
        if (!isHidden(u, l, doc, now)) return dir < 0 ? (u ? u.tags : l.to) : l.from;
      }
      return dir < 0 ? fix(p, 1) : p;
    }
    if (t && p > t.tags) return t.tags;
    if (t && p > t.mark && p < t.text) return dir < 0 ? t.mark : t.text;
    return p;
  };
  let changed = false;
  const ranges = sel.ranges.map((r) => {
    const anchor = fix(r.anchor, dir);
    const head = r.empty ? anchor : fix(r.head, dir);
    if (anchor === r.anchor && head === r.head) return r;
    changed = true;
    return EditorSelection.range(anchor, head);
  });
  return changed ? [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }] : tr;
});

// ---- reminders ----

let pending: { view: EditorView; pos: number; typed: boolean } | null = null; // pos: the typed '@', else the line

function openReminder(view: EditorView, pos: number, typed: boolean, anchor?: DOMRect): void {
  const b = parseBlock(view.state.doc.lineAt(pos).text);
  if (b.kind !== 'todo') return;
  const open = (rect: DOMRect) => {
    pending = { view, pos, typed };
    openReminderPanel({
      anchor: rect,
      due: b.due,
      typed,
      onChoose: setDue,
      onClose: (refocus) => {
        pending = null;
        if (refocus) view.focus();
      },
    });
  };
  if (anchor) return open(anchor);
  view.requestMeasure({
    read: (v) => v.coordsAtPos(pos),
    write: (c) => c && open(new DOMRect(c.left, c.top, c.right - c.left, c.bottom - c.top)),
  });
}

function setDue(due: string | null): void {
  const p = pending;
  pending = null;
  if (!p) return;
  const { view } = p;
  const { doc } = view.state;
  const line = doc.lineAt(Math.min(p.pos, doc.length));
  let raw = line.text;
  let at: number | null = null;
  if (p.typed && doc.sliceString(p.pos, p.pos + 1) === '@') {
    at = p.pos - line.from;
    raw = raw.slice(0, at) + raw.slice(at + 1);
  }
  const b = parseBlock(raw);
  if (b.kind !== 'todo') return;
  b.due = due;
  const next = formatBlock(b);
  const [, end] = offsets(next, parseBlock(next) as TodoBlock);
  view.dispatch({
    changes: diff(line.from, line.text, next),
    selection: { anchor: line.from + Math.min(at ?? end, end) },
    userEvent: 'input.todo',
  });
  view.focus();
}

/** Typing '@' in a to-do's text opens the reminder panel. Also keeps the panel's position mapped through edits. */
const atTyped = ViewPlugin.define((view) => ({
  update(u) {
    if (pending?.view === view && u.docChanged) pending.pos = u.changes.mapPos(pending.pos);
    let at = -1;
    for (const tr of u.transactions) {
      if (!tr.isUserEvent('input.type')) continue;
      tr.changes.iterChanges((_fa, _ta, fb, _tb, ins) => {
        if (ins.toString() === '@') at = fb;
      });
    }
    if (at < 0 || u.state.selection.main.head !== at + 1) return;
    const t = todoLine(u.state.doc.lineAt(at), syntaxTree(u.state));
    if (t && at >= t.text && at < t.tags) openReminder(view, at, true);
  },
  destroy() {
    if (pending?.view === view) closeReminderPanel();
  },
}));

export const todos = [keepCaretOut, atTyped];
