import { Annotation, EditorSelection, EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder, type Command } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, indentUnit, syntaxHighlighting, syntaxTree, type Language } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript';
import { pythonLanguage } from '@codemirror/lang-python';
import { jsonLanguage } from '@codemirror/lang-json';
import { cssLanguage } from '@codemirror/lang-css';
import { htmlLanguage } from '@codemirror/lang-html';
import { StandardSQL } from '@codemirror/lang-sql';
import { rustLanguage } from '@codemirror/lang-rust';
import { cppLanguage } from '@codemirror/lang-cpp';
import { javaLanguage } from '@codemirror/lang-java';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { tags as t } from '@lezer/highlight';
import { noteName } from '../../shared/notes';
import { draw, setDrawingError } from './drawing-link';
import { formatBar } from './format-bar';
import { errText } from './sidebar';
import { startAsk } from './slash';
import { HINT, livePreview } from './live-preview';
import { diff, enterAfterTags, inCode, joinLines, toggleAtCaret, todos } from './todos';

export interface NoteEditor {
  view: EditorView;
  getText(): string;
  /** An outside change: replaces the text, keeps the caret's line and column where possible, does NOT call onChange. */
  setText(text: string): void;
  /** Scrolls to the 0-based line, puts the caret at its end, focuses. */
  gotoLine(line: number): void;
  focus(): void;
  destroy(): void;
}

const external = Annotation.define<boolean>();

// An explicit list: @codemirror/language-data would bundle every language into the window's script.
const sh = StreamLanguage.define(shell);
const ps = StreamLanguage.define(powerShell);
const yml = StreamLanguage.define(yaml);
const LANGS: Record<string, Language> = {
  js: javascriptLanguage, javascript: javascriptLanguage, jsx: jsxLanguage,
  ts: typescriptLanguage, typescript: typescriptLanguage, tsx: tsxLanguage,
  python: pythonLanguage, py: pythonLanguage, json: jsonLanguage, css: cssLanguage, html: htmlLanguage, sql: StandardSQL.language,
  rust: rustLanguage, rs: rustLanguage, c: cppLanguage, cpp: cppLanguage, 'c++': cppLanguage, java: javaLanguage,
  shell: sh, bash: sh, sh, powershell: ps, ps1: ps, yaml: yml, yml, toml: StreamLanguage.define(toml),
};

// Colors from the --n-* tokens, so they follow light and dark.
const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.processingInstruction, t.contentSeparator, t.url, t.quote], color: 'var(--n-mute)' },
  { tag: t.monospace, fontFamily: 'var(--n-mono)' },
  { tag: t.comment, color: 'var(--n-mute)', fontStyle: 'italic' },
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: 'var(--n-kw)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--n-ok)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--n-warn)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.propertyName, t.attributeName], color: 'var(--n-fn)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--n-accent-strong)' },
  { tag: [t.meta, t.invalid], color: 'var(--n-bad)' },
]);

/** Ctrl+B / Ctrl+I: wraps the selection in the mark, or takes the mark off when it is already around it. */
function wrap(mark: string): Command {
  const n = mark.length;
  return ({ state, dispatch }) => {
    const around = (from: number, to: number) =>
      state.sliceDoc(from - n, from) === mark && state.sliceDoc(to, to + n) === mark &&
      // '*' next to another '*' is part of a bold mark
      (n > 1 || state.sliceDoc(from - 2, from) !== '**' || state.sliceDoc(from - 3, from) === '***');
    const tr = state.changeByRange((r) =>
      around(r.from, r.to)
        ? { changes: [{ from: r.from - n, to: r.from }, { from: r.to, to: r.to + n }], range: EditorSelection.range(r.anchor - n, r.head - n) }
        : { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: EditorSelection.range(r.anchor + n, r.head + n) },
    );
    dispatch(state.update(tr, { userEvent: 'input', scrollIntoView: true }));
    return true;
  };
}

/** Ctrl+K: makes the selection a link and puts the caret where the address goes. */
const link: Command = ({ state, dispatch }) => {
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  if (r.empty || text.includes('\n')) return false;
  dispatch(state.update({ changes: { from: r.from, to: r.to, insert: `[${text}]()` }, selection: { anchor: r.from + text.length + 3 }, userEvent: 'input' }));
  return true;
};

