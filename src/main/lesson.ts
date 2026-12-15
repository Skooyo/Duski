import { protocol, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// Interactive lessons: a note shows notes/assets/x.html in a sandboxed frame. The frame loads duski-lesson://, served here,
// so lesson code (written by an AI agent: untrusted) cannot reach window.duski, other files or the network.
//   duski-lesson://notes/assets/<path>  a file under notes/assets/ (allowlisted types only)
//   duski-lesson://lib/<name>           a library that ships with the app (fixed table below)

const SCHEME = 'duski-lesson';
const APP_DIR = path.join(__dirname, '..'); // dist/main.js → the app folder
// ponytail: connect-src 'none' blocks fetch and XHR; if a lesson ever needs data, serve it from this scheme and open connect-src to it.
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline' duski-lesson:; style-src 'unsafe-inline' duski-lesson:; img-src data: blob: duski-lesson:; font-src data: duski-lesson:; connect-src 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
};
const JS = 'text/javascript; charset=utf-8';
const LIB: Record<string, { file: string; type: string }> = {
  '/mermaid.min.js': { file: 'dist/renderer/mermaid.min.js', type: JS },
  '/manim-web.js': { file: 'dist/renderer/lib/manim-web.js', type: JS },
  '/virgil.woff2': { file: 'static/fonts/Virgil.woff2', type: 'font/woff2' },
};
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: JS,
  mjs: JS,
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
};

export interface LessonFile {
  file: string;
  type: string;
  /** From the app's own table, not from the notes folder. */
  lib: boolean;
}

/** Must run before the app is ready. */
export function registerLessonScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } }]);
}

/** A path under notes/assets/ (native separators) → its duski-lesson:// URL. */
export function lessonUrl(rel: string): string {
  return `${SCHEME}://notes/assets/${rel.split(path.sep).map(encodeURIComponent).join('/')}`;
}

/** The file a lesson URL means, or null: unknown host, a path outside notes/assets/ (also by symlink), a missing file, a type not allowed. */
export function lessonFile(url: string, notesDir: string, appDir = APP_DIR): LessonFile | null {
  let u: URL;
  let rel: string;
  try {
    u = new URL(url);
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null; // not a URL, or a bad % escape
  }
  if (u.protocol !== `${SCHEME}:`) return null;
  if (u.host === 'lib') {
    const lib = Object.hasOwn(LIB, rel) ? LIB[rel] : null;
    return lib && { file: path.join(appDir, lib.file), type: lib.type, lib: true };
  }
  if (u.host !== 'notes' || !rel.startsWith('/assets/') || /[\\:\0]/.test(rel) || rel.split('/').includes('..')) return null;
  try {
    const root = fs.realpathSync(path.join(notesDir, 'assets'));
    const file = fs.realpathSync(path.join(notesDir, ...rel.split('/')));
    const inside = path.relative(root, file);
    const type = TYPES[path.extname(file).slice(1).toLowerCase()];
    if (!inside || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside) || !type || !fs.statSync(file).isFile()) return null;
    return { file, type, lib: false };
  } catch {
    return null; // missing
  }
}

/** Serves duski-lesson:// from `notesDir`. Must run after the app is ready. */
export function serveLessons(notesDir: string, appDir = APP_DIR): void {
  protocol.handle(SCHEME, async (req) => {
    const hit = lessonFile(req.url, notesDir, appDir);
    let body: Buffer | null = null;
    try {
      body = hit && (await fs.promises.readFile(hit.file));
    } catch {
      // gone since the check: a 404
    }
    if (!hit || !body) return new Response('Not found', { status: 404, headers: HEADERS });
    // The frame's origin is opaque, so a font loads in CORS mode and needs this. Files under notes/assets stay CORS-tainted.
    const cors: Record<string, string> = hit.lib ? { 'Access-Control-Allow-Origin': '*' } : {};
    return new Response(new Uint8Array(body), { headers: { ...HEADERS, ...cors, 'Content-Type': hit.type } });
  });
}

/** A lesson cannot send its frame to a web page (that could leak data in the URL): subframes stay on duski-lesson://. */
export function guardLessonFrames(wc: WebContents): void {
  wc.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && !e.url.startsWith(`${SCHEME}://`)) e.preventDefault();
  });
}
