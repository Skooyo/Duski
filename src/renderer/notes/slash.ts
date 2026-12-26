import { Prec, StateEffect, StateField, type EditorState, type Extension, type Line, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import type { AskRequest, NoteAskEvent, SlashCommand } from '../../shared/notes';
import { renderMarkdown } from '../lib/markdown';
import { focusTable } from './table';

// Slash commands: `/` opens a menu of "Ask Duski" commands and things to insert. Duski reads only what the box shows:
// the typed text, and a part of the note only when the user picks one. The reply streams into a draft block;
// nothing goes into the file until Keep.

interface AskCommand {
  cmd: SlashCommand;
  label: string;
  hint: string;
  /** The text field of the box. None: the command only works on text of the note. */
  field?: string;
}
interface InsertCommand {
  insert: (view: EditorView, opts: Options) => void;
  label: string;
  hint: string;
  /** More words that find it. */
  words?: string;
}
type Command = AskCommand | InsertCommand;

const ASK: AskCommand[] = [
  { cmd: 'ask', label: 'Ask', hint: 'your own question', field: 'What do you want to know?' },
  { cmd: 'explain', label: 'Explain', hint: 'a topic or your text', field: 'What should Duski explain?' },
  { cmd: 'diagram', label: 'Diagram', hint: 'draw a topic or your text', field: 'What should the diagram show?' },
  { cmd: 'summarize', label: 'Summarize', hint: 'this note or the selection' },
  { cmd: 'fix', label: 'Fix grammar', hint: 'spelling and grammar' },
];
const INSERT: InsertCommand[] = [
  { insert: (view, o) => o.draw(view), label: 'Drawing', hint: 'pen, shapes and text', words: 'sketch draw canvas' },
  { insert: insertTable, label: 'Table', hint: 'rows and columns', words: 'grid' },
  { insert: (v) => prefix(v, '- [ ] '), label: 'To-do', hint: '[]', words: 'checkbox task' },
  { insert: (v) => prefix(v, '## '), label: 'Heading', hint: '##', words: 'title' },
  { insert: (v) => prefix(v, '- '), label: 'Bullet list', hint: '-' },
  { insert: (v) => prefix(v, '1. '), label: 'Numbered list', hint: '1.' },
  { insert: (v) => prefix(v, '> '), label: 'Quote', hint: '>' },
  { insert: (v) => block(v, '```\n', '\n```'), label: 'Code block', hint: '```' },
  { insert: (v) => block(v, '---\n', ''), label: 'Divider', hint: '---', words: 'line rule' },
];

/** Starts the caret's line with a markdown mark. */
function prefix(view: EditorView, mark: string): void {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (line.text.trimStart().startsWith(mark)) return;
  const at = line.from + /^\s*/.exec(line.text)![0].length;
  view.dispatch({ changes: { from: at, insert: mark }, selection: { anchor: line.to + mark.length }, userEvent: 'input' });
}

/** Puts a block on its own lines. The blank line above matters: `---` right under text would make that text a heading. */
function block(view: EditorView, before: string, after: string): void {
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  const at = line.to;
  const above = gapAbove(doc, line);
  view.dispatch({
    changes: { from: at, insert: above + before + after },
    selection: { anchor: at + above.length + before.length },
    userEvent: 'input',
    scrollIntoView: true,
  });
}

/** An empty table under the caret's line, with the focus in its first cell. */
function insertTable(view: EditorView): void {
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  const above = gapAbove(doc, line);
  const text = `${above}|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n`;
  view.dispatch({ changes: { from: line.to, insert: text }, selection: { anchor: line.to + text.length }, userEvent: 'input', scrollIntoView: true });
  focusTable(view, line.to + above.length);
}

/** The line breaks that leave one blank line between `line` (or the line above, when it is empty) and a new block. */
function gapAbove(doc: Text, line: Line): string {
  if (line.text.trim()) return '\n\n';
  return line.number > 1 && doc.line(line.number - 1).text.trim() ? '\n' : '';
}

interface Options {
  title(): string;
  onWriting(on: boolean): void;
  draw(view: EditorView): void;
}

/** A part of the note Duski can read. */
interface Scope {
  id: 'none' | 'selection' | 'block' | 'note';
  label: string;
  from: number;
  to: number;
}

interface Draft {
  cmd: AskCommand;
  scopes: Scope[];
  scope: Scope;
  reqId: string;
  text: string;
  error: string;
  running: boolean;
  asking: boolean; // the box waits for the question or the scope
  question: string;
  dom?: HTMLElement;
  view: EditorView;
  opts: Options;
}

/** The draft, the text it works on and where its block sits. All three move with edits. */
interface Placed {
  draft: Draft;
  from: number;
  to: number;
  at: number;
}

const setDraft = StateEffect.define<Placed | null>();
const drafts = new Map<string, Draft>(); // reqId → draft, for the ask events

window.duski.on('notes:ask-event', (reqId: string, ev: NoteAskEvent) => {
  const d = drafts.get(reqId);
  if (!d) return;
  if (ev.kind === 'error') d.error = ev.message;
  else d.text = ev.text;
  if (ev.kind === 'text') return paint(d);
  stopped(d);
  paint(d);
  showBox(d);
  // Enter keeps the answer, unless the user went on writing in the note.
  if (ev.kind === 'done' && d.dom === document.activeElement) d.dom!.querySelector<HTMLElement>('[data-act=keep]')!.focus({ preventScroll: true });
});

const draftField = StateField.define<Placed | null>({
  create: () => null,
  update(p, tr) {
    for (const e of tr.effects) if (e.is(setDraft)) p = e.value;
    if (!p || !tr.docChanged) return p;
    const m = (pos: number) => tr.changes.mapPos(pos, 1);
    return { ...p, from: tr.changes.mapPos(p.from, -1), to: m(p.to), at: m(p.at) };
  },
  provide: (f) =>
    EditorView.decorations.from(f, (p) =>
      p ? Decoration.set([Decoration.widget({ widget: new DraftWidget(p.draft), block: true, side: 1 }).range(p.at)]) : Decoration.none,
    ),
});

class DraftWidget extends WidgetType {
  constructor(readonly draft: Draft) {
    super();
  }
  eq(other: DraftWidget): boolean {
    return other.draft === this.draft;
  }
  toDOM(): HTMLElement {
    const d = this.draft;
    const el = document.createElement('section');
    el.className = 'n-draft';
    el.tabIndex = -1;
    el.setAttribute('aria-label', `Duski: ${d.cmd.label}`);
    el.innerHTML = `<div class="n-draft-head"><span class="n-draft-cmd"></span> <span class="n-draft-what"></span></div>
      <form class="n-draft-ask"><label><span class="n-sr"></span><input type="text" autocomplete="off" /></label>
        <fieldset class="n-scopes"><legend>Duski reads</legend></fieldset>
        <p class="n-draft-preview"></p>
        <div class="n-draft-actions"><button type="submit" class="n-btn n-accent"></button><button type="button" class="n-btn" data-act="discard">Cancel</button></div></form>
      <div class="n-draft-body"></div>
      <p class="n-draft-error" role="alert"></p>
      <div class="n-draft-actions n-draft-done"><button type="button" class="n-btn n-accent" data-act="keep"></button>
      <button type="button" class="n-btn" data-act="retry">Try again</button><button type="button" class="n-btn" data-act="change">Change</button><span class="n-spacer"></span>
      <button type="button" class="n-btn n-bad" data-act="discard"></button></div>
      <span class="n-sr" role="status"></span>`;
    el.querySelector('.n-draft-cmd')!.textContent = el.querySelector('[type=submit]')!.textContent = d.cmd.label;
    const field = el.querySelector<HTMLInputElement>('.n-draft-ask input')!;
    field.closest('label')!.hidden = !d.cmd.field;
    el.querySelector('label .n-sr')!.textContent = field.placeholder = d.cmd.field ?? '';
    field.value = d.question;
    field.addEventListener('input', () => ((d.question = field.value), paint(d)));
    const name = `n-scope-${++boxes}`;
    for (const s of d.scopes) {
      const label = document.createElement('label');
      label.innerHTML = `<input type="radio" name="${name}" /><span></span>`;
      label.querySelector('span')!.textContent = s.label;
      const radio = label.querySelector('input')!;
      radio.checked = s === d.scope;
      radio.addEventListener('change', () => pickScope(d, s));
      el.querySelector('.n-scopes')!.append(label);
    }
    el.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      if (sendable(d)) run(d);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      discard(d.view);
    });
    el.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'keep') keep(d.view);
      else if (act === 'retry') run(d);
      else if (act === 'change') {
        stop(d);
        d.asking = true;
        paint(d);
        focusBox(d);
      } else if (act === 'discard') discard(d.view);
    });
    // Diagrams draw after the markdown lands and change the block's height.
    new ResizeObserver(() => el.isConnected && d.view.requestMeasure()).observe(el);
    const first = !d.dom; // the editor makes the element again when the block scrolls back into view: then leave the focus alone
    d.dom = el;
    setTimeout(() => {
      paint(d); // the scope's text comes from the editor, which is still updating now
      if (!first) return;
      if (d.asking) focusBox(d);
      else el.focus({ preventScroll: true });
      showBox(d);
    });
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

