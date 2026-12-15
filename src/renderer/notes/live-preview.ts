import { Facet, StateEffect, StateField, type EditorState, type Extension, type Line, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { renderMarkdown } from '../lib/markdown';
import { isHidden, todoDecos, todoLine } from './todos';

// Obsidian-style live preview: the file stays the markdown typed; marks hide except on lines the selection touches.
// Inline decorations come from a view plugin (visible lines only). Block ones (mermaid diagrams, hidden to-dos)
// change line heights, so they come from a state field.

/** Every 30 s: due chips turn red and old checked to-dos hide while the window is open. */
export const tick = StateEffect.define<null>();

const FENCE = /^\s*(`{3,}|~{3,})\s*$/;
export const HINT = 'Type / for commands, [] for a to-do';

function touches(state: EditorState, from: number, to: number): boolean {
  const a = state.doc.lineAt(from).from;
  const b = state.doc.lineAt(to).to;
  return state.selection.ranges.some((r) => r.from <= b && r.to >= a);
}

/** A click on a preview puts the caret in its source, which shows the source. */
function reveal(view: EditorView, dom: HTMLElement): void {
  view.dispatch({ selection: { anchor: view.posAtDOM(dom) }, scrollIntoView: true });
  view.focus();
}

/** The id of the note this editor shows. Block decorations need it to ask main about files. */
const noteIdFacet = Facet.define<string, string>({ combine: (v) => v[0] ?? '' });
const LESSON = /\.html$/i; // an image line whose target ends in .html is an interactive lesson

const observers = new WeakMap<HTMLElement, ResizeObserver>();
/** The editor measures line heights on its own updates only; a diagram or image that loads later must ask. */
function watchHeight(view: EditorView, dom: HTMLElement): void {
  const ro = new ResizeObserver(() => view.requestMeasure());
  ro.observe(dom);
  observers.set(dom, ro);
}

// A lesson frame cannot reach the editor, so it asks for a different height by message. Clamped, so one cannot take the page.
const MIN_LESSON_PX = 200;
const MAX_LESSON_PX = 900;
const messageStops = new WeakMap<HTMLElement, () => void>();

class LessonWidget extends WidgetType {
  constructor(readonly noteId: string, readonly src: string, readonly alt: string) {
    super();
  }
  // Typing elsewhere must not rebuild the frame (that reloads the lesson), so the same lesson is the same widget.
  eq(o: LessonWidget): boolean {
    return o.noteId === this.noteId && o.src === this.src && o.alt === this.alt;
  }
  get estimatedHeight(): number {
    return 400;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-n-lesson';
    const cap = document.createElement('div');
    cap.className = 'cm-n-lesson-cap';
    const title = document.createElement('span');
    title.textContent = this.alt || 'Lesson';
    title.addEventListener('mousedown', (e) => {
      e.preventDefault();
      reveal(view, box);
    });
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open in browser';
    open.addEventListener('click', () => window.duski.send('notes:open-lesson', this.noteId, this.src));
    cap.append(title, open);
    box.append(cap);
    void window.duski.invoke<string | null>('notes:lesson', this.noteId, this.src).then(
      (url) => {
        if (!url) return void this.missing(box, cap);
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts'); // no allow-same-origin: the lesson is an opaque origin
        frame.title = this.alt || 'Lesson';
        frame.src = url;
        const onMessage = (e: MessageEvent) => {
          const d = e.data as { type?: unknown; px?: unknown } | null;
          if (e.source !== frame.contentWindow || d?.type !== 'duski-height' || typeof d.px !== 'number' || !Number.isFinite(d.px)) return;
          frame.style.height = `${Math.min(MAX_LESSON_PX, Math.max(MIN_LESSON_PX, Math.round(d.px)))}px`;
        };
        window.addEventListener('message', onMessage);
        messageStops.set(box, () => window.removeEventListener('message', onMessage));
        box.prepend(frame);
      },
      () => this.missing(box, cap),
    );
    watchHeight(view, box);
    return box;
  }
  missing(box: HTMLElement, cap: HTMLElement): void {
    box.classList.add('cm-n-lesson-missing');
    cap.textContent = `Lesson not found: ${this.src}`;
  }
  destroy(dom: HTMLElement): void {
    observers.get(dom)?.disconnect();
    messageStops.get(dom)?.();
  }
}

class MermaidWidget extends WidgetType {
  constructor(readonly src: string) {
    super();
  }
  eq(o: MermaidWidget): boolean {
    return o.src === this.src;
  }
  get estimatedHeight(): number {
    return 240;
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div');
    div.className = 'cm-n-mermaid';
    renderMarkdown(div, '```mermaid\n' + this.src + '\n```');
    div.addEventListener('mousedown', (e) => {
      e.preventDefault();
      reveal(view, div);
    });
    div.addEventListener('click', (e) => e.stopPropagation()); // markdown.ts opens the viewer on a diagram click; here a click edits
    watchHeight(view, div);
    return div;
  }
  destroy(dom: HTMLElement): void {
    observers.get(dom)?.disconnect();
  }
}

const images = new Map<string, Promise<string | null>>(); // noteId + src → data URL
// ponytail: cached for the window's life; an image file changed on disk shows the old picture until a reload.
function image(noteId: string, src: string): Promise<string | null> {
  const key = `${noteId}\n${src}`;
  let p = images.get(key);
  if (!p) images.set(key, (p = window.duski.invoke<string | null>('notes:image', noteId, src).catch(() => null)));
  return p;
}

class ImageWidget extends WidgetType {
  constructor(readonly noteId: string, readonly src: string, readonly alt: string) {
    super();
  }
  eq(o: ImageWidget): boolean {
    return o.noteId === this.noteId && o.src === this.src && o.alt === this.alt;
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-n-img';
    span.addEventListener('mousedown', (e) => {
      e.preventDefault();
      reveal(view, span);
    });
    void image(this.noteId, this.src).then((url) => {
      if (!url) {
        span.classList.add('cm-n-img-missing');
        span.textContent = this.alt || this.src;
        return;
      }
      const img = new Image();
      img.alt = this.alt;
      img.src = url;
      span.replaceChildren(img);
    });
    watchHeight(view, span);
    return span;
  }
  destroy(dom: HTMLElement): void {
    observers.get(dom)?.disconnect();
  }
}

class TextWidget extends WidgetType {
  constructor(readonly cls: string, readonly text: string) {
    super();
  }
  eq(o: TextWidget): boolean {
    return o.cls === this.cls && o.text === this.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = this.cls;
    span.textContent = this.text;
    if (this.cls === 'cm-n-ph') span.setAttribute('aria-hidden', 'true');
    return span;
  }
}
const bullet = new TextWidget('cm-n-bullet', '•');

// ---- block decorations ----

function blockDecos(state: EditorState): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const now = new Date();
  const out: Range<Decoration>[] = [];
  tree.iterate({
    enter(n) {
      if (n.name === 'Image') {
        const url = n.node.getChild('URL');
        const marks = n.node.getChildren('LinkMark');
        const line = doc.lineAt(n.from);
        if (!url || marks.length < 2 || n.to > line.to || doc.sliceString(line.from, n.from).trim() || doc.sliceString(n.to, line.to).trim()) return;
        const src = doc.sliceString(url.from, url.to).replace(/^<(.*)>$/, '$1');
        if (LESSON.test(src) && !touches(state, line.from, line.to)) {
          const widget = new LessonWidget(state.facet(noteIdFacet), src, doc.sliceString(marks[0].to, marks[1].from));
          out.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
        }
        return false;
      }
      if (n.name !== 'FencedCode') return;
      const info = n.node.getChild('CodeInfo');
      const first = doc.lineAt(n.from);
      const last = doc.lineAt(n.to);
      if (
        info &&
        doc.sliceString(info.from, info.to).trim().toLowerCase() === 'mermaid' &&
        last.number > first.number &&
        FENCE.test(last.text) &&
        !touches(state, first.from, last.to)
      ) {
        const src = last.number > first.number + 1 ? doc.sliceString(first.to + 1, last.from - 1) : '';
        out.push(Decoration.replace({ widget: new MermaidWidget(src), block: true }).range(first.from, last.to));
      }
      return false;
    },
  });
  // ponytail: scans every line on each change and caret move; fine for notes of a few thousand lines.
  for (let n = 1; n < doc.lines; n++) {
    const line = doc.line(n);
    if (!line.text.includes('done:')) continue;
    if (isHidden(todoLine(line, tree), line, doc, now) && !touches(state, line.from, line.to)) {
      out.push(Decoration.replace({ block: true }).range(line.from, line.to));
    }
  }
  return Decoration.set(out, true);
}

const blocks = StateField.define<DecorationSet>({
  create: blockDecos,
  update(deco, tr) {
    const redo = tr.docChanged || tr.selection || tr.effects.some((e) => e.is(tick)) || syntaxTree(tr.state) !== syntaxTree(tr.startState);
    return redo ? blockDecos(tr.state) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---- inline decorations ----

function inlineDecos(view: EditorView, noteId: string): { deco: DecorationSet; atomic: DecorationSet } {
  const { state } = view;
  const { doc } = state;
  const tree = syntaxTree(state);
  const blk = state.field(blocks);
  const out: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const hide = (from: number, to: number) => from < to && out.push(Decoration.replace({}).range(from, to));
  const lineClass = (pos: number, cls: string) => out.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from));
  const covered = (pos: number) => {
    let hit = false;
    blk.between(pos, pos, (f, t) => void (hit ||= f <= pos && pos <= t));
    return hit;
  };
  const eachLine = (from: number, to: number, fn: (l: Line) => void) => {
    for (let p = from; p <= to; ) {
      const l = doc.lineAt(p);
      fn(l);
      p = l.to + 1;
    }
  };
  const todoLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    eachLine(from, to, (line) => {
      if (covered(line.from)) return;
      const t = todoLine(line, tree);
      if (!t) return;
      todoLines.add(line.number);
      todoDecos(t, line, touches(state, line.from, line.to), out, atomic);
    });

    tree.iterate({
      from,
      to,
      enter(n) {
        if (covered(n.from)) return false;
        const name = n.name;
        const shown = () => touches(state, n.from, n.to); // the caret's lines show their marks
        if (name.startsWith('ATXHeading')) {
          lineClass(n.from, `cm-n-h${Math.min(Number(name.slice(10)), 3)}`);
        } else if (name === 'HeaderMark') {
          if (n.node.parent?.name.startsWith('ATX') && !shown()) hide(n.from, doc.sliceString(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to);
        } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          if (!shown()) hide(n.from, n.to);
        } else if (name === 'InlineCode') {
          out.push(Decoration.mark({ class: 'cm-n-icode' }).range(n.from, n.to));
          if (!shown()) for (const m of n.node.getChildren('CodeMark')) hide(m.from, m.to);
          return false;
        } else if (name === 'Link') {
          const marks = n.node.getChildren('LinkMark');
          if (marks.length < 2) return;
          if (marks[0].to < marks[1].from) out.push(Decoration.mark({ class: 'cm-n-link' }).range(marks[0].to, marks[1].from));
          if (!shown()) {
            hide(n.from, marks[0].to);
            hide(marks[1].from, n.to);
          }
        } else if (name === 'URL') {
          const parent = n.node.parent?.name;
          if (parent !== 'Link' && parent !== 'Image') out.push(Decoration.mark({ class: 'cm-n-link' }).range(n.from, n.to));
        } else if (name === 'Image') {
          const url = n.node.getChild('URL');
          const marks = n.node.getChildren('LinkMark');
          if (!url || marks.length < 2 || shown() || doc.lineAt(n.from).number !== doc.lineAt(n.to).number) return; // a plugin may not replace a line break
          const src = doc.sliceString(url.from, url.to).replace(/^<(.*)>$/, '$1');
          if (LESSON.test(src)) return false; // a lesson is not a picture; the block widget shows it when alone on a line
          const alt = doc.sliceString(marks[0].to, marks[1].from);
          out.push(Decoration.replace({ widget: new ImageWidget(noteId, src, alt) }).range(n.from, n.to));
          return false;
        } else if (name === 'Blockquote') {
          eachLine(n.from, n.to, (l) => lineClass(l.from, 'cm-n-quote'));
        } else if (name === 'QuoteMark') {
          if (!shown()) hide(n.from, doc.sliceString(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to);
        } else if (name === 'ListMark') {
          if (n.node.parent?.parent?.name === 'BulletList' && !todoLines.has(doc.lineAt(n.from).number) && !shown()) {
            out.push(Decoration.replace({ widget: bullet }).range(n.from, n.to));
          }
        } else if (name === 'HorizontalRule') {
          if (!shown()) {
            lineClass(n.from, 'cm-n-hr');
            hide(n.from, n.to);
          }
        } else if (name === 'FencedCode' || name === 'CodeBlock') {
          const first = doc.lineAt(n.from).number;
          const last = doc.lineAt(n.to).number;
          eachLine(n.from, n.to, (l) => {
            const fence = name === 'FencedCode' && (l.number === first || (l.number === last && last > first && FENCE.test(l.text)));
            lineClass(l.from, `cm-n-cb${l.number === first ? ' cm-n-cb-first' : ''}${l.number === last ? ' cm-n-cb-last' : ''}${fence ? ' cm-n-fence' : ''}`);
          });
          return false;
        }
      },
    });
  }

  // The hint on an empty caret line (an empty note has CodeMirror's own placeholder).
  const head = state.selection.main;
  const line = doc.lineAt(head.head);
  if (view.hasFocus && head.empty && doc.length) {
    const t = todoLines.has(line.number) ? todoLine(line, tree) : null;
    if (!line.length) out.push(Decoration.widget({ widget: new TextWidget('cm-n-ph', HINT), side: 1 }).range(head.head));
    else if (t && t.text === t.tags && head.head === t.text) {
      out.push(Decoration.widget({ widget: new TextWidget('cm-n-ph', 'To-do. Type @ for a reminder'), side: 1 }).range(head.head));
    }
  }
  return { deco: Decoration.set(out, true), atomic: Decoration.set(atomic, true) };
}

export function livePreview(noteId: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      deco: DecorationSet;
      atomic: DecorationSet;
      timer: number;
      constructor(view: EditorView) {
        ({ deco: this.deco, atomic: this.atomic } = inlineDecos(view, noteId));
        this.timer = window.setInterval(() => view.dispatch({ effects: tick.of(null) }), 30_000);
      }
      update(u: ViewUpdate) {
        const ticked = u.transactions.some((tr) => tr.effects.some((e) => e.is(tick)));
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || ticked || syntaxTree(u.state) !== syntaxTree(u.startState)) {
          ({ deco: this.deco, atomic: this.atomic } = inlineDecos(u.view, noteId));
        }
      }
      destroy() {
        clearInterval(this.timer);
      }
    },
    { decorations: (p) => p.deco },
  );
  return [noteIdFacet.of(noteId), blocks, plugin, EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none)];
}
