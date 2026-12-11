import { Prec, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import type { AskRequest, NoteAskEvent, SlashCommand } from '../../shared/notes';
import { renderMarkdown } from '../lib/markdown';

// Slash commands: `/` opens a menu of "Ask Duski" commands. The reply streams into a draft block under the input;
// nothing goes into the file until Keep.

const COMMANDS: { cmd: SlashCommand; label: string; hint: string; tag: string }[] = [
  { cmd: 'explain', label: 'Explain', hint: 'plain words, a diagram when it helps', tag: '/explain' },
  { cmd: 'diagram', label: 'Diagram', hint: 'only the picture', tag: '/diagram' },
  { cmd: 'summarize', label: 'Summarize', hint: 'this note or the selection', tag: '/summarize' },
  { cmd: 'fix', label: 'Fix grammar', hint: 'spelling and grammar', tag: '/fix grammar' },
  { cmd: 'ask', label: 'Ask…', hint: 'your own question', tag: '/ask' },
];

interface Options {
  title(): string;
  onWriting(on: boolean): void;
}

interface Draft {
  cmd: (typeof COMMANDS)[number];
  scope: string;
  input: string;
  reqId: string;
  text: string;
  error: string;
  running: boolean;
  asking: boolean; // Ask… waits for the question
  question?: string;
  dom?: HTMLElement;
  view: EditorView;
  opts: Options;
}

/** The draft, the input range it works on and where its block sits. All three move with edits. */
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
  if (ev.kind !== 'text') stopped(d);
  paint(d);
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
    el.setAttribute('aria-label', `Duski ${d.cmd.label.replace('…', '')} result`);
    el.innerHTML = `<div class="n-draft-head"><span class="n-draft-cmd"></span> <span></span></div>
      <label class="n-draft-ask"><span class="n-sr">Your question</span><input type="text" placeholder="Ask Duski about this, then press Enter" /></label>
      <div class="n-draft-body" aria-live="polite"></div>
      <p class="n-draft-error"></p>
      <div class="n-draft-actions"><button type="button" class="n-btn n-accent" data-act="keep">Keep</button>
      <button type="button" class="n-btn" data-act="retry">Try again</button><span class="n-spacer"></span>
      <button type="button" class="n-btn n-bad" data-act="discard">Discard</button></div>`;
    const [cmd, scope] = el.querySelectorAll('.n-draft-head span');
    cmd.textContent = d.cmd.tag;
    scope.textContent = d.scope;
    const ask = el.querySelector('input')!;
    ask.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && ask.value.trim()) {
        d.question = ask.value.trim();
        run(d);
      } else if (e.key === 'Escape') discard(d.view);
      else return;
      e.preventDefault();
    });
    el.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'keep') keep(d.view);
      else if (act === 'retry') run(d);
      else if (act === 'discard') discard(d.view);
    });
    // Diagrams draw after the markdown lands and change the block's height.
    new ResizeObserver(() => el.isConnected && d.view.requestMeasure()).observe(el);
    d.dom = el;
    paint(d);
    if (d.asking) setTimeout(() => ask.focus());
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

function paint(d: Draft): void {
  const el = d.dom;
  if (!el) return;
  el.querySelector<HTMLElement>('.n-draft-ask')!.hidden = !d.asking;
  const body = el.querySelector<HTMLElement>('.n-draft-body')!;
  body.hidden = d.asking;
  if (d.running && !d.text) body.textContent = 'Duski is writing…';
  else renderMarkdown(body, d.text, true);
  const err = el.querySelector<HTMLElement>('.n-draft-error')!;
  err.hidden = !d.error;
  err.textContent = d.error && `Duski could not answer: ${d.error.replace(/\.$/, '')}.`;
  el.querySelector<HTMLButtonElement>('[data-act=keep]')!.disabled = d.running || d.asking || !!d.error || !d.text.trim();
  el.querySelector<HTMLButtonElement>('[data-act=retry]')!.disabled = d.asking;
}