let boxes = 0;

/** The text field, else the picked scope. */
function focusBox(d: Draft): void {
  d.dom?.querySelector<HTMLElement>(d.cmd.field ? '.n-draft-ask input' : '.n-scopes input:checked')?.focus({ preventScroll: true });
}

/** Scrolls the block into view. A block taller than the note's card shows its start. */
function showBox(d: Draft): void {
  requestAnimationFrame(() => {
    const card = d.dom?.closest('.n-card');
    if (card) d.dom!.scrollIntoView({ block: d.dom!.offsetHeight > card.clientHeight - 40 ? 'start' : 'nearest' });
  });
}

/** The text of the picked scope, from the note as it is now. */
function scopeText(d: Draft): string {
  const p = d.view.state.field(draftField);
  return p && d.scope.id !== 'none' ? d.view.state.sliceDoc(p.from, p.to).trim() : '';
}

const sendable = (d: Draft) => !!d.question.trim() || (d.cmd.cmd !== 'ask' && !!scopeText(d));

function paint(d: Draft): void {
  const el = d.dom;
  if (!el) return;
  const topic = d.question.trim();
  const read = d.scope.id === 'none' ? '' : `Duski read ${d.scope.label.toLowerCase()}`;
  el.querySelector('.n-draft-what')!.textContent = d.asking ? '' : [topic, read].filter(Boolean).join(' · ');
  el.querySelector<HTMLElement>('.n-draft-ask')!.hidden = !d.asking;
  el.querySelector<HTMLElement>('.n-draft-done')!.hidden = d.asking;
  const preview = el.querySelector<HTMLElement>('.n-draft-preview')!;
  const text = d.asking ? scopeText(d).replace(/\s+/g, ' ') : '';
  preview.textContent = text.length > 160 ? `${text.slice(0, 160)}…` : text;
  preview.hidden = !text;
  el.querySelector<HTMLButtonElement>('[type=submit]')!.disabled = !sendable(d);
  const body = el.querySelector<HTMLElement>('.n-draft-body')!;
  body.hidden = d.asking;
  if (d.running && !d.text) body.textContent = 'Duski is writing…';
  else renderMarkdown(body, d.text, true);
  const err = el.querySelector<HTMLElement>('.n-draft-error')!;
  err.hidden = !d.error || d.asking;
  err.textContent = d.error && `Duski could not answer: ${d.error.replace(/\.$/, '')}.`;
  const keepBtn = el.querySelector<HTMLButtonElement>('[data-act=keep]')!;
  keepBtn.disabled = d.running || !!d.error || !d.text.trim();
  keepBtn.textContent = d.cmd.cmd === 'fix' ? 'Replace the text' : 'Keep';
  el.querySelector<HTMLButtonElement>('[data-act=retry]')!.disabled = d.running;
  el.querySelector('.n-draft-done [data-act=discard]')!.textContent = d.running ? 'Stop' : 'Discard';
  const said = d.asking || d.error ? '' : d.running ? 'Duski is writing' : 'The answer is ready';
  const live = el.querySelector('[role=status]')!;
  if (live.textContent !== said) live.textContent = said; // not the streamed text: a screen reader would repeat it on each word
}

