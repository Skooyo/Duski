import { build } from 'esbuild';
import fs from 'node:fs';

const common = { bundle: true, sourcemap: true, logLevel: 'info' };
const renderers = fs.existsSync('src/renderer')
  ? fs.readdirSync('src/renderer').filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).map((f) => `src/renderer/${f}`)
  : [];

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron', '@nut-tree-fork/nut-js', 'electron-updater'] }),
  build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  renderers.length && build({ ...common, entryPoints: renderers, outdir: 'dist/renderer', platform: 'browser', format: 'iife' }),
]);
// Mermaid is ~5 MB: renderers load the prebuilt file only when a reply has a diagram, so it stays out of the bundles.
fs.copyFileSync('node_modules/mermaid/dist/mermaid.min.js', 'dist/renderer/mermaid.min.js');
// manim-web ships as many ES module files, so it is built into one script for lessons. Its lazy imports (math fonts, PDF, video export, 3D loaders) are
// replaced with empty modules: a lesson draws shapes and Text only, and the real ones add 12 MB.
await build({
  logLevel: 'warning', bundle: true, minify: true, format: 'iife', globalName: 'Manim', platform: 'browser', target: 'chrome120', legalComments: 'none',
  stdin: { contents: "export { Scene, Square, Rectangle, Circle, Line, Arrow, Text, VGroup, FadeIn, FadeOut, Create, Write, Transform, Indicate } from 'manim-web';", resolveDir: '.' },
  outfile: 'dist/renderer/lib/manim-web.js',
  plugins: [{ name: 'no-lazy-imports', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (a.kind === 'dynamic-import' ? { path: a.path, namespace: 'empty' } : null));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default {}' }));
  } }],
});
