# Duski interactive lessons: notes that run, an artifact path, and manim-web

Status: not started (written 2026-12-15, nothing below is built)

## Why

The user asked Duski-style help to learn LeetCode "longest substring without repeating characters". The best answer was an interactive HTML page: type your own text, press Next, watch a sliding window move and a code line light up. Duski notes are markdown, so they cannot run that page. This spec adds three things, in this order:

1. Notes can show an interactive HTML lesson inline.
2. The Duski chat agent knows how to make a lesson, and how to publish a Claude artifact when it can.
3. Lessons can use `manim-web` for animated intros.

Reference lesson: `sample-lesson.html` in this folder (one file, built from the report-builder skill template, with a step-through widget). Use it as the target look and as the test page for ticket 01.

## Facts checked in the code on 2026-12-15

- Chat runs `claude -p` in `AGENT_HOME` with `--dangerously-skip-permissions` (`src/main/chat.ts:137`). So the agent can already write files into `notes/`.
- Notes windows load local files with `loadFile` (`src/main/notes.ts:158`). Every `static/*.html` sets a CSP of `default-src 'self'`, and the notes one has no `frame-src`, so a frame is blocked today.
- Images in notes: the live preview asks main over IPC (`notes:image`, `src/main/notes.ts:110`), gets a data URL, and draws it (`src/renderer/notes/live-preview.ts`, around lines 64 to 96). Files in `notes/assets/` are ignored by the folder watcher (`src/main/notes.ts:122`).
- Mermaid ships with the app at `dist/renderer/mermaid.min.js` and the Virgil font ships too, because the CSP blocks web fonts and CDN scripts. A lesson that loads things from a CDN will not work inside the app.
- A widget that changes height later must call `view.requestMeasure()`. `watchHeight` in `live-preview.ts:30` does this with a ResizeObserver.
- `manim-web` is a TypeScript port of Manim that draws with WebGL (Three.js). It is MIT-licensed, and the README says `npm install manim-web`. It is NOT in `package.json` and not in `node_modules`. Unchecked: its bundle size, whether it works inside a locked-down frame, and how stale its docs are (one review says the docs lag the code). Source: https://github.com/maloyan/manim-web

## Not checked yet (verify before you rely on it)

- Whether a `srcdoc` frame inherits the notes window CSP (the standard rule says yes), which is why the plan below uses a custom protocol instead.
- Whether the `claude` session that Duski starts has a Claude artifact tool, and which account it is signed in to.
- Whether the Duski agent session loads the user's global skills, such as `report-builder`.

## Decisions

| Topic | Decision |
|---|---|
| Where lessons live | `notes/assets/<slug>.html`. One self-contained file per lesson. Same folder as pasted images, so the watcher already ignores them and the agent already knows the folder. |
| How a note shows one | A markdown image line whose target ends in `.html`: `![Sliding window](assets/sliding-window.html)`. It works as a plain link in any other markdown app. |
| How it runs | Custom protocol `duski-lesson://` (via `protocol.handle` in main, registered as a privileged scheme before `app.ready`). It serves only files under `notes/assets/` and a small fixed set of app libraries. The note shows it in `<iframe sandbox="allow-scripts">`, with no `allow-same-origin`, so lesson code cannot reach `window.duski`, the file system or other notes. |
| Frame CSP | The protocol handler sets the CSP on each response: scripts and styles inline plus from `duski-lesson://` only, `img-src data: duski-lesson:`, `font-src duski-lesson:`, `connect-src 'none'`. No network from a lesson. |
| Notes window CSP | Add `frame-src duski-lesson:` to `static/notes.html` only. |
| Libraries | Served by the protocol from the app, not a CDN: `duski-lesson://lib/mermaid.min.js`, `lib/virgil.woff2`, and later `lib/manim-web.js`. A lesson refers to them by that URL. |
| Height | The frame starts at 360 px. The lesson may send `postMessage({type:'duski-height', px})` to grow it. The widget clamps to 200 to 900 px and calls `requestMeasure`. |
| Fallback | If the file is missing or the protocol fails, show a normal link "Open lesson" that calls `shell.openPath` on the file (the browser opens it). |
| Artifact path | A Duski rule in the agent `CLAUDE.md`, see ticket 02. Local file first, artifact second. |

