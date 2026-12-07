/**
 * DeepSeek full-paper client:
 * - Deterministic byte-identical system prompt prefix for KV cache hits
 * - Streaming SSE parser for box-select Q&A
 * - Box-select DOM/LaTeX context extractor
 * - Batch EN->ZH translator preserving $...$ formulas verbatim
 */

export function buildPaperSystemPrompt(paperDigest, paperTitle = '') {
  const header = [
    '你是一位专门辅导机器人工程本科生精读具身智能/机器学习顶会论文的导师与译者。',
    '读者画像：会写代码、懂基础线代与概率，但看到长串符号化公式容易卡住，理解靠“每个符号是什么、形状多大、典型取值、在机器人/代码里对应什么”。',
    '回答规则：',
    '1. 先用一句大白话讲直觉，再按步骤拆解公式或逻辑，严禁堆空话。',
    '2. 涉及公式符号时，明确说明它的物理/程序含义、张量形状与来源；凡是原文没写、你补充的背景或推测，必须显式标出 [推断]。',
    '3. 不编造原文没有的数字；图里读不出精确值就只给定性结论。',
    '4. 回答里的数学公式用标准 LaTeX（行内 $...$、行间 $$...$$），便于前端 KaTeX 渲染。',
  ].join('\n');

  if (!paperDigest) {
    return `${header}\n\n当前尚未载入论文全文（标题：${paperTitle || '未指定'}）。请基于用户给出的片段和问题作答，涉及未见原文细节时标 [推断]。`;
  }

  return `${header}\n\n===== 论文全文参考（${paperTitle || '当前论文'}）=====\n${paperDigest}\n===== 论文全文结束 =====`;
}

export function parseSseLines(buffer) {
  const events = [];
  const normalized = String(buffer || '').replace(/\r\n/g, '\n');
  const lastNl = normalized.lastIndexOf('\n');
  if (lastNl < 0) {
    return { events, rest: normalized };
  }
  const complete = normalized.slice(0, lastNl);
  const rest = normalized.slice(lastNl + 1);

  for (const rawLine of complete.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) continue;
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === '[DONE]') {
      events.push('[DONE]');
      continue;
    }
    try {
      events.push(JSON.parse(payload));
    } catch {
      // Ignore malformed/partial comments
    }
  }

  return { events, rest };
}

function rectsIntersect(a, b) {
  return !(
    a.x + a.w < b.left ||
    a.x > b.left + b.width ||
    a.y + a.h < b.top ||
    a.y > b.top + b.height
  );
}

export function extractBoxContext(boxRect, unitRects = [], freeTexts = [], inkCount = 0, cardRects = []) {
  const hitIndices = [];
  for (let i = 0; i < unitRects.length; i++) {
    if (rectsIntersect(boxRect, unitRects[i])) {
      hitIndices.push(i);
    }
  }

  const unitIds = hitIndices.map((i) => unitRects[i].id);
  const excerptParts = hitIndices.map((i) => unitRects[i].rawText).filter(Boolean);

  for (const card of cardRects || []) {
    if (card && card.rawText && rectsIntersect(boxRect, card)) {
      excerptParts.push(`[${card.label || '推导步骤'}]\n${card.rawText}`);
    }
  }

  for (const ft of freeTexts || []) {
    if (ft && ft.text && rectsIntersect(boxRect, ft)) {
      excerptParts.push(`[用户批注] ${ft.text}`);
    }
  }

  const firstIdx = hitIndices.length ? hitIndices[0] : -1;
  const lastIdx = hitIndices.length ? hitIndices[hitIndices.length - 1] : -1;
  const contextBefore = firstIdx > 0 ? (unitRects[firstIdx - 1].rawText || '') : '';
  const contextAfter =
    lastIdx >= 0 && lastIdx + 1 < unitRects.length ? (unitRects[lastIdx + 1].rawText || '') : '';

  const excerpt = excerptParts.join('\n\n').trim();
  const hasText = excerpt.length > 0;
  return {
    hasText,
    onlyInk: !hasText && inkCount > 0,
    excerpt,
    unitIds,
    contextBefore,
    contextAfter,
  };
}

function buildRequestHeaders(prefs = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = (prefs.apiKey || '').trim();
  const apiBase = (prefs.apiBase || '').trim();
  if (apiKey) headers['X-Api-Key'] = apiKey;
  if (apiBase) headers['X-Api-Base'] = apiBase;
  return headers;
}