/** "[] " at a line start becomes "- [ ] ", the old Todo window's shortcut. */
const todoShortcut = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== ' ' || from !== to) return false;
  const line = view.state.doc.lineAt(from);
  const before = line.text.slice(0, from - line.from);
  const m = /^(\s*)(?:([-*+]) )?\[ ?\]$/.exec(before);
  if (!m || inCode(syntaxTree(view.state), line.from)) return false;
  const insert = `${m[1]}${m[2] ?? '-'} [ ] `;
  if (insert === before + ' ') return false;
  view.dispatch({ changes: { from: line.from, to: from, insert }, selection: { anchor: line.from + insert.length }, userEvent: 'input.type' });
  return true;
});

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Pasted or dropped image files: saved under notes/assets/, then linked at the caret. Other content goes the normal way. */
function addImages(view: EditorView, noteId: string, e: Event, files: FileList | undefined, onError: (message: string) => void): boolean {
  const list = [...(files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (!list.length) return false;
  e.preventDefault();
  void (async () => {
    for (const f of list) {
      const target = await window.duski.invoke<string>('notes:save-image', noteId, await readDataUrl(f));
      if (!view.dom.isConnected) return;
      view.dispatch(view.state.replaceSelection(`![](${target})`), { userEvent: 'input.paste', scrollIntoView: true });
    }
  })().catch((err) => onError(`Could not add the image: ${errText(err)}`));
  return true;
}

export function createEditor(o: { parent: HTMLElement; noteId: string; text: string; onChange: (text: string) => void; onError: (message: string) => void; extensions?: Extension[] }): NoteEditor {
  setDrawingError(o.onError);
  const view = new EditorView({
    parent: o.parent,
    state: EditorState.create({
      doc: o.text,
      extensions: [
        o.extensions ?? [],
        Prec.highest(
          keymap.of([
            { key: 'Enter', run: enterAfterTags },
            { key: 'Backspace', run: joinLines(false) },
            { key: 'Delete', run: joinLines(true) },
          ]),
        ),
        keymap.of([
          { key: 'Mod-b', run: wrap('**') },
          { key: 'Mod-i', run: wrap('*') },
          { key: 'Mod-k', run: link },
          { key: 'Mod-Shift-d', run: (v) => draw(v, o.noteId) },
          { key: 'Mod-Enter', run: toggleAtCaret },
          { key: 'Tab', run: indentMore, shift: indentLess },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': noteName(o.noteId) }),
        indentUnit.of('  '),
        markdown({ base: markdownLanguage, codeLanguages: (info) => LANGS[info.trim().split(/\s/)[0].toLowerCase()] ?? null, completeHTMLTags: false }),
        syntaxHighlighting(highlight),
        placeholder(HINT),
        livePreview(o.noteId),
        todos,
        todoShortcut,
        formatBar([
          { label: 'Bold', key: 'Ctrl+B', text: 'B', run: wrap('**') },
          { label: 'Italic', key: 'Ctrl+I', text: 'I', run: wrap('*') },
          { label: 'Strikethrough', text: 'S', run: wrap('~~') },
          { label: 'Code', text: '</>', run: wrap('`') },
          { label: 'Link', key: 'Ctrl+K', text: 'Link', run: link },
          { label: 'Explain the selection', text: 'Explain', run: (v) => (startAsk(v, 'explain'), true) },
          { label: 'Ask Duski about the selection', text: 'Ask Duski', run: (v) => (startAsk(v, 'ask'), true) },
        ]),
        EditorView.domEventHandlers({
          paste: (e, v) => addImages(v, o.noteId, e, e.clipboardData?.files, o.onError),
          dragover: (e) => void (e.dataTransfer?.types.includes('Files') && e.preventDefault()), // else the drop may not fire
          drop: (e, v) => {
            const files = e.dataTransfer?.files;
            if (![...(files ?? [])].some((f) => f.type.startsWith('image/'))) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos !== null) v.dispatch({ selection: { anchor: pos } });
            return addImages(v, o.noteId, e, files, o.onError);
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(external))) o.onChange(u.state.doc.toString());
        }),
      ],
    }),
  });
  view.dispatch({ selection: { anchor: 0 } }); // through the caret filter: the first line can be a hidden to-do

  return {
    view,
    getText: () => view.state.doc.toString(),
    setText(text) {
      const { state } = view;
      const old = state.doc.toString();
      if (text === old) return;
      const head = state.selection.main.head;
      const was = state.doc.lineAt(head);
      const doc = state.toText(text);
      const line = doc.line(Math.min(was.number, doc.lines));
      view.dispatch({
        changes: diff(0, old, text),
        selection: { anchor: Math.min(line.from + head - was.from, line.to) },
        annotations: [external.of(true), Transaction.addToHistory.of(false)],
      });
    },
    gotoLine(n) {
      const { doc } = view.state;
      const line = doc.line(Math.max(1, Math.min(n + 1, doc.lines)));
      view.dispatch({ selection: { anchor: line.to }, effects: EditorView.scrollIntoView(line.to, { y: 'center' }) });
      view.focus();
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