function run(d: Draft): void {
  stop(d);
  const inside = d.dom?.contains(document.activeElement);
  const input = scopeText(d);
  d.asking = false;
  d.text = '';
  d.error = input || d.question.trim() ? '' : 'there is no text to work on';
  if (!d.error) {
    d.reqId = crypto.randomUUID();
    d.running = true;
    drafts.set(d.reqId, d);
    d.opts.onWriting(true);
    const req: AskRequest = { command: d.cmd.cmd, input, title: d.opts.title(), question: d.question.trim() || undefined };
    window.duski.send('notes:ask', d.reqId, req);
  }
  paint(d);
  if (inside) d.dom!.focus({ preventScroll: true }); // the field that had the focus is hidden now
}

/** Cancels the run if it is still going. */
function stop(d: Draft): void {
  if (!d.running) return;
  window.duski.send('notes:ask-stop', d.reqId);
  stopped(d);
}

function stopped(d: Draft): void {
  d.running = false;
  drafts.delete(d.reqId);
  d.opts.onWriting(false);
}

function discard(view: EditorView): void {
  const p = view.state.field(draftField);
  if (!p) return;
  stop(p.draft);
  view.dispatch({ effects: setDraft.of(null) });
  view.focus();
}

function keep(view: EditorView): void {
  const p = view.state.field(draftField);
  if (!p) return;
  const reply = p.draft.text.trim();
  const { doc } = view.state;
  let change = { from: p.from, to: p.to, insert: reply };
  if (p.draft.cmd.cmd !== 'fix') {
    // The reply is its own block: a blank line before it, and one after it when text follows. It takes the place of an empty line.
    const line = doc.lineAt(p.at);
    const below = line.number < doc.lines && doc.line(line.number + 1).text.trim() ? '\n' : '';
    change = { from: line.text.trim() ? line.to : line.from, to: line.to, insert: gapAbove(doc, line) + reply + below };
  }
  view.dispatch({ changes: change, effects: setDraft.of(null), selection: { anchor: change.from + change.insert.length }, scrollIntoView: true });
  view.focus();
}

