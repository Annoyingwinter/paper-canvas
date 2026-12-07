/**
 * Antigravity / SEP-1865 MCP App entry point for Paper Canvas v2.
 * Uses the official @modelcontextprotocol/ext-apps App SDK for handshake,
 * server-side disk persistence (via app-only tools), capability-gated host
 * conversation messaging, and live tool-result navigation.
 */

import { App } from '@modelcontextprotocol/ext-apps';
import { initPaperCanvas } from '../../pi05-canvas/js/app.js';

const mcpApp = new App({ name: 'Paper Canvas', version: '2.0.0' }, {});

let controller = null;
let pendingToolPayload = null;

function createMcpHostAdapter(initialBundle) {
  const cache = {
    papers: new Map(),
    persistedSrcHashes: new Set(),
    translations: new Map(),
    annotations: new Map(),
    prefs: { ...(initialBundle?.prefs || {}) },
    hasServerKey: Boolean(initialBundle?.hasServerKey),
  };

  if (initialBundle?.paper?.hash) {
    const h = initialBundle.paper.hash;
    cache.papers.set(h, initialBundle.paper);
    if (initialBundle.paper.src) cache.persistedSrcHashes.add(h);
    cache.translations.set(h, initialBundle.translations || {});
    cache.annotations.set(h, initialBundle.annotations || {});
  } else {
    cache.annotations.set('pack:pi05', initialBundle?.annotations || {});
  }

  async function fetchStateFromServer(hash) {
    const res = await mcpApp.callServerTool({
      name: 'paper_viz_app_get_state',
      arguments: hash ? { paper_hash: hash } : {},
    });
    const sc = res?.structuredContent || {};
    if (sc.prefs) cache.prefs = { ...cache.prefs, ...sc.prefs };
    cache.hasServerKey = Boolean(sc.hasServerKey);
    if (sc.paper?.hash) {
      cache.papers.set(sc.paper.hash, sc.paper);
      if (sc.paper.src) cache.persistedSrcHashes.add(sc.paper.hash);
      cache.translations.set(sc.paper.hash, sc.translations || {});
      cache.annotations.set(sc.paper.hash, sc.annotations || {});
    } else if (sc.annotations) {
      cache.annotations.set('pack:pi05', sc.annotations);
    }
    return sc;
  }

  const storage = {
    async getPaper(hash) {
      if (!hash) return null;
      if (cache.papers.has(hash)) return cache.papers.get(hash);
      const sc = await fetchStateFromServer(hash);
      return sc.paper || null;
    },

    async savePaper(record) {
      if (!record?.hash) return;
      cache.papers.set(record.hash, { ...record });
      cache.prefs.lastPaperHash = record.hash;
      const args = {
        hash: record.hash,
        filename: record.filename || 'main.tex',
        collapsed: record.collapsed || {},
      };
      if (!cache.persistedSrcHashes.has(record.hash) && record.src) {
        args.src = record.src;
      }
      try {
        await mcpApp.callServerTool({
          name: 'paper_viz_app_save_paper',
          arguments: args,
        });
        if (record.src) cache.persistedSrcHashes.add(record.hash);
      } catch (err) {
        console.error('paper_viz_app_save_paper failed:', err);
      }
    },

    async getTranslations(hash) {
      if (!hash) return {};
      if (cache.translations.has(hash)) return cache.translations.get(hash);
      const sc = await fetchStateFromServer(hash);
      return sc.translations || {};
    },

    async saveTranslations(hash, map) {
      if (!hash) return;
      cache.translations.set(hash, { ...(map || {}) });
      try {
        await mcpApp.callServerTool({
          name: 'paper_viz_app_save_translations',
          arguments: { hash, map: map || {} },
        });
      } catch (err) {
        console.error('paper_viz_app_save_translations failed:', err);
      }
    },

    async getAnnotations(hash) {
      const empty = { strokes: [], texts: [], notes: [], qa: [], openChains: [], chainAnchors: {}, chainSourceRef: {}, chainCustomPos: {} };
      if (!hash) return empty;
      if (cache.annotations.has(hash)) return { ...empty, ...cache.annotations.get(hash) };
      const sc = await fetchStateFromServer(hash);
      return { ...empty, ...(sc.annotations || {}) };
    },

    async saveAnnotations(hash, data) {
      if (!hash) return;
      cache.annotations.set(hash, JSON.parse(JSON.stringify(data || {})));
      try {
        await mcpApp.callServerTool({
          name: 'paper_viz_app_save_annotations',
          arguments: { hash, data: data || {} },
        });
      } catch (err) {
        console.error('paper_viz_app_save_annotations failed:', err);
      }
    },

    getPrefs() {
      return { ...cache.prefs };
    },

    savePrefs(patch) {
      const merged = { ...cache.prefs, ...(patch || {}) };
      const args = {};
      if (patch?.clearApiKey) {
        delete merged.apiKey;
        merged.hasSavedKey = false;
        args.clearApiKey = true;
      } else if (typeof patch?.apiKey === 'string' && patch.apiKey.trim()) {
        merged.apiKey = patch.apiKey.trim();
        merged.hasSavedKey = true;
        args.apiKey = merged.apiKey;
      }
      cache.prefs = merged;
      if (typeof patch?.apiBase === 'string') args.apiBase = patch.apiBase;
      if (typeof patch?.model === 'string') args.model = patch.model;
      if (typeof patch?.penDirectDraw === 'boolean') args.penDirectDraw = patch.penDirectDraw;
      if (typeof patch?.translateProvider === 'string') args.translateProvider = patch.translateProvider;
      if (typeof patch?.lastPaperHash === 'string') args.lastPaperHash = patch.lastPaperHash;
      mcpApp.callServerTool({ name: 'paper_viz_app_save_prefs', arguments: args }).catch(() => {});
      return { ...cache.prefs };
    },

    getLastPaperHash() {
      return cache.prefs.lastPaperHash || '';
    },

    setLastPaperHash(hash) {
      return this.savePrefs({ lastPaperHash: hash || '' });
    },
  };

  // Intercept /api/health and /api/chat and route over auditable app-only MCP tools (zero connectDomains needed)
  async function fetchImpl(url, init = {}) {
    const u = String(url || '');
    if (u.endsWith('/api/health')) {
      return new Response(
        JSON.stringify({
          ok: true,
          hasServerKey: cache.hasServerKey,
          defaultModel: cache.prefs.model || 'deepseek-chat',
          allowCustomBase: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (u.endsWith('/api/chat')) {
      if (init.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const body = JSON.parse(init.body || '{}');
      const headers = init.headers || {};
      const toolArgs = {
        messages: body.messages || [],
        model: body.model || cache.prefs.model || 'deepseek-chat',
      };
      if (typeof body.temperature === 'number') toolArgs.temperature = body.temperature;
      if (headers['X-Api-Key']) toolArgs.apiKey = headers['X-Api-Key'];
      if (headers['X-Api-Base']) toolArgs.apiBase = headers['X-Api-Base'];

      let res;
      try {
        res = await mcpApp.callServerTool(
          {
            name: 'paper_viz_app_chat',
            arguments: toolArgs,
          },
          init.signal ? { signal: init.signal } : undefined
        );
      } catch (err) {
        if (init.signal?.aborted || err?.name === 'AbortError') {
          throw new DOMException('Aborted', 'AbortError');
        }
        throw err;
      }
      if (res?.isError) {
        const msg = res.content?.[0]?.text || '模型请求失败';
        return new Response(JSON.stringify({ error: { code: 'mcp_chat_error', message: msg } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const content = res?.structuredContent?.content ?? res?.content?.[0]?.text ?? '';
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return globalThis.fetch(url, init);
  }

  const hostCaps = mcpApp.getHostCapabilities() || {};
  const capabilities = {
    message: Boolean(hostCaps.message),
    updateModelContext: Boolean(hostCaps.updateModelContext),
  };

  return {
    isMcpApp: true,
    storage,
    fetchImpl,
    capabilities,
    async sendToConversation(text) {
      if (!capabilities.message) throw new Error('当前视图没有所属对话');
      const res = await mcpApp.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: String(text) }],
      });
      if (res?.isError) throw new Error('宿主拒绝或未能发送消息');
    },
    async attachToNextMessage(text) {
      if (!capabilities.updateModelContext) throw new Error('当前视图不支持附加上下文');
      await mcpApp.updateModelContext({
        content: [{ type: 'text', text: String(text) }],
      });
    },
    async translateViaHost({ paperHash, paperTitle, units, remainingCount = 0, signal, onTranslations }) {
      if (!capabilities.message) throw new Error('当前视图没有所属对话');
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const lines = [
        `【来自论文白板 · 客户端 AI 中英互译请求】`,
        `论文：${paperTitle}（paper_hash: ${paperHash}）`,
        `请将以下 ${units.length} 段英文正文准确翻译成自然流畅的中文（务必原样保留所有 $...$ LaTeX 数学公式、数字编号和专有名词，不要省略或改写公式），完成后**直接调用 MCP 工具 save_translations**，传入 paper_hash="${paperHash}" 与 translations={ "<unit_id>": "<中文译文>" } 写回白板（写回后用一句话确认即可，无需在对话里重复贴译文）。`,
      ];
      if (remainingCount > 0) {
        lines.push(`（提示：当前视野/本批之外还有 ${remainingCount} 段未翻译，如需继续翻全文可再调用 get_untranslated_units。）`);
      }
      lines.push('', ...units.map((u) => `[${u.id}] ${u.plainText}`));

      const sendRes = await mcpApp.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: lines.join('\n') }],
      });
      if (sendRes?.isError) throw new Error('宿主拒绝或未能发送翻译请求');

      const expectedIds = units.map((u) => u.id);
      const seen = new Set();
      const sleepAbortable = (ms) =>
        new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
          const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(t);
            reject(new DOMException('Aborted', 'AbortError'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        await sleepAbortable(1500);
        const sc = await fetchStateFromServer(paperHash);
        const trMap = sc?.translations || {};
        const arrived = {};
        for (const uid of expectedIds) {
          if (!seen.has(uid) && typeof trMap[uid] === 'string' && trMap[uid].trim()) {
            seen.add(uid);
            arrived[uid] = trMap[uid];
          }
        }
        if (Object.keys(arrived).length && onTranslations) {
          onTranslations(arrived);
        }
        if (seen.size >= expectedIds.length) {
          return;
        }
      }
    },
    refreshPaperFromServer: fetchStateFromServer,
  };
}

async function applyToolPayload(sc) {
  if (!sc || !controller) return;
  const targetHash = sc.paperHash || '';
  await hostRef?.refreshPaperFromServer(targetHash);
  await controller.openPaperByHash(targetHash, {
    formulaId: sc.formulaId || null,
    section: sc.section || null,
    refreshAnnotations: true,
  });
}

let hostRef = null;

// Register handlers BEFORE connect() per MCP Apps SDK lifecycle spec
mcpApp.ontoolinput = () => {};
mcpApp.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (!sc) return;
  if (controller) {
    applyToolPayload(sc).catch(() => {});
  } else {
    pendingToolPayload = sc;
  }
};
mcpApp.onhostcontextchanged = () => {
  // Paper Canvas preserves crisp pure-white studio sheet intentionally across host themes
};
mcpApp.onteardown = async () => {
  controller?.flush?.();
  return {};
};

async function startMcpApp() {
  try {
    await mcpApp.connect();
    const initialHash = pendingToolPayload?.paperHash || '';
    const stateRes = await mcpApp.callServerTool({
      name: 'paper_viz_app_get_state',
      arguments: initialHash ? { paper_hash: initialHash } : {},
    });
    hostRef = createMcpHostAdapter(stateRes?.structuredContent || {});
    controller = await initPaperCanvas(hostRef);
    if (pendingToolPayload) {
      const p = pendingToolPayload;
      pendingToolPayload = null;
      await applyToolPayload(p);
    }
  } catch (err) {
    // Graceful fallback if opened standalone outside an MCP host
    console.error('MCP App connect failed, falling back to browser mode:', err);
    controller = await initPaperCanvas(null);
  }
}

startMcpApp();
