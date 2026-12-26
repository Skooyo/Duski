import { Facet, StateEffect, StateField, type EditorState, type Extension, type Line, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { DRAWING } from '../../shared/notes';
import { tagsInLine } from '../../shared/search';
import { copyFrom, copyImage, copySvg } from '../lib/copy-image';
import { renderMarkdown } from '../lib/markdown';
import { editDrawing, removeDrawing } from './drawing-link';
import { TableWidget } from './table';
import { inCode, isHidden, todoDecos, todoLine } from './todos';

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
    div.insertAdjacentHTML('beforeend', '<div class="cm-n-acts"><button type="button">Copy image</button></div>');
    const copy = div.querySelector<HTMLButtonElement>('.cm-n-acts button')!;
    copy.addEventListener('click', () => {
      const svg = div.querySelector<SVGSVGElement>('.diagram svg');
      if (svg) copyFrom(copy, () => copySvg(svg, ...paper(div.querySelector('.diagram')!)));
    });
    div.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (e.target !== copy) reveal(view, div);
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

/** The background and text color a picture has in the note, for a copy that looks the same. */
function paper(el: Element): [string, string] {
  const css = getComputedStyle(el);
  return [css.backgroundColor, css.color];
}

const versions = new Map<string, number>(); // drawing file name → how often it was saved while this window is open
const redraw = StateEffect.define<null>();
const baseName = (src: string) => src.slice(src.lastIndexOf('/') + 1);

/** A drawing alone on its line: always the picture, also on the caret's line, since its source is only a file name. */
class DrawingWidget extends WidgetType {
  constructor(readonly noteId: string, readonly src: string, readonly alt: string, readonly caret: boolean, readonly version = versions.get(baseName(src)) ?? 0) {
    super();
  }
  eq(o: DrawingWidget): boolean {
    return this.same(o) && o.caret === this.caret && o.version === this.version;
  }
  same(o: DrawingWidget): boolean {
    return o.noteId === this.noteId && o.src === this.src && o.alt === this.alt;
  }
  get estimatedHeight(): number {
    return 240;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-n-drawing';
    box.innerHTML = `<button type="button" class="cm-n-drawing-open"><span>Loading drawing…</span></button>
      <div class="cm-n-acts"><button type="button">Edit</button><button type="button">Copy image</button><button type="button">Remove</button></div>`;
    const [open, edit, copy, remove] = box.querySelectorAll('button');
    open.setAttribute('aria-label', `Edit drawing: ${this.alt}`);
    edit.setAttribute('aria-label', `Edit drawing: ${this.alt}`);
    edit.tabIndex = -1; // the picture is the same button
    remove.setAttribute('aria-label', `Remove drawing: ${this.alt}`);
    box.addEventListener('mousedown', (e) => e.preventDefault());
    open.addEventListener('click', () => editDrawing(view, this.noteId, this.src, this.alt));
    edit.addEventListener('click', () => editDrawing(view, this.noteId, this.src, this.alt));
    copy.addEventListener('click', () => {
      const img = open.querySelector('img');
      if (img) copyFrom(copy, () => copyImage(img.src, paper(open)[0]));
    });
    remove.addEventListener('click', () => (removeDrawing(view, this.src), view.focus()));
    this.fill(box);
    watchHeight(view, box);
    return box;
  }
  /** Keeps the element when only the caret or the picture changed, so it does not flicker. */
  updateDOM(box: HTMLElement, _view: EditorView, from: WidgetType): boolean {
    if (!(from instanceof DrawingWidget) || !this.same(from)) return false;
    if (from.version !== this.version) this.fill(box);
    box.classList.toggle('cm-n-caret', this.caret);
    return true;
  }
  fill(box: HTMLElement): void {
    box.classList.toggle('cm-n-caret', this.caret);
    const open = box.querySelector('button')!;
    void image(this.noteId, this.src).then((url) => {
      if (!url) return void (open.textContent = `Drawing not found: ${this.src}`);
      const img = new Image();
      img.alt = '';
      img.src = url;
      open.replaceChildren(img);
    });
  }
  ignoreEvent(): boolean {
    return true;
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

function blockDecos(state: EditorState): Blocks {
  const { doc } = state;
  const tree = syntaxTree(state);
  const now = new Date();
  const out: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  tree.iterate({
    enter(n) {
      if (n.name === 'Image') {
        const url = n.node.getChild('URL');
        const marks = n.node.getChildren('LinkMark');
        const line = doc.lineAt(n.from);
        if (!url || marks.length < 2 || n.to > line.to || doc.sliceString(line.from, n.from).trim() || doc.sliceString(n.to, line.to).trim()) return;
        const src = doc.sliceString(url.from, url.to).replace(/^<(.*)>$/, '$1');
        if (DRAWING.test(src)) {
          const alt = doc.sliceString(marks[0].to, marks[1].from);
          const deco = Decoration.replace({ widget: new DrawingWidget(state.facet(noteIdFacet), src, alt, touches(state, line.from, line.to)), block: true }).range(line.from, line.to);
          out.push(deco);
          atomic.push(deco); // Backspace after a drawing takes the whole link
        }
        if (LESSON.test(src) && !touches(state, line.from, line.to)) {
          const widget = new LessonWidget(state.facet(noteIdFacet), src, doc.sliceString(marks[0].to, marks[1].from));
          out.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
        }
        return false;
      }
      if (n.name === 'Table' && n.node.parent?.name === 'Document') {
        const [from, to] = [doc.lineAt(n.from).from, doc.lineAt(n.to).to];
        if (!touches(state, from, to)) out.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(from, to)), block: true }).range(from, to));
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
  return { deco: Decoration.set(out, true), atomic: Decoration.set(atomic, true) };
}

interface Blocks {
  deco: DecorationSet;
  atomic: DecorationSet;
}

const blocks = StateField.define<Blocks>({
  create: blockDecos,
  update(deco, tr) {
    const redo = tr.docChanged || tr.selection || tr.effects.some((e) => e.is(tick) || e.is(redraw)) || syntaxTree(tr.state) !== syntaxTree(tr.startState);
    return redo ? blockDecos(tr.state) : deco;
  },
  provide: (f) => [EditorView.decorations.from(f, (b) => b.deco), EditorView.atomicRanges.of((view) => view.state.field(f).atomic)],
});

// ---- inline decorations ----

function inlineDecos(view: EditorView, noteId: string): { deco: DecorationSet; atomic: DecorationSet } {
  const { state } = view;
  const { doc } = state;
  const tree = syntaxTree(state);
  const blk = state.field(blocks).deco;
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
      for (const tag of tagsInLine(line.text)) {
        const at = line.from + tag.from;
        if (!inCode(tree, at)) out.push(Decoration.mark({ class: 'cm-n-tag' }).range(at, line.from + tag.to));
      }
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

let liveView: EditorView | null = null; // the window's one editor
window.duski.on('notes:drawing', (file: string) => {
  versions.set(file, (versions.get(file) ?? 0) + 1);
  for (const key of images.keys()) if (key.endsWith(`/${file}`)) images.delete(key);
  if (liveView?.dom.isConnected) liveView.dispatch({ effects: redraw.of(null) });
});

export function livePreview(noteId: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      deco: DecorationSet;
      atomic: DecorationSet;
      timer: number;
      constructor(readonly view: EditorView) {
        liveView = view;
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