/** What Duski can read, given the caret: nothing, the selection, the line or the block above, the note. */
function scopesAt(state: EditorState, cmd: AskCommand): Scope[] {
  const { doc } = state;
  const sel = state.selection.main;
  const out: Scope[] = [];
  /** Without the spaces and line breaks at the ends, so Fix grammar does not drop them. */
  const add = (id: Scope['id'], label: string, from: number, to: number) => {
    const text = state.sliceDoc(from, to);
    if (text.trim()) out.push({ id, label, from: from + text.length - text.trimStart().length, to: from + text.trimEnd().length });
  };
  if (cmd.field) out.push({ id: 'none', label: 'Only what I type', from: sel.head, to: sel.head });
  if (!sel.empty) add('selection', 'The selection', sel.from, sel.to);
  else {
    const line = doc.lineAt(sel.head);
    if (line.text.trim()) add('block', 'This line', line.from, line.to);
    else {
      let end = line.number - 1;
      while (end >= 1 && !doc.line(end).text.trim()) end--;
      let start = end;
      while (start > 1 && doc.line(start - 1).text.trim()) start--;
      if (end >= 1) add('block', start === end ? 'The line above' : 'The block above', doc.line(start).from, doc.line(end).to);
    }
  }
  add('note', 'The whole note', 0, doc.length);
  return out;
}

function pickScope(d: Draft, scope: Scope): void {
  d.scope = scope;
  const p = d.view.state.field(draftField);
  if (p) d.view.dispatch({ effects: setDraft.of({ ...p, from: scope.from, to: scope.to }) });
  paint(d);
  showBox(d); // the preview of the text makes the box taller
}

