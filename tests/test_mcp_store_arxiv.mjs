import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { createDiskStore } from '../mcp/src/data-store.mjs';
import {
  normalizeArxivId,
  extractMainTexFromArchive,
  fetchArxivLatex,
} from '../mcp/src/arxiv.mjs';

function makeTarEntry(name, content) {
  const data = Buffer.from(content, 'utf-8');
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), 'utf-8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i];
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0)]);
}

function makeTarGz(entries) {
  const tar = Buffer.concat([...entries.map(([n, c]) => makeTarEntry(n, c)), Buffer.alloc(1024, 0)]);
  return zlib.gzipSync(tar);
}

test('normalizeArxivId accepts canonical IDs and URLs and rejects traversal or foreign URLs', () => {
  assert.equal(normalizeArxivId('2504.16054'), '2504.16054');
  assert.equal(normalizeArxivId('2504.16054v2'), '2504.16054v2');
  assert.equal(normalizeArxivId('https://arxiv.org/abs/2504.16054'), '2504.16054');
  assert.equal(normalizeArxivId('https://arxiv.org/pdf/2504.16054v1.pdf'), '2504.16054v1');
  assert.equal(normalizeArxivId('https://arxiv.org/e-print/2504.16054'), '2504.16054');
  assert.equal(normalizeArxivId('hep-th/9901001'), 'hep-th/9901001');
  assert.equal(normalizeArxivId('math.GT/0309136'), 'math.GT/0309136');

  for (const bad of ['../etc/passwd', 'https://evil.com/2504.16054', '2504.16054/../../x', 'not-an-id', '']) {
    assert.throws(() => normalizeArxivId(bad), `Expected rejection for ${bad}`);
  }
});

test('extractMainTexFromArchive ignores tar-slip entries, picks main .tex with \\begin{document}, and handles raw .tex', () => {
  const gz = makeTarGz([
    ['../escape.tex', '\\documentclass{article}\\begin{document}evil\\end{document}'],
    ['/abs/root.tex', '\\documentclass{article}\\begin{document}evil2\\end{document}'],
    ['sections/appendix.tex', '\\section{Appendix} Just an include.'],
    ['main.tex', '\\documentclass{article}\\begin{document}\\title{Real Main}\\section{Method}Core.\\end{document}'],
  ]);
  const res = extractMainTexFromArchive(gz);
  assert.equal(res.filename, 'main.tex');
  assert.ok(res.src.includes('Real Main'));
  assert.ok(!res.texFiles.some((f) => f.includes('..') || f.startsWith('/')));

  // Bare uncompressed .tex
  const bare = Buffer.from('\\documentclass{article}\\begin{document}\\section{Intro}Hi\\end{document}', 'utf-8');
  const bareRes = extractMainTexFromArchive(bare);
  assert.ok(bareRes.src.includes('\\section{Intro}'));

  // Bare single gzipped .tex (not tar)
  const gzBare = zlib.gzipSync(bare);
  const gzBareRes = extractMainTexFromArchive(gzBare);
  assert.ok(gzBareRes.src.includes('\\section{Intro}'));

  // Mutual \input cycle and repeated \input expansion bomb are safely bounded
  const cycleGz = makeTarGz([
    ['main.tex', '\\documentclass{article}\\begin{document}\\input{a}\\end{document}'],
    ['a.tex', 'A-body \\input{b}'],
    ['b.tex', 'B-body \\input{a}'],
  ]);
  const cycleRes = extractMainTexFromArchive(cycleGz);
  assert.ok(cycleRes.src.includes('A-body'));
  assert.ok(cycleRes.src.includes('B-body'));
  assert.equal(cycleRes.src.match(/A-body/g).length, 1, 'Mutual cycle must not re-inline ancestor');

  const bombGz = makeTarGz([
    ['main.tex', '\\documentclass{article}\\begin{document}' + '\\input{a}'.repeat(100) + '\\end{document}'],
    ['a.tex', '\\input{b}'.repeat(100)],
    ['b.tex', 'X'.repeat(5000)],
  ]);
  const bombRes = extractMainTexFromArchive(bombGz);
  assert.ok(bombRes.src.length <= 21 * 1024 * 1024, 'Expanded source must stay under expansion budget');
});

