import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(ROOT, 'mcp', 'src', 'server.mjs');

class StdioMcpClient {
  constructor(proc) {
    this.proc = proc;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';

    proc.stdout.setEncoding('utf-8');
    proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
          else resolve(msg.result);
        }
      }
    });
    proc.stderr.setEncoding('utf-8');
    proc.stderr.on('data', (d) => { this.stderr += d; });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}. stderr=${this.stderr}`));
      }, 8000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

async function startServer(dataDir, appHtmlPath) {
  assert.ok(fs.existsSync(SERVER_ENTRY), `Server entry missing: ${SERVER_ENTRY}`);
  const env = { ...process.env, DEEPSEEK_API_KEY: '' };
  if (appHtmlPath) env.PAPER_VIZ_APP_HTML = appHtmlPath;
  else delete env.PAPER_VIZ_APP_HTML;
  const proc = spawn(process.execPath, [SERVER_ENTRY, `--data-dir=${dataDir}`], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = new StdioMcpClient(proc);
  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
  client.notify('notifications/initialized', {});
  return { client, init };
}

test('MCP stdio server registers UI resource, Antigravity entrypoints, model tools, and app-only tools', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-mcp-e2e-'));
  const fakeHtml = path.join(tmpDir, 'app.html');
  fs.writeFileSync(fakeHtml, '<!DOCTYPE html><html><body>MCP App OK</body></html>', 'utf-8');
  const sampleTex = path.join(tmpDir, 'sample.tex');
  fs.writeFileSync(
    sampleTex,
    '\\documentclass{article}\\begin{document}\\title{Test VLA}\\section{Introduction}Intro text.\\section{Method}Core method $a = b + c$.\\end{document}',
    'utf-8'
  );

  const { client, init } = await startServer(tmpDir, fakeHtml);
  try {
    assert.ok(init.capabilities.resources, 'Server must advertise resources capability');
    assert.ok(init.capabilities.tools, 'Server must advertise tools capability');

    // 1. tools/list check
    const { tools } = await client.request('tools/list');
    const byName = new Map(tools.map((t) => [t.name, t]));
    const openTool = byName.get('open_paper_canvas');
    assert.ok(openTool, 'open_paper_canvas missing');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://paper-viz/app.html');
    const eps = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.deepEqual(
      eps.map((e) => e.type).sort(),
      ['aux_pane', 'global']
    );

    const getStateTool = byName.get('paper_viz_app_get_state');
    assert.ok(getStateTool, 'app-only tool missing');
    assert.deepEqual(getStateTool._meta?.ui?.visibility, ['app']);
    assert.equal(getStateTool._meta?.ui?.resourceUri, 'ui://paper-viz/app.html');

    // 2. resources/read ui://paper-viz/app.html
    const resRead = await client.request('resources/read', { uri: 'ui://paper-viz/app.html' });
    const item = resRead.contents[0];
    assert.equal(item.mimeType, 'text/html;profile=mcp-app');
    assert.ok(item.text.includes('MCP App OK'));
    assert.ok(item._meta?.ui?.csp?.resourceDomains?.includes('https://cdnjs.cloudflare.com'));
    assert.equal(item._meta?.ui?.prefersBorder, false);

    // 3. open_paper_canvas({}) with empty args (entrypoint launch requirement!)
    const emptyOpen = await client.request('tools/call', { name: 'open_paper_canvas', arguments: {} });
    assert.ok(!emptyOpen.isError, `open_paper_canvas({}) failed: ${JSON.stringify(emptyOpen)}`);
    assert.ok(JSON.stringify(emptyOpen).length < 16384, 'open_paper_canvas result must stay compact');

    // 4. load_arxiv_paper via local file_path -> saves to disk & returns compact outline
    const loaded = await client.request('tools/call', {
      name: 'load_arxiv_paper',
      arguments: { file_path: sampleTex },
    });
    assert.ok(!loaded.isError, `load_arxiv_paper failed: ${JSON.stringify(loaded)}`);
    const hash = loaded.structuredContent?.paperHash;
    assert.ok(hash, 'Expected paperHash in structuredContent');
    assert.ok(JSON.stringify(loaded).length < 16384, 'load_arxiv_paper must not dump raw .tex into trajectory');

    // 5. read_paper_section, get_derivation_chain, save_note, list_notes, get_untranslated_units, save_translations
    const sec = await client.request('tools/call', {
      name: 'read_paper_section',
      arguments: { paper_hash: hash, section: 'Method' },
    });
    assert.ok(sec.content[0].text.includes('Core method'));

    const untran = await client.request('tools/call', {
      name: 'get_untranslated_units',
      arguments: { paper_hash: hash, section: 'Method', limit: 10 },
    });
    assert.ok(!untran.isError, `get_untranslated_units failed: ${JSON.stringify(untran)}`);
    const unitsToTr = untran.structuredContent?.units || [];
    assert.ok(unitsToTr.length >= 1, 'Expected at least 1 untranslated unit in Method');
    const firstUid = unitsToTr[0].id;

    const trSaved = await client.request('tools/call', {
      name: 'save_translations',
      arguments: { paper_hash: hash, translations: { [firstUid]: '核心方法 $a = b + c$。' } },
    });
    assert.ok(!trSaved.isError, `save_translations failed: ${JSON.stringify(trSaved)}`);
    assert.equal(trSaved.structuredContent?.updatedCount, 1);

    const untranAfter = await client.request('tools/call', {
      name: 'get_untranslated_units',
      arguments: { paper_hash: hash, section: 'Method', limit: 10 },
    });
    assert.equal(
      (untranAfter.structuredContent?.units || []).some((u) => u.id === firstUid),
      false,
      'Translated unit should no longer appear in untranslated list'
    );

    const deriv = await client.request('tools/call', {
      name: 'get_derivation_chain',
      arguments: { formula_id: 'F5' },
    });
    assert.ok(deriv.content[0].text.includes('公式 (1)'));

    await client.request('tools/call', {
      name: 'save_note',
      arguments: { paper_hash: hash, quote: 'a = b + c', text: 'Important equation' },
    });
    const notesRes = await client.request('tools/call', {
      name: 'list_notes',
      arguments: { paper_hash: hash },
    });
    assert.ok(notesRes.content[0].text.includes('Important equation'));

    // 6. App-only persistence & secret isolation (apiKey never leaked in model-visible tools)
    await client.request('tools/call', {
      name: 'paper_viz_app_save_paper',
      arguments: { hash, collapsed: { s0: true, s1: false } },
    });
    await client.request('tools/call', {
      name: 'paper_viz_app_save_prefs',
      arguments: { apiKey: 'sk-never-leak-me', model: 'deepseek-chat' },
    });
    const appState = await client.request('tools/call', {
      name: 'paper_viz_app_get_state',
      arguments: { paper_hash: hash },
    });
    assert.equal(appState.structuredContent.paper.hash, hash);
    assert.ok(appState.structuredContent.paper.src.includes('Test VLA'));
    assert.equal(appState.structuredContent.paper.collapsed.s0, true);
    assert.equal(appState.structuredContent.annotations.notes.length, 1);
    assert.equal(appState.structuredContent.prefs.hasSavedKey, true);
    assert.equal('apiKey' in appState.structuredContent.prefs, false);

    const listed = await client.request('tools/call', { name: 'list_papers', arguments: {} });
    assert.ok(!JSON.stringify(listed).includes('sk-never-leak-me'));
    assert.ok(listed.content[0].text.includes('Test VLA'));

    // 7. App-only annotations/translations/clearApiKey + UNC/txt path rejection + chat SSRF check
    const uncReject = await client.request('tools/call', {
      name: 'load_arxiv_paper',
      arguments: { file_path: '\\\\attacker.example\\share\\paper.tex' },
    });
    assert.equal(uncReject.isError, true);

    const txtPath = path.join(tmpDir, 'notes.txt');
    fs.writeFileSync(txtPath, '\\section{Secret} nope', 'utf-8');
    const txtReject = await client.request('tools/call', {
      name: 'load_arxiv_paper',
      arguments: { file_path: txtPath },
    });
    assert.equal(txtReject.isError, true);

    await client.request('tools/call', {
      name: 'paper_viz_app_save_annotations',
      arguments: { hash, data: { strokes: [{ id: 's-1' }], texts: [], notes: [], qa: [], openChains: ['F1'] } },
    });
    await client.request('tools/call', {
      name: 'paper_viz_app_save_translations',
      arguments: { hash, map: { u0: '中文译文' } },
    });
    await client.request('tools/call', {
      name: 'paper_viz_app_save_prefs',
      arguments: { clearApiKey: true },
    });
    const afterClear = await client.request('tools/call', {
      name: 'paper_viz_app_get_state',
      arguments: { paper_hash: hash },
    });
    assert.equal(afterClear.structuredContent.prefs.hasSavedKey, false);
    assert.equal(afterClear.structuredContent.annotations.strokes[0].id, 's-1');
    assert.equal(afterClear.structuredContent.translations.u0, '中文译文');

    const chatErr = await client.request('tools/call', {
      name: 'paper_viz_app_chat',
      arguments: {
        messages: [{ role: 'user', content: 'hi' }],
        apiBase: 'https://evil.example',
        apiKey: '',
      },
    });
    assert.equal(chatErr.isError, true);
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP server starts cleanly even when invoked with lowercase Windows drive letter', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows drive-letter casing test');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-mcp-case-'));
  const lowerEntry = SERVER_ENTRY.replace(/^([A-Z]):/, (_, d) => d.toLowerCase() + ':');
  const proc = spawn(process.execPath, [lowerEntry, `--data-dir=${tmpDir}`], {
    env: { ...process.env, DEEPSEEK_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = new StdioMcpClient(proc);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'case-client', version: '1.0.0' },
    });
    assert.ok(init.capabilities.tools);
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP server serves real built single-file mcp/dist/app.html (< 1 MiB) with manual boot & MCP bridge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-mcp-dist-'));
  const { client } = await startServer(tmpDir, '');
  try {
    const resRead = await client.request('resources/read', { uri: 'ui://paper-viz/app.html' });
    const item = resRead.contents[0];
    assert.equal(item.mimeType, 'text/html;profile=mcp-app');
    const html = item.text;
    assert.ok(Buffer.byteLength(html, 'utf-8') < 1024 * 1024, 'Bundled app.html should stay under 1 MiB');
    assert.ok(html.includes('__PAPER_CANVAS_MANUAL_BOOT__'), 'Must disable browser auto-boot inside MCP App');
    assert.ok(html.includes('id="paper"'), 'Must contain Paper Canvas DOM shell');
    assert.ok(html.includes('paper_viz_app_get_state'), 'Must include MCP App host adapter bridge');
    assert.ok(!html.includes('<link rel="stylesheet" href="./styles.css">'), 'styles.css must be inlined');
    assert.ok(!html.includes('<script type="module" src="./js/app.js"></script>'), 'app.js must be bundled inline');
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