function begin(view: EditorView, cmd: AskCommand, opts: Options): void {
  const old = view.state.field(draftField);
  if (old) stop(old.draft); // one draft per editor
  const { state } = view;
  const scopes = scopesAt(state, cmd);
  const selection = scopes.find((s) => s.id === 'selection');
  const note = scopes.find((s) => s.id === 'note');
  // A selection says what to read. Else Duski reads only the typed text, until the user picks more.
  const scope = selection ?? (cmd.cmd === 'summarize' ? note : scopes[0]) ?? { id: 'note', label: 'The whole note', from: 0, to: 0 };
  // The box opens when there is something to type or to pick.
  const asking = cmd.cmd === 'ask' || (!selection && cmd.cmd !== 'summarize' && scopes.length > 0);
  const draft: Draft = { cmd, scopes, scope, reqId: '', text: '', error: '', running: false, asking, question: '', view, opts };
  const at = state.doc.lineAt(selection ? selection.to : state.selection.main.head).to;
  view.dispatch({ effects: setDraft.of({ draft, from: scope.from, to: scope.to, at }) });
  if (!asking) run(draft);
}

let current: Options | null = null; // the window's one editor
/** For the bar above a selection. */
export function startAsk(view: EditorView, cmd: SlashCommand): void {
  if (current) begin(view, ASK.find((c) => c.cmd === cmd)!, current);
}

const MENU_PX = 360; // the rest scrolls, so the menu does not cover the note

/** The command menu under the caret. `from` is the typed '/', or null when it opened over a selection. */
class Menu {
  dom = document.createElement('div');
  open = false;
  from: number | null = null;
  query = '';
  active = 0;
  shown: Command[] = [];
  closeOnScroll = (e: Event) => e.target !== this.dom && this.close();

  constructor(readonly view: EditorView, readonly opts: Options) {
    this.dom.className = 'n-slash';
    this.dom.id = 'n-slash';
    this.dom.setAttribute('role', 'listbox');
    this.dom.setAttribute('aria-label', 'Commands');
    this.dom.hidden = true;
    this.dom.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's focus and selection
    this.dom.addEventListener('click', (e) => {
      const i = Number((e.target as HTMLElement).closest<HTMLElement>('[role=option]')?.dataset.i);
      if (!Number.isNaN(i)) this.pick(i);
    });
    document.body.append(this.dom);
  }

  update(u: ViewUpdate): void {
    const sel = u.state.selection.main;
    if (!this.open) {
      // Typed '/' at a line start or after a space.
      if (!sel.empty || !u.transactions.some((t) => t.isUserEvent('input.type'))) return;
      const at = sel.head - 1;
      const line = u.state.doc.lineAt(sel.head);
      if (u.state.sliceDoc(at, sel.head) === '/' && (at === line.from || /\s/.test(u.state.sliceDoc(at - 1, at)))) this.show(at);
      return;
    }
    if (this.from === null) {
      if (u.selectionSet || u.docChanged) this.close();
      return;
    }
    if (!u.docChanged && !u.selectionSet) return;
    this.from = u.changes.mapPos(this.from);
    const line = u.state.doc.lineAt(this.from);
    if (!sel.empty || sel.head <= this.from || sel.head > line.to || u.state.sliceDoc(this.from, this.from + 1) !== '/') return this.close();
    this.query = u.state.sliceDoc(this.from + 1, sel.head);
    this.filter();
    if (!this.shown.length && /\s/.test(this.query)) this.close();
  }

  show(from: number | null): void {
    this.open = true;
    this.from = from;
    this.query = '';
    this.filter();
    this.view.contentDOM.setAttribute('aria-controls', 'n-slash');
    addEventListener('scroll', this.closeOnScroll, true);
    const pos = from ?? this.view.state.selection.main.head;
    this.view.requestMeasure({
      read: (v) => v.coordsAtPos(pos),
      write: (c) => {
        if (!c || !this.open) return;
        this.dom.hidden = false;
        const x = Math.min(c.left, innerWidth - this.dom.offsetWidth - 8);
        const room = { below: Math.min(MENU_PX, innerHeight - c.bottom - 14), above: Math.min(MENU_PX, c.top - 14) };
        const below = this.dom.scrollHeight <= room.below || room.below >= room.above;
        this.dom.style.left = `${Math.max(8, x)}px`;
        this.dom.style.maxHeight = `${below ? room.below : room.above}px`;
        // Pinned by its bottom when it opens upward, so it stays at the caret while the list gets shorter.
        this.dom.style.top = below ? `${c.bottom + 6}px` : '';
        this.dom.style.bottom = below ? '' : `${innerHeight - c.top + 6}px`;
      },
    });
  }