test('fetchArxivLatex fetches strictly https://arxiv.org/e-print/<id>, validates redirects, and enforces 30 MiB cap', async () => {
  const seenOpts = [];
  const sampleGz = makeTarGz([
    ['paper.tex', '\\documentclass{article}\\begin{document}\\title{Demo}\\section{Method}x\\end{document}'],
  ]);
  const okFetch = async (url, init) => {
    seenOpts.push({ url, init });
    if (seenOpts.length === 1) {
      return new Response('', { status: 302, headers: { Location: 'https://export.arxiv.org/e-print/2504.16054' } });
    }
    return new Response(sampleGz, { status: 200 });
  };
  const out = await fetchArxivLatex('https://arxiv.org/abs/2504.16054', { fetchImpl: okFetch });
  assert.equal(seenOpts[0].url, 'https://arxiv.org/e-print/2504.16054');
  assert.equal(seenOpts[0].init?.redirect, 'manual');
  assert.ok(seenOpts[0].init?.signal, 'Must pass timeout AbortSignal');
  assert.equal(seenOpts[1].url, 'https://export.arxiv.org/e-print/2504.16054');
  assert.equal(out.arxivId, '2504.16054');
  assert.equal(out.filename, 'paper.tex');

  const evilRedirectFetch = async () =>
    new Response('', { status: 302, headers: { Location: 'http://127.0.0.1:8080/secret' } });
  await assert.rejects(() => fetchArxivLatex('2504.16054', { fetchImpl: evilRedirectFetch }), /arxiv\.org|重定向|安全/);

  const hugeFetch = async () =>
    new Response(Buffer.alloc(2048), {
      status: 200,
      headers: { 'Content-Length': String(35 * 1024 * 1024) },
    });
  await assert.rejects(() => fetchArxivLatex('2504.16054', { fetchImpl: hugeFetch }), /30 MiB|过大/);
});

test('createDiskStore persists across instances and getPublicPrefs never exposes apiKey', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-mcp-store-'));
  try {
    const s1 = createDiskStore(dir);
    s1.savePaper({ hash: 'p1', filename: 'main.tex', title: 'Test Paper', src: '\\section{A}hi', collapsed: { s1: true } });
    s1.saveTranslations('p1', { u1: '你好' });
    s1.saveAnnotations('p1', { strokes: [{ id: 'st1' }], texts: [], notes: [], qa: [], openChains: ['F1'] });
    const note = s1.appendNote('p1', { quote: 'quoted', text: 'my thought', sectionTitle: 'Method' });
    s1.savePrefs({ apiKey: 'sk-secret-key', model: 'deepseek-chat', lastPaperHash: 'p1' });

    // Reopen fresh instance from same disk directory
    const s2 = createDiskStore(dir);
    assert.equal(s2.getPaper('p1').title, 'Test Paper');
    assert.deepEqual(s2.getTranslations('p1'), { u1: '你好' });
    const merged = s2.mergeTranslations('p1', { u2: '世界', u3: '  ' });
    assert.equal(merged.addedCount, 1);
    assert.deepEqual(s2.getTranslations('p1'), { u1: '你好', u2: '世界' });
    const ann = s2.getAnnotations('p1');
    assert.equal(ann.strokes.length, 1);
    assert.equal(ann.notes.length, 1);
    assert.equal(ann.notes[0].id, note.id);
    assert.equal(s2.listPapers().length, 1);
    assert.equal(s2.getPrefs().apiKey, 'sk-secret-key');
    assert.equal('apiKey' in s2.getPublicPrefs(), false);
    assert.equal(s2.getPublicPrefs().hasSavedKey, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
