import DOMPurify from 'dompurify';
import { Marked } from 'marked';

/** Markdown for Ask and Chat replies: ```mermaid and ```svg blocks become diagrams. A click opens the viewer. */

type Diagram = { lang: 'mermaid' | 'svg'; src: string; svg?: string; legend?: string; error?: string; started?: boolean };

// Report-builder style: each unmarked flowchart box is filled by the words in its label; unmatched boxes are steps.
const KINDS: [string, RegExp][] = [
  ['kstore', /\b(db|dbs|database|databases|sql|postgres|mysql|redis|cache|caches|cached|store|stores|storage|table|tables|index|indexes|log|logs|wal|files?|bucket|s3|disk|warehouse|lake|replicas?|shards?|snapshots?|blob)\b/i],
  ['kmsg', /\b(queues?|topics?|kafka|streams?|events?|bus|broker|pub\/sub|outbox|messages?|webhooks?|cdc|notifications?)\b/i],
  ['kwho', /\b(users?|clients?|browsers?|app|apps|caller|callers|mobile|phone|customers?|drivers?|riders?|human|reviewers?|frontend|viewers?|players?)\b/i],
  ['kai', /\b(llms?|models?|agents?|embeddings?|vectors?|gpus?|prompts?|tokens?|rag|rerank|reranker|retriever|judge|inference|claude)\b/i],
];
// Class name -> fill color variable (static/style.css) and legend text.
const KEY: Record<string, [string, string]> = {
  kstep: ['--k-step', 'Services and steps'], kstore: ['--k-store', 'Storage'], kmsg: ['--k-msg', 'Queues and events'],
  kwho: ['--k-who', 'Users and clients'], kai: ['--k-ai', 'AI models'],
  now: ['--nowmid', 'Look here'], bad: ['--badmid', 'Broken'], good: ['--goodmid', 'Fixed'],
};
const MARKS = ['now', 'bad', 'good'];
const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const diagrams: Diagram[] = [];
const ids = new Map<string, number>(); // lang + source -> index in diagrams, so a re-render reuses the result
let listener = () => {};
let mermaid: Promise<any> | null = null;
let queue = Promise.resolve(); // mermaid.render is not safe to run in parallel

const md = new Marked({
  renderer: {
    code({ lang, text, raw }) {
      const kind = lang?.trim().toLowerCase();
      if (kind !== 'mermaid' && kind !== 'svg') return false;
      // An unclosed fence is still streaming: its source is not complete yet.
      if (!/(^|\n) {0,3}(`{3,}|~{3,})[ \t]*\n*$/.test(raw.slice(3))) return '<figure class="diagram pending">Drawing diagram…</figure>';
      const key = `${kind}\n${text}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = diagrams.push({ lang: kind, src: text }) - 1;
        ids.set(key, id);
      }
      return `<figure class="diagram" data-diagram="${id}"></figure>`;
    },
  },
});

/** Called after a diagram finishes (it can change the height of the reply). */
export function onDiagramChange(fn: () => void): void {
  listener = fn;
}

export function renderMarkdown(el: HTMLElement, raw: string, breaks = false): void {
  // Claude output can contain HTML; sanitize before it touches the DOM.
  el.innerHTML = DOMPurify.sanitize(md.parse(raw, { async: false, breaks }) as string);
  for (const fig of el.querySelectorAll<HTMLElement>('figure[data-diagram]')) {
    const d = diagrams[Number(fig.dataset.diagram)];
    if (d.lang === 'svg' && !d.started) prepareSvg(d);
    if (d.lang === 'mermaid' && !d.started) void renderMermaid(d, Number(fig.dataset.diagram));
    fill(fig, d);
  }
}

/** One line of markdown, without a paragraph around it: a table cell. */
export function renderInline(el: HTMLElement, raw: string): void {
  el.innerHTML = DOMPurify.sanitize(md.parseInline(raw, { async: false }) as string);
}

function fill(fig: HTMLElement, d: Diagram): void {
  fig.classList.toggle('pending', !d.svg && !d.error);
  fig.classList.toggle('failed', !!d.error);
  if (d.svg) {
    fig.innerHTML = d.svg + (d.legend ?? '');
    fig.tabIndex = 0;
    fig.role = 'button';
    fig.title = 'Click to enlarge';
    fig.ariaLabel = 'Diagram. Press Enter to enlarge.';
  } else if (d.error) {
    const source = document.createElement('details');
    const summary = document.createElement('summary');
    const pre = document.createElement('pre');
    summary.textContent = 'Show source';
    pre.textContent = d.src;
    source.append(summary, pre);
    const note = Object.assign(document.createElement('p'), { className: 'note', textContent: 'Diagram could not render.' });
    note.title = d.error;
    fig.replaceChildren(note, source);
  } else {
    fig.textContent = 'Drawing diagram…';
  }
}

function prepareSvg(d: Diagram): void {
  d.started = true;
  const t = document.createElement('template');
  t.innerHTML = DOMPurify.sanitize(d.src);
  const svg = t.content.querySelector('svg');
  if (!svg) return void (d.error = 'No <svg> element');
  // Without a viewBox the SVG cannot scale to the window width.
  const w = parseFloat(svg.getAttribute('width') ?? '');
  const h = parseFloat(svg.getAttribute('height') ?? '');
  if (!svg.hasAttribute('viewBox') && w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  d.svg = svg.outerHTML;
}

async function renderMermaid(d: Diagram, id: number): Promise<void> {
  d.started = true;
  const job = queue.then(async () => {
    const m = await loadMermaid();
    initMermaid(m);
    let src = d.src;
    if (/^\s*(flowchart|graph)\b/.test(src)) {
      const ink = css('--text');
      const plain = src + MARKS.map((k) => `\nclassDef ${k} fill:${css(KEY[k][0])},color:${ink}`).join('');
      const k = kinds(src, ink);
      const marks = MARKS.filter((x) => new RegExp(`:::${x}\\b`).test(src));
      // The kind colors are extra: if they break a diagram, draw it without them.
      const full = (await m.parse(plain + k.defs, { suppressErrors: true })) !== false;
      src = full ? plain + k.defs : plain;
      d.legend = legend([...(full ? k.used : []), ...marks]);
    }
    const { svg } = await m.render(`duski-mmd-${id}`, src);
    d.svg = DOMPurify.sanitize(svg);
  });
  queue = job.catch(() => {});
  try {
    await job;
  } catch (err) {
    d.error = err instanceof Error ? err.message : String(err);
    document.getElementById(`dduski-mmd-${id}`)?.remove(); // mermaid can leave its scratch element behind on an error
  }
  for (const fig of document.querySelectorAll<HTMLElement>(`figure[data-diagram="${id}"]`)) fill(fig, d);
  listener();
}

function loadMermaid(): Promise<any> {
  mermaid ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '../dist/renderer/mermaid.min.js';
    // Mermaid measures label text, so it waits for Virgil or the boxes come out the wrong size.
    s.onload = () => void document.fonts.load('16px Virgil').catch(() => {}).then(() => resolve((globalThis as any).mermaid));
    s.onerror = () => reject(new Error('Mermaid did not load'));
    document.head.append(s);
  });
  return mermaid;
}