## Tickets

### 01 Embed lessons in notes (do first, blocks the others)

Build the custom protocol, the `.html` image widget in the live preview, the `frame-src` change, the height message and the fallback link.

Done when:
1. Copy `sample-lesson.html` to a test note's `notes/assets/`, and add `![Lesson](assets/sample-lesson.html)` to a note. The lesson shows in the editor, and Next, Back, Play and the text box work.
2. In that lesson, `window.parent.duski` is `undefined` and a `fetch('https://example.com')` is blocked. Put both checks in a test file or a manual step that you record in this spec.
3. Editing the note around the frame does not reload the lesson on every key press (the widget must not be rebuilt when its source did not change).
4. The sample lesson must be changed to load Mermaid and Virgil from `duski-lesson://lib/...`. Its Google Fonts and jsDelivr links break under the CSP.
5. `npm run typecheck` passes.

### 02 Teach the chat agent to make lessons

Edit the agent `CLAUDE.md` text that Duski seeds (find where `C:\Users\daven\Duski\CLAUDE.md` comes from in the source, since the live copy is generated) and add a short section:

- When the user wants to learn something, build an interactive lesson: save `notes/assets/<slug>.html`, link it from a note with the image syntax above, and reply with the note name.
- The lesson may only load libraries from `duski-lesson://lib/`.
- Optional publish: if a Claude artifact tool exists in the session, also publish it. Artifacts must go under the account named in the live agent CLAUDE.md. If the tool is signed in to another account, stop and tell the user before you publish. If there is no artifact tool, say so in one line and do not retry.

Done when: ask Duski chat "teach me the sliding window" in the real app. A lesson file appears in `notes/assets/`, a note links it, and the frame runs. Record whether an artifact tool was present, and the account. If it was not, write that in this spec under "Notes from the build". Do not claim the artifact path works without seeing it.

### 03 Add manim-web (blocked by 01)

Add `manim-web` as a dependency, copy its browser build to `dist/renderer/lib/manim-web.js` in `build.mjs` the same way Mermaid is copied, and serve it at `duski-lesson://lib/manim-web.js`. Add one short animated intro to `sample-lesson.html` (a window sliding over `abcabcbb`).

Done when: the intro plays inside the frame with `sandbox="allow-scripts"`, and CPU stays calm while it is idle (stop the animation loop when the frame is off screen or finished). If manim-web does not work in a sandboxed frame or its bundle is huge, stop and write the numbers under "Notes from the build" instead of forcing it. Ask the user whether to continue.

## Security notes

A lesson is HTML that an AI agent wrote, so treat it as untrusted code. The sandbox without `allow-same-origin`, the response CSP with `connect-src 'none'`, and the path check (`notes/assets/` only, no `..`, no symlinks out) are the whole defense. Add a test for the path check: a request for `duski-lesson://notes/../config.json` must return 404.

## Out of scope

- Editing a lesson inside Duski. The agent rewrites the file.
- Sharing lessons outside the machine, except the optional artifact in 02.
- Tables in notes (already out of scope for Duski Notes).

## Notes from the build

(Agents: append findings here, with dates.)

### 2026-12-15, ticket 01 built (embed lessons in notes)

Built: `src/main/lesson.ts` (scheme, resolver `lessonFile`, handler, frame guard), `notes:lesson` and `notes:open-lesson` in `src/main/notes.ts` (shared `linkedFile` with `image()`), `LessonWidget` in `src/renderer/notes/live-preview.ts`, `frame-src duski-lesson:` in `static/notes.html`, `npm run check:lesson`. `sample-lesson.html` now loads Mermaid and Virgil from `duski-lesson://lib/` and posts `duski-height`.

Passed: `npm run typecheck`, `npm run check`, `npm run check:lesson` (real Electron).

