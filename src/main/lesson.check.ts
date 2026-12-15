// End-to-end check of interactive lessons, in real Electron. Run: npm run check:lesson
// It runs the real duski-lesson:// handler (src/main/lesson.ts) on a temp notes folder, then loads a lesson in a sandboxed frame
// under the real preload and the real notes.html CSP, and asserts what the lesson can and cannot do.
import { app, BrowserWindow, net } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardLessonFrames, registerLessonScheme, serveLessons } from './lesson';

const ROOT = process.cwd(); // npm runs scripts in the repo root
registerLessonScheme();

// What a lesson tries from inside its frame. The result goes to the parent, which keeps it in window.__result.
const PROBE = `<!doctype html><title>probe</title><script>
const out = { violations: [] };
document.addEventListener('securitypolicyviolation', (e) => out.violations.push(e.violatedDirective));
try { out.parentDuski = typeof window.parent.duski; } catch (e) { out.parentDuski = 'threw ' + e.name + ': ' + e.message; }
fetch('https://example.com').then(() => (out.fetch = 'resolved'), (e) => (out.fetch = 'rejected: ' + e.name + ': ' + e.message)).then(() => {
  parent.postMessage({ type: 'duski-height', px: 321 }, '*');
  setTimeout(() => { // the violation event comes after the rejection
    parent.postMessage({ type: 'probe', out }, '*');
    location.href = 'https://example.com/';
  }, 200);
});
</script>`;

const HOST_JS = `window.__result = { duski: typeof window.duski, messages: [] };
window.addEventListener('message', (e) => window.__result.messages.push({ fromFrame: e.source === document.querySelector('iframe').contentWindow, data: e.data }));`;

