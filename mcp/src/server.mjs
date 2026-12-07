#!/usr/bin/env node
/**
 * Paper Canvas dual-mode MCP Server:
 * - Antigravity MCP App UI (`ui://paper-viz/app.html`, aux_pane + global entrypoints)
 * - Standard stdio MCP tools for any MCP client (Antigravity, Claude Desktop, Cursor, Cherry Studio)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';

import { parseTex, renderInlineText } from '../../pi05-canvas/js/latex.js';
import { PI05_PACK, matchPackForTex } from '../../pi05-canvas/papers/pi05.js';
import { handleChat } from '../../deploy/proxy-core.mjs';
import { createDiskStore } from './data-store.mjs';
import { fetchArxivLatex } from './arxiv.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(MCP_ROOT, '..');

export const APP_URI = 'ui://paper-viz/app.html';
const RESOURCE_UI_META = {
  prefersBorder: false,
  permissions: {
    clipboardWrite: {},
  },
  csp: {
    resourceDomains: [
      'https://cdnjs.cloudflare.com',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
    ],
  },
};

function loadDotEnv(envFile) {
  const out = {};
  if (!fs.existsSync(envFile)) return out;
  for (const raw of fs.readFileSync(envFile, 'utf-8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === '"' || v[0] === "'")) {
      v = v.slice(1, -1);
    }
    if (k) out[k] = v;
  }
  return out;
}

function parseCliArgs(argv) {
  let dataDir = '';
  let appHtml = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--data-dir=')) dataDir = a.slice('--data-dir='.length);
    else if (a === '--data-dir' && argv[i + 1]) dataDir = argv[++i];
    else if (a.startsWith('--app-html=')) appHtml = a.slice('--app-html='.length);
    else if (a === '--app-html' && argv[i + 1]) appHtml = argv[++i];
  }
  return { dataDir, appHtml };
}

function resolveDefaultDataDir() {
  return path.join(os.homedir(), '.paper-viz-mcp-data');
}

function readAppHtml(customPath) {
  const candidate = customPath || process.env.PAPER_VIZ_APP_HTML || path.join(MCP_ROOT, 'dist', 'app.html');
  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, 'utf-8');
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>Paper Canvas</title></head><body style="font-family:system-ui;padding:24px"><h2>Paper Canvas UI 尚未构建</h2><p>请在 <code>mcp/</code> 目录运行 <code>npm run build</code> 生成 <code>mcp/dist/app.html</code>。</p></body></html>`;
}

function compactSections(doc) {
  return (doc.sections || []).map((s) => ({
    id: s.id,
    title: renderInlineText(s.title, { html: false }),
    unitCount: s.units.length,
    defaultCollapsed: s.defaultCollapsed,
  }));
}

function formatChainMarkdown(chain) {
  const lines = [`## ${chain.id}: ${chain.title}`, ''];
  if (chain.intuition) {
    lines.push(`> **${chain.intuition.headline}** — ${chain.intuition.scene}`, '');
  }
  lines.push('### 符号表');
  for (const [sym, desc, ex] of chain.symbols) {
    lines.push(`- \`${sym}\`: ${desc}${ex ? `（${ex}）` : ''}`);
  }
  lines.push('', '### 推导步骤');
  chain.steps.forEach((st, idx) => {
    const kind = st.kind === 'design' ? '[设计选择]' : '[数学推导]';
    const label = st.title || st.op || '';
    lines.push(`${idx + 1}. ${kind}${label ? ` ${label}` : ''}: \`${st.tex}\` — ${st.desc}`);
    if (st.example) lines.push(`   - ${st.example}`);
  });
  if (chain.toy) {
    lines.push('', `### 交互实验室：${chain.toy.title}`);
  }
  return lines.join('\n');
}

export function createPaperVizMcpServer(opts = {}) {
  const dataDir = opts.dataDir || resolveDefaultDataDir();
  const appHtmlPath = opts.appHtmlPath || '';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const dotenv = loadDotEnv(path.join(REPO_ROOT, '.env'));
  const runtimeEnv = { ...dotenv, ...process.env, ...(opts.env || {}) };
  const store = createDiskStore(dataDir);

  const server = new McpServer(
    { name: 'paper-viz', version: '2.0.0' },
    { capabilities: { resources: {}, tools: {} } }
  );

  // 1. UI Resource (ui://paper-viz/app.html)
  registerAppResource(
    server,
    'Paper Canvas UI',
    APP_URI,
    {
      description: 'Pure-white infinite-canvas paper reader with formula derivations, handwriting, and AI Q&A',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: RESOURCE_UI_META },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readAppHtml(appHtmlPath),
          _meta: { ui: RESOURCE_UI_META },
        },
      ],
    })
  );

  // 2. Primary UI-backed entrypoint tool: open_paper_canvas
  registerAppTool(
    server,
    'open_paper_canvas',
    {
      title: '打开论文白板',
      description:
        '在侧栏或全屏打开极简纯白论文白板（支持手写、自由文字、预生成公式推导链、框选问 AI 与中英互换）。所有参数均可选，不传参直接打开上次阅读的论文或 π0.5 导读页。',
      inputSchema: {
        paper_hash: z.string().optional().describe('已载入论文的 hash（可选，默认上次打开的论文）'),
        formula_id: z.string().optional().describe('打开后直接展开的推导链 ID，如 F1..F9（可选）'),
        section: z.string().optional().describe('打开后自动展开并定位的章节关键词（可选）'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: '论文白板' },
            { type: 'global', title: '论文白板' },
          ],
        },
      },
    },
    async (args = {}) => {
      const targetHash = args.paper_hash || store.getPrefs().lastPaperHash || '';
      const paper = targetHash ? store.getPaper(targetHash) : null;
      const pack = paper ? matchPackForTex(paper.src) : PI05_PACK;
      const doc = paper ? parseTex(paper.src) : null;
      const sections = doc ? compactSections(doc) : [];
      const title = paper
        ? (paper.title || renderInlineText(doc?.title || paper.filename, { html: false }))
        : PI05_PACK.title;

      const summaryLines = [
        `已打开论文白板：${title}`,
        paper
          ? `已载入原文（${paper.filename}，${sections.length} 个章节，hash: ${paper.hash}）。`
          : '当前为 π0.5 预置导读与 9 条公式推导链视图；可拖入任意 .tex 或调用 load_arxiv_paper 加载完整原文。',
      ];
      if (args.formula_id) summaryLines.push(`目标公式推导链：${args.formula_id}`);
      if (args.section) summaryLines.push(`目标章节：${args.section}`);

      return {
        content: [{ type: 'text', text: summaryLines.join('\n') }],
        structuredContent: {
          action: 'open',
          paperHash: paper?.hash || '',
          filename: paper?.filename || '',
          title,
          packId: pack?.id || null,
          formulaId: args.formula_id || null,
          section: args.section || null,
          sectionCount: sections.length,
          sections: sections.slice(0, 30),
        },
      };
    }
  );

  // 3. load_arxiv_paper (fetches arXiv e-print LaTeX OR reads local .tex file, persists, and updates UI)
  registerAppTool(
    server,
    'load_arxiv_paper',
    {
      title: '载入 arXiv 或本地 LaTeX 论文',
      description:
        '通过 arXiv ID/链接（如 2504.16054）自动下载并解压官方 LaTeX 源码，或读取本机 .tex 文件，解析并存入本地缓存后在论文白板中打开。',
      inputSchema: {
        arxiv_id: z.string().optional().describe('arXiv ID 或链接，如 "2504.16054" 或 "https://arxiv.org/abs/2504.16054"'),
        file_path: z.string().optional().describe('本机 .tex 源码绝对路径（与 arxiv_id 二选一）'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args = {}) => {
      if (!args.arxiv_id && !args.file_path) {
        return {
          isError: true,
          content: [{ type: 'text', text: '请提供 arxiv_id 或 file_path 其中之一。' }],
        };
      }
      try {
        let src = '';
        let filename = 'main.tex';
        let arxivId = null;

        if (args.arxiv_id) {
          const fetched = await fetchArxivLatex(args.arxiv_id, { fetchImpl });
          src = fetched.src;
          filename = fetched.filename;
          arxivId = fetched.arxivId;
        } else {
          const rawPath = String(args.file_path || '').trim();
          if (!rawPath || /^(\\\\|\/\/)/.test(rawPath) || !path.isAbsolute(rawPath)) {
            return { isError: true, content: [{ type: 'text', text: '安全拦截：请提供本机绝对路径（禁止 UNC 网络路径或相对路径）。' }] };
          }
          const resolved = path.resolve(rawPath);
          if (resolved.startsWith('\\\\') || resolved.startsWith('//')) {
            return { isError: true, content: [{ type: 'text', text: '安全拦截：禁止读取网络共享/UNC 路径。' }] };
          }
          if (!/\.tex$/i.test(resolved)) {
            return { isError: true, content: [{ type: 'text', text: '仅支持读取 .tex LaTeX 源码文件。' }] };
          }
          if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
            return { isError: true, content: [{ type: 'text', text: `找不到文件：${resolved}` }] };
          }
          const real = fs.realpathSync(resolved);
          if (real.startsWith('\\\\') || real.startsWith('//')) {
            return { isError: true, content: [{ type: 'text', text: '安全拦截：符号链接指向网络共享路径。' }] };
          }
          if (fs.statSync(real).size > 20 * 1024 * 1024) {
            return { isError: true, content: [{ type: 'text', text: '文件超过 20 MiB 上限。' }] };
          }
          src = fs.readFileSync(real, 'utf-8');
          filename = path.basename(real);
        }

        if (!/\\begin\{document\}|\\section/.test(src)) {
          return { isError: true, content: [{ type: 'text', text: '内容看起来不是合法的 LaTeX 论文源码。' }] };
        }

        const doc = parseTex(src);
        const pack = matchPackForTex(src);
        const plainTitle = doc.title ? renderInlineText(doc.title, { html: false }) : filename;
        const sections = compactSections(doc);

        store.savePaper({
          hash: doc.hash,
          filename,
          title: plainTitle,
          arxivId,
          sectionCount: sections.length,
          src,
        });
        store.savePrefs({ lastPaperHash: doc.hash });

        const outlineText = sections
          .map((s, i) => `${i + 1}. ${s.title} (${s.unitCount} 段${s.defaultCollapsed ? '，默认折叠' : '，默认展开'})`)
          .join('\n');

        return {
          content: [
            {
              type: 'text',
              text: [
                `已载入论文：${plainTitle}`,
                `Hash: ${doc.hash} | 文件: ${filename}${arxivId ? ` | arXiv: ${arxivId}` : ''}`,
                pack ? `已匹配内置精读推导包：${pack.shortTitle}（含 ${pack.chains.length} 条预生成推导链）` : '已进入通用白纸模式（支持自动折叠、手写与框选问 AI）',
                '',
                '章节目录：',
                outlineText,
              ].join('\n'),
            },
          ],
          structuredContent: {
            action: 'open',
            paperHash: doc.hash,
            filename,
            arxivId,
            title: plainTitle,
            packId: pack?.id || null,
            sectionCount: sections.length,
            sections: sections.slice(0, 30),
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `载入论文失败：${err?.message || String(err)}` }],
        };
      }
    }
  );

  // 4. list_papers (model-visible)
  server.registerTool(
    'list_papers',
    {
      title: '列出已保存论文',
      description: '列出本地白板缓存中已载入的所有论文及其笔记/笔迹统计。',
      inputSchema: {},
    },
    async () => {
      const papers = store.listPapers();
      const text = papers.length
        ? papers
            .map(
              (p) =>
                `- ${p.title} (hash=${p.hash}, file=${p.filename}, sections=${p.sectionCount}, notes=${p.noteCount}, strokes=${p.strokeCount})`
            )
            .join('\n')
        : '当前还没有载入过本地 .tex 论文。可调用 load_arxiv_paper 或在白板中拖入 .tex 文件。';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { papers },
      };
    }
  );

  // 5. read_paper_section (model-visible)
  server.registerTool(
    'read_paper_section',
    {
      title: '读取论文章节内容',
      description: '读取已载入论文的指定章节（按章节标题关键词或 1-based 序号）清洗后的正文与原始 LaTeX 公式。',
      inputSchema: {
        paper_hash: z.string().optional().describe('论文 hash（省略则用最近打开的论文）'),
        section: z.string().optional().describe('章节标题关键词（如 "Method"）或序号（如 "4"）；省略返回章节目录'),
      },
    },
    async (args = {}) => {
      const hash = args.paper_hash || store.getPrefs().lastPaperHash || '';
      const paper = hash ? store.getPaper(hash) : null;
      if (!paper) {
        return { isError: true, content: [{ type: 'text', text: '未找到指定论文，请先用 load_arxiv_paper 载入。' }] };
      }
      const doc = parseTex(paper.src);
      if (!args.section) {
        const list = compactSections(doc)
          .map((s, i) => `${i + 1}. ${s.title} (${s.unitCount} 段)`)
          .join('\n');
        return { content: [{ type: 'text', text: `《${paper.title}》章节目录：\n${list}` }] };
      }
      const q = args.section.trim();
      let target = null;
      if (/^\d+$/.test(q)) {
        target = doc.sections[parseInt(q, 10) - 1] || null;
      }
      if (!target) {
        const lower = q.toLowerCase();
        target = doc.sections.find((s) => renderInlineText(s.title, { html: false }).toLowerCase().includes(lower)) || null;
      }
      if (!target) {
        return { isError: true, content: [{ type: 'text', text: `未找到匹配章节：${q}` }] };
      }
      const lines = [`## ${renderInlineText(target.title, { html: false })}`, ''];
      for (const u of target.units) {
        if (u.k === 'math') lines.push(`$$${u.text}$$`);
        else if (u.k === 'code') lines.push('```\n' + u.text + '\n```');
        else lines.push(renderInlineText(u.text, { html: false, labels: doc.labels, citeMap: doc.citeMap }));
      }
      const outText = lines.join('\n\n').slice(0, 24000);
      return { content: [{ type: 'text', text: outText }] };
    }
  );

  // 6. get_derivation_chain (model-visible)
  server.registerTool(
    'get_derivation_chain',
    {
      title: '获取预生成公式推导链',
      description: '查询内置 π0.5 论文包的预生成多步公式推导链（F1–F9），省略 formula_id 返回全部公式目录。',
      inputSchema: {
        formula_id: z.string().optional().describe('公式 ID，如 F1..F9（可选）'),
      },
    },
    async (args = {}) => {
      if (!args.formula_id) {
        const list = PI05_PACK.chains.map((c) => `- ${c.id}: ${c.title}`).join('\n');
        return {
          content: [{ type: 'text', text: `π0.5 内置推导链目录：\n${list}` }],
          structuredContent: { chains: PI05_PACK.chains.map((c) => ({ id: c.id, title: c.title })) },
        };
      }
      const fid = args.formula_id.trim().toUpperCase();
      const ch = PI05_PACK.chains.find((c) => c.id === fid);
      if (!ch) {
        return { isError: true, content: [{ type: 'text', text: `未找到推导链 ${fid}（可选 F1–F9）。` }] };
      }
      return {
        content: [{ type: 'text', text: formatChainMarkdown(ch) }],
        structuredContent: { chain: { id: ch.id, title: ch.title, symbols: ch.symbols, steps: ch.steps } },
      };
    }
  );

  // 7. list_notes & save_note (model-visible)
  server.registerTool(
    'list_notes',
    {
      title: '读取论文阅读笔记与 AI 问答',
      description: '导出指定论文在白板上记下的摘录笔记、自由文字批注与 AI 问答为 Markdown。',
      inputSchema: {
        paper_hash: z.string().optional().describe('论文 hash（省略则用最近打开的论文）'),
      },
    },
    async (args = {}) => {
      const hash = args.paper_hash || store.getPrefs().lastPaperHash || 'pack:pi05';
      const ann = store.getAnnotations(hash);
      const blocks = [];
      for (const n of ann.notes || []) {
        blocks.push((n.quote ? `> ${n.quote}\n\n` : '') + (n.text || '（空）'));
      }
      for (const ft of ann.texts || []) {
        if (ft.text?.trim()) blocks.push(`- 纸面批注：${ft.text.trim()}`);
      }
      for (const q of ann.qa || []) {
        if (!q.messages?.length) continue;
        const lines = ['### 框选问答'];
        if (q.excerpt) lines.push(`> ${q.excerpt.slice(0, 220)}`);
        for (const m of q.messages) {
          if (m.role === 'user') lines.push(`**问：** ${m.content}`);
          else if (m.role === 'assistant') lines.push(`**答：** ${m.content}`);
        }
        blocks.push(lines.join('\n\n'));
      }
      const text = blocks.length ? blocks.join('\n\n---\n\n') : '该论文暂无笔记或问答记录。';
      return { content: [{ type: 'text', text }] };
    }
  );

  server.registerTool(
    'save_note',
    {
      title: '保存论文阅读笔记',
      description: '往指定论文白板追加一条阅读笔记（持久化到本地磁盘，与白板界面同步）。',
      inputSchema: {
        paper_hash: z.string().optional().describe('论文 hash（省略则用最近打开的论文）'),
        text: z.string().min(1).describe('笔记内容'),
        quote: z.string().optional().describe('引用的原文片段（可选）'),
        section_title: z.string().optional().describe('所属章节名（可选）'),
      },
    },
    async (args) => {
      const hash = args.paper_hash || store.getPrefs().lastPaperHash || 'pack:pi05';
      const note = store.appendNote(hash, {
        quote: args.quote || '',
        text: args.text,
        sectionTitle: args.section_title || '',
      });
      return {
        content: [{ type: 'text', text: `已保存笔记（${note.id}）到论文 ${hash}。` }],
        structuredContent: { noteId: note.id, paperHash: hash },
      };
    }
  );

  // 8. Client-model translation tools: get_untranslated_units & save_translations (zero DeepSeek Key!)
  server.registerTool(
    'get_untranslated_units',
    {
      title: '读取未翻译的论文段落',
      description:
        '列出指定论文尚未翻译成中文的英文段落（带 unit_id 与原始 $...$ 公式），供客户端 AI 模型直接翻译后调用 save_translations 写回白板（免 DeepSeek API Key）。',
      inputSchema: {
        paper_hash: z.string().optional().describe('论文 hash（省略则用最近打开的论文）'),
        section: z.string().optional().describe('可选：只取某个章节（按关键词或 1-based 序号）'),
        limit: z.number().int().min(1).max(40).optional().describe('本次最多返回多少段（默认 12，最大 40）'),
      },
    },
    async (args = {}) => {
      const hash = args.paper_hash || store.getPrefs().lastPaperHash || '';
      const paper = hash ? store.getPaper(hash) : null;
      if (!paper) {
        return { isError: true, content: [{ type: 'text', text: '未找到指定论文，请先用 load_arxiv_paper 载入。' }] };
      }
      const doc = parseTex(paper.src);
      const existing = store.getTranslations(hash);
      const limit = args.limit || 12;

      let sections = doc.sections || [];
      if (args.section) {
        const q = args.section.trim();
        let target = null;
        if (/^\d+$/.test(q)) target = sections[parseInt(q, 10) - 1] || null;
        if (!target) {
          const lower = q.toLowerCase();
          target = sections.find((s) => renderInlineText(s.title, { html: false }).toLowerCase().includes(lower)) || null;
        }
        if (!target) {
          return { isError: true, content: [{ type: 'text', text: `未找到匹配章节：${q}` }] };
        }
        sections = [target];
      } else {
        // Prioritize core/expanded sections first, then collapsed sections
        const collapsedMap = paper.collapsed || {};
        sections = [...sections].sort((a, b) => {
          const ca = a.id in collapsedMap ? collapsedMap[a.id] : a.defaultCollapsed;
          const cb = b.id in collapsedMap ? collapsedMap[b.id] : b.defaultCollapsed;
          return Number(Boolean(ca)) - Number(Boolean(cb));
        });
      }

      const allPending = [];
      for (const sec of sections) {
        const secTitle = renderInlineText(sec.title, { html: false });
        for (const u of sec.units || []) {
          if (u.k === 'math' || u.k === 'code') continue;
          if (existing[u.id]) continue;
          const plain = renderInlineText(u.text, { html: false, labels: doc.labels, citeMap: doc.citeMap }).trim();
          if (!plain) continue;
          allPending.push({ id: u.id, sectionTitle: secTitle, text: plain });
        }
      }

      const batch = allPending.slice(0, limit);
      const remainingCount = Math.max(0, allPending.length - batch.length);
      if (!batch.length) {
        return {
          content: [{ type: 'text', text: `论文《${paper.title}》选定范围内已全部翻译完成。` }],
          structuredContent: { paperHash: hash, title: paper.title, units: [], remainingCount: 0 },
        };
      }

      const lines = [
        `论文：${paper.title}（paper_hash: ${hash}）`,
        `本次返回 ${batch.length} 段未翻译正文（还剩 ${remainingCount} 段未翻译）。`,
        '翻译要求：译成自然准确的中文，保留所有原始 `$...$` LaTeX 公式与专有名词，完成后调用 `save_translations` 写回。',
        '',
        ...batch.map((u) => `[${u.id}] (${u.sectionTitle}) ${u.text}`),
      ];
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: { paperHash: hash, title: paper.title, units: batch, remainingCount },
      };
    }
  );

  server.registerTool(
    'save_translations',
    {
      title: '写回论文中文译文',
      description:
        '将客户端 AI 模型翻译好的段落中文译文（按 unit_id 映射）合并保存到论文磁盘缓存中，白板会自动同步并支持 T/F 原位中英互换。',
      inputSchema: {
        paper_hash: z.string().optional().describe('论文 hash（省略则用最近打开的论文）'),
        translations: z
          .record(z.string())
          .describe('unit_id 到中文译文的映射，例如 { "u12": "我们在预训练阶段使用 $\\\\alpha=0$..." }'),
      },
    },
    async (args) => {
      const hash = args.paper_hash || store.getPrefs().lastPaperHash || '';
      if (!hash) {
        return { isError: true, content: [{ type: 'text', text: '未指定 paper_hash 且没有最近打开的论文。' }] };
      }
      const { addedCount, totalCount } = store.mergeTranslations(hash, args.translations || {});
      return {
        content: [
          {
            type: 'text',
            text: `已写回 ${addedCount} 段中文译文到论文 ${hash}（累计已译 ${totalCount} 段），论文白板将自动原位同步。`,
          },
        ],
        structuredContent: {
          action: 'translations_updated',
          paperHash: hash,
          updatedCount: addedCount,
          totalCount,
        },
      };
    }
  );

  // ================= App-Only Tools (visibility: ["app"]) =================
  const APP_ONLY_META = { ui: { resourceUri: APP_URI, visibility: ['app'] } };

  registerAppTool(
    server,
    'paper_viz_app_get_state',
    {
      description: 'App-only: fetch full paper source, translations, annotations, and public prefs from disk.',
      inputSchema: {
        paper_hash: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const prefs = store.getPublicPrefs();
      const targetHash = args.paper_hash || prefs.lastPaperHash || '';
      const paper = targetHash ? store.getPaper(targetHash) : null;
      const key = paper ? paper.hash : 'pack:pi05';
      const translations = store.getTranslations(key);
      const annotations = store.getAnnotations(key);
      const hasServerKey = Boolean((runtimeEnv.DEEPSEEK_API_KEY || '').trim());
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper,
          translations,
          annotations,
          prefs,
          hasServerKey,
          papers: store.listPapers(),
        },
      };
    }
  );

  registerAppTool(
    server,
    'paper_viz_app_save_paper',
    {
      description: 'App-only: persist loaded .tex paper & section collapse states.',
      inputSchema: {
        hash: z.string(),
        src: z.string().optional(),
        filename: z.string().optional(),
        title: z.string().optional(),
        arxivId: z.string().nullable().optional(),
        collapsed: z.record(z.boolean()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const existing = store.getPaper(args.hash);
      if (!args.src && !existing) {
        return { isError: true, content: [{ type: 'text', text: '首次保存论文时必须提供 src。' }] };
      }
      if (!args.src && existing) {
        store.savePaper({
          hash: args.hash,
          ...(args.filename ? { filename: args.filename } : {}),
          ...(args.collapsed ? { collapsed: args.collapsed } : {}),
        });
        store.savePrefs({ lastPaperHash: args.hash });
        return { content: [{ type: 'text', text: 'saved' }], structuredContent: { ok: true } };
      }
      const doc = parseTex(args.src);
      const title = args.title || (doc.title ? renderInlineText(doc.title, { html: false }) : args.filename || 'main.tex');
      store.savePaper({
        hash: args.hash,
        src: args.src,
        filename: args.filename || 'main.tex',
        title,
        arxivId: args.arxivId || null,
        sectionCount: doc.sections.length,
        collapsed: args.collapsed || existing?.collapsed || {},
      });
      store.savePrefs({ lastPaperHash: args.hash });
      return { content: [{ type: 'text', text: 'saved' }], structuredContent: { ok: true } };
    }
  );

  registerAppTool(
    server,
    'paper_viz_app_save_annotations',
    {
      description: 'App-only: persist vector ink strokes, free text, notes, Q&A threads, and open derivation chains.',
      inputSchema: {
        hash: z.string(),
        data: z.record(z.any()),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      store.saveAnnotations(args.hash, args.data);
      return { content: [{ type: 'text', text: 'saved' }], structuredContent: { ok: true } };
    }
  );

  registerAppTool(
    server,
    'paper_viz_app_save_translations',
    {
      description: 'App-only: persist paragraph EN->ZH translation cache.',
      inputSchema: {
        hash: z.string(),
        map: z.record(z.string()),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      store.saveTranslations(args.hash, args.map);
      return { content: [{ type: 'text', text: 'saved' }], structuredContent: { ok: true } };
    }
  );

  registerAppTool(
    server,
    'paper_viz_app_save_prefs',
    {
      description: 'App-only: persist user preferences and optional DeepSeek API key on disk.',
      inputSchema: {
        apiKey: z.string().optional(),
        clearApiKey: z.boolean().optional(),
        apiBase: z.string().optional(),
        model: z.string().optional(),
        penDirectDraw: z.boolean().optional(),
        translateProvider: z.enum(['auto', 'host', 'deepseek']).optional(),
        lastPaperHash: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const patch = {};
      if (args.clearApiKey) patch.apiKey = '';
      else if (typeof args.apiKey === 'string' && args.apiKey.trim()) patch.apiKey = args.apiKey.trim();
      if (typeof args.apiBase === 'string') patch.apiBase = args.apiBase.trim();
      if (typeof args.model === 'string') patch.model = args.model.trim();
      if (typeof args.penDirectDraw === 'boolean') patch.penDirectDraw = args.penDirectDraw;
      if (typeof args.translateProvider === 'string') patch.translateProvider = args.translateProvider;
      if (typeof args.lastPaperHash === 'string') patch.lastPaperHash = args.lastPaperHash;
      store.savePrefs(patch);
      return {
        content: [{ type: 'text', text: 'saved' }],
        structuredContent: { ok: true, prefs: store.getPublicPrefs() },
      };
    }
  );

  registerAppTool(
    server,
    'paper_viz_app_chat',
    {
      description: 'App-only: forward DeepSeek Q&A or batch translation securely through proxy-core.',
      inputSchema: {
        messages: z.array(z.object({ role: z.string(), content: z.string() })),
        model: z.string().optional(),
        temperature: z.number().optional(),
        apiKey: z.string().optional(),
        apiBase: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const savedPrefs = store.getPrefs();
      const effectiveKey = typeof args.apiKey === 'string' ? args.apiKey.trim() : (savedPrefs.apiKey || '').trim();
      const effectiveBase = typeof args.apiBase === 'string' ? args.apiBase.trim() : (savedPrefs.apiBase || '').trim();

      const headers = { 'Content-Type': 'application/json' };
      if (effectiveKey) headers['X-Api-Key'] = effectiveKey;
      if (effectiveBase) headers['X-Api-Base'] = effectiveBase;

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: args.model || savedPrefs.model || 'deepseek-chat',
          messages: args.messages,
          stream: false,
          temperature: args.temperature,
        }),
      });

      const resp = await handleChat(req, runtimeEnv, fetchImpl);
      const raw = await resp.text();
      if (!resp.ok) {
        let msg = raw;
        try {
          msg = JSON.parse(raw)?.error?.message || raw;
        } catch {
          // keep raw
        }
        return { isError: true, content: [{ type: 'text', text: msg }] };
      }

      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { isError: true, content: [{ type: 'text', text: '模型返回非 JSON 响应' }] };
      }
      const reply = data?.choices?.[0]?.message?.content || '';
      return {
        content: [{ type: 'text', text: reply }],
        structuredContent: { content: reply, raw: data },
      };
    }
  );

  return { server, store };
}

// Run stdio transport when invoked directly as CLI entrypoint (handles Windows drive casing & bin symlinks)
function isDirectEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const argvReal = fs.realpathSync(path.resolve(process.argv[1]));
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32'
      ? argvReal.toLowerCase() === selfReal.toLowerCase()
      : argvReal === selfReal;
  } catch {
    const a = path.resolve(process.argv[1]);
    const b = fileURLToPath(import.meta.url);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

if (isDirectEntrypoint()) {
  const { dataDir, appHtml } = parseCliArgs(process.argv.slice(2));
  const { server } = createPaperVizMcpServer({
    dataDir: dataDir || process.env.PAPER_VIZ_DATA_DIR || resolveDefaultDataDir(),
    appHtmlPath: appHtml || process.env.PAPER_VIZ_APP_HTML || '',
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