Security results (exact):
- 404 for `duski-lesson://notes/../config.json`, `.../assets/%2e%2e/%2e%2e/config.json`, `..%2f..%2fconfig.json`, `..%5c..%5cconfig.json`, `ok.html:stream`, `%00`, a missing file, `notes/todo.md`, `lib/package.json`, an unknown host, and a junction in assets pointing outside. The URL parser folds `..` and `%2e%2e` itself, so those two end as `/config.json` (404 because it is not under /assets/); the `%2f` and `%5c` forms reach the handler's own checks.
- `window.parent.duski` does not return `undefined`, it throws: `SecurityError: Failed to read a named property 'duski' from 'Window': Blocked a frame with origin "null" from accessing a cross-origin frame.` (The spec text said "undefined"; a throw is stronger.)
- `fetch('https://example.com')` rejects with `TypeError: Failed to fetch`; the frame's `securitypolicyviolation` reports `connect-src`; no web request is made.
- `location.href = 'https://example.com/'` with the real notes CSP: the parent's `frame-src duski-lesson:` blocks it first (`ERR_BLOCKED_BY_CSP`, no request, `will-frame-navigate` does not even fire). The frame's `url` reads `https://example.com/` but it is the blocked error page. With no CSP, the `will-frame-navigate` guard prevents it and the frame stays on `duski-lesson://notes/assets/ok.html`. So there are two layers.
- Assets get no `Access-Control-Allow-Origin`; `lib/*` gets `*`. `duski-height` from the frame reaches the parent with `e.source` equal to the frame window.

Real app (isolated `--user-data-dir`, scratch agent folder): the lesson shows in the note at 360 px and grows to 900 px on its height message (the sample is 5211 px tall, so it scrolls inside); Mermaid draws 3 of 3 diagrams with the hand-drawn look, Virgil loads (`document.fonts` = loaded), the text box, Next, Back and Play work, typing on the next line leaves the same iframe node and the frame's `window.name` and `performance.timeOrigin` unchanged. A missing file shows "Lesson not found: assets/nope.html". "Open in browser" calls `shell.openPath` with the lesson file (stubbed in the test run so no browser opened). Clicking the caption shows the source line; the frame comes back when the caret leaves. Screenshots: scratchpad `lesson-01/`.

Differs from the spec: the CSP header needed nothing beyond the planned list for Mermaid 12 (no `unsafe-eval`). `notes:open-lesson` is a `send`, not an `invoke`. The check runs a second window without a CSP, so the main-process guard is tested alone.

Not verified: the first real-app run had a blank frame, no Mermaid and no Virgil 6 s after attach; two later runs drew everything in about 1.6 s. The first run looked like a cold start, but it was not reproduced or explained. Not run: the installed (packaged) app, where lib files are read from the asar.

### 2026-12-15, ticket 03 built (manim-web in lessons)

Built: `manim-web@0.42.0` as a devDependency (only the built file ships, like Mermaid). `build.mjs` builds a curated entry to `dist/renderer/lib/manim-web.js` (esbuild IIFE, global `Manim`, minified, no sourcemap). `'/manim-web.js'` is in `LIB` in `src/main/lesson.ts`. `npm run check:lesson` now asserts `lib/manim-web.js` gives 200, `text/javascript; charset=utf-8`, CORS `*`, the same CSP as an asset, `nosniff`, and a body size equal to the file. `sample-lesson.html` has an intro at the top of the hero, above the Mermaid diagram.

Why built, not copied: `manim-web/browser` is many ES module files, and a plain bundle pulls in a 12 MB MathJax file. The build replaces every lazy `import()` (MathJax, jspdf, lottie, video muxers, 3D loaders, post-processing passes) with an empty module. The curated export list is `Scene, Square, Rectangle, Circle, Line, Arrow, Text, VGroup, FadeIn, FadeOut, Create, Write, Transform, Indicate`. Anything else (for example `MathTex`, which needs MathJax) is not in the file, so a lesson that uses it breaks. Add a name to the list in `build.mjs` to offer it; check that it does not need a stubbed import.