async function get(url: string) {
  const r = await net.fetch(url);
  return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options'), cors: r.headers.get('access-control-allow-origin'), body: Buffer.from(await r.arrayBuffer()) };
}

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duski-lesson-'));
  app.setPath('userData', path.join(os.tmpdir(), 'duski-lesson-check')); // one fixed folder, so runs do not pile up (Electron keeps it locked until exit)
  const notes = path.join(tmp, 'notes');
  const assets = path.join(notes, 'assets');
  const outside = path.join(tmp, 'outside');
  for (const d of [assets, outside]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config.json'), '{"secret":"SECRET"}');
  fs.writeFileSync(path.join(outside, 'secret.html'), 'SECRET');
  fs.writeFileSync(path.join(assets, 'ok.html'), PROBE);
  serveLessons(notes, ROOT);

  // 1. Paths that leave notes/assets are 404. The URL parser already folds "..", so also try encoded forms the handler decodes itself.
  const bad = [
    'duski-lesson://notes/../config.json',
    'duski-lesson://notes/assets/%2e%2e/%2e%2e/config.json',
    'duski-lesson://notes/assets/..%2f..%2fconfig.json',
    'duski-lesson://notes/assets/..%5c..%5cconfig.json',
    'duski-lesson://notes/assets/ok.html:stream',
    'duski-lesson://notes/assets/nothing.html',
    'duski-lesson://notes/assets/ok.html%00.png',
    'duski-lesson://notes/todo.md',
    'duski-lesson://lib/package.json',
    'duski-lesson://other/assets/ok.html',
  ];
  let linked = true;
  try {
    fs.symlinkSync(outside, path.join(assets, 'link'), 'junction');
    bad.push('duski-lesson://notes/assets/link/secret.html'); // inside by name, outside by link
  } catch (err) {
    linked = false;
    console.log(`skipped the symlink case: Windows refused to create the junction (${(err as Error).message})`);
  }
  for (const url of bad) {
    const r = await get(url);
    assert.equal(r.status, 404, url);
    assert.ok(!r.body.includes('SECRET'), url);
  }
  console.log(`404 for ${bad.length} paths${linked ? ' (incl. a junction pointing outside)' : ''}`);

  // 2. Good files: status, type, and the frame headers.
  const page = await get('duski-lesson://notes/assets/ok.html');
  assert.equal(page.status, 200);
  assert.equal(page.type, 'text/html; charset=utf-8');
  assert.equal(page.nosniff, 'nosniff');
  assert.equal(page.cors, null); // an asset must stay CORS-tainted
  assert.match(page.csp!, /^default-src 'none'; .*connect-src 'none'; base-uri 'none'; form-action 'none'$/);
  assert.equal(page.body.toString(), PROBE);
  const lib = await get('duski-lesson://lib/mermaid.min.js');
  assert.equal(lib.status, 200);
  assert.equal(lib.type, 'text/javascript; charset=utf-8');
  assert.equal(lib.cors, '*');
  assert.equal(lib.csp, page.csp);
  assert.equal(lib.body.length, fs.statSync(path.join(ROOT, 'dist/renderer/mermaid.min.js')).size);
  const manim = await get('duski-lesson://lib/manim-web.js');
  assert.deepEqual([manim.status, manim.type, manim.cors, manim.csp, manim.nosniff], [200, 'text/javascript; charset=utf-8', '*', page.csp, 'nosniff']);
  assert.equal(manim.body.length, fs.statSync(path.join(ROOT, 'dist/renderer/lib/manim-web.js')).size);
  const font = await get('duski-lesson://lib/virgil.woff2');
  assert.deepEqual([font.status, font.type, font.cors], [200, 'font/woff2', '*']);
  console.log('200 with the right type and CSP for an asset, mermaid.min.js, manim-web.js and virgil.woff2');

  // 3. A sandboxed frame under the real preload. With the notes window's real CSP, then again without a CSP, so the main-process guard is tested alone.
  const notesCsp = /Content-Security-Policy" content="([^"]+)"/.exec(fs.readFileSync(path.join(ROOT, 'static/notes.html'), 'utf8'))![1];
  fs.writeFileSync(path.join(tmp, 'host.js'), HOST_JS);
  const seen: Record<string, unknown> = {};
  for (const [name, csp] of [['notes CSP', notesCsp], ['no CSP', '']] as const) {
    fs.writeFileSync(path.join(tmp, 'host.html'), `<!doctype html>${csp ? `<meta http-equiv="Content-Security-Policy" content="${csp}">` : ''}<iframe sandbox="allow-scripts" src="duski-lesson://notes/assets/ok.html"></iframe><script src="host.js"></script>`);
    const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(ROOT, 'dist/preload.js') } });
    const nav: [string, boolean][] = [];
    const requests: string[] = []; // web requests that would leave the machine
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (d, done) => (requests.push(d.url), done({})));
    guardLessonFrames(win.webContents);
    win.webContents.on('will-frame-navigate', (e) => nav.push([e.url, e.defaultPrevented])); // after the guard: sees its verdict
    await win.loadFile(path.join(tmp, 'host.html'));
    let result: { duski: string; messages: { fromFrame: boolean; data: any }[] } | undefined;
    for (let i = 0; i < 100 && !result?.messages.some((m) => m.data?.type === 'probe'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      result = await win.webContents.executeJavaScript('window.__result');
    }
    const probe = result?.messages.find((m) => m.data?.type === 'probe');
    assert.ok(probe, `${name}: the lesson never reported, so its frame was not shown`);
    await new Promise((r) => setTimeout(r, 1000)); // the lesson tried location.href = https://... right after it reported
    const frame = win.webContents.mainFrame.frames[0].url;
    assert.equal(result!.duski, 'object'); // the notes window has the bridge ...
    assert.equal(probe.data.out.parentDuski, `threw SecurityError: Failed to read a named property 'duski' from 'Window': Blocked a frame with origin "null" from accessing a cross-origin frame.`); // ... the lesson cannot reach it
    assert.match(probe.data.out.fetch, /^rejected: TypeError: Failed to fetch/);
    if (csp) assert.deepEqual(probe.data.out.violations, ['connect-src']); // the CSP blocked it, not a missing network
    assert.deepEqual(result!.messages.find((m) => m.data?.type === 'duski-height'), { fromFrame: true, data: { type: 'duski-height', px: 321 } });
    // The navigation to the web page sent no request. With the CSP, the page's frame-src blocked it; without, the guard did.
    assert.deepEqual(requests, []);
    if (!csp) {
      assert.equal(frame, 'duski-lesson://notes/assets/ok.html');
      assert.deepEqual(nav, [['duski-lesson://notes/assets/ok.html', false], ['https://example.com/', true]]);
    }
    seen[name] = { parentDuski: probe.data.out.parentDuski, fetch: probe.data.out.fetch, violations: probe.data.out.violations, webRequests: requests, frameUrlAfterNavigate: frame, willFrameNavigate: nav };
    win.destroy();
  }
  console.log('frame: ' + JSON.stringify(seen, null, 1));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('lesson check: ok');
}

app.on('window-all-closed', () => {}); // else closing the first test window quits the app
void app.whenReady().then(main).then(
  () => app.exit(0),
  (err) => {
    console.error(err);
    app.exit(1);
  },
);
