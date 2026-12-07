import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateApiBase,
  handleHealth,
  handleChat,
} from '../deploy/proxy-core.mjs';

test('handleHealth reports server key presence and defaults', async () => {
  const r1 = await handleHealth({});
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.equal(d1.hasServerKey, false);
  assert.equal(d1.defaultModel, 'deepseek-chat');

  const r2 = await handleHealth({ DEEPSEEK_API_KEY: 'sk-srv', ALLOW_CUSTOM_API_BASE: 'false' });
  const d2 = await r2.json();
  assert.equal(d2.hasServerKey, true);
  assert.equal(d2.allowCustomBase, false);
});

test('validateApiBase blocks plaintext http, localhost, private, CGNAT, IPv6-mapped loopback, and disabled custom base', () => {
  const bad = [
    'http://api.deepseek.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://10.0.0.5',
    'https://172.16.0.1',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://100.100.100.200',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://user:pass@api.deepseek.com',
  ];
  for (const url of bad) {
    assert.throws(() => validateApiBase(url, true), `Expected rejection for ${url}`);
  }
  assert.throws(() => validateApiBase('https://api.deepseek.com', false), { code: 'custom_base_disabled' });
  assert.equal(validateApiBase('https://api.deepseek.com/', true), 'https://api.deepseek.com');
});

test('handleChat blocks client X-Api-Base without X-Api-Key and returns 401 when no key exists', async () => {
  let called = false;
  const fakeFetch = async () => { called = true; return new Response('{}'); };

  const req1 = new Request('https://app.example/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Base': 'https://evil.example' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  const res1 = await handleChat(req1, { DEEPSEEK_API_KEY: 'sk-secret' }, fakeFetch);
  assert.equal(res1.status, 400);
  assert.equal((await res1.json()).error.code, 'key_required_for_custom_base');
  assert.equal(called, false);

  const req2 = new Request('https://app.example/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  const res2 = await handleChat(req2, {}, fakeFetch);
  assert.equal(res2.status, 401);
  assert.equal((await res2.json()).error.code, 'missing_api_key');
  assert.equal(called, false);
});

test('handleChat blocks upstream 3xx redirects and forwards JSON & SSE streaming cleanly', async () => {
  const redirFetch = async () => new Response(null, { status: 307, headers: { Location: 'http://127.0.0.1:9999' } });
  const reqRedir = new Request('https://app.example/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'sk-client' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  const resRedir = await handleChat(reqRedir, {}, redirFetch);
  assert.equal(resRedir.status, 502);
  assert.equal((await resRedir.json()).error.code, 'upstream_redirect_blocked');

  // SSE stream passthrough
  const encoder = new TextEncoder();
  const seen = [];
  const sseFetch = async (url, init) => {
    seen.push({ url, init });
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"边缘"}}]}\n\n'));
        c.enqueue(encoder.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const reqSse = new Request('https://app.example/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'sk-client' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: true }),
  });
  const resSse = await handleChat(reqSse, {}, sseFetch);
  assert.equal(resSse.status, 200);
  assert.ok(resSse.headers.get('Content-Type').includes('text/event-stream'));
  const text = await resSse.text();
  assert.ok(text.includes('边缘'));
  assert.equal(seen[0].init.redirect, 'manual');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer sk-client');
});

test('cloudflare worker routes /api/health, redirects /, and maps /pi05-canvas/* onto ASSETS', async () => {
  const { default: worker } = await import('../cloudflare/worker.js');
  const seenAssetUrls = [];
  const env = {
    DEEPSEEK_API_KEY: 'sk-cf',
    ASSETS: {
      async fetch(req) {
        seenAssetUrls.push(new URL(req.url).pathname);
        return new Response('asset-ok', { status: 200 });
      },
    },
  };

  const h = await worker.fetch(new Request('https://demo.workers.dev/api/health'), env);
  assert.equal(h.status, 200);
  assert.equal((await h.json()).hasServerKey, true);

  const root = await worker.fetch(new Request('https://demo.workers.dev/'), env);
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('Location'), 'https://demo.workers.dev/pi05-canvas/');

  const asset = await worker.fetch(new Request('https://demo.workers.dev/pi05-canvas/styles.css'), env);
  assert.equal(asset.status, 200);
  assert.equal(seenAssetUrls[0], '/styles.css');
});