function run(d: Draft): void {
  stop(d);
  d.asking = false;
  d.text = '';
  d.error = d.input ? '' : 'there is no text above to work on';
  if (!d.error) {
    d.reqId = crypto.randomUUID();
    d.running = true;
    drafts.set(d.reqId, d);
    d.opts.onWriting(true);
    const req: AskRequest = { command: d.cmd.cmd, input: d.input, title: d.opts.title(), question: d.question };
    window.duski.send('notes:ask', d.reqId, req);
  }
  paint(d);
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
  const doc = view.state.doc;
  // A blank line before the reply, and one after it when text follows, so it stays its own block.
  const next = p.at < doc.length ? doc.lineAt(p.at + 1).text.trim() : '';
  const change =
    p.draft.cmd.cmd === 'fix' ? { from: p.from, to: p.to, insert: reply } : { from: p.at, insert: `\n\n${reply}${next ? '\n' : ''}` };
  view.dispatch({ changes: change, effects: setDraft.of(null), selection: { anchor: change.from + change.insert.length } });
  view.focus();
}

/** The input for a command: the selection, else the caret's line, else the nearest block of lines above. */
function inputRange(state: EditorState, cmd: SlashCommand): { from: number; to: number; scope: string } {
  const doc = state.doc;
  const sel = state.selection.main;
  if (!sel.empty) return { from: sel.from, to: sel.to, scope: 'on the selection' };
  if (cmd === 'summarize') return { from: 0, to: doc.length, scope: 'on this note' };
  const line = doc.lineAt(sel.head);
  if (line.text.trim()) return { from: line.from, to: line.to, scope: 'on this line' };
  let end = line.number - 1;
  while (end >= 1 && !doc.line(end).text.trim()) end--;
  if (end < 1) return { from: sel.head, to: sel.head, scope: 'on this line' };
  let start = end;
  while (start > 1 && doc.line(start - 1).text.trim()) start--;
  return { from: doc.line(start).from, to: doc.line(end).to, scope: start === end ? 'on the line above' : 'on the block above' };
}

function begin(view: EditorView, cmd: (typeof COMMANDS)[number], opts: Options): void {
  const old = view.state.field(draftField);
  if (old) stop(old.draft); // one draft per editor
  const { from, to, scope } = inputRange(view.state, cmd.cmd);
  const draft: Draft = {
    cmd, scope, input: view.state.sliceDoc(from, to).trim(), reqId: '', text: '', error: '', running: false,
    asking: cmd.cmd === 'ask', view, opts,
  };
  view.dispatch({ effects: setDraft.of({ draft, from, to, at: view.state.doc.lineAt(to).to }) });
  if (!draft.asking) run(draft);
}

/** The command menu under the caret. `from` is the typed '/', or null when it opened over a selection. */
class Menu {
  dom = document.createElement('div');
  open = false;
  from: number | null = null;
  query = '';
  active = 0;
  shown = COMMANDS;
  closeOnScroll = () => this.close();

  constructor(readonly view: EditorView, readonly opts: Options) {
    this.dom.className = 'n-slash';
    this.dom.id = 'n-slash';
    this.dom.setAttribute('role', 'listbox');
    this.dom.setAttribute('aria-label', 'Ask Duski');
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
        const below = c.bottom + 6 + this.dom.offsetHeight < innerHeight;
        this.dom.style.left = `${Math.max(8, x)}px`;
        this.dom.style.top = `${below ? c.bottom + 6 : Math.max(8, c.top - 6 - this.dom.offsetHeight)}px`;
      },
    });
  }

  filter(): void {
    const q = this.query.toLowerCase();
    this.shown = COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.tag.includes(q));
    this.active = Math.min(this.active, Math.max(0, this.shown.length - 1));
    if (!q) this.active = 0;
    this.render();
  }

  render(): void {
    this.dom.innerHTML = '<div class="n-slash-group" aria-hidden="true">Ask Duski</div>';
    this.shown.forEach((c, i) => {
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
    begin(this.view, cmd, this.opts);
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