  filter(): void {
    const q = this.query.toLowerCase();
    const all: Command[] = this.from === null ? ASK : [...ASK, ...INSERT]; // over a selection, only the commands that read it
    this.shown = all.filter((c) => `${c.label} ${'words' in c ? c.words : ''}`.toLowerCase().includes(q));
    this.active = Math.min(this.active, Math.max(0, this.shown.length - 1));
    if (!q) this.active = 0;
    this.render();
  }

  render(): void {
    this.dom.replaceChildren();
    this.shown.forEach((c, i) => {
      if (!i || 'cmd' in c !== 'cmd' in this.shown[i - 1])
        this.dom.insertAdjacentHTML('beforeend', `<div class="n-slash-group" aria-hidden="true">${'cmd' in c ? 'Ask Duski' : 'Insert'}</div>`);
      const o = document.createElement('div');
      o.setAttribute('role', 'option');
      o.id = `n-slash-${i}`;
      o.dataset.i = String(i);
      o.setAttribute('aria-selected', String(i === this.active));
      o.innerHTML = '<span class="n-slash-label"></span><span class="n-slash-hint"></span>';
      o.firstChild!.textContent = c.label;
      o.lastChild!.textContent = c.hint;
      this.dom.append(o);
    });
    if (!this.shown.length) this.dom.insertAdjacentHTML('beforeend', '<div class="n-slash-none">No command matches</div>');
    this.dom.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    if (this.shown.length) this.view.contentDOM.setAttribute('aria-activedescendant', `n-slash-${this.active}`);
    else this.view.contentDOM.removeAttribute('aria-activedescendant');
  }

  move(by: number): void {
    if (!this.shown.length) return;
    this.active = (this.active + by + this.shown.length) % this.shown.length;
    this.render();
  }

  pick(i: number): void {
    const cmd = this.shown[i];
    if (!cmd) return;
    const head = this.view.state.selection.main.head;
    const from = this.from;
    this.close();
    if (from !== null) this.view.dispatch({ changes: { from, to: head }, selection: { anchor: from } });
    if ('cmd' in cmd) begin(this.view, cmd, this.opts);
    else cmd.insert(this.view, this.opts);
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.dom.hidden = true;
    removeEventListener('scroll', this.closeOnScroll, true);
    this.view.contentDOM.removeAttribute('aria-controls');
    this.view.contentDOM.removeAttribute('aria-activedescendant');
  }

  destroy(): void {
    this.close();
    this.dom.remove();
    const p = this.view.state.field(draftField, false);
    if (p) stop(p.draft);
  }
}

export function slash(opts: Options): Extension {
  current = opts;
  const menu = ViewPlugin.define((view) => new Menu(view, opts));
  const keys = Prec.highest(
    EditorView.domEventHandlers({
      keydown(e, view) {
        const m = view.plugin(menu)!;
        const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
        let handled = true;
        if (m.open) {
          if (e.key === 'ArrowDown') m.move(1);
          else if (e.key === 'ArrowUp') m.move(-1);
          else if (m.shown.length && (e.key === 'Enter' || e.key === 'Tab')) m.pick(m.active);
          else if (e.key === 'Escape') m.close();
          else if (m.from !== null) handled = false;
          // Over a selection there is no typed '/word', so the filter keys are kept here instead of in the text.
          else if (e.key === 'Backspace') m.query ? ((m.query = m.query.slice(0, -1)), m.filter()) : m.close();
          else if (e.key.length === 1 && plain) {
            m.query += e.key;
            m.filter();
            if (!m.shown.length && e.key === ' ') m.close();
          } else handled = false;
        } else if (e.key === '/' && plain && !view.state.selection.main.empty) m.show(null);
        else if (e.key === 'Escape' && view.state.field(draftField)) discard(view);
        else handled = false;
        if (handled) e.preventDefault();
        return handled;
      },
      blur(_e, view) {
        view.plugin(menu)?.close();
        return false;
      },
    }),
  );
  return [draftField, menu, keys];
}
