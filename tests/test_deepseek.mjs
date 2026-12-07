import test from 'node:test';
import assert from 'node:assert/strict';

import { createStorage } from '../pi05-canvas/js/storage.js';
import {
  buildPaperSystemPrompt,
  parseSseLines,
  extractBoxContext,
  streamChat,
  translateBatch,
} from '../pi05-canvas/js/deepseek.js';

test('system prompt is byte-identical across Q&A and translation for DeepSeek KV prefix cache', () => {
  const digest = '## Method\nThe loss is $\\mathcal{L} = H + \\alpha \\|u - f\\|^2$.';
  const a = buildPaperSystemPrompt(digest, 'pi0.5');
  const b = buildPaperSystemPrompt(digest, 'pi0.5');
  assert.equal(a, b);
  assert.ok(a.includes(digest));
  assert.ok(a.includes('[推断]'));
});

test('parseSseLines handles split chunks, multi-line buffers, and [DONE] sentinel', () => {
  const r1 = parseSseLines('data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choi');
  assert.equal(r1.events.length, 1);
  assert.equal(r1.events[0].choices[0].delta.content, '你');
  assert.equal(r1.rest, 'data: {"choi');

  const r2 = parseSseLines(r1.rest + 'ces":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n');
  assert.equal(r2.events.length, 2);
  assert.equal(r2.events[0].choices[0].delta.content, '好');
  assert.equal(r2.events[1], '[DONE]');
  assert.equal(r2.rest, '');
});

test('extractBoxContext pulls intersecting units with raw LaTeX plus 1-unit neighbor context, and flags onlyInk when empty', () => {
  const units = [
    { id: 'u0', left: 0, top: 0, width: 700, height: 80, rawText: 'Before context paragraph.' },
    { id: 'u1', left: 0, top: 100, width: 700, height: 90, rawText: 'Equation: $\\mathbf{a}^{\\tau} = \\tau\\mathbf{a} + (1-\\tau)\\omega$.' },
    { id: 'u2', left: 0, top: 210, width: 700, height: 80, rawText: 'After context paragraph.' },
  ];
  const ctx = extractBoxContext({ x: 50, y: 110, w: 300, h: 60 }, units, [], 0);
  assert.equal(ctx.hasText, true);
  assert.equal(ctx.onlyInk, false);
  assert.deepEqual(ctx.unitIds, ['u1']);
  assert.ok(ctx.excerpt.includes('\\mathbf{a}^{\\tau}'));
  assert.equal(ctx.contextBefore, 'Before context paragraph.');
  assert.equal(ctx.contextAfter, 'After context paragraph.');

  const inkOnly = extractBoxContext({ x: 800, y: 500, w: 120, h: 120 }, units, [], 2);
  assert.equal(inkOnly.hasText, false);
  assert.equal(inkOnly.onlyInk, true);

  const stepCard = [
    { id: 'F4-1', left: 800, top: 100, width: 460, height: 180, label: '流匹配 第 2 步', rawText: '$$\\frac{da^\\tau}{d\\tau} = a - \\omega$$\n对 τ 求导。' },
  ];
  const fromCard = extractBoxContext({ x: 820, y: 120, w: 300, h: 100 }, units, [], 0, stepCard);
  assert.equal(fromCard.hasText, true);
  assert.ok(fromCard.excerpt.includes('流匹配 第 2 步'));
  assert.ok(fromCard.excerpt.includes('\\frac{da^\\tau}{d\\tau}'));
});

test('translateBatch preserves stable system prompt prefix and maps JSON array back to unit IDs', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [
            {
              message: {
                content: '```json\n["预训练使用 $\\\\alpha=0$。","后训练设置 $\\\\alpha=10$。"]\n```',
              },
            },
          ],
        };
      },
    };
  };

  const digest = '## Method\nFull paper text.';
  const res = await translateBatch({
    units: [
      { id: 'u1', plainText: 'Pre-training uses $\\alpha=0$.' },
      { id: 'u2', plainText: 'Post-training sets $\\alpha=10$.' },
    ],
    paperDigest: digest,
    paperTitle: 'pi0.5',
    prefs: { apiKey: 'sk-test', model: 'deepseek-chat', endpoint: '/api/chat' },
    fetchImpl: mockFetch,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[0].content, buildPaperSystemPrompt(digest, 'pi0.5'));
  assert.equal(calls[0].headers['X-Api-Key'], 'sk-test');
  assert.equal(res.u1, '预训练使用 $\\alpha=0$。');
  assert.equal(res.u2, '后训练设置 $\\alpha=10$。');
});

test('streamChat streams SSE deltas, omits unset headers, and surfaces structured API errors', async () => {
  const seenHeaders = [];
  const encoder = new TextEncoder();
  const mockStreamFetch = async (url, init) => {
    seenHeaders.push(init.headers);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"动作"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"块"}}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    });
    return { ok: true, status: 200, body: stream };
  };

  let acc = '';
  const full = await streamChat({
    messages: [{ role: 'user', content: 'hi' }],
    prefs: { apiKey: '', apiBase: '', model: 'deepseek-chat' },
    onDelta: (d) => { acc += d; },
    fetchImpl: mockStreamFetch,
  });
  assert.equal(full, '动作块');
  assert.equal(acc, '动作块');
  assert.equal('X-Api-Key' in seenHeaders[0], false);
  assert.equal('X-Api-Base' in seenHeaders[0], false);

  const mockErrFetch = async () => ({
    ok: false,
    status: 401,
    async text() {
      return JSON.stringify({ error: { code: 'missing_api_key', message: '尚未配置 DeepSeek API Key' } });
    },
  });
  await assert.rejects(
    () => streamChat({ messages: [{ role: 'user', content: 'hi' }], prefs: {}, fetchImpl: mockErrFetch }),
    /尚未配置 DeepSeek API Key/
  );
});

test('streamChat handles non-streaming application/json responses (MCP adapter)', async () => {
  const mockJsonFetch = async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: '公式 (1) 含义如下' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const deltas = [];
  const full = await streamChat({
    messages: [{ role: 'user', content: '解释公式 (1)' }],
    prefs: {},
    onDelta: (d) => deltas.push(d),
    fetchImpl: mockJsonFetch,
  });
  assert.equal(full, '公式 (1) 含义如下');
  assert.deepEqual(deltas, ['公式 (1) 含义如下']);
});

test('storage fallback round-trips paper, translations, annotations, and prefs by hash', async () => {
  const store = createStorage({ forceMemory: true });
  await store.savePaper({ hash: 'h1', src: '\\section{A}hi', filename: 'a.tex', collapsed: { s1: true } });
  const p = await store.getPaper('h1');
  assert.equal(p.filename, 'a.tex');
  assert.equal(p.collapsed.s1, true);

  await store.saveTranslations('h1', { u1: '中文' });
  assert.deepEqual(await store.getTranslations('h1'), { u1: '中文' });

  await store.saveAnnotations('h1', { strokes: [{ id: 'st1' }], texts: [], notes: [], qa: [], chains: {} });
  const ann = await store.getAnnotations('h1');
  assert.equal(ann.strokes[0].id, 'st1');

  store.savePrefs({ apiKey: 'sk-abc', penDirectDraw: true });
  assert.equal(store.getPrefs().apiKey, 'sk-abc');
  assert.equal(store.getPrefs().penDirectDraw, true);
});
