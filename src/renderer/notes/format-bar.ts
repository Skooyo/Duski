import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, type Command, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { inCode } from './todos';

// The bar above a text selection: formatting, then Ask Duski on exactly that text. Alt+F10 moves the focus into it.

export interface BarItem {
  label: string;
  text: string;
  key?: string;
  run: Command;
}

class Bar {
  dom = document.createElement('div');
  pointer = false; // the mouse is still selecting: wait for its release
  hide = () => void (this.dom.hidden = true);
  down = (e: PointerEvent) => {
    if (this.dom.contains(e.target as Node)) return;
    this.pointer = true;
    this.hide();
  };
  up = () => {
    if (!this.pointer) return;
    this.pointer = false;
    setTimeout(() => this.show()); // a click that clears the selection is handled first
  };

  constructor(readonly view: EditorView, items: BarItem[]) {
    const { dom } = this;
    dom.className = 'n-bar';
    dom.hidden = true;
    dom.setAttribute('role', 'toolbar');
    dom.setAttribute('aria-label', 'Selected text');
    items.forEach((it, i) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: it.text, title: it.key ? `${it.label} (${it.key})` : it.label });
      b.setAttribute('aria-label', it.label);
      b.tabIndex = i ? -1 : 0;
      b.addEventListener('click', () => {
        view.focus();
        it.run(view);
      });
      if (it.text === 'Explain') dom.append(document.createElement('i'));
      dom.append(b);
    });
    dom.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the selection
    dom.addEventListener('keydown', (e) => {
      const all = [...dom.querySelectorAll('button')];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length].focus();
      else if (e.key === 'Escape') view.focus();
      else return;
      e.preventDefault();
    });
    document.body.append(dom);
    document.addEventListener('focusin', this.focusMoved);
    addEventListener('pointerdown', this.down, true);
    addEventListener('pointerup', this.up, true);
    addEventListener('scroll', this.hide, true);
    addEventListener('resize', this.hide);
  }

  focusMoved = (e: FocusEvent) => {
    const to = e.target as Node;
    if (!this.dom.contains(to) && to !== this.view.contentDOM) this.hide();
  };

  update(u: ViewUpdate): void {
    if (u.selectionSet || u.docChanged) this.show();
  }

  show(): void {
    const { view } = this;
    const { main } = view.state.selection;
    if (main.empty || this.pointer || !view.hasFocus || !view.state.sliceDoc(main.from, main.to).trim() || inCode(syntaxTree(view.state), main.from)) return this.hide();
    view.requestMeasure({
      key: this,
      read: (v) => [v.coordsAtPos(main.from, 1), v.coordsAtPos(main.to, -1)],
      write: ([a, b]) => {
        if (!a || !b || !view.state.selection.main.eq(main)) return this.hide();
        this.dom.hidden = false;
        const { offsetWidth: w, offsetHeight: h } = this.dom;
        const x = a.top === b.top ? (a.left + b.right) / 2 - w / 2 : a.left;
        const above = a.top - h - 6;
        const left = Math.max(8, view.dom.getBoundingClientRect().left); // not over the sidebar
        this.dom.style.left = `${Math.max(8, Math.min(Math.max(x, left), innerWidth - w - 8))}px`;
        this.dom.style.top = `${Math.min(above >= 56 ? above : b.bottom + 6, innerHeight - h - 8)}px`; // 56: under the top bar
      },
    });
  }

  destroy(): void {
    this.dom.remove();
    document.removeEventListener('focusin', this.focusMoved);
    removeEventListener('pointerdown', this.down, true);
    removeEventListener('pointerup', this.up, true);
    removeEventListener('scroll', this.hide, true);
    removeEventListener('resize', this.hide);
  }
}

export function formatBar(items: BarItem[]): Extension {
  const bar = ViewPlugin.define((view) => new Bar(view, items));
  const enter: Command = (view) => {
    const { dom } = view.plugin(bar)!;
    if (dom.hidden) return false;
    dom.querySelector('button')!.focus();
    return true;
  };
  return [bar, keymap.of([{ key: 'Alt-F10', run: enter }])];
}
