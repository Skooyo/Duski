import { EditorView } from '@codemirror/view';
import { DRAWING, HELP_ID } from '../../shared/notes';
import { drawingOpen, openDrawing } from './drawing';
import { errText } from './sidebar';

// The link between a note and its drawings: `![Alt](assets/drawing-….svg)` alone on a line.

let onError: (message: string) => void = () => {};
export const setDrawingError = (fn: typeof onError) => void (onError = fn);

/** Every link to this drawing in the note: the alt text and the whole link. */
function links(view: EditorView, src: string): { from: number; to: number; alt: [number, number] }[] {
  const text = view.state.doc.toString();
  const out = [];
  for (const m of text.matchAll(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g)) {
    if (m[2] === src) out.push({ from: m.index, to: m.index + m[0].length, alt: [m.index + 2, m.index + 2 + m[1].length] as [number, number] });
  }
  return out;
}

/** Takes the drawing's line out of the note. The file stays in notes/assets/, so Ctrl+Z brings it back. */
export function removeDrawing(view: EditorView, src: string): void {
  const l = links(view, src)[0];
  if (!l) return;
  const { doc } = view.state;
  const line = doc.lineAt(l.from);
  const alone = line.from === l.from && line.to === l.to;
  view.dispatch({ changes: { from: l.from, to: alone ? Math.min(doc.length, line.to + 1) : l.to }, userEvent: 'delete' });
}

export function editDrawing(view: EditorView, noteId: string, src: string | null, alt = 'Drawing'): void {
  if (drawingOpen()) return;
  if (noteId === HELP_ID) return onError('This page is not saved, so it cannot hold a drawing. Open a note first.');
  openDrawing({
    noteId,
    src,
    alt,
    onCreate: (target, name) => insert(view, `![${name}](${target})`),
    onAlt: (target, name) => {
      const changes = links(view, target).map((l) => ({ from: l.alt[0], to: l.alt[1], insert: name }));
      if (changes.length) view.dispatch({ changes, userEvent: 'input' });
    },
    onEmpty: (target) => removeDrawing(view, target),
    onClose: () => {
      view.focus();
      // The picture has its height only now; without this it can end up under the window's edge.
      setTimeout(() => view.dom.isConnected && view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { yMargin: 40 }) }), 100);
    },
  }).catch((err) => onError(`Could not open the drawing: ${errText(err)}`));
}

/** On the caret's line when it is empty, else on a new line under it. The caret goes to the line after. */
function insert(view: EditorView, link: string): void {
  if (!view.dom.isConnected) return;
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  const text = `${line.text.trim() ? '\n\n' : ''}${link}\n`;
  const from = line.text.trim() ? line.to : line.from;
  view.dispatch({ changes: { from, to: line.to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input', scrollIntoView: true });
}

/** Ctrl+Shift+D and the Draw button: edits the drawing on the caret's line, else starts a new one. */
export function draw(view: EditorView, noteId: string): boolean {
  const m = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(view.state.doc.lineAt(view.state.selection.main.head).text);
  if (m && DRAWING.test(m[2])) editDrawing(view, noteId, m[2], m[1]);
  else editDrawing(view, noteId, null);
  return true;
}
