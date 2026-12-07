import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = __dirname;
const REPO_ROOT = path.resolve(MCP_ROOT, '..');
const CANVAS_DIR = path.join(REPO_ROOT, 'pi05-canvas');
const OUT_DIR = path.join(MCP_ROOT, 'dist');
const OUT_FILE = path.join(OUT_DIR, 'app.html');

async function build() {
  const result = await esbuild.build({
    entryPoints: [path.join(MCP_ROOT, 'src', 'app-entry.js')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    sourcemap: false,
    logLevel: 'info',
  });

  const bundledJs = result.outputFiles[0].text;
  const css = fs.readFileSync(path.join(CANVAS_DIR, 'styles.css'), 'utf-8');
  let html = fs.readFileSync(path.join(CANVAS_DIR, 'index.html'), 'utf-8');

  const cssTagRe = /<link rel="stylesheet" href="\.\/styles\.css">/;
  const jsTagRe = /<script type="module" src="\.\/js\/app\.js"><\/script>/;
  if (!cssTagRe.test(html)) throw new Error('styles.css link tag not found in index.html');
  if (!jsTagRe.test(html)) throw new Error('js/app.js script tag not found in index.html');

  // Inline styles.css and replace module script with manual-boot flag + bundled MCP App IIFE
  html = html.replace(cssTagRe, () => `<style>\n${css}\n</style>`);
  html = html.replace(
    jsTagRe,
    () =>
      `<script>window.__PAPER_CANVAS_MANUAL_BOOT__ = true;</script>\n<script>\n${bundledJs.replace(/<\/script>/gi, '<\\/script>')}\n</script>`
  );

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, html, 'utf-8');

  const bytes = Buffer.byteLength(html, 'utf-8');
  const kb = (bytes / 1024).toFixed(1);
  if (bytes >= 10 * 1024 * 1024) {
    throw new Error(`Bundled MCP App HTML exceeds 10 MiB limit (${kb} KB)`);
  }
  console.log(`Built ${OUT_FILE} (${kb} KB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