Numbers (measured): 1,427,336 bytes raw, 393,047 gzip (under the 1.5 MB stop rule). `node build.mjs` takes about 1.25 s, up from about 0.65 s (3 runs each). The install added 101 packages to `node_modules` (dev only; `package-lock.json` grew by about 1,200 lines). npm held back 2 install scripts that `allowScripts` does not cover (`electron-winstaller`, `core-js` postinstall); nothing was approved, nothing ran. `manim-web`'s own `prepare` (husky) does not run for a dependency.

Real app, isolated (Electron 44, `lesson-03/` in the scratchpad): the intro plays inside `sandbox="allow-scripts"`: 8 boxes, a 3-letter window slides over `abcabcbb` and stops on the last `abc`. No console errors, no CSP violations, no network. Text draws with a system font. A 380 px wide window gives a 247 px canvas and `scrollWidth` 279 under `innerWidth` 294, so nothing widens the page. With `prefers-reduced-motion: reduce` (emulated) the final state shows at once and the frame makes 0 animation-frame calls in 3 s.

CPU (`app.getAppMetrics()`, % of one core, window kept on top):
- Intro done, idle: lesson frame, notes window and GPU all 0.00 to 0.08 over 10 s, 0 `requestAnimationFrame` calls. The loop stops by itself.
- Test copy with a 30 s slide, frame on screen: lesson frame 1.3 %, GPU 1.4 %, about 138 animation-frame calls per second.
- Same, canvas scrolled out of the frame's own view (IntersectionObserver says not intersecting): lesson frame 0.75 %, GPU 0.49 %, still about 144 calls per second. manim-web skips drawing when hidden (`pauseRenderingWhenHidden`, on by default) but its loop keeps ticking. I did not add an IntersectionObserver pause: the cost is under 1 % of a core and only while an animation is running (3 s here). Add one if a lesson ever runs a long loop.
- Note scrolled until the lesson is out of view: CodeMirror removes the iframe from the DOM, so the frame costs 0 (the animation plays again from the start when it scrolls back).

Gotcha for any CPU test: a window covered by other windows is treated as hidden, and animation frames stop (0 calls). The first two runs showed that. Keep the test window on top.

Not verified: the failure path (library 404 or no WebGL, which should leave the intro figure hidden and the lesson working); the installed packaged app (files read from the asar); the intro on a very slow GPU.

### 2026-12-15, ticket 02 (agent rule) and the unchecked items

- Rule text: a `## Lessons` section in `STARTER_CLAUDE_MD` (`src/main/config.ts`) and appended by hand to the live `C:\Users\daven\Duski\CLAUDE.md`. The starter is seeded with `writeIfMissing`, so existing installs do not get it; only this machine's live copy was updated. The repo is public, so the starter names no email: it reads the account from an `Artifact account:` line, which is `(none set)` in the starter and the user's account in the live copy.
- Artifact tool: a `claude -p` session started in the agent folder (same flags as `chat.ts`) has NO artifact tool. Its init tool list has no name with "artifact"; `claude mcp list` there shows Claude Docs, mobbin and clickup only. The CLI account is the user's work account (`claude auth status`, claude.ai login). The artifact publish path is therefore unproven; the rule tells the agent to say so in one line.
- Global skills: the session does see `report-builder` (asked the session directly). The live copy tells the agent to use its look under the sandbox rules.
- srcdoc CSP inheritance: not tested; the protocol design made it moot.
- Live run: "teach me the sliding window" via `claude -p` in `C:\Users\daven\Duski` (sonnet, `--dangerously-skip-permissions`). The agent wrote `notes/assets/sliding-window.html` (5 KB, no web URLs, posts `duski-height`) and `notes/Learning/Sliding Window.md` with `![Sliding Window](../assets/sliding-window.html)`. In an isolated dev build the frame loaded sandboxed at 900 px, Step changed the state, no errors or CSP violations. Miss: the reply did not include the one line about the missing artifact tool; the rule now starts with "Artifact:" instead of "Optional:".
- Test pitfall: a scratch agent folder under `%TEMP%\claude\` does not load its CLAUDE.md, so a run there silently ignores the rule. Test in a folder outside it.
- Not run: the chat UI itself (the run used the same `claude -p` call that `chat.ts` makes, without the reply-style prompt).
