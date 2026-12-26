// A drawing is one SVG file under notes/assets/. The picture is for every viewer; data-duski holds the shapes, so Duski can edit it again.

export type Color = 0 | 1 | 2 | 3 | 4 | 5;
export type Size = 0 | 1 | 2;
export type LineKind = 'line' | 'arrow' | 'box' | 'oval';
interface Look {
  c: Color;
  w: Size;
}
export type Shape =
  | (Look & { t: 'pen'; p: number[] }) // x, y, x, y, …
  | (Look & { t: LineKind; x: number; y: number; x2: number; y2: number })
  | (Look & { t: 'text'; x: number; y: number; s: string }); // x, y: top left

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const COLORS: { name: string; light: string; dark: string }[] = [
  { name: 'Ink', light: '#1b1d22', dark: '#e7e9ee' },
  { name: 'Blue', light: '#2f6fd6', dark: '#6aa7ff' },
  { name: 'Red', light: '#d63a1a', dark: '#ff7a5c' },
  { name: 'Green', light: '#1a8549', dark: '#4fd88a' },
  { name: 'Amber', light: '#b87a00', dark: '#ffd24d' },
  { name: 'Purple', light: '#8a44cf', dark: '#c08bff' },
];
export const WIDTHS = [2, 4, 8];
export const TEXT_PX = [16, 22, 32];
export const FONT = "'Segoe Print', 'Segoe UI', sans-serif"; // system fonts only: an SVG shown as an image cannot load one
export const LINE_HEIGHT = 1.5;

/** Both the note's picture and the canvas use these classes, so a drawing follows light and dark in both. */
export const STYLE =
  COLORS.map((c, i) => `.dk${i}{color:${c.light}}`).join('') +
  `@media(prefers-color-scheme:dark){${COLORS.map((c, i) => `.dk${i}{color:${c.dark}}`).join('')}}`;

const n1 = (n: number) => String(Math.round(n * 10) / 10);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The SVG path of a stroke or a shape. */
export function pathOf(s: Exclude<Shape, { t: 'text' }>): string {
  if (s.t === 'pen') {
    const { p } = s;
    let d = `M${n1(p[0])} ${n1(p[1])}`;
    if (p.length < 6) return d + `L${n1(p[p.length - 2] + 0.1)} ${n1(p[p.length - 1])}`; // a dot, or a two-point stroke
    // Curves through the midpoints, so a fast stroke has no corners.
    for (let i = 2; i < p.length - 2; i += 2) d += `Q${n1(p[i])} ${n1(p[i + 1])} ${n1((p[i] + p[i + 2]) / 2)} ${n1((p[i + 1] + p[i + 3]) / 2)}`;
    return d + `L${n1(p[p.length - 2])} ${n1(p[p.length - 1])}`;
  }
  const { x, y, x2, y2 } = s;
  if (s.t === 'box') return `M${n1(x)} ${n1(y)}H${n1(x2)}V${n1(y2)}H${n1(x)}Z`;
  if (s.t === 'oval') {
    const [rx, ry] = [Math.abs(x2 - x) / 2, Math.abs(y2 - y) / 2].map(n1);
    const [l, r, cy] = [Math.min(x, x2), Math.max(x, x2), (y + y2) / 2].map(n1);
    return `M${l} ${cy}A${rx} ${ry} 0 1 0 ${r} ${cy}A${rx} ${ry} 0 1 0 ${l} ${cy}Z`;
  }
  let d = `M${n1(x)} ${n1(y)}L${n1(x2)} ${n1(y2)}`;
  if (s.t === 'arrow') {
    const a = Math.atan2(y2 - y, x2 - x);
    const len = 10 + WIDTHS[s.w] * 2.5;
    const tip = (off: number) => `${n1(x2 - len * Math.cos(a + off))} ${n1(y2 - len * Math.sin(a + off))}`;
    d += `M${tip(0.5)}L${n1(x2)} ${n1(y2)}L${tip(-0.5)}`;
  }
  return d;
}

export function markup(s: Shape): string {
  if (s.t !== 'text')
    return `<path class="dk${s.c}" fill="none" stroke="currentColor" stroke-width="${WIDTHS[s.w]}" stroke-linecap="round" stroke-linejoin="round" d="${pathOf(s)}"/>`;
  const px = TEXT_PX[s.w];
  const lines = s.s.split('\n').map((l, i) => `<tspan x="${n1(s.x)}" y="${n1(s.y + px * (i * LINE_HEIGHT + 1.1))}">${esc(l) || ' '}</tspan>`);
  return `<text class="dk${s.c}" fill="currentColor" font-family="${FONT}" font-size="${px}">${lines.join('')}</text>`;
}

export function toSvg(shapes: Shape[], box: Box): string {
  const pad = 12;
  const [w, h] = [box.width + pad * 2, box.height + pad * 2].map(Math.ceil);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${n1(box.x - pad)} ${n1(box.y - pad)} ${w} ${h}" data-duski="${esc(JSON.stringify(shapes))}"><style>${STYLE}</style>${shapes.map(markup).join('')}</svg>`;
}

/** The shapes in a saved drawing, or null when the file is not a Duski drawing. The file can be edited by hand or by an agent, so every field is checked. */
export function fromSvg(svg: string): Shape[] | null {
  const raw = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement.getAttribute('data-duski');
  if (raw === null) return null;
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || !list.every(isShape)) return null;
  return list;
}

function isShape(s: any): s is Shape {
  const num = (...v: unknown[]) => v.every(Number.isFinite);
  if (!s || !Number.isInteger(s.c) || !COLORS[s.c] || !Number.isInteger(s.w) || !WIDTHS[s.w]) return false;
  if (s.t === 'pen') return Array.isArray(s.p) && s.p.length >= 2 && s.p.length % 2 === 0 && s.p.every(Number.isFinite);
  if (s.t === 'text') return num(s.x, s.y) && typeof s.s === 'string';
  return ['line', 'arrow', 'box', 'oval'].includes(s.t) && num(s.x, s.y, s.x2, s.y2);
}

export function moved(s: Shape, dx: number, dy: number): Shape {
  if (s.t === 'pen') return { ...s, p: s.p.map((v, i) => v + (i % 2 ? dy : dx)) };
  if (s.t === 'text') return { ...s, x: s.x + dx, y: s.y + dy };
  return { ...s, x: s.x + dx, y: s.y + dy, x2: s.x2 + dx, y2: s.y2 + dy };
}