/** Hand-drawn look in the current scheme's colors, read again per diagram so a theme switch applies to new ones. */
function initMermaid(m: any): void {
  const [bg, panel, line, text, muted] = ['--bg', '--panel', '--line', '--text', '--muted'].map(css);
  // htmlLabels off: labels become SVG text, so DOMPurify keeps them and the viewer scales them.
  m.initialize({
    startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'base', look: 'handDrawn', handDrawnSeed: 3,
    htmlLabels: false, flowchart: { htmlLabels: false, curve: 'basis' }, fontFamily: 'Virgil, Segoe UI, sans-serif',
    themeVariables: {
      background: bg, primaryColor: panel, primaryTextColor: text, primaryBorderColor: muted, lineColor: muted, textColor: text, fontSize: '16px',
      clusterBkg: panel, clusterBorder: line, edgeLabelBackground: bg,
      actorBkg: css('--k-step'), actorBorder: muted, actorTextColor: text, signalColor: text, signalTextColor: text,
      noteBkgColor: panel, noteTextColor: text, noteBorderColor: line, labelBoxBkgColor: panel, labelTextColor: text, loopTextColor: text,
    },
  });
}

/** One classDef + class line per kind for the flowchart's unmarked boxes, and the kinds it uses. */
function kinds(src: string, ink: string): { defs: string; used: string[] } {
  const groups: Record<string, string[]> = { kstep: [], kstore: [], kmsg: [], kwho: [], kai: [] };
  const seen = new Set<string>();
  const marked = new Set<string>();
  const re = /(?:^|[\s>|&])([A-Za-z_]\w*)\s*(\[\[|\[\(|\(\[|\(\(|\{\{|\[|\(|>)\s*"?([^\])}"\n]*)"?\s*(?:\]\]|\)\]|\]\)|\)\)|\}\}|\]|\))(:::)?/g;
  for (const line of src.split('\n')) {
    if (/^\s*(subgraph|classDef|class|style|linkStyle|click|direction)\b/.test(line)) continue;
    for (const [, id, , label, mark] of line.matchAll(re)) {
      if (mark) marked.add(id);
      if (seen.has(id) || /^(end|flowchart|graph|subgraph)$/.test(id)) continue;
      seen.add(id);
      groups[KINDS.find(([, r]) => r.test(label))?.[0] ?? 'kstep'].push(id);
    }
  }
  let defs = '';
  const used: string[] = [];
  for (const [k, all] of Object.entries(groups)) {
    const list = all.filter((x) => !marked.has(x));
    if (!list.length) continue;
    // Hex only: Mermaid style lines split on commas. No stroke: in the hand-drawn look a stroke turns the hatched fill solid.
    defs += `\nclassDef ${k} fill:${css(KEY[k][0])},color:${ink}\nclass ${list.join(',')} ${k}`;
    used.push(k);
  }
  return { defs, used };
}

function legend(keys: string[]): string {
  if (!keys.length) return '';
  return `<ul class="legend" aria-label="Diagram colors">${keys.map((k) => `<li><i style="background:var(${KEY[k][0]})"></i>${KEY[k][1]}</li>`).join('')}</ul>`;
}

function enlarge(fig: HTMLElement): void {
  const d = diagrams[Number(fig.dataset.diagram)];
  if (d?.svg) window.duski.send('viewer:open', d.svg);
}

document.addEventListener('click', (e) => {
  const fig = (e.target as Element).closest?.<HTMLElement>('figure[data-diagram]');
  if (fig) enlarge(fig);
});
document.addEventListener('keydown', (e) => {
  const fig = (e.target as Element).closest?.<HTMLElement>('figure[data-diagram]');
  if (fig && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    enlarge(fig);
  }
});