async function parseErrorResponse(resp) {
  if (resp.status === 501 || resp.status === 405) {
    return new Error('当前静态服务器不支持 /api/chat。请在仓库根目录改用 python server.py 启动后再试。');
  }
  let raw = '';
  try {
    raw = await resp.text();
  } catch {
    raw = '';
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return new Error(parsed.error.message);
  } catch {
    // plain text error
  }
  return new Error(raw.trim() || `请求失败（HTTP ${resp.status}）`);
}

export async function checkServerHealth(endpoint = '/api/health', fetchImpl = globalThis.fetch) {
  try {
    const resp = await fetchImpl(endpoint, { method: 'GET' });
    if (!resp.ok) return { ok: false, hasServerKey: false, proxyAvailable: false };
    const data = await resp.json();
    return { ...data, proxyAvailable: true };
  } catch {
    return { ok: false, hasServerKey: false, proxyAvailable: false };
  }
}

export async function streamChat({
  messages,
  prefs = {},
  signal,
  onDelta,
  onReasoningDelta,
  fetchImpl = globalThis.fetch,
}) {
  const endpoint = (prefs.endpoint || '/api/chat').trim() || '/api/chat';
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: buildRequestHeaders(prefs),
    body: JSON.stringify({
      model: (prefs.model || 'deepseek-chat').trim() || 'deepseek-chat',
      messages,
      stream: true,
    }),
    signal,
  });

  if (!resp.ok) {
    throw await parseErrorResponse(resp);
  }

  // Handle non-streaming JSON responses (e.g. MCP app-only tool adapter or non-SSE proxies)
  const contentType = (resp.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') || !resp.body || typeof resp.body.getReader !== 'function') {
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content || '';
    if (content && onDelta) onDelta(content);
    return content;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = parseSseLines(buffer);
    buffer = rest;
    for (const ev of events) {
      if (ev === '[DONE]') continue;
      const delta = ev?.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.reasoning_content && onReasoningDelta) {
        onReasoningDelta(delta.reasoning_content);
      }
      if (delta.content) {
        fullText += delta.content;
        if (onDelta) onDelta(delta.content);
      }
    }
  }

  if (buffer.trim()) {
    const { events } = parseSseLines(buffer + '\n');
    for (const ev of events) {
      if (ev === '[DONE]') continue;
      const piece = ev?.choices?.[0]?.delta?.content;
      if (piece) {
        fullText += piece;
        if (onDelta) onDelta(piece);
      }
    }
  }

  return fullText;
}

function stripJsonFence(s) {
  const trimmed = String(s || '').trim();
  const m = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : trimmed;
}

export async function translateBatch({
  units,
  paperDigest,
  paperTitle = '',
  prefs = {},
  signal,
  fetchImpl = globalThis.fetch,
}) {
  if (!units || !units.length) return {};
  const endpoint = (prefs.endpoint || '/api/chat').trim() || '/api/chat';
  const sysPrompt = buildPaperSystemPrompt(paperDigest, paperTitle);

  const userPrompt = [
    '请把下面 JSON 数组中的每一段英文论文内容翻译为准确、自然、简洁的简体中文。',
    '严格规则：',
    '1. 所有 $...$ 或 $$...$$ 里的 LaTeX 公式原样保留，一个字符都不要改动；',
    '2. 专业术语首次出现时可在中文后括号标注英文，例如“动作块（action chunk）”；',
    '3. 引用编号如 [1, 2] 和图表/公式编号原样保留；',
    '4. 只输出一个合法 JSON 字符串数组，长度和顺序必须与输入完全一致，不要附加任何解释或 Markdown。',
    '输入 JSON 数组：',
    JSON.stringify(units.map((u) => u.plainText)),
  ].join('\n');

  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: buildRequestHeaders(prefs),
    body: JSON.stringify({
      model: (prefs.model || 'deepseek-chat').trim() || 'deepseek-chat',
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      stream: false,
      temperature: 0.2,
    }),
    signal,
  });

  if (!resp.ok) {
    throw await parseErrorResponse(resp);
  }

  const data = await resp.json();
  const rawContent = data?.choices?.[0]?.message?.content || '';
  const cleaned = stripJsonFence(rawContent);
  let arr;
  try {
    arr = JSON.parse(cleaned);
  } catch {
    throw new Error('模型返回的翻译格式不是合法 JSON 数组');
  }
  if (!Array.isArray(arr) || arr.length !== units.length) {
    throw new Error(`翻译返回条数不匹配（期望 ${units.length}，实际 ${Array.isArray(arr) ? arr.length : 0}）`);
  }

  const result = {};
  units.forEach((u, i) => {
    if (typeof arr[i] === 'string') {
      result[u.id] = arr[i];
    }
  });
  return result;
}
