import {
  escHtml,
  parseTex,
  renderInlineText,
  renderZhHtml,
} from './latex.js';
import {
  PI05_PACK,
  matchPackForTex,
  findChainForTex,
  findSectionSummary,
} from '../papers/pi05.js';
import { initToy } from './toys.js';
import { createStorage } from './storage.js';
import {
  buildPaperSystemPrompt,
  extractBoxContext,
  checkServerHealth,
  streamChat,
  translateBatch,
} from './deepseek.js';
import {
  smoothPointsToPath,
  classifyAnchor,
  resolveAnchoredPos,
  createInkStore,
  renderInkLayer,
} from './ink.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const PAPER_WIDTH = 740;
const CARD_WIDTH = 460;
const CHAIN_GAP_Y = 58;
const PEN_COLORS = ['#18181b', '#dc2626', '#2563eb', '#059669'];
const HI_COLORS = ['#fde047', '#fbcfe8', '#a5f3fc'];

let storage = createStorage();
let hostAdapter = null;
const inkStore = createInkStore();

// Core DOM refs
const vp = $('#viewport');
const world = $('#world');
const paperEl = $('#paper');
const edgesLayer = $('#edgesLayer');
const inkLayer = $('#inkLayer');
const boxesLayer = $('#boxesLayer');
const cardsLayer = $('#cardsLayer');
const overlayLayer = $('#overlayLayer');
const selBar = $('#selBar');
const inkBar = $('#inkBar');

// Runtime state
const state = {
  view: { x: 80, y: 66, k: 1 },
  mode: 'read', // 'read' | 'draw' | 'text' | 'ask'
  spaceDown: false,
  inkTool: 'pen', // 'pen' | 'highlighter' | 'eraser'
  penColor: PEN_COLORS[0],
  hiColor: HI_COLORS[0],
  penWidth: 2.8,
  activePack: PI05_PACK,
  paperHash: '',
  paperFilename: '',
  paperSrc: '',
  doc: null, // parsed LaTeX document or null in pack-only mode
  collapsed: {}, // sectionId -> boolean
  lang: 'en', // global 'en' | 'zh'
  flips: new Set(), // unitIds flipped opposite to global lang
  hoverUnitId: null,
  translations: {}, // unitId -> zh text
  translating: false,
  translateAbort: null,
  pendingTranslate: [],
  loadToken: 0,
  texts: [], // free text annotations
  notes: [], // excerpt notes
  qa: [], // box-select AI Q&A threads
  openChains: new Set(), // chain IDs currently open
  chainAnchors: {}, // chainId -> anchor record
  chainSourceRef: {}, // chainId -> { unitId, occIdx } for exact multi-occurrence tether
  chainCustomPos: {}, // cardId -> {dx, dy} relative to chain anchor
  prefs: storage.getPrefs(),
  serverHealth: { ok: false, hasServerKey: false, proxyAvailable: false },
};

// DOM maps
const chainCardEls = new Map(); // cardId -> HTMLElement
const freeTextEls = new Map(); // id -> HTMLElement
const noteCardEls = new Map(); // id -> HTMLElement
const qaBoxEls = new Map(); // id -> HTMLElement
const qaCardEls = new Map(); // id -> HTMLElement
let activeSelInfo = null;
let saveTimer = null;
let edgeRaf = 0;

/* -------------------- Toast & KaTeX Helpers -------------------- */
let toastTimer = null;
function showToast(msg, opts = {}) {
  const el = $('#toast');
  const msgEl = $('#toastMsg');
  const actBtn = $('#toastAction');
  clearTimeout(toastTimer);
  if (!msg) {
    el.hidden = true;
    return;
  }
  msgEl.textContent = msg;
  if (opts.actionLabel && opts.onAction) {
    actBtn.textContent = opts.actionLabel;
    actBtn.hidden = false;
    actBtn.onclick = () => opts.onAction();
  } else {
    actBtn.hidden = true;
    actBtn.onclick = null;
  }
  el.hidden = false;
  if (opts.duration !== 0) {
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, opts.duration || 2400);
  }
}

function renderTexString(tex, disp) {
  try {
    if (window.katex) {
      return window.katex.renderToString(tex, {
        displayMode: !!disp,
        throwOnError: false,
        strict: false,
      });
    }
  } catch {
    // fallback below
  }
  return escHtml(disp ? `$$${tex}$$` : `$${tex}$`);
}

function renderMathInElement(el) {
  if (!el || !window.katex) return;
  el.querySelectorAll('.sy-m, .md').forEach((node) => {
    if (node.dataset.katexDone) return;
    node.dataset.katexDone = '1';
    const tex = node.textContent;
    const isDisp = node.classList.contains('md');
    try {
      window.katex.render(tex, node, {
        displayMode: isDisp,
        throwOnError: false,
        strict: false,
      });
    } catch {
      // leave text intact on unexpected error
    }
    // Guarantee zero horizontal overflow inside 460px step cards
    if (isDisp) {
      const innerW = (node.clientWidth || 428) - 4;
      const katexEl = node.querySelector('.katex-display > .katex') || node.querySelector('.katex');
      if (katexEl && katexEl.scrollWidth > innerW && innerW > 100) {
        const ratio = Math.max(0.74, innerW / katexEl.scrollWidth);
        katexEl.style.fontSize = `${(ratio * 100).toFixed(1)}%`;
      }
    }
  });
}

function renderMarkdownWithMath(md) {
  const mt = [];
  let s = String(md || '').replace(/\\\$/g, '\u0004');
  // Extract display and inline math first
  s = s.replace(/\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g, (_, d, i) => {
    mt.push([(d ?? i).trim(), d != null]);
    return `\u0003${mt.length - 1}\u0003`;
  });
  // Escape HTML then apply lightweight Markdown formatting
  s = escHtml(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/\u0004/g, '$');

  const paras = s.split(/\n{2,}/).map((block) => {
    const lines = block.split('\n').map((ln) => ln.replace(/^[-*]\s+/, '• '));
    return `<p>${lines.join('<br>')}</p>`;
  });
  let html = paras.join('');
  html = html.replace(/\u0003(\d+)\u0003/g, (_, idx) => renderTexString(mt[+idx][0], mt[+idx][1]));
  return html;
}

function matchFormula(tex) {
  if (!state.activePack) return null;
  const ch = findChainForTex(state.activePack, tex);
  return ch ? { id: ch.id, title: ch.title } : null;
}

/* -------------------- Persistence -------------------- */
function currentPersistKey() {
  return state.paperHash || (state.activePack ? `pack:${state.activePack.id}` : 'pack:default');
}

function flushSaveAnnotations() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const key = currentPersistKey();
  storage.saveAnnotations(key, {
    strokes: inkStore.strokes,
    texts: state.texts,
    notes: state.notes,
    qa: state.qa,
    openChains: [...state.openChains],
    chainAnchors: state.chainAnchors,
    chainSourceRef: state.chainSourceRef,
    chainCustomPos: state.chainCustomPos,
  });
}

function scheduleSaveAnnotations() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const key = currentPersistKey();
    storage.saveAnnotations(key, {
      strokes: inkStore.strokes,
      texts: state.texts,
      notes: state.notes,
      qa: state.qa,
      openChains: [...state.openChains],
      chainAnchors: state.chainAnchors,
      chainSourceRef: state.chainSourceRef,
      chainCustomPos: state.chainCustomPos,
    });
  }, 350);
}

function savePaperMeta() {
  if (!state.paperHash || !state.paperSrc) return;
  storage.savePaper({
    hash: state.paperHash,
    src: state.paperSrc,
    filename: state.paperFilename,
    collapsed: state.collapsed,
  });
}

/* -------------------- Viewport & Coordinate Helpers -------------------- */
function applyView() {
  if (vp.scrollLeft || vp.scrollTop) {
    vp.scrollLeft = 0;
    vp.scrollTop = 0;
  }
  const { x, y, k } = state.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  const dotStep = Math.max(12, 24 * k);
  vp.style.backgroundPosition = `${x}px ${y}px`;
  vp.style.backgroundSize = `${dotStep}px ${dotStep}px`;
  vp.style.opacity = '1';
  $('#zoomResetBtn').textContent = `${Math.round(k * 100)}%`;
  scheduleEdges();
}

function clientToWorld(clientX, clientY) {
  const r = vp.getBoundingClientRect();
  return {
    x: (clientX - r.left - state.view.x) / state.view.k,
    y: (clientY - r.top - state.view.y) / state.view.k,
  };
}

function zoomAt(nextK, screenX, screenY) {
  const k = Math.max(0.25, Math.min(2.5, nextK));
  state.view.x = screenX - ((screenX - state.view.x) * k) / state.view.k;
  state.view.y = screenY - ((screenY - state.view.y) * k) / state.view.k;
  state.view.k = k;
  applyView();
}

function resetView(animate = false) {
  const r = vp.getBoundingClientRect();
  const w = r.width || window.innerWidth;
  let k = 1.0;
  let x = 48;
  let y = 66;
  if (w >= 1160) {
    k = 1.0;
    // Leave comfortable room on the right for derivation chains & AI Q&A
    x = Math.max(44, Math.round((w - PAPER_WIDTH) / 2 - 140));
    y = 66;
  } else if (w >= 760) {
    k = Math.min(1, (w - 40) / PAPER_WIDTH);
    x = Math.round((w - PAPER_WIDTH * k) / 2);
    y = 62;
  } else {
    k = Math.min(1, (w - 24) / PAPER_WIDTH);
    x = Math.round((w - PAPER_WIDTH * k) / 2);
    y = 54;
  }
  if (animate) {
    panViewTo(x, y, k);
  } else {
    state.view = { x, y, k };
    applyView();
  }
}

let animRaf = 0;
function panViewTo(targetX, targetY, targetK = state.view.k) {
  cancelAnimationFrame(animRaf);
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) {
    state.view = { x: targetX, y: targetY, k: targetK };
    applyView();
    return;
  }
  const start = { ...state.view };
  const t0 = performance.now();
  const dur = 260;
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    const ease = 1 - Math.pow(1 - p, 3);
    state.view.x = start.x + (targetX - start.x) * ease;
    state.view.y = start.y + (targetY - start.y) * ease;
    state.view.k = start.k + (targetK - start.k) * ease;
    applyView();
    if (p < 1) animRaf = requestAnimationFrame(tick);
  };
  animRaf = requestAnimationFrame(tick);
}

/**
 * 1A Narrow-viewport vs wide-viewport camera framing:
 * - Wide (>= 1240px): keep readable zoom and frame both source formula/box & card side-by-side.
 * - Narrow (< 1240px, e.g. 700px sidebar): keep readable zoom and pan smoothly right onto the card.
 */
function frameCardPair(sourceWorldX, cardWorldX, cardWorldY, cardWidth = CARD_WIDTH) {
  const r = vp.getBoundingClientRect();
  const k = state.view.k;
  let targetX;
  if (r.width >= 1240 && sourceWorldX != null) {
    const pairCenter = (Math.min(sourceWorldX, 120) + (cardWorldX + cardWidth)) / 2;
    targetX = Math.round(r.width / 2 - pairCenter * k);
  } else {
    // 1A: pan cleanly onto the card at current readable scale (never zoom out!)
    targetX = Math.round(r.width / 2 - (cardWorldX + cardWidth / 2) * k);
  }
  const targetY = Math.round(92 - cardWorldY * k);
  panViewTo(targetX, targetY, k);
}

function frameWorldPoint(wx, wy) {
  const r = vp.getBoundingClientRect();
  const k = state.view.k;
  const tx = Math.round(r.width / 2 - wx * k);
  const ty = Math.round(Math.min(r.height * 0.28, 160) - wy * k);
  panViewTo(tx, ty, k);
}

/* -------------------- Layout Measurement & Unified Anchor Reflow -------------------- */
function getUnitActiveLang(unitId) {
  const wantZh = (state.lang === 'zh') !== state.flips.has(unitId);
  return wantZh && Boolean(state.translations[unitId]) ? 'zh' : 'en';
}

function measureLayout() {
  const sections = new Map();
  const units = new Map();
  const paperLeft = paperEl.offsetLeft;
  const paperRight = paperLeft + paperEl.offsetWidth;

  paperEl.querySelectorAll('.sec[data-sec-id]').forEach((secEl) => {
    const id = secEl.dataset.secId;
    sections.set(id, {
      top: paperEl.offsetTop + secEl.offsetTop,
      height: secEl.offsetHeight,
      collapsed: secEl.classList.contains('is-collapsed'),
    });
  });

  paperEl.querySelectorAll('.u[data-id]').forEach((uEl) => {
    const secEl = uEl.closest('.sec[data-sec-id]');
    const secId = secEl ? secEl.dataset.secId : '';
    const secCollapsed = secEl ? secEl.classList.contains('is-collapsed') : false;
    if (secCollapsed) return;
    // offsetTop relative to #paper via offsetParent chain
    let top = 0;
    let left = 0;
    let cur = uEl;
    while (cur && cur !== world) {
      top += cur.offsetTop;
      left += cur.offsetLeft;
      cur = cur.offsetParent;
    }
    units.set(uEl.dataset.id, {
      secId,
      left,
      top,
      width: uEl.offsetWidth,
      height: uEl.offsetHeight,
      lang: getUnitActiveLang(uEl.dataset.id),
    });
  });

  return { paperLeft, paperRight, sections, units };
}

function getElementWorldRect(el) {
  let top = 0;
  let left = 0;
  let cur = el;
  while (cur && cur !== world) {
    top += cur.offsetTop;
    left += cur.offsetLeft;
    cur = cur.offsetParent;
  }
  return { x: left, y: top, w: el.offsetWidth, h: el.offsetHeight };
}

function relayoutAnchors() {
  const layout = measureLayout();

  // 1. Vector ink layer + 2A hidden-language dot indicators (strokes + hidden Q boxes)
  renderInkLayer(inkLayer, inkStore, layout);
  const hiddenBadges = inkStore.getHiddenLangBadges(layout);
  for (const qa of state.qa) {
    if (qa.boxAnchor?.unitId) {
      const bRes = resolveAnchoredPos(qa.boxAnchor, layout);
      if (bRes.hiddenByLang && !hiddenBadges.has(qa.boxAnchor.unitId)) {
        hiddenBadges.set(qa.boxAnchor.unitId, bRes.hiddenByLang);
      }
    }
  }
  paperEl.querySelectorAll('.u[data-id]').forEach((uEl) => {
    const uid = uEl.dataset.id;
    const hiddenLang = hiddenBadges.get(uid);
    let badge = uEl.querySelector('.u-lang-badge');
    if (hiddenLang) {
      if (!badge) {
        badge = document.createElement('button');
        badge.className = 'u-lang-badge';
        badge.addEventListener('click', (e) => {
          e.stopPropagation();
          flipUnit(uid);
        });
        uEl.appendChild(badge);
      }
      badge.textContent = hiddenLang === 'en' ? 'EN' : '中';
      badge.title = hiddenLang === 'en' ? '该段英文版含手写批注，点击切回查看' : '该段中文版含手写批注，点击切回查看';
    } else if (badge) {
      badge.remove();
    }
  });

  // 2. Free text annotations
  for (const ft of state.texts) {
    const el = freeTextEls.get(ft.id);
    if (!el) continue;
    const pos = resolveAnchoredPos(ft, layout);
    el.style.display = pos.visible ? '' : 'none';
    if (pos.visible) {
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
    }
  }

  // 3. Excerpt note cards
  for (const n of state.notes) {
    const el = noteCardEls.get(n.id);
    if (!el) continue;
    const pos = resolveAnchoredPos(n, layout);
    el.style.display = pos.visible ? '' : 'none';
    if (pos.visible) {
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
    }
  }

  // 4. Box-select marquee boxes & DeepSeek AI Q&A cards
  for (const qa of state.qa) {
    const boxEl = qaBoxEls.get(qa.id);
    const cardEl = qaCardEls.get(qa.id);
    const boxPos = resolveAnchoredPos(qa.boxAnchor, layout);
    if (boxEl) {
      boxEl.style.display = boxPos.visible ? '' : 'none';
      if (boxPos.visible) {
        boxEl.style.left = `${boxPos.x}px`;
        boxEl.style.top = `${boxPos.y}px`;
        boxEl.style.width = `${qa.boxW}px`;
        boxEl.style.height = `${qa.boxH}px`;
      }
    }
    if (cardEl) {
      const cardPos = resolveAnchoredPos(qa.cardAnchor, layout);
      // Keep the DeepSeek Q&A card visible unless its section is collapsed or manually minimized
      const showCard = !boxPos.hiddenByCollapse && cardPos.visible && !qa.collapsed;
      cardEl.style.display = showCard ? '' : 'none';
      if (showCard) {
        cardEl.style.left = `${cardPos.x}px`;
        cardEl.style.top = `${cardPos.y}px`;
      }
    }
  }

  // 5. Open derivation chains
  for (const chainId of state.openChains) {
    positionChainCards(chainId, layout);
  }

  scheduleEdges();
}

/* -------------------- SVG Edges Layer -------------------- */
function scheduleEdges() {
  if (edgeRaf) return;
  edgeRaf = requestAnimationFrame(() => {
    edgeRaf = 0;
    drawEdges();
  });
}

function drawEdges() {
  let paths = `<defs>
    <marker id="edgeArrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0 0L10 5L0 10z" fill="#9ca3af"/>
    </marker>
  </defs>`;
  let pills = '';

  // 1. Formula -> Derivation chain & inter-step arrows
  if (state.activePack) {
    for (const ch of state.activePack.chains) {
      if (!state.openChains.has(ch.id)) continue;
      const ids = getChainCardIds(ch).filter((id) => {
        const el = chainCardEls.get(id);
        return el && el.style.display !== 'none';
      });
      if (!ids.length) continue;

      const firstEl = chainCardEls.get(ids[0]);
      const anchorFa = findVisibleFormulaAnchor(ch.id);
      if (anchorFa && firstEl) {
        const fr = getElementWorldRect(anchorFa);
        const fx = parseFloat(firstEl.style.left);
        const fy = parseFloat(firstEl.style.top);
        const right = fx + firstEl.offsetWidth / 2 >= paperEl.offsetLeft + PAPER_WIDTH / 2;
        const x1 = right ? paperEl.offsetLeft + PAPER_WIDTH : paperEl.offsetLeft;
        const y1 = fr.y + fr.h / 2;
        const x2 = right ? fx : fx + firstEl.offsetWidth;
        const y2 = fy + 24;
        const mx = (x1 + x2) / 2;
        paths += `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" fill="none" stroke="#e11d48" stroke-width="1.8" opacity="0.72" vector-effect="non-scaling-stroke"/>`;
        paths += `<circle cx="${x1}" cy="${y1}" r="4" fill="#e11d48"/>`;
      }

      for (let i = 0; i + 1 < ids.length; i++) {
        const A = chainCardEls.get(ids[i]);
        const B = chainCardEls.get(ids[i + 1]);
        const x1 = parseFloat(A.style.left) + A.offsetWidth / 2;
        const y1 = parseFloat(A.style.top) + A.offsetHeight;
        const x2 = parseFloat(B.style.left) + B.offsetWidth / 2;
        const y2 = parseFloat(B.style.top) - 3;
        paths += `<path d="M${x1} ${y1} C${x1} ${y1 + 28} ${x2} ${y2 - 28} ${x2} ${y2}" fill="none" stroke="#9ca3af" stroke-width="1.6" vector-effect="non-scaling-stroke" marker-end="url(#edgeArrow)"/>`;
        const op = B.dataset.op;
        if (op) {
          const isDesign = B.dataset.stepKind === 'design';
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          const tw = [...op].reduce((acc, c) => acc + (c.charCodeAt(0) > 255 ? 12.6 : 7.0), 0) + 22;
          const fill = isDesign ? '#eff6ff' : '#ffffff';
          const stroke = isDesign ? '#bfdbfe' : '#d4d4d8';
          const textCol = isDesign ? '#1d4ed8' : '#3f3f46';
          pills += `<rect x="${mx - tw / 2}" y="${my - 12}" width="${tw}" height="24" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
          pills += `<text x="${mx}" y="${my + 4}" text-anchor="middle" fill="${textCol}" font-size="12" font-weight="600" font-family="Inter, Noto Sans SC, sans-serif">${escHtml(op)}</text>`;
        }
      }
    }
  }

  // 2. Excerpt notes -> paper unit dashed tether
  for (const n of state.notes) {
    const card = noteCardEls.get(n.id);
    if (!card || card.style.display === 'none' || !n.unitId) continue;
    const uEl = paperEl.querySelector(`.u[data-id="${n.unitId}"]`);
    if (!uEl || uEl.closest('.sec.is-collapsed')) continue;
    const ur = getElementWorldRect(uEl);
    const nx = parseFloat(card.style.left);
    const ny = parseFloat(card.style.top);
    const right = nx + card.offsetWidth / 2 >= paperEl.offsetLeft + PAPER_WIDTH / 2;
    const x1 = right ? paperEl.offsetLeft + PAPER_WIDTH : paperEl.offsetLeft;
    const y1 = ur.y + Math.min(26, ur.h / 2);
    const x2 = right ? nx : nx + card.offsetWidth;
    const y2 = ny + 22;
    const mx = (x1 + x2) / 2;
    paths += `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" fill="none" stroke="#d97706" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.7" vector-effect="non-scaling-stroke"/>`;
    paths += `<circle cx="${x1}" cy="${y1}" r="3.5" fill="#d97706"/>`;
  }

  // 3. Box-select marquee -> DeepSeek AI Q&A card dashed tether
  for (const qa of state.qa) {
    const box = qaBoxEls.get(qa.id);
    const card = qaCardEls.get(qa.id);
    if (!box || !card || box.style.display === 'none' || card.style.display === 'none') continue;
    const bx = parseFloat(box.style.left);
    const by = parseFloat(box.style.top);
    const bw = parseFloat(box.style.width);
    const bh = parseFloat(box.style.height);
    const cx = parseFloat(card.style.left);
    const cy = parseFloat(card.style.top);
    const right = cx + card.offsetWidth / 2 >= bx + bw / 2;
    const x1 = right ? bx + bw : bx;
    const y1 = by + bh / 2;
    const x2 = right ? cx : cx + card.offsetWidth;
    const y2 = cy + 24;
    const mx = (x1 + x2) / 2;
    paths += `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" fill="none" stroke="#2563eb" stroke-width="1.6" stroke-dasharray="5 4" opacity="0.75" vector-effect="non-scaling-stroke"/>`;
    paths += `<circle cx="${x1}" cy="${y1}" r="3.5" fill="#2563eb"/>`;
  }

  edgesLayer.innerHTML = paths + pills;
}

/* -------------------- Paper Rendering (Pack-Only & Full .tex) -------------------- */
function renderOverviewHtml(pack) {
  if (!pack || !pack.overview) return '';
  const ov = pack.overview;
  const takeawaysHtml = ov.takeaways
    .map((t) => `<div class="takeaway-item"><b>${escHtml(t.title)}</b>${escHtml(t.desc)}</div>`)
    .join('');
  const pipeHtml = ov.pipeline
    .map((p) => `<div class="pipe-step"><b><span class="pipe-num">${escHtml(p.step)}</span>${escHtml(p.title)}</b>${escHtml(p.desc)}</div>`)
    .join('');
  return `
    <div class="overview-card" id="overviewCard">
      <div class="overview-hd">
        <h3>30 秒速览 · 推理主流程</h3>
        <button class="sec-toggle" id="toggleOverviewBtn">收起</button>
      </div>
      <div id="overviewBody">
        <p class="overview-lead">${escHtml(ov.lead)}</p>
        <div class="takeaways">${takeawaysHtml}</div>
        <div class="pipeline-row">${pipeHtml}</div>
        <p class="pipe-note">${escHtml(ov.pipelineNote || '')}</p>
      </div>
    </div>`;
}

function renderExperimentsQaHtml(pack) {
  if (!pack || !pack.experimentsQA) return '';
  return `<div class="qa-grid">${pack.experimentsQA
    .map(([q, a]) => `<div class="qa-item"><b>${escHtml(q)}</b>${escHtml(a)}</div>`)
    .join('')}</div>`;
}

function renderPackFooterHtml(pack) {
  if (!pack) return '';
  const actRows = (pack.actComparison || [])
    .map(([d, a, p]) => `<tr><th>${escHtml(d)}</th><td>${escHtml(a)}</td><td>${escHtml(p)}</td></tr>`)
    .join('');
  const mixRows = (pack.trainingMix || [])
    .map(([code, desc, role]) => `<tr><td><b>${escHtml(code)}</b></td><td>${escHtml(desc)}</td><td>${escHtml(role)}</td></tr>`)
    .join('');
  const skipItems = (pack.skipFirstPass || []).map((s) => `<li>${escHtml(s)}</li>`).join('');
  const pitItems = (pack.pitfalls || [])
    .map((p) => `<li><b>${escHtml(p.title)}：</b>${escHtml(p.desc)}</li>`)
    .join('');
  const limItems = (pack.limitations || []).map((s) => `<li>${escHtml(s)}</li>`).join('');

  return `
    <div class="pack-footer-cards">
      ${mixRows ? `<details class="pack-extra"><summary>数据配方速查（MM / ME / CE / HL / WD / VI）</summary><div class="pack-extra-bd"><table><thead><tr><th>缩写</th><th>含义</th><th>喂给</th></tr></thead><tbody>${mixRows}</tbody></table></div></details>` : ''}
      ${actRows ? `<details class="pack-extra"><summary>和你熟悉的 ACT 放一起对比</summary><div class="pack-extra-bd"><table><thead><tr><th>维度</th><th>ACT</th><th>π0.5</th></tr></thead><tbody>${actRows}</tbody></table></div></details>` : ''}
      ${pitItems ? `<details class="pack-extra" open><summary>读原文容易卡住的地方</summary><div class="pack-extra-bd"><ul>${pitItems}</ul></div></details>` : ''}
      ${skipItems ? `<details class="pack-extra"><summary>第一遍可跳过的技术细节与局限</summary><div class="pack-extra-bd"><ul>${skipItems}</ul><p style="margin:10px 0 4px;font-weight:600;color:var(--ink)">作者自己承认的局限：</p><ul>${limItems}</ul></div></details>` : ''}
    </div>`;
}

function renderPaper() {
  const pack = state.activePack;
  const doc = state.doc;

  if (!doc) {
    // Pack-only landing mode (no copyrighted paper text embedded)
    $('#paperTitleBadge').textContent = pack ? `${pack.shortTitle} 论文白板` : '论文白板';
    document.title = pack ? `${pack.shortTitle} 论文白板` : '论文白板';

    const formulasGrid = pack
      ? `<div style="margin-top:8px"><div class="drawer-label">点击直接展开预生成多步公式推导链（${pack.chains.length} 条）</div><div class="pack-formula-grid">${pack.chains
          .map((c, idx) => `<button class="pack-formula-btn" data-open-chain="${c.id}"><b>F${idx + 1}</b><span>${escHtml(c.title)}</span></button>`)
          .join('')}</div></div>`
      : '';

    const expBlock = pack
      ? `<section class="sec pack-exp-card"><div class="sec-hd"><h2 class="sec-title">实验：5 个问题 → 5 句结论</h2><span class="sec-badge">结论凝练</span></div>${renderExperimentsQaHtml(pack)}</section>`
      : '';

    paperEl.innerHTML = `
      <header class="paper-head">
        <div class="paper-kicker">${escHtml(pack ? pack.subtitle : '本地 LaTeX 论文白板阅读器')}</div>
        <h1 class="paper-title">${escHtml(pack ? pack.title : '拖入任意 arXiv .tex 源码开始精读')}</h1>
        <p class="paper-sub">极简纯白画布 · 预生成公式推导链 · 纸面矢量手写 · DeepSeek 全文框选问答</p>
      </header>
      ${renderOverviewHtml(pack)}
      <div class="dropzone" id="inlineDropzone">
        <p><b>把论文 LaTeX 源码（如 main.tex）拖到画布任意位置</b>，或 <button class="soft-btn" id="inlinePickBtn">选择 .tex 文件</button></p>
        ${pack?.defaultSourceHint ? `<p>源码位置：<code>${escHtml(pack.defaultSourceHint)}</code></p>` : ''}
        <p class="drop-sub">遵守版权：页面不内嵌论文原文，载入后只在浏览器本地解析并存入 IndexedDB。未载入原文时也可以直接体验下方公式推导链与交互玩具。</p>
      </div>
      ${formulasGrid}
      ${expBlock}
      ${renderPackFooterHtml(pack)}
    `;

    wirePaperStaticControls();
    renderOutlineDrawer();
    relayoutAnchors();
    return;
  }

  // Full .tex loaded mode (Scheme 1: full-height clean white paper + collapsible non-core sections)
  const citeMap = doc.citeMap || new Map();
  const titleHtml = doc.title
    ? renderInlineText(doc.title, { html: true, labels: doc.labels, citeMap, renderTex: renderTexString })
    : escHtml(state.paperFilename || '未命名论文');
  const plainTitle = doc.title ? renderInlineText(doc.title, { html: false }) : state.paperFilename || '论文';
  $('#paperTitleBadge').textContent = pack ? `${pack.shortTitle} · ${state.paperFilename || 'main.tex'}` : plainTitle.slice(0, 36);
  document.title = pack ? `${pack.shortTitle} 论文白板` : `${plainTitle.slice(0, 30)} - 论文白板`;

  const secHtml = doc.sections
    .map((sec) => {
      const collapsed = sec.id in state.collapsed ? state.collapsed[sec.id] : sec.defaultCollapsed;
      state.collapsed[sec.id] = collapsed;
      const summaryCfg = pack ? findSectionSummary(pack, sec.title) : null;
      const badgeText = summaryCfg
        ? summaryCfg.badge
        : sec.isAppendix
          ? '第一遍可跳过'
          : collapsed
            ? `已折叠 · ${sec.units.length} 段`
            : '';

      const fallbackSummary =
        !summaryCfg && collapsed
          ? `共 ${sec.units.length} 段内容，默认折叠减少干扰，点击右侧「展开原文」查看完整段落。`
          : '';

      const unitsHtml = sec.units
        .map((u) => {
          const isNoTr = u.k === 'math' || u.k === 'code';
          let enHtml = '';
          let uCls = '';
          if (u.k === 'math') {
            enHtml = wrapDisplayMath(u.text, u.num);
            uCls = 'u-math';
          } else if (u.k === 'code') {
            enHtml = `<pre>${escHtml(u.text)}</pre>`;
            uCls = 'u-code';
          } else if (u.k === 'fig') {
            const label = u.num ? `${u.kindLabel || 'Figure'} ${u.num}` : '图注';
            enHtml = `<span class="fig-tag">${escHtml(label)} ·</span>${renderInlineText(u.text, {
              html: true,
              labels: doc.labels,
              citeMap,
              renderTex: renderTexString,
              matchFormula,
            })}`;
            uCls = 'u-fig';
          } else if (u.k === 'h') {
            const prefix = u.num ? `${u.num} ` : '';
            enHtml =
              escHtml(prefix) +
              renderInlineText(u.text, {
                html: true,
                labels: doc.labels,
                citeMap,
                renderTex: renderTexString,
                matchFormula,
              });
            uCls = u.lv === 2 ? 'u-h2' : 'u-h3';
          } else if (u.k === 'li') {
            enHtml = renderInlineText(u.text, {
              html: true,
              labels: doc.labels,
              citeMap,
              renderTex: renderTexString,
              matchFormula,
            });
            uCls = 'u-li';
          } else {
            enHtml = renderInlineText(u.text, {
              html: true,
              labels: doc.labels,
              citeMap,
              renderTex: renderTexString,
              matchFormula,
            });
          }

          const flipBtn = isNoTr ? '' : `<button class="u-flip" title="原位切换此段中英（F）">⇄</button>`;
          return `<div class="u ${isNoTr ? 'nt' : ''}" data-id="${u.id}">${flipBtn}<div class="en ${uCls}">${enHtml}</div><div class="zh ${uCls}"></div></div>`;
        })
        .join('');

      const numPrefix = sec.num && !sec.title.startsWith('Appendix') ? `${sec.num}. ` : '';
      const secTitleHtml =
        escHtml(numPrefix) +
        renderInlineText(sec.title, {
          html: true,
          labels: doc.labels,
          citeMap,
          renderTex: renderTexString,
        });
      return `
        <section class="sec ${collapsed ? 'is-collapsed' : ''}" data-sec-id="${sec.id}">
          <div class="sec-hd">
            <h2 class="sec-title">${secTitleHtml}</h2>
            ${badgeText ? `<span class="sec-badge">${escHtml(badgeText)}</span>` : ''}
            <button class="sec-toggle" data-toggle-sec="${sec.id}">${collapsed ? '展开原文' : '收起'}</button>
          </div>
          ${summaryCfg ? `<p class="sec-summary">${escHtml(summaryCfg.summary)}</p>` : fallbackSummary ? `<p class="sec-summary">${escHtml(fallbackSummary)}</p>` : ''}
          ${summaryCfg?.useExperimentsQA ? renderExperimentsQaHtml(pack) : ''}
          <div class="sec-body">${unitsHtml}</div>
        </section>`;
    })
    .join('');

  paperEl.innerHTML = `
    <header class="paper-head">
      <div class="paper-kicker">${escHtml(pack ? pack.subtitle : state.paperFilename || 'LaTeX 原文')}</div>
      <h1 class="paper-title">${titleHtml}</h1>
      ${doc.digestTruncated ? '<p class="paper-sub">提示：本文极长，送入 DeepSeek 的全文上下文已自动优先保留正文并截断末尾附录。</p>' : ''}
    </header>
    ${renderOverviewHtml(pack)}
    ${secHtml}
    ${renderPackFooterHtml(pack)}
  `;

  // Hydrate cached translations
  for (const uid of Object.keys(state.translations)) {
    applyUnitTranslationDom(uid);
  }
  paintAllUnits();
  wirePaperStaticControls();
  renderOutlineDrawer();
  relayoutAnchors();
}

function wrapDisplayMath(tex, num) {
  const rendered = renderTexString(tex, true);
  const m = matchFormula(tex);
  const tag = num ? `<span style="float:right;color:var(--mute);font-size:13px;margin-top:8px">(${num})</span>` : '';
  if (!m) return tag + rendered;
  return `${tag}<span class="fa" data-f="${escHtml(m.id)}" title="${escHtml(m.title)}：点击或拖出推导">${rendered}</span>`;
}

function wirePaperStaticControls() {
  const pickBtn = $('#inlinePickBtn');
  if (pickBtn) pickBtn.addEventListener('click', () => $('#fileInput').click());

  const dz = $('#inlineDropzone');
  if (dz) {
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('over');
      handleDroppedFiles(e.dataTransfer.files);
    });
  }

  const toggleOv = $('#toggleOverviewBtn');
  if (toggleOv) {
    toggleOv.addEventListener('click', () => {
      const bd = $('#overviewBody');
      const hidden = bd.style.display === 'none';
      bd.style.display = hidden ? '' : 'none';
      toggleOv.textContent = hidden ? '收起' : '展开';
      relayoutAnchors();
    });
  }

  paperEl.querySelectorAll('[data-open-chain]').forEach((btn) => {
    btn.addEventListener('click', () => openChain(btn.dataset.openChain));
  });

  paperEl.querySelectorAll('[data-toggle-sec]').forEach((btn) => {
    btn.addEventListener('click', () => toggleSection(btn.dataset.toggleSec));
  });

  paperEl.querySelectorAll('.pack-extra').forEach((det) => {
    det.addEventListener('toggle', () => relayoutAnchors());
  });
}

function toggleSection(secId, forceExpanded) {
  const secEl = paperEl.querySelector(`.sec[data-sec-id="${secId}"]`);
  if (!secEl) return;
  const nextCollapsed = forceExpanded === true ? false : forceExpanded === false ? true : !secEl.classList.contains('is-collapsed');
  state.collapsed[secId] = nextCollapsed;
  secEl.classList.toggle('is-collapsed', nextCollapsed);
  const btn = secEl.querySelector('.sec-toggle');
  if (btn) btn.textContent = nextCollapsed ? '展开原文' : '收起';
  savePaperMeta();
  renderOutlineDrawer();
  relayoutAnchors();
}

/* -------------------- Outline Drawer -------------------- */
function renderOutlineDrawer() {
  const fToc = $('#formulaToc');
  const fBlock = $('#outlineFormulasBlock');
  const sToc = $('#sectionToc');
  const sBlock = $('#outlineSectionsBlock');

  if (state.activePack && state.activePack.chains.length) {
    fBlock.hidden = false;
    fToc.innerHTML = state.activePack.chains
      .map(
        (c, i) =>
          `<button class="toc-item" data-jump-formula="${c.id}"><b>F${i + 1}</b><span>${escHtml(c.title)}</span></button>`
      )
      .join('');
    fToc.querySelectorAll('[data-jump-formula]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeDrawers();
        jumpToFormula(btn.dataset.jumpFormula, false);
      });
    });
  } else {
    fBlock.hidden = true;
    fToc.innerHTML = '';
  }

  if (state.doc && state.doc.sections.length) {
    sBlock.hidden = false;
    sToc.innerHTML = state.doc.sections
      .map((s) => {
        const isCol = !!state.collapsed[s.id];
        const sTitleHtml = renderInlineText(s.title, {
          html: true,
          labels: state.doc.labels,
          renderTex: renderTexString,
        });
        return `<button class="toc-item" data-jump-sec="${s.id}"><span>${sTitleHtml}</span><span class="sec-state">${isCol ? '已折叠' : '展开'}</span></button>`;
      })
      .join('');
    sToc.querySelectorAll('[data-jump-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.jumpSec;
        if (state.collapsed[sid]) toggleSection(sid, true);
        const secEl = paperEl.querySelector(`.sec[data-sec-id="${sid}"]`);
        closeDrawers();
        if (secEl) {
          const rect = getElementWorldRect(secEl);
          frameWorldPoint(paperEl.offsetLeft + PAPER_WIDTH / 2, rect.y);
        }
      });
    });
  } else {
    sBlock.hidden = true;
    sToc.innerHTML = '';
  }
}

/* -------------------- Derivation Chains -------------------- */
function getChainCardIds(chain) {
  const ids = [`${chain.id}-s`];
  chain.steps.forEach((_, i) => ids.push(`${chain.id}-${i}`));
  if (chain.toy) ids.push(`${chain.id}-t`);
  return ids;
}

function findFormulaAnchor(chainId) {
  return paperEl.querySelector(`.fa[data-f="${chainId}"]`);
}

function getFaSourceRef(faEl) {
  if (!faEl) return null;
  const uEl = faEl.closest('.u[data-id]');
  if (!uEl) return null;
  const fid = faEl.dataset.f;
  const side = faEl.closest('.zh') ? '.zh' : '.en';
  const list = [...uEl.querySelectorAll(`${side} .fa[data-f="${fid}"]`)];
  const occIdx = Math.max(0, list.indexOf(faEl));
  return { unitId: uEl.dataset.id, occIdx };
}

function findVisibleFormulaAnchor(chainId) {
  const pref = state.chainSourceRef[chainId];
  if (pref && pref.unitId) {
    const uEl = paperEl.querySelector(`.u[data-id="${pref.unitId}"]`);
    if (uEl && !uEl.closest('.sec.is-collapsed')) {
      const side = uEl.classList.contains('is-zh') ? '.zh' : '.en';
      const matches = [...uEl.querySelectorAll(`${side} .fa[data-f="${chainId}"]`)];
      if (matches[pref.occIdx]) return matches[pref.occIdx];
      if (matches[0]) return matches[0];
    }
  }
  const candidates = [...paperEl.querySelectorAll(`.fa[data-f="${chainId}"]`)];
  for (const el of candidates) {
    if (el.closest('.sec.is-collapsed')) continue;
    const u = el.closest('.u');
    if (u) {
      const inZh = !!el.closest('.zh');
      const isZh = u.classList.contains('is-zh');
      if (inZh !== isZh) continue;
    }
    return el;
  }
  return null;
}

function positionChainCards(chainId, layout) {
  if (!state.activePack) return;
  const chain = state.activePack.chains.find((c) => c.id === chainId);
  if (!chain) return;

  const anchor = state.chainAnchors[chainId] || { anchorType: 'world', x: PAPER_WIDTH + 68, y: 120, lang: 'both' };
  const resolved = resolveAnchoredPos(anchor, layout);
  const ids = getChainCardIds(chain);

  let curY = resolved.y;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const el = chainCardEls.get(id);
    if (!el) continue;
    if (!resolved.visible) {
      el.style.display = 'none';
      continue;
    }
    el.style.display = '';
    const custom = state.chainCustomPos[id];
    const x = custom ? resolved.x + custom.dx : resolved.x;
    const y = custom ? resolved.y + custom.dy : curY;
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    curY = y + el.offsetHeight + CHAIN_GAP_Y;
  }
}

function openChain(chainId, dropPoint = null, opts = {}) {
  if (!state.activePack) return;
  const chain = state.activePack.chains.find((c) => c.id === chainId);
  if (!chain) return;

  if (opts.sourceFaEl) {
    const ref = getFaSourceRef(opts.sourceFaEl);
    if (ref) state.chainSourceRef[chainId] = ref;
  }

  // Auto-expand collapsed section containing this formula when clicked interactively (not on silent hydrate)
  const anyFa = opts.sourceFaEl || findFormulaAnchor(chainId);
  if (!opts.silent && anyFa) {
    const secEl = anyFa.closest('.sec.is-collapsed');
    if (secEl) {
      toggleSection(secEl.dataset.secId, true);
    }
  }

  const layout = measureLayout();
  const visibleFa = opts.sourceFaEl || findVisibleFormulaAnchor(chainId);

  if (state.openChains.has(chainId) && chainCardEls.has(`${chainId}-s`) && !dropPoint && !opts.sourceFaEl) {
    const first = chainCardEls.get(`${chainId}-s`);
    if (!opts.silent) {
      first.classList.add('hi');
      setTimeout(() => first.classList.remove('hi'), 1100);
      frameCardPair(
        visibleFa ? getElementWorldRect(visibleFa).x : null,
        parseFloat(first.style.left),
        parseFloat(first.style.top),
        CARD_WIDTH
      );
    }
    return;
  }

  // Close existing before re-spawning at dropPoint or new formula occurrence
  if (state.openChains.has(chainId)) {
    closeChain(chainId, true);
  }

  // Compute default or drop anchor (unit-anchored when inside a visible unit so intra-section flips track cleanly!)
  const existingCols = [...state.openChains].length;
  let anchor;
  if (visibleFa) {
    const uEl = visibleFa.closest('.u[data-id]');
    const secEl = visibleFa.closest('.sec[data-sec-id]');
    const fr = getElementWorldRect(visibleFa);
    const secId = secEl ? secEl.dataset.secId : '';
    const secInfo = layout.sections.get(secId);
    const uId = uEl ? uEl.dataset.id : null;
    const uInfo = uId ? layout.units.get(uId) : null;
    const targetX = dropPoint
      ? dropPoint.x < paperEl.offsetLeft
        ? dropPoint.x - CARD_WIDTH
        : dropPoint.x
      : paperEl.offsetLeft + PAPER_WIDTH + 68 + (existingCols % 2) * (CARD_WIDTH + 40);
    const targetY = dropPoint ? dropPoint.y - 24 : fr.y - 18;
    anchor = uInfo && secInfo
      ? {
          anchorType: 'section',
          sectionId: secId,
          unitId: uId,
          dx: Math.round(targetX - uInfo.left),
          dy: Math.round(targetY - uInfo.top),
          lang: 'both',
        }
      : secInfo
        ? {
            anchorType: 'section',
            sectionId: secId,
            unitId: null,
            dx: Math.round(targetX - layout.paperLeft),
            dy: Math.round(targetY - secInfo.top),
            lang: 'both',
          }
        : { anchorType: 'world', x: Math.round(targetX), y: Math.round(targetY), lang: 'both' };
  } else {
    const x = dropPoint ? dropPoint.x : paperEl.offsetLeft + PAPER_WIDTH + 68 + (existingCols % 3) * (CARD_WIDTH + 40);
    const y = dropPoint ? dropPoint.y - 24 : 90;
    anchor = { anchorType: 'world', x: Math.round(x), y: Math.round(y), lang: 'both' };
  }

  if (!opts.preserveAnchor || !state.chainAnchors[chainId]) {
    state.chainAnchors[chainId] = anchor;
  }
  if (dropPoint) {
    getChainCardIds(chain).forEach((id) => delete state.chainCustomPos[id]);
  }

  const created = [];

  // 1. Intuition + Symbol card
  const symEl = makeCard(`${chainId}-s`, chain.title, chain.intuition ? '先懂直觉' : '符号', 'sym', 'step-card');
  symEl.dataset.chain = chainId;
  symEl.dataset.chainFirst = '1';
  const hd = symEl.querySelector('.card-hd');
  if (visibleFa) {
    const backBtn = document.createElement('button');
    backBtn.className = 'card-btn';
    backBtn.textContent = '回原文';
    backBtn.addEventListener('click', () => jumpToFormula(chainId, true));
    hd.appendChild(backBtn);
  }
  const closeBtn = document.createElement('button');
  closeBtn.className = 'card-btn';
  closeBtn.textContent = '收起';
  closeBtn.addEventListener('click', () => closeChain(chainId));
  hd.appendChild(closeBtn);
  const intuitionHtml = chain.intuition
    ? `<div class="chain-intuition"><div class="ci-head">${escHtml(chain.intuition.headline)}</div><p class="ci-scene">${escHtml(chain.intuition.scene)}</p></div>`
    : '';
  const symbolsHtml = chain.symbols
    .map(
      ([sym, desc, ex]) =>
        `<div class="sy-row"><span class="sy-m">${escHtml(sym)}</span><div class="sy-desc"><div>${escHtml(desc)}</div>${ex ? `<div class="sy-ex">${escHtml(ex)}</div>` : ''}</div></div>`
    )
    .join('');
  symEl.querySelector('.card-bd').innerHTML = intuitionHtml + symbolsHtml;
  created.push(symEl);

  // 2. Step cards
  chain.steps.forEach((st, idx) => {
    const isDesign = st.kind === 'design';
    const stepTitle = st.title ? `第 ${idx + 1} 步 · ${st.title}` : `第 ${idx + 1} 步`;
    const card = makeCard(
      `${chainId}-${idx}`,
      stepTitle,
      isDesign ? '设计选择' : '数学推导',
      isDesign ? 'design' : 'math',
      'step-card'
    );
    card.dataset.chain = chainId;
    card.dataset.op = st.op || '';
    card.dataset.stepKind = st.kind || 'math';
    const whyHtml = st.why ? `<div class="step-why">${escHtml(st.why)}</div>` : '';
    const exHtml = st.example ? `<div class="step-example">${escHtml(st.example)}</div>` : '';
    card.querySelector('.card-bd').innerHTML = `${whyHtml}<span class="md">${escHtml(st.tex)}</span><p class="step-desc">${escHtml(st.desc)}</p>${exHtml}`;
    created.push(card);
  });

  // 3. Toy card
  if (chain.toy) {
    const toyCard = makeCard(`${chainId}-t`, chain.toy.title, '动手试试', 'toy', 'step-card');
    toyCard.dataset.chain = chainId;
    toyCard.dataset.op = '代入数字体验';
    toyCard.dataset.stepKind = 'math';
    const bd = toyCard.querySelector('.card-bd');
    bd.innerHTML = `<div class="toy-box">${chain.toy.html}</div>`;
    initToy(chain.toy.type, bd.firstElementChild);
    created.push(toyCard);
  }

  // Render KaTeX synchronously BEFORE measuring card heights!
  created.forEach((el) => {
    chainCardEls.set(el.id, el);
    cardsLayer.appendChild(el);
    renderMathInElement(el);
  });

  state.openChains.add(chainId);
  positionChainCards(chainId, measureLayout());
  scheduleEdges();
  scheduleSaveAnnotations();

  if (!opts.silent) {
    symEl.classList.add('hi');
    setTimeout(() => symEl.classList.remove('hi'), 1100);
    frameCardPair(
      visibleFa ? getElementWorldRect(visibleFa).x : null,
      parseFloat(symEl.style.left),
      parseFloat(symEl.style.top),
      CARD_WIDTH
    );
  }
}

function closeChain(chainId, silent = false) {
  if (!state.activePack) return;
  const chain = state.activePack.chains.find((c) => c.id === chainId);
  if (chain) {
    getChainCardIds(chain).forEach((id) => {
      const el = chainCardEls.get(id);
      if (el) el.remove();
      chainCardEls.delete(id);
    });
  }
  state.openChains.delete(chainId);
  if (!silent) {
    scheduleEdges();
    scheduleSaveAnnotations();
  }
}

function jumpToFormula(chainId, onlyFocusSource = false) {
  const anyFa = findFormulaAnchor(chainId);
  if (anyFa) {
    const secEl = anyFa.closest('.sec.is-collapsed');
    if (secEl) toggleSection(secEl.dataset.secId, true);
    const fa = findVisibleFormulaAnchor(chainId) || anyFa;
    const uEl = fa.closest('.u');
    const r = getElementWorldRect(fa);
    if (uEl) {
      uEl.classList.remove('u-flash');
      void uEl.offsetWidth;
      uEl.classList.add('u-flash');
    }
    if (onlyFocusSource) {
      frameWorldPoint(paperEl.offsetLeft + PAPER_WIDTH / 2, r.y);
      return;
    }
  }
  openChain(chainId);
}

function makeCard(id, title, kindLabel, kindClass, extraClass = '') {
  const el = document.createElement('div');
  el.className = `card ${extraClass}`.trim();
  el.id = id;
  el.innerHTML = `<div class="card-hd"><span class="kind-tag ${kindClass}">${escHtml(kindLabel)}</span><h3>${escHtml(title)}</h3></div><div class="card-bd"></div>`;
  return el;
}

/* -------------------- Translation (T / F In-Place Swap) -------------------- */
function applyUnitTranslationDom(unitId) {
  const uEl = paperEl.querySelector(`.u[data-id="${unitId}"]`);
  if (!uEl || !state.translations[unitId]) return;
  const zhEl = uEl.querySelector('.zh');
  if (!zhEl) return;
  zhEl.innerHTML = renderZhHtml(state.translations[unitId], {
    renderTex: renderTexString,
    matchFormula,
  });
  uEl.classList.add('has-zh');
  paintUnit(uEl);
}

function paintUnit(uEl) {
  if (!uEl || uEl.classList.contains('nt')) return;
  const uid = uEl.dataset.id;
  const wantZh = (state.lang === 'zh') !== state.flips.has(uid);
  const hasZh = !!state.translations[uid];
  uEl.classList.toggle('is-zh', wantZh && hasZh);
  uEl.classList.toggle('is-waiting', wantZh && !hasZh);
}

function paintAllUnits() {
  paperEl.querySelectorAll('.u').forEach(paintUnit);
}

function preserveScrollAnchor(anchorUnitEl, fn) {
  let target = anchorUnitEl;
  if (!target) {
    const vpTop = vp.getBoundingClientRect().top + 70;
    for (const u of paperEl.querySelectorAll('.u')) {
      if (u.closest('.sec.is-collapsed')) continue;
      const r = u.getBoundingClientRect();
      if (r.bottom > vpTop) {
        target = u;
        break;
      }
    }
  }
  const beforeTop = target ? target.getBoundingClientRect().top : null;
  fn();
  relayoutAnchors();
  if (target && beforeTop != null) {
    const afterTop = target.getBoundingClientRect().top;
    const delta = afterTop - beforeTop;
    if (Math.abs(delta) > 0.5) {
      state.view.y -= delta;
      applyView();
    }
  }
}

function visibleUntranslatedUnits() {
  if (!state.doc) return [];
  const vr = vp.getBoundingClientRect();
  const out = [];
  for (const uEl of paperEl.querySelectorAll('.u:not(.nt)')) {
    if (uEl.closest('.sec.is-collapsed')) continue;
    const r = uEl.getBoundingClientRect();
    if (r.bottom >= vr.top - 280 && r.top <= vr.bottom + 500) {
      const uid = uEl.dataset.id;
      if (!state.translations[uid]) {
        const unit = state.doc.units.find((x) => x.id === uid);
        if (unit) out.push(unit);
      }
    }
  }
  return out;
}

function updateLangBtnLabel() {
  const btn = $('#langBtn');
  const lbl = $('#langLabel');
  if (!btn || !lbl) return;
  btn.classList.toggle('is-busy', !!state.translating);
  btn.classList.toggle('on', state.lang === 'zh');
  if (state.translating) {
    lbl.textContent = '翻译中…';
  } else {
    lbl.textContent = state.lang === 'zh' ? '中文 ⇄ 原文' : '原文 ⇄ 中文';
  }
}

function setTranslateBanner(opts = null) {
  const el = $('#translateBanner');
  if (!el) return;
  if (!opts || !opts.visible) {
    el.hidden = true;
    updateLangBtnLabel();
    return;
  }
  $('#tbMsg').textContent = opts.text || '正在翻译…';
  const fill = $('#tbFill');
  if (fill) {
    const done = Number(opts.done || 0);
    const total = Number(opts.total || 0);
    if (total > 0 && done > 0) {
      fill.classList.remove('indeterminate');
      fill.style.width = `${Math.max(8, Math.min(100, Math.round((done / total) * 100)))}%`;
    } else {
      fill.style.width = '38%';
      fill.classList.add('indeterminate');
    }
  }
  const syncBtn = $('#tbSyncBtn');
  if (syncBtn) {
    syncBtn.hidden = !opts.onSync;
    syncBtn.onclick = opts.onSync || null;
  }
  const cancelBtn = $('#tbCancelBtn');
  if (cancelBtn) {
    cancelBtn.onclick = opts.onCancel || null;
  }
  el.hidden = false;
  updateLangBtnLabel();
}

async function syncTranslationsFromHostDisk() {
  if (!state.doc || !hostAdapter?.refreshPaperFromServer) return 0;
  try {
    const sc = await hostAdapter.refreshPaperFromServer(currentPersistKey());
    const fresh = sc?.translations || {};
    const added = Object.entries(fresh).filter(([uid, zh]) => typeof zh === 'string' && zh.trim() && state.translations[uid] !== zh);
    if (added.length) {
      preserveScrollAnchor(null, () => {
        for (const [uid, zh] of added) {
          state.translations[uid] = zh;
          applyUnitTranslationDom(uid);
          const el = paperEl.querySelector(`.u[data-id="${uid}"]`);
          if (el) el.classList.remove('is-translating');
        }
      });
    }
    return added.length;
  } catch {
    return 0;
  }
}

async function toggleGlobalLang() {
  if (!state.doc) {
    showToast('请先载入 .tex 原文后再切换中英文');
    return;
  }
  state.lang = state.lang === 'en' ? 'zh' : 'en';
  state.flips.clear();
  updateLangBtnLabel();
  preserveScrollAnchor(null, paintAllUnits);
  if (state.lang === 'zh') {
    if (hostAdapter?.isMcpApp && !state.translating) {
      await syncTranslationsFromHostDisk();
    }
    const todo = visibleUntranslatedUnits();
    if (todo.length) runTranslateUnits(todo);
  }
}

async function flipUnit(unitId) {
  if (!state.doc) return;
  const uEl = paperEl.querySelector(`.u[data-id="${unitId}"]`);
  if (!uEl || uEl.classList.contains('nt')) return;
  if (state.flips.has(unitId)) state.flips.delete(unitId);
  else state.flips.add(unitId);
  preserveScrollAnchor(uEl, () => paintUnit(uEl));
  const wantZh = (state.lang === 'zh') !== state.flips.has(unitId);
  if (wantZh && !state.translations[unitId]) {
    if (hostAdapter?.isMcpApp && !state.translating) {
      await syncTranslationsFromHostDisk();
    }
    if (!state.translations[unitId]) {
      const unit = state.doc.units.find((x) => x.id === unitId);
      if (unit) runTranslateUnits([unit]);
    }
  }
}

function hasAnyDeepSeekKey() {
  return Boolean(
    state.serverHealth.hasServerKey || (state.prefs.apiKey || '').trim() || state.prefs.hasSavedKey
  );
}

function resolveTranslateEngine() {
  const canHost = Boolean(
    hostAdapter?.isMcpApp &&
      hostAdapter?.capabilities?.message &&
      typeof hostAdapter?.translateViaHost === 'function'
  );
  const pref = state.prefs.translateProvider || 'auto';
  if (pref === 'host' && canHost) return 'host';
  if (pref === 'deepseek') return 'deepseek';
  if (hasAnyDeepSeekKey()) return 'deepseek';
  if (canHost) return 'host';
  return 'deepseek';
}

async function runTranslateUnits(unitList) {
  if (!state.doc || !unitList.length) return;
  const filtered = unitList.filter((u) => u.k !== 'math' && u.k !== 'code' && !state.translations[u.id]);
  if (!filtered.length) return;

  if (state.translating) {
    // Queue concurrent F-flip requests instead of dropping them
    for (const u of filtered) {
      if (!state.pendingTranslate.some((p) => p.id === u.id)) {
        state.pendingTranslate.push(u);
      }
    }
    return;
  }

  const token = state.loadToken;
  state.translating = true;
  state.translateAbort = new AbortController();
  updateLangBtnLabel();
  const citeMap = state.doc.citeMap || new Map();
  const startedAt = Date.now();
  let tickTimer = null;

  // Client-AI translation path inside Antigravity / MCP App (zero DeepSeek API Key!)
  if (resolveTranslateEngine() === 'host') {
    const batch = [];
    let chars = 0;
    for (const u of filtered) {
      const plain = renderInlineText(u.text, { html: false, labels: state.doc.labels, citeMap });
      if (batch.length && (batch.length >= 12 || chars + plain.length > 6000)) break;
      batch.push({ id: u.id, plainText: plain });
      chars += plain.length;
    }
    const remainingCount = Math.max(0, filtered.length - batch.length);
    batch.forEach((u) => {
      const el = paperEl.querySelector(`.u[data-id="${u.id}"]`);
      if (el) el.classList.add('is-translating');
    });

    let errMsg = '';
    let receivedCount = 0;
    const renderHostProgress = () => {
      const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
      setTranslateBanner({
        visible: true,
        text: `客户端 AI 正在翻译（已同步 ${receivedCount}/${batch.length} 段 · 已用时 ${elapsed}s）…`,
        done: receivedCount,
        total: batch.length,
        onSync: async () => {
          const n = await syncTranslationsFromHostDisk();
          if (n > 0) showToast(`已同步 ${n} 段译文`);
          else showToast('客户端 AI 仍在翻译中，请稍候…', { duration: 1500 });
        },
        onCancel: () => state.translateAbort?.abort(),
      });
    };
    renderHostProgress();
    tickTimer = setInterval(renderHostProgress, 1000);

    try {
      const plainTitle = renderInlineText(state.doc.title || state.paperFilename, { html: false });
      await hostAdapter.translateViaHost({
        paperHash: currentPersistKey(),
        paperTitle: plainTitle,
        units: batch,
        remainingCount,
        signal: state.translateAbort.signal,
        onTranslations: (newMap) => {
          if (state.loadToken !== token) return;
          const arrived = Object.entries(newMap || {}).filter(([, v]) => typeof v === 'string' && v.trim());
          if (!arrived.length) return;
          preserveScrollAnchor(null, () => {
            for (const [uid, zh] of arrived) {
              if (!state.translations[uid]) receivedCount++;
              state.translations[uid] = zh;
              applyUnitTranslationDom(uid);
              const el = paperEl.querySelector(`.u[data-id="${uid}"]`);
              if (el) el.classList.remove('is-translating');
            }
          });
          renderHostProgress();
        },
      });
    } catch (err) {
      if (err?.name !== 'AbortError' && state.loadToken === token) {
        errMsg = err?.message || '发送给当前对话 AI 翻译失败';
      }
    } finally {
      clearInterval(tickTimer);
    }

    if (state.loadToken !== token) return;
    state.translating = false;
    setTranslateBanner(null);
    paperEl.querySelectorAll('.u.is-translating').forEach((el) => el.classList.remove('is-translating'));
    if (errMsg) {
      state.pendingTranslate = [];
      showToast(errMsg, { duration: 4000 });
      return;
    }
    if (state.pendingTranslate.length && !state.translateAbort.signal.aborted) {
      const next = state.pendingTranslate.splice(0);
      runTranslateUnits(next);
      return;
    }
    showToast(
      state.translateAbort.signal.aborted
        ? '已停止等待对话 AI 翻译'
        : receivedCount > 0
          ? `客户端 AI 翻译完成（已原位同步 ${receivedCount} 段）`
          : '对话 AI 仍在翻译中，写回后重新按 T 或点同步即可显示',
      { duration: 2600 }
    );
    return;
  }

  filtered.forEach((u) => {
    const el = paperEl.querySelector(`.u[data-id="${u.id}"]`);
    if (el) el.classList.add('is-translating');
  });

  // Chunk into batches of <= 8 units / 3800 chars
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const u of filtered) {
    const plain = renderInlineText(u.text, { html: false, labels: state.doc.labels, citeMap });
    if (cur.length && (cur.length >= 8 || chars + plain.length > 3800)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push({ id: u.id, plainText: plain });
    chars += plain.length;
  }
  if (cur.length) batches.push(cur);

  let errMsg = '';
  let doneUnits = 0;
  let currentBatchIdx = 0;
  const renderDeepSeekProgress = () => {
    const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
    setTranslateBanner({
      visible: true,
      text: `DeepSeek 正在翻译第 ${currentBatchIdx + 1}/${batches.length} 批（已完成 ${doneUnits}/${filtered.length} 段 · ${elapsed}s）…`,
      done: doneUnits,
      total: filtered.length,
      onCancel: () => state.translateAbort?.abort(),
    });
  };
  renderDeepSeekProgress();
  tickTimer = setInterval(renderDeepSeekProgress, 1000);

  try {
    for (let i = 0; i < batches.length; i++) {
      currentBatchIdx = i;
      if (state.translateAbort.signal.aborted || state.loadToken !== token) break;
      renderDeepSeekProgress();
      try {
        const translated = await translateBatch({
          units: batches[i],
          paperDigest: state.doc.digest,
          paperTitle: state.doc.title || state.paperFilename,
          prefs: state.prefs,
          signal: state.translateAbort.signal,
          fetchImpl: hostAdapter?.fetchImpl || globalThis.fetch,
        });
        if (state.loadToken !== token) return;
        preserveScrollAnchor(null, () => {
          for (const [uid, zh] of Object.entries(translated)) {
            if (!state.translations[uid]) doneUnits++;
            state.translations[uid] = zh;
            applyUnitTranslationDom(uid);
            const el = paperEl.querySelector(`.u[data-id="${uid}"]`);
            if (el) el.classList.remove('is-translating');
          }
        });
        storage.saveTranslations(currentPersistKey(), state.translations);
        renderDeepSeekProgress();
      } catch (err) {
        if (err?.name === 'AbortError' || state.loadToken !== token) break;
        errMsg = err?.message || '翻译失败';
        break;
      }
    }
  } finally {
    clearInterval(tickTimer);
  }

  if (state.loadToken !== token) return;
  state.translating = false;
  setTranslateBanner(null);
  paperEl.querySelectorAll('.u.is-translating').forEach((el) => el.classList.remove('is-translating'));
  if (errMsg) {
    state.pendingTranslate = [];
    const friendlyErr =
      hostAdapter?.isMcpApp && !hostAdapter?.capabilities?.message && /API Key|DeepSeek/i.test(errMsg)
        ? '当前为全屏独立视图（无绑定对话）：切回对话右侧栏「论文白板」即可免 Key 用客户端 AI 翻译，或在设置中填 DeepSeek Key'
        : errMsg;
    showToast(friendlyErr, {
      duration: 5000,
      actionLabel: '去设置',
      onAction: openSettingsModal,
    });
    return;
  }
  if (state.pendingTranslate.length && !state.translateAbort.signal.aborted) {
    const next = state.pendingTranslate.splice(0);
    runTranslateUnits(next);
    return;
  }
  showToast(state.translateAbort.signal.aborted ? '已停止翻译' : '翻译完成', { duration: 1600 });
}

/* -------------------- Free Text (A Tool) & Excerpt Notes -------------------- */
function createFreeText(worldX, worldY, initialText = '') {
  const layout = measureLayout();
  const anchor = classifyAnchor({ x: worldX, y: worldY, w: 140, h: 30 }, layout);
  // Free text stays visible across languages (spec 2A: margin/canvas text is lang:'both')
  anchor.lang = 'both';
  const item = {
    id: 'ft-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    ...anchor,
    text: initialText,
    color: '#18181b',
    createdAt: Date.now(),
  };
  state.texts.push(item);
  const el = mountFreeText(item);
  relayoutAnchors();
  scheduleSaveAnnotations();
  updateNotesSummary();
  const input = el.querySelector('.ft-input');
  setTimeout(() => input.focus({ preventScroll: true }), 15);
  return el;
}

function mountFreeText(item) {
  const el = document.createElement('div');
  el.className = 'free-text';
  el.id = item.id;
  el.innerHTML = `
    <div class="ft-tools">
      <span class="ft-drag" title="拖动">⋮⋮</span>
      <button class="ft-del" title="删除">×</button>
    </div>
    <div class="ft-input" contenteditable="true" data-placeholder="输入文字批注…"></div>
  `;
  const input = el.querySelector('.ft-input');
  input.textContent = item.text || '';
  input.style.color = item.color || '#18181b';

  input.addEventListener('input', () => {
    item.text = input.textContent || '';
    scheduleSaveAnnotations();
    updateNotesSummary();
  });
  input.addEventListener('blur', () => {
    if (!item.text.trim()) {
      removeFreeText(item.id);
    }
  });
  el.querySelector('.ft-del').addEventListener('click', (e) => {
    e.stopPropagation();
    removeFreeText(item.id);
  });

  // Drag free text
  const dragHandle = el.querySelector('.ft-drag');
  dragHandle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragHandle.setPointerCapture(e.pointerId);
    const startClient = { x: e.clientX, y: e.clientY };
    const startLeft = parseFloat(el.style.left) || 0;
    const startTop = parseFloat(el.style.top) || 0;
    const onMove = (ev) => {
      const dx = (ev.clientX - startClient.x) / state.view.k;
      const dy = (ev.clientY - startClient.y) / state.view.k;
      el.style.left = `${Math.round(startLeft + dx)}px`;
      el.style.top = `${Math.round(startTop + dy)}px`;
    };
    const onUp = () => {
      dragHandle.removeEventListener('pointermove', onMove);
      dragHandle.removeEventListener('pointerup', onUp);
      const nx = parseFloat(el.style.left) || 0;
      const ny = parseFloat(el.style.top) || 0;
      const newAnchor = classifyAnchor({ x: nx, y: ny, w: el.offsetWidth, h: el.offsetHeight }, measureLayout());
      newAnchor.lang = 'both';
      Object.assign(item, newAnchor);
      scheduleSaveAnnotations();
    };
    dragHandle.addEventListener('pointermove', onMove);
    dragHandle.addEventListener('pointerup', onUp);
  });

  freeTextEls.set(item.id, el);
  cardsLayer.appendChild(el);
  return el;
}

function removeFreeText(id) {
  state.texts = state.texts.filter((x) => x.id !== id);
  const el = freeTextEls.get(id);
  if (el) el.remove();
  freeTextEls.delete(id);
  scheduleSaveAnnotations();
  updateNotesSummary();
}

function createExcerptNote(quote, unitId, fallbackClientRect = null) {
  const layout = measureLayout();
  const uInfo = unitId ? layout.units.get(unitId) : null;
  const secInfo = uInfo ? layout.sections.get(uInfo.secId) : null;
  const fallbackY = fallbackClientRect
    ? Math.max(40, Math.round(clientToWorld(fallbackClientRect.left, fallbackClientRect.top).y))
    : 120;
  const anchor = uInfo && secInfo
    ? {
        anchorType: 'section',
        sectionId: uInfo.secId,
        unitId,
        dx: Math.round(paperEl.offsetLeft + PAPER_WIDTH + 56 - uInfo.left),
        dy: 0,
        lang: 'both',
      }
    : { anchorType: 'world', x: PAPER_WIDTH + 56, y: fallbackY, lang: 'both' };

  const note = {
    id: 'n-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    ...anchor,
    quote: quote || '',
    unitId: unitId || null,
    text: '',
    createdAt: Date.now(),
  };
  state.notes.push(note);
  const el = mountNoteCard(note);
  relayoutAnchors();
  scheduleSaveAnnotations();
  updateNotesSummary();
  frameCardPair(uInfo ? uInfo.left : null, parseFloat(el.style.left), parseFloat(el.style.top), 320);
  setTimeout(() => el.querySelector('textarea').focus({ preventScroll: true }), 40);
  return el;
}

function mountNoteCard(note) {
  const el = makeCard(note.id, note.quote ? '摘录笔记' : '自由笔记', '笔记', 'note', 'note-card');
  el.dataset.noteId = note.id;
  const delBtn = document.createElement('button');
  delBtn.className = 'card-btn';
  delBtn.textContent = '删除';
  delBtn.addEventListener('click', () => {
    state.notes = state.notes.filter((x) => x.id !== note.id);
    el.remove();
    noteCardEls.delete(note.id);
    scheduleEdges();
    scheduleSaveAnnotations();
    updateNotesSummary();
  });
  el.querySelector('.card-hd').appendChild(delBtn);

  const bd = el.querySelector('.card-bd');
  if (note.quote) {
    const bq = document.createElement('blockquote');
    bq.textContent = note.quote;
    bq.title = '点击定位到原文';
    bq.addEventListener('click', () => {
      const uEl = note.unitId && paperEl.querySelector(`.u[data-id="${note.unitId}"]`);
      if (uEl) {
        const sec = uEl.closest('.sec.is-collapsed');
        if (sec) toggleSection(sec.dataset.secId, true);
        const r = getElementWorldRect(uEl);
        frameWorldPoint(paperEl.offsetLeft + PAPER_WIDTH / 2, r.y);
      }
    });
    bd.appendChild(bq);
  }
  const ta = document.createElement('textarea');
  ta.value = note.text || '';
  ta.placeholder = '写下你的理解或疑问…';
  ta.addEventListener('input', () => {
    note.text = ta.value;
    scheduleSaveAnnotations();
    updateNotesSummary();
  });
  bd.appendChild(ta);

  noteCardEls.set(note.id, el);
  cardsLayer.appendChild(el);
  return el;
}

/* -------------------- Box-Select DeepSeek AI Q&A -------------------- */
function collectVisibleUnitRects() {
  if (!state.doc) return [];
  const out = [];
  const citeMap = state.doc.citeMap || new Map();
  for (const uEl of paperEl.querySelectorAll('.u[data-id]')) {
    if (uEl.closest('.sec.is-collapsed')) continue;
    const uid = uEl.dataset.id;
    const unit = state.doc.units.find((x) => x.id === uid);
    if (!unit) continue;
    const r = getElementWorldRect(uEl);
    const rawText =
      unit.k === 'math'
        ? `$$${unit.text}$$`
        : renderInlineText(unit.text, { html: false, labels: state.doc.labels, citeMap });
    out.push({
      id: uid,
      left: r.x,
      top: r.y,
      width: r.w,
      height: r.h,
      rawText,
    });
  }
  return out;
}

function collectVisibleDerivationCardRects() {
  if (!state.activePack) return [];
  const out = [];
  for (const [cardId, el] of chainCardEls.entries()) {
    if (!el || el.style.display === 'none') continue;
    const chainId = el.dataset.chain;
    const chain = state.activePack.chains.find((c) => c.id === chainId);
    if (!chain) continue;
    const left = parseFloat(el.style.left) || 0;
    const top = parseFloat(el.style.top) || 0;
    let label = chain.title;
    let rawText = '';
    if (cardId === `${chainId}-s`) {
      label = `${chain.title} · 符号表`;
      rawText = chain.symbols.map(([s, d]) => `$${s}$: ${d}`).join('\n');
    } else if (cardId === `${chainId}-t`) {
      label = `${chain.title} · 玩具例子`;
      rawText = chain.toy?.title || el.textContent.trim();
    } else {
      const idx = parseInt(cardId.slice(chainId.length + 1), 10);
      const st = Number.isFinite(idx) ? chain.steps[idx] : null;
      if (st) {
        label = `${chain.title} · 第 ${idx + 1} 步${st.title ? ` ${st.title}` : st.op ? `（${st.op}）` : ''}`;
        rawText = [st.why || '', `$$${st.tex}$$`, st.desc, st.example || ''].filter(Boolean).join('\n');
      }
    }
    if (rawText) {
      out.push({ id: cardId, left, top, width: el.offsetWidth, height: el.offsetHeight, label, rawText });
    }
  }
  return out;
}

function collectVisibleGuideRects() {
  const out = [];
  const selectors = [
    ['.overview-card .overview-lead', '30 秒速览'],
    ['.overview-card .takeaway-item', '30 秒速览'],
    ['.overview-card .pipe-step', '30 秒速览 · 推理步骤'],
    ['.overview-card .pipe-note', '30 秒速览'],
    ['.sec-summary', '章节中文摘要'],
    ['.qa-item', '实验结论速览'],
    ['.pack-extra[open] .pack-extra-bd li', '速查与避坑'],
    ['.pack-extra[open] .pack-extra-bd tbody tr', '数据/方法对比表'],
  ];
  let idx = 0;
  for (const [sel, label] of selectors) {
    for (const el of paperEl.querySelectorAll(sel)) {
      if (el.offsetParent === null) continue;
      const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (!text) continue;
      const r = getElementWorldRect(el);
      if (r.w < 4 || r.h < 4) continue;
      out.push({
        id: `guide-${idx++}`,
        left: r.x,
        top: r.y,
        width: r.w,
        height: r.h,
        label,
        rawText: text,
      });
    }
  }
  return out;
}

function createBoxQa(rect, explicitContext = null) {
  const layout = measureLayout();
  const unitRects = collectVisibleUnitRects();
  const cardRects = [...collectVisibleDerivationCardRects(), ...collectVisibleGuideRects()];
  const ftRects = state.texts
    .map((ft) => {
      const pos = resolveAnchoredPos(ft, layout);
      const el = freeTextEls.get(ft.id);
      return pos.visible && el
        ? { left: pos.x, top: pos.y, width: el.offsetWidth, height: el.offsetHeight, text: ft.text }
        : null;
    })
    .filter(Boolean);
  const inkHits = inkStore.countInRect(rect, layout);
  const ctx = explicitContext || extractBoxContext(rect, unitRects, ftRects, inkHits, cardRects);

  const boxAnchor = classifyAnchor(rect, layout);
  // Card placed to the right of paper (or right of box if on blank canvas/derivation card)
  const cardWorldX = Math.max(paperEl.offsetLeft + PAPER_WIDTH + 56, rect.x + rect.w + 36);
  const cardWorldY = rect.y - 8;
  let cardAnchor;
  if (boxAnchor.anchorType === 'section' && boxAnchor.sectionId) {
    const uInfo = boxAnchor.unitId ? layout.units.get(boxAnchor.unitId) : null;
    const secInfo = layout.sections.get(boxAnchor.sectionId);
    cardAnchor = uInfo
      ? {
          anchorType: 'section',
          sectionId: boxAnchor.sectionId,
          unitId: boxAnchor.unitId,
          dx: Math.round(cardWorldX - uInfo.left),
          dy: Math.round(cardWorldY - uInfo.top),
          lang: 'both',
        }
      : {
          anchorType: 'section',
          sectionId: boxAnchor.sectionId,
          unitId: null,
          dx: Math.round(cardWorldX - layout.paperLeft),
          dy: Math.round(cardWorldY - (secInfo ? secInfo.top : 0)),
          lang: 'both',
        };
  } else {
    cardAnchor = { anchorType: 'world', x: Math.round(cardWorldX), y: Math.round(cardWorldY), lang: 'both' };
  }

  const qa = {
    id: 'qa-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    boxAnchor,
    boxW: Math.round(rect.w),
    boxH: Math.round(rect.h),
    cardAnchor,
    excerpt: ctx.excerpt,
    contextBefore: ctx.contextBefore || '',
    contextAfter: ctx.contextAfter || '',
    onlyInk: !!ctx.onlyInk,
    messages: [], // [{role: 'user'|'assistant', content: string}]
    collapsed: false,
    createdAt: Date.now(),
  };

  state.qa.push(qa);
  mountQa(qa);
  relayoutAnchors();
  scheduleSaveAnnotations();
  updateNotesSummary();

  const cardEl = qaCardEls.get(qa.id);
  if (cardEl) {
    frameCardPair(rect.x, parseFloat(cardEl.style.left), parseFloat(cardEl.style.top), 400);
    setTimeout(() => cardEl.querySelector('textarea')?.focus({ preventScroll: true }), 40);
  }
  return qa;
}

function mountQa(qa) {
  // 1. Marquee box
  const boxEl = document.createElement('div');
  boxEl.className = 'qa-box' + (qa.collapsed ? ' is-collapsed-dot' : '');
  boxEl.dataset.qaId = qa.id;
  boxEl.title = qa.collapsed ? '点击展开 DeepSeek 问答' : '框选提问区域';
  boxEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (qa.collapsed) {
      qa.collapsed = false;
      boxEl.classList.remove('is-collapsed-dot');
      relayoutAnchors();
      scheduleSaveAnnotations();
    }
  });
  qaBoxEls.set(qa.id, boxEl);
  boxesLayer.appendChild(boxEl);

  // 2. Q&A card
  const card = makeCard(qa.id, '框选问 DeepSeek', 'DeepSeek', 'ai', 'ai-card');
  card.dataset.qaId = qa.id;

  const hd = card.querySelector('.card-hd');
  const backBtn = document.createElement('button');
  backBtn.className = 'card-btn';
  backBtn.textContent = '回原文';
  backBtn.addEventListener('click', () => {
    const bx = parseFloat(boxEl.style.left) || 0;
    const by = parseFloat(boxEl.style.top) || 0;
    frameWorldPoint(bx + qa.boxW / 2, by);
  });
  hd.appendChild(backBtn);

  const minBtn = document.createElement('button');
  minBtn.className = 'card-btn';
  minBtn.textContent = '收起';
  minBtn.addEventListener('click', () => {
    qa.collapsed = true;
    boxEl.classList.add('is-collapsed-dot');
    relayoutAnchors();
    scheduleSaveAnnotations();
  });
  hd.appendChild(minBtn);

  const delBtn = document.createElement('button');
  delBtn.className = 'card-btn';
  delBtn.textContent = '删除';
  delBtn.addEventListener('click', () => {
    state.qa = state.qa.filter((x) => x.id !== qa.id);
    boxEl.remove();
    card.remove();
    qaBoxEls.delete(qa.id);
    qaCardEls.delete(qa.id);
    scheduleEdges();
    scheduleSaveAnnotations();
    updateNotesSummary();
  });
  hd.appendChild(delBtn);

  const bd = card.querySelector('.card-bd');
  const excerptLabel = qa.excerpt
    ? escHtml(qa.excerpt.slice(0, 180) + (qa.excerpt.length > 180 ? '…' : ''))
    : qa.onlyInk
      ? '提示：框内只检测到手写笔迹。DeepSeek 是纯文本模型，暂无法识别涂鸦图形，你可以直接输入问题结合全文提问。'
      : '基于整篇论文上下文自由提问';

  const canHostMsg = Boolean(hostAdapter?.capabilities?.message);
  const canHostCtx = Boolean(hostAdapter?.capabilities?.updateModelContext);
  const hostBarHtml =
    canHostMsg || canHostCtx
      ? `<div class="qa-host-bar">
          ${canHostMsg ? '<button class="qa-host-btn" data-host-act="send" title="免 API Key，直接发给当前对话里的 AI">发给当前对话 AI</button>' : ''}
          ${canHostCtx ? '<button class="qa-host-btn secondary" data-host-act="attach" title="把框选公式附到你下一条对话消息上">附到下条消息</button>' : ''}
        </div>`
      : '';

  bd.innerHTML = `
    <div class="qa-excerpt">${excerptLabel}</div>
    ${hostBarHtml}
    <div class="qa-quick">
      <button data-q="请结合整篇论文的上下文、核心公式与实验，对我选中的这段内容做一次详细透彻的分析，讲清原理、设计动机与关键细节。">详细分析</button>
      <button data-q="请一步步拆解我框出来的公式或逻辑，每个符号讲清物理含义和维度。">拆解公式</button>
      <button data-q="请用大白话讲讲我框出来的这段核心意思，为什么要这样做？">大白话讲讲</button>
      <button data-q="请列出框出内容里所有符号的含义、形状和在机器人里的对应物。">符号和维度</button>
    </div>
    <div class="qa-thread"></div>
    <div class="qa-input-row">
      <textarea rows="1" placeholder="输入你的疑问（Enter 发送，Shift+Enter 换行）…"></textarea>
      <button class="qa-send">发送</button>
    </div>
  `;

  const threadEl = bd.querySelector('.qa-thread');
  const ta = bd.querySelector('textarea');
  const sendBtn = bd.querySelector('.qa-send');

  const renderThread = () => {
    threadEl.innerHTML = qa.messages
      .map((m) => {
        if (m.role === 'user') return `<div class="qa-msg user">${escHtml(m.content)}</div>`;
        if (m.role === 'error') return `<div class="qa-msg error">${escHtml(m.content)}</div>`;
        return `<div class="qa-msg assistant">${renderMarkdownWithMath(m.content)}</div>`;
      })
      .join('');
    threadEl.scrollTop = threadEl.scrollHeight;
  };
  renderThread();

  let streaming = false;
  const askQuestion = async (questionText) => {
    const q = (questionText || '').trim();
    if (!q || streaming) return;

    // Zero-key MCP side-pane routing: send directly to the client conversation AI when no DeepSeek key is set!
    if (hostAdapter?.isMcpApp && hostAdapter?.capabilities?.message && !hasAnyDeepSeekKey()) {
      streaming = true;
      sendBtn.disabled = true;
      ta.value = '';
      qa.messages.push({ role: 'user', content: q });
      const paperName = state.doc
        ? renderInlineText(state.doc.title || state.paperFilename, { html: false })
        : state.activePack?.shortTitle || '当前论文';
      const contextText = [
        `【来自论文白板 · ${paperName}】`,
        qa.excerpt ? `选中/框选内容：\n${qa.excerpt}` : '（针对整篇论文）',
        qa.contextBefore ? `前文邻近段：${qa.contextBefore.slice(0, 300)}` : '',
        qa.contextAfter ? `后文邻近段：${qa.contextAfter.slice(0, 300)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      try {
        await hostAdapter.sendToConversation(`${contextText}\n\n我的问题：${q}`);
        qa.messages.push({ role: 'assistant', content: '已发给当前对话客户端 AI 分析，请查看对话窗口的详细回复。' });
        showToast('已发给当前对话 AI 分析');
        scheduleSaveAnnotations();
        updateNotesSummary();
      } catch (err) {
        qa.messages.push({ role: 'error', content: err?.message || '发送到当前对话失败' });
      } finally {
        renderThread();
        streaming = false;
        sendBtn.disabled = false;
        scheduleEdges();
      }
      return;
    }

    streaming = true;
    sendBtn.disabled = true;
    ta.value = '';

    qa.messages.push({ role: 'user', content: q });
    const assistantMsg = { role: 'assistant', content: '正在思考…' };
    qa.messages.push(assistantMsg);
    renderThread();

    const sysPrompt = buildPaperSystemPrompt(
      state.doc ? state.doc.digest : '',
      state.doc ? state.doc.title || state.paperFilename : state.activePack?.title || ''
    );
    const contextHeader = qa.excerpt
      ? `【用户框选的原文/公式片段】\n${qa.excerpt}` +
        (qa.contextBefore ? `\n\n【前文邻近段】\n${qa.contextBefore.slice(0, 400)}` : '') +
        (qa.contextAfter ? `\n\n【后文邻近段】\n${qa.contextAfter.slice(0, 400)}` : '')
      : '【用户框选了画布空白区域，针对整篇论文提问】';

    const apiMessages = [{ role: 'system', content: sysPrompt }];
    const history = qa.messages.slice(0, -1).filter((m) => m.role === 'user' || m.role === 'assistant');
    history.forEach((m, idx) => {
      if (idx === 0 && m.role === 'user') {
        apiMessages.push({ role: 'user', content: `${contextHeader}\n\n【用户问题】\n${m.content}` });
      } else {
        apiMessages.push({ role: m.role, content: m.content });
      }
    });

    let acc = '';
    try {
      await streamChat({
        messages: apiMessages,
        prefs: state.prefs,
        fetchImpl: hostAdapter?.fetchImpl || globalThis.fetch,
        onDelta: (delta) => {
          acc += delta;
          assistantMsg.content = acc;
          renderThread();
        },
      });
      if (!acc) assistantMsg.content = '（模型未返回内容）';
      renderThread();
      scheduleSaveAnnotations();
      updateNotesSummary();
    } catch (err) {
      assistantMsg.role = 'error';
      assistantMsg.content = err?.message || '请求 DeepSeek 失败，请检查设置与本地 server.py';
      renderThread();
    } finally {
      streaming = false;
      sendBtn.disabled = false;
      scheduleEdges();
    }
  };

  bd.querySelectorAll('[data-host-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.hostAct;
      const typed = ta.value.trim();
      const paperName = state.doc ? state.doc.title || state.paperFilename : state.activePack?.shortTitle || '当前论文';
      const contextText = [
        `【来自论文白板 · ${paperName}】`,
        qa.excerpt ? `框选片段：\n${qa.excerpt}` : '（针对整篇论文）',
        qa.contextBefore ? `前文邻近段：${qa.contextBefore.slice(0, 300)}` : '',
        qa.contextAfter ? `后文邻近段：${qa.contextAfter.slice(0, 300)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      try {
        if (act === 'send' && hostAdapter?.sendToConversation) {
          const question = typed || '请一步步拆解我框出来的这部分公式或段落，每个符号讲清物理含义、形状和直觉。';
          await hostAdapter.sendToConversation(`${contextText}\n\n我的问题：${question}`);
          ta.value = '';
          showToast('已发送到当前对话');
        } else if (act === 'attach' && hostAdapter?.attachToNextMessage) {
          await hostAdapter.attachToNextMessage(contextText);
          showToast('已附到你的下一条对话消息');
        }
      } catch (err) {
        showToast(`发送失败：${err?.message || '宿主不支持此操作'}`);
      }
    });
  });

  bd.querySelectorAll('.qa-quick button').forEach((btn) => {
    btn.addEventListener('click', () => askQuestion(btn.dataset.q));
  });
  sendBtn.addEventListener('click', () => askQuestion(ta.value));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      askQuestion(ta.value);
    }
  });

  qaCardEls.set(qa.id, card);
  cardsLayer.appendChild(card);
}

/* -------------------- Notes & AI Summary Drawer + Markdown Export -------------------- */
function updateNotesSummary() {
  const total = state.notes.length + state.texts.filter((t) => t.text.trim()).length + state.qa.length;
  $('#notesCount').textContent = String(total);

  const listEl = $('#notesList');
  const items = [];

  for (const n of state.notes) {
    items.push({
      t: n.createdAt || 0,
      kind: '摘录笔记',
      quote: n.quote,
      body: n.text || '（空）',
      onClick: () => focusNoteOrCard(noteCardEls.get(n.id), n),
    });
  }
  for (const ft of state.texts) {
    if (!ft.text.trim()) continue;
    items.push({
      t: ft.createdAt || 0,
      kind: '纸面文字批注',
      quote: '',
      body: ft.text,
      onClick: () => focusNoteOrCard(freeTextEls.get(ft.id), ft),
    });
  }
  for (const q of state.qa) {
    const firstQ = q.messages.find((m) => m.role === 'user')?.content || '框选提问';
    const firstA = q.messages.find((m) => m.role === 'assistant')?.content || '（尚未提问）';
    items.push({
      t: q.createdAt || 0,
      kind: 'DeepSeek 框选问答',
      quote: q.excerpt ? q.excerpt.slice(0, 100) : '',
      body: `问：${firstQ}\n答：${firstA.slice(0, 140)}${firstA.length > 140 ? '…' : ''}`,
      onClick: () => {
        if (q.collapsed) {
          q.collapsed = false;
          qaBoxEls.get(q.id)?.classList.remove('is-collapsed-dot');
          relayoutAnchors();
        }
        focusNoteOrCard(qaCardEls.get(q.id), q.cardAnchor);
      },
    });
  }

  items.sort((a, b) => a.t - b.t);
  if (!items.length) {
    listEl.innerHTML = `<p style="font-size:13px;color:var(--mute)">还没有笔记或问答。<br><br>• 选中原文点「记笔记」<br>• 按 <code>A</code> 在任意位置加文字<br>• 按 <code>Q</code> 框选公式或段落问 DeepSeek</p>`;
    return;
  }
  listEl.innerHTML = '';
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'note-list-item';
    row.innerHTML = `<div class="nl-kind">${escHtml(it.kind)}</div>${it.quote ? `<q>${escHtml(it.quote)}</q>` : ''}<div class="nl-body">${escHtml(it.body)}</div>`;
    row.addEventListener('click', () => {
      closeDrawers();
      it.onClick();
    });
    listEl.appendChild(row);
  }
}

function focusNoteOrCard(el, anchor) {
  if (anchor?.sectionId && state.collapsed[anchor.sectionId]) {
    toggleSection(anchor.sectionId, true);
  }
  if (!el) return;
  const x = parseFloat(el.style.left) || 0;
  const y = parseFloat(el.style.top) || 0;
  frameWorldPoint(x + (el.offsetWidth || 300) / 2, y);
  el.classList.add('hi');
  setTimeout(() => el.classList.remove('hi'), 1100);
}

async function copyAllAsMarkdown() {
  const title = state.doc ? renderInlineText(state.doc.title || state.paperFilename, { html: false }) : state.activePack?.shortTitle || '论文';
  const blocks = [`# ${title} 阅读笔记`];

  for (const n of state.notes) {
    blocks.push((n.quote ? `> ${n.quote.replace(/\n/g, ' ')}\n\n` : '') + (n.text || ''));
  }
  for (const ft of state.texts) {
    if (ft.text.trim()) blocks.push(`- 批注：${ft.text.trim()}`);
  }
  for (const q of state.qa) {
    if (!q.messages.length) continue;
    const lines = ['### DeepSeek 框选问答'];
    if (q.excerpt) lines.push(`> ${q.excerpt.replace(/\n/g, ' ').slice(0, 260)}`);
    for (const m of q.messages) {
      if (m.role === 'user') lines.push(`**问：** ${m.content}`);
      else if (m.role === 'assistant') lines.push(`**答：** ${m.content}`);
    }
    blocks.push(lines.join('\n\n'));
  }

  const md = blocks.join('\n\n---\n\n');
  try {
    await navigator.clipboard.writeText(md);
    showToast('已复制全部笔记与问答为 Markdown');
  } catch {
    showToast('浏览器阻止了剪贴板访问，请检查页面权限');
  }
}

/* -------------------- Mode Switching & Ink Sub-Toolbar -------------------- */
function setMode(nextMode) {
  state.mode = nextMode;
  $$('#toolDock .dock-btn').forEach((b) => b.classList.toggle('on', b.dataset.mode === nextMode));
  vp.classList.remove('mode-read', 'mode-draw', 'mode-text', 'mode-ask', 'ink-eraser');
  vp.classList.add(`mode-${nextMode}`);
  if (nextMode === 'draw' && state.inkTool === 'eraser') vp.classList.add('ink-eraser');
  inkBar.hidden = nextMode !== 'draw';
  if (nextMode !== 'read') selBar.hidden = true;
}

function renderInkSwatches() {
  const colors = state.inkTool === 'highlighter' ? HI_COLORS : PEN_COLORS;
  const active = state.inkTool === 'highlighter' ? state.hiColor : state.penColor;
  const box = $('#inkSwatches');
  box.innerHTML = colors
    .map((c) => `<button class="swatch ${c === active ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="颜色 ${c}"></button>`)
    .join('');
  box.querySelectorAll('.swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.inkTool === 'highlighter') state.hiColor = btn.dataset.color;
      else state.penColor = btn.dataset.color;
      renderInkSwatches();
    });
  });
}

/* -------------------- Pointer Interactions: Pan/Zoom, Ink, Box-Select, Text, Drag -------------------- */
const activePointers = new Map();
let panSession = null;
let pinchSession = null;
let drawSession = null;
let boxSession = null;

vp.addEventListener('pointerdown', (e) => {
  // Ignore UI floating pills/drawers/modals
  if (e.target.closest('.float-pill, .drawer, .modal-backdrop, #toast')) return;

  // Multi-touch tracking for pinch-zoom & 2-finger pan
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  if (activePointers.size === 2) {
    // Cancel any accidental single-finger draw/box session when 2nd finger lands
    if (drawSession) {
      overlayLayer.innerHTML = '';
      drawSession = null;
    }
    if (boxSession) {
      overlayLayer.innerHTML = '';
      boxSession = null;
    }
    const [a, b] = [...activePointers.values()];
    pinchSession = {
      d: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      k: state.view.k,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      vx: state.view.x,
      vy: state.view.y,
    };
    panSession = null;
    return;
  }

  // Space-drag OR middle-click pans in ANY mode
  if (state.spaceDown || e.button === 1) {
    e.preventDefault();
    startPan(e);
    return;
  }
  if (e.button > 0) return;

  // Formula click/drag-pull works in Read mode (and on .fa triggers)
  const faEl = e.target.closest('.fa');
  if (faEl && state.mode === 'read' && !(state.prefs.penDirectDraw && e.pointerType === 'pen')) {
    startFormulaPull(e, faEl);
    return;
  }

  // Card header drag in Read mode
  const cardHd = e.target.closest('.card-hd');
  if (cardHd && !e.target.closest('button') && state.mode === 'read') {
    startCardDrag(e, cardHd.parentElement);
    return;
  }

  // Direct pen handwriting (Apple Pencil / stylus) when penDirectDraw is enabled, or Draw mode P
  const isPenDirect = state.prefs.penDirectDraw && e.pointerType === 'pen' && !e.target.closest('button, input, textarea, select, .card');
  if (state.mode === 'draw' || isPenDirect) {
    // On touch devices in Draw mode, single finger draws ONLY if user selected Draw mode (and not 2-finger)
    if (e.target.closest('.card, button, input, textarea, .sec-toggle, .u-flip')) return;
    e.preventDefault();
    startDraw(e);
    return;
  }

  // Free Text mode (A): single click places lightweight text anywhere outside interactive controls
  if (state.mode === 'text') {
    if (e.target.closest('.free-text, .card, button, input, textarea')) return;
    e.preventDefault();
    const w = clientToWorld(e.clientX, e.clientY);
    createFreeText(w.x, w.y);
    return;
  }

  // Box-Select Ask AI mode (Q): drag marquee anywhere (including over derivation step cards), excluding interactive AI/note cards & controls
  if (state.mode === 'ask') {
    if (e.target.closest('.ai-card, .note-card, button, input, textarea')) return;
    e.preventDefault();
    startBoxSelect(e);
    return;
  }

  // Default Read mode: drag blank canvas (or touch drag outside text selection) to pan
  if (!e.target.closest('#paper, .card, .free-text, .qa-box')) {
    e.preventDefault();
    startPan(e);
  }
});

vp.addEventListener('pointermove', (e) => {
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  }

  if (pinchSession && activePointers.size === 2) {
    const [a, b] = [...activePointers.values()];
    const r = vp.getBoundingClientRect();
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const k = Math.max(0.25, Math.min(2.5, (pinchSession.k * dist) / pinchSession.d));
    const anchorScreenX = pinchSession.midX - r.left;
    const anchorScreenY = pinchSession.midY - r.top;
    const worldMidX = (anchorScreenX - pinchSession.vx) / pinchSession.k;
    const worldMidY = (anchorScreenY - pinchSession.vy) / pinchSession.k;
    state.view.k = k;
    state.view.x = midX - r.left - worldMidX * k;
    state.view.y = midY - r.top - worldMidY * k;
    applyView();
    return;
  }

  if (panSession && panSession.pid === e.pointerId) {
    state.view.x = panSession.vx + (e.clientX - panSession.x);
    state.view.y = panSession.vy + (e.clientY - panSession.y);
    applyView();
    return;
  }

  if (drawSession && drawSession.pid === e.pointerId) {
    continueDraw(e);
    return;
  }

  if (boxSession && boxSession.pid === e.pointerId) {
    continueBoxSelect(e);
  }
});

function endPointer(e) {
  activePointers.delete(e.pointerId);
  if (activePointers.size < 2) pinchSession = null;

  if (panSession && panSession.pid === e.pointerId) {
    panSession = null;
    vp.classList.remove('is-panning');
  }
  if (drawSession && drawSession.pid === e.pointerId) {
    finishDraw();
  }
  if (boxSession && boxSession.pid === e.pointerId) {
    finishBoxSelect();
  }
}

vp.addEventListener('pointerup', endPointer);
vp.addEventListener('pointercancel', endPointer);

function startPan(e) {
  vp.setPointerCapture(e.pointerId);
  panSession = { pid: e.pointerId, x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y };
  vp.classList.add('is-panning');
}

function startDraw(e) {
  vp.setPointerCapture(e.pointerId);
  const layout = measureLayout();
  const pt = clientToWorld(e.clientX, e.clientY);
  if (state.inkTool === 'eraser') {
    drawSession = { pid: e.pointerId, tool: 'eraser', layout, erased: false };
    const hit = inkStore.eraseAt(pt, 12 / state.view.k, layout);
    if (hit.length) {
      drawSession.erased = true;
      renderInkLayer(inkLayer, inkStore, layout);
    }
    return;
  }
  const color = state.inkTool === 'highlighter' ? state.hiColor : state.penColor;
  const width = state.inkTool === 'highlighter' ? 18 : state.penWidth;
  drawSession = {
    pid: e.pointerId,
    tool: state.inkTool,
    color,
    width,
    layout,
    points: [{ x: pt.x, y: pt.y, p: e.pressure || 0.5 }],
  };
  renderLiveStroke();
}

function continueDraw(e) {
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
  if (drawSession.tool === 'eraser') {
    for (const ev of events) {
      const pt = clientToWorld(ev.clientX, ev.clientY);
      const hit = inkStore.eraseAt(pt, 12 / state.view.k, drawSession.layout);
      if (hit.length) {
        drawSession.erased = true;
        renderInkLayer(inkLayer, inkStore, drawSession.layout);
      }
    }
    return;
  }
  for (const ev of events) {
    const pt = clientToWorld(ev.clientX, ev.clientY);
    const prev = drawSession.points[drawSession.points.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 1.5) {
      drawSession.points.push({ x: pt.x, y: pt.y, p: ev.pressure || 0.5 });
    }
  }
  renderLiveStroke();
}

function renderLiveStroke() {
  if (!drawSession || drawSession.tool === 'eraser') return;
  const d = smoothPointsToPath(drawSession.points);
  const op = drawSession.tool === 'highlighter' ? 0.42 : 1;
  overlayLayer.innerHTML = `<path d="${d}" fill="none" stroke="${drawSession.color}" stroke-width="${drawSession.width}" opacity="${op}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
}

function finishDraw() {
  const ds = drawSession;
  drawSession = null;
  overlayLayer.innerHTML = '';
  if (!ds) return;
  if (ds.tool === 'eraser') {
    if (ds.erased) {
      relayoutAnchors();
      scheduleSaveAnnotations();
    }
    return;
  }
  if (!ds.points.length) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of ds.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const bbox = { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  const anchor = classifyAnchor(bbox, ds.layout);
  const relPts = ds.points.map((pt) => ({
    x: Math.round((pt.x - minX) * 10) / 10,
    y: Math.round((pt.y - minY) * 10) / 10,
    p: pt.p,
  }));

  inkStore.addStroke({
    id: 'st-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    tool: ds.tool,
    color: ds.color,
    width: ds.width,
    ...anchor,
    points: relPts,
    d: smoothPointsToPath(relPts),
  });
  relayoutAnchors();
  scheduleSaveAnnotations();
}

function startBoxSelect(e) {
  vp.setPointerCapture(e.pointerId);
  const p = clientToWorld(e.clientX, e.clientY);
  boxSession = { pid: e.pointerId, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
}

function continueBoxSelect(e) {
  const p = clientToWorld(e.clientX, e.clientY);
  boxSession.x1 = p.x;
  boxSession.y1 = p.y;
  const x = Math.min(boxSession.x0, boxSession.x1);
  const y = Math.min(boxSession.y0, boxSession.y1);
  const w = Math.abs(boxSession.x1 - boxSession.x0);
  const h = Math.abs(boxSession.y1 - boxSession.y0);
  overlayLayer.innerHTML = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="rgba(37,99,235,0.08)" stroke="#2563eb" stroke-width="1.6" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>`;
}

function finishBoxSelect() {
  const bs = boxSession;
  boxSession = null;
  overlayLayer.innerHTML = '';
  if (!bs) return;
  const x = Math.min(bs.x0, bs.x1);
  const y = Math.min(bs.y0, bs.y1);
  const w = Math.abs(bs.x1 - bs.x0);
  const h = Math.abs(bs.y1 - bs.y0);
  if (w < 16 || h < 12) return;
  createBoxQa({ x, y, w, h });
}

function startFormulaPull(e, faEl) {
  e.preventDefault();
  e.stopPropagation();
  const chainId = faEl.dataset.f;
  const sx = e.clientX;
  const sy = e.clientY;
  let moved = false;
  let endWorld = null;
  faEl.setPointerCapture(e.pointerId);

  const onMove = (ev) => {
    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) moved = true;
    if (!moved) return;
    endWorld = clientToWorld(ev.clientX, ev.clientY);
    const fr = getElementWorldRect(faEl);
    const x1 = endWorld.x < fr.x ? fr.x : fr.x + fr.w;
    const y1 = fr.y + fr.h / 2;
    const mx = (x1 + endWorld.x) / 2;
    overlayLayer.innerHTML = `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${endWorld.y} ${endWorld.x} ${endWorld.y}" fill="none" stroke="#e11d48" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/><circle cx="${endWorld.x}" cy="${endWorld.y}" r="5.5" fill="#e11d48"/>`;
  };
  const onUp = () => {
    faEl.removeEventListener('pointermove', onMove);
    faEl.removeEventListener('pointerup', onUp);
    faEl.removeEventListener('pointercancel', onUp);
    overlayLayer.innerHTML = '';
    if (!moved) {
      openChain(chainId, null, { sourceFaEl: faEl });
      return;
    }
    if (!endWorld) return;
    // Ignore drop back inside paper body
    if (endWorld.x > paperEl.offsetLeft - 8 && endWorld.x < paperEl.offsetLeft + PAPER_WIDTH + 8) {
      openChain(chainId, null, { sourceFaEl: faEl });
      return;
    }
    openChain(chainId, endWorld, { sourceFaEl: faEl });
  };
  faEl.addEventListener('pointermove', onMove);
  faEl.addEventListener('pointerup', onUp);
  faEl.addEventListener('pointercancel', onUp);
}

function startCardDrag(e, cardEl) {
  e.preventDefault();
  e.stopPropagation();
  const hd = cardEl.querySelector('.card-hd');
  hd.setPointerCapture(e.pointerId);

  const isChainFirst = cardEl.dataset.chainFirst === '1';
  const chainId = cardEl.dataset.chain;
  let group = [cardEl];
  if (isChainFirst && chainId && state.activePack) {
    const ch = state.activePack.chains.find((c) => c.id === chainId);
    if (ch) {
      group = getChainCardIds(ch)
        .map((id) => chainCardEls.get(id))
        .filter((el) => el && el.style.display !== 'none');
    }
  }

  const start = {
    x: e.clientX,
    y: e.clientY,
    pos: group.map((g) => [parseFloat(g.style.left) || 0, parseFloat(g.style.top) || 0]),
  };

  const onMove = (ev) => {
    const dx = (ev.clientX - start.x) / state.view.k;
    const dy = (ev.clientY - start.y) / state.view.k;
    group.forEach((g, idx) => {
      g.style.left = `${Math.round(start.pos[idx][0] + dx)}px`;
      g.style.top = `${Math.round(start.pos[idx][1] + dy)}px`;
    });
    scheduleEdges();
  };

  const onUp = () => {
    hd.removeEventListener('pointermove', onMove);
    hd.removeEventListener('pointerup', onUp);
    hd.removeEventListener('pointercancel', onUp);
    const layout = measureLayout();
    const nx = parseFloat(cardEl.style.left) || 0;
    const ny = parseFloat(cardEl.style.top) || 0;

    const updateAnchorOffset = (anchorObj) => {
      if (anchorObj && anchorObj.anchorType === 'section' && anchorObj.sectionId) {
        const uInfo = anchorObj.unitId ? layout.units.get(anchorObj.unitId) : null;
        if (uInfo) {
          anchorObj.dx = Math.round(nx - uInfo.left);
          anchorObj.dy = Math.round(ny - uInfo.top);
          return;
        }
        const sec = layout.sections.get(anchorObj.sectionId);
        anchorObj.dx = Math.round(nx - layout.paperLeft);
        anchorObj.dy = Math.round(ny - (sec ? sec.top : 0));
      } else if (anchorObj) {
        anchorObj.x = Math.round(nx);
        anchorObj.y = Math.round(ny);
      }
    };

    if (chainId) {
      const curAnchor = state.chainAnchors[chainId];
      if (isChainFirst) {
        if (curAnchor) updateAnchorOffset(curAnchor);
        else state.chainAnchors[chainId] = { anchorType: 'world', x: Math.round(nx), y: Math.round(ny), lang: 'both' };
      } else if (curAnchor) {
        const base = resolveAnchoredPos(curAnchor, layout);
        state.chainCustomPos[cardEl.id] = { dx: Math.round(nx - base.x), dy: Math.round(ny - base.y) };
      }
    } else if (cardEl.dataset.noteId) {
      const note = state.notes.find((z) => z.id === cardEl.dataset.noteId);
      if (note) updateAnchorOffset(note);
    } else if (cardEl.dataset.qaId) {
      const qa = state.qa.find((z) => z.id === cardEl.dataset.qaId);
      if (qa) updateAnchorOffset(qa.cardAnchor);
    }
    scheduleSaveAnnotations();
  };

  hd.addEventListener('pointermove', onMove);
  hd.addEventListener('pointerup', onUp);
  hd.addEventListener('pointercancel', onUp);
}

// Smooth wheel pan & Ctrl+wheel zoom
vp.addEventListener(
  'wheel',
  (e) => {
    const innerScroll = e.target.closest('.qa-thread, .drawer-bd, textarea, .note-card blockquote');
    if (innerScroll && !e.ctrlKey && !e.metaKey) {
      const can =
        e.deltaY < 0
          ? innerScroll.scrollTop > 0
          : innerScroll.scrollTop + innerScroll.clientHeight < innerScroll.scrollHeight - 1;
      if (can) return;
    }
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomAt(state.view.k * Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top);
    } else {
      state.view.x -= e.deltaX;
      state.view.y -= e.deltaY;
      applyView();
    }
  },
  { passive: false }
);

/* -------------------- Paper Hover, Flip & Selection Quick Bar -------------------- */
paperEl.addEventListener('mouseover', (e) => {
  const u = e.target.closest('.u[data-id]');
  if (u) state.hoverUnitId = u.dataset.id;
});

paperEl.addEventListener('click', (e) => {
  const flipBtn = e.target.closest('.u-flip');
  if (flipBtn) {
    const u = flipBtn.closest('.u[data-id]');
    if (u) flipUnit(u.dataset.id);
  }
});

function describeSelectionSource(el) {
  if (!el) return '论文正文';
  if (el.closest('.overview-card')) return '30 秒速览';
  if (el.closest('.sec-summary')) return '章节中文摘要';
  if (el.closest('.qa-grid, .qa-item')) return '实验结论速览';
  if (el.closest('.pack-footer-cards, .pack-extra')) return '速查与对比表';
  if (el.closest('.ai-card .qa-msg')) return 'AI 历史回答';
  if (el.closest('.note-card')) return '阅读笔记';
  const stepCard = el.closest('.step-card');
  if (stepCard) {
    const h3 = stepCard.querySelector('.card-hd h3')?.textContent?.trim();
    return h3 ? `公式推导卡 · ${h3}` : '公式推导卡';
  }
  if (el.closest('.paper-head')) return '论文标题与导语';
  if (el.closest('.sec-title')) return '章节标题';
  return '论文正文';
}

function nodeToElement(node) {
  if (!node) return null;
  return node.nodeType === 1 ? node : node.parentElement;
}

function updateSelectionBar() {
  if (state.mode !== 'read') {
    selBar.hidden = true;
    return;
  }
  const s = window.getSelection();
  if (!s || !s.rangeCount || s.isCollapsed) {
    selBar.hidden = true;
    activeSelInfo = null;
    return;
  }
  const range = s.getRangeAt(0);
  const startEl = nodeToElement(range.startContainer);
  const endEl = nodeToElement(range.endContainer);
  const commonEl = nodeToElement(range.commonAncestorContainer);

  // Ignore selections inside inputs, floating pills, drawers, or modals
  const blockedSel = 'input, textarea, select, [contenteditable="true"], #selBar, #toolDock, .top-pill, .drawer, .modal-backdrop';
  if (startEl?.closest(blockedSel) && endEl?.closest(blockedSel)) {
    selBar.hidden = true;
    activeSelInfo = null;
    return;
  }

  const anchorEl =
    startEl?.closest('#paper, .step-card, .ai-card .qa-msg, .note-card blockquote') ||
    endEl?.closest('#paper, .step-card, .ai-card .qa-msg, .note-card blockquote') ||
    commonEl?.closest('#paper, .step-card, .ai-card .qa-msg, .note-card blockquote');
  if (!anchorEl) {
    selBar.hidden = true;
    activeSelInfo = null;
    return;
  }

  const text = s.toString().trim();
  if (!text) {
    selBar.hidden = true;
    return;
  }
  let rc = range.getBoundingClientRect();
  if (rc.width === 0 && rc.height === 0) {
    const rects = range.getClientRects();
    if (rects.length) rc = rects[0];
  }
  const uEl = startEl?.closest('#paper .u[data-id]') || endEl?.closest('#paper .u[data-id]') || commonEl?.closest('#paper .u[data-id]');
  activeSelInfo = {
    text: text.slice(0, 900),
    unitId: uEl ? uEl.dataset.id : null,
    sourceLabel: describeSelectionSource(startEl || commonEl),
    clientRect: rc,
  };

  const hasHostMsg = Boolean(hostAdapter?.capabilities?.message);
  $('#selHostSep').hidden = !hasHostMsg;
  $('#selHostAskBtn').hidden = !hasHostMsg;
  $('#selAskBtn').textContent = hasHostMsg ? '开问答卡' : 'AI 详细分析';
  $('#selAskBtn').classList.toggle('accent-ai', !hasHostMsg);

  // Measure real width after unhiding so narrow side-panes never clip the bar
  selBar.hidden = false;
  const barW = selBar.offsetWidth || (hasHostMsg ? 260 : 185);
  const left = Math.max(8, Math.min(window.innerWidth - barW - 8, rc.left + rc.width / 2 - barW / 2));
  const top = rc.top - 48 >= 56 ? rc.top - 46 : Math.min(window.innerHeight - 108, rc.bottom + 8);
  selBar.style.left = `${Math.round(left)}px`;
  selBar.style.top = `${Math.round(Math.max(54, top))}px`;
}

document.addEventListener('selectionchange', updateSelectionBar);
document.addEventListener('pointerup', () => setTimeout(updateSelectionBar, 0));
document.addEventListener('keyup', (e) => {
  if (e.shiftKey || e.key.startsWith('Arrow')) setTimeout(updateSelectionBar, 0);
});

selBar.addEventListener('pointerdown', (e) => e.preventDefault());
$('#selNoteBtn').addEventListener('click', () => {
  if (!activeSelInfo) return;
  createExcerptNote(activeSelInfo.text, activeSelInfo.unitId, activeSelInfo.clientRect);
  selBar.hidden = true;
  window.getSelection()?.removeAllRanges();
});
$('#selHostAskBtn').addEventListener('click', async () => {
  if (!activeSelInfo || !hostAdapter?.sendToConversation) return;
  const paperName = state.doc
    ? renderInlineText(state.doc.title || state.paperFilename, { html: false })
    : state.activePack?.shortTitle || '当前论文';
  const snippet = activeSelInfo.text;
  const sourceLabel = activeSelInfo.sourceLabel || '论文正文';
  selBar.hidden = true;
  window.getSelection()?.removeAllRanges();
  try {
    await hostAdapter.sendToConversation(
      `【来自论文白板 · ${paperName} · ${sourceLabel}】\n我选中了这段内容：\n${snippet}\n\n请结合这篇论文的完整原文、核心架构、相关公式和实验结果，对我选中的这段做一次透彻的详细分析（讲清背后原理、为什么这样设计、对应论文哪一节/公式、以及容易误解的细节）。`
    );
    showToast('已发给当前对话 AI 详细分析');
  } catch (err) {
    showToast(`发送失败：${err?.message || '当前视图不支持对话消息'}`);
  }
});
$('#selAskBtn').addEventListener('click', () => {
  if (!activeSelInfo) return;
  const { text, unitId, sourceLabel, clientRect } = activeSelInfo;
  const p1 = clientToWorld(clientRect.left, clientRect.top);
  const p2 = clientToWorld(clientRect.right, clientRect.bottom);
  const rect = {
    x: p1.x - 4,
    y: p1.y - 4,
    w: Math.max(40, p2.x - p1.x + 8),
    h: Math.max(24, p2.y - p1.y + 8),
  };
  const labeledExcerpt = sourceLabel && sourceLabel !== '论文正文' ? `[${sourceLabel}]\n${text}` : text;
  createBoxQa(rect, {
    hasText: true,
    onlyInk: false,
    excerpt: labeledExcerpt,
    unitIds: unitId ? [unitId] : [],
    contextBefore: '',
    contextAfter: '',
  });
  selBar.hidden = true;
  window.getSelection()?.removeAllRanges();
});

/* -------------------- Loading .tex Files & State Hydrating -------------------- */
function clearDynamicCanvasNodes() {
  chainCardEls.forEach((el) => el.remove());
  chainCardEls.clear();
  freeTextEls.forEach((el) => el.remove());
  freeTextEls.clear();
  noteCardEls.forEach((el) => el.remove());
  noteCardEls.clear();
  qaBoxEls.forEach((el) => el.remove());
  qaBoxEls.clear();
  qaCardEls.forEach((el) => el.remove());
  qaCardEls.clear();
  state.openChains.clear();
  state.chainAnchors = {};
  state.chainSourceRef = {};
  state.chainCustomPos = {};
  state.texts = [];
  state.notes = [];
  state.qa = [];
  inkStore.load([]);
}

async function hydrateAnnotationsForKey(key) {
  const ann = await storage.getAnnotations(key);
  inkStore.load(ann.strokes || []);
  state.texts = ann.texts || [];
  state.notes = ann.notes || [];
  state.qa = ann.qa || [];
  state.chainAnchors = ann.chainAnchors || {};
  state.chainSourceRef = ann.chainSourceRef || {};
  state.chainCustomPos = ann.chainCustomPos || {};

  state.texts.forEach(mountFreeText);
  state.notes.forEach(mountNoteCard);
  state.qa.forEach(mountQa);

  if (state.activePack) {
    for (const cid of ann.openChains || []) {
      openChain(cid, null, { silent: true, preserveAnchor: true });
    }
  }
  relayoutAnchors();
  updateNotesSummary();
}

async function loadTexSource(src, filename = 'paper.tex', opts = {}) {
  if (!/\\begin\{document\}|\\section/.test(src)) {
    showToast('这看起来不是合法的 LaTeX 源码文件');
    return;
  }

  // Flush any pending annotation save for the previous paper & cancel in-flight translations
  flushSaveAnnotations();
  state.loadToken++;
  if (state.translateAbort) state.translateAbort.abort();
  state.translating = false;
  state.pendingTranslate = [];
  setTranslateBanner(null);

  clearDynamicCanvasNodes();
  const doc = parseTex(src);
  const matchedPack = matchPackForTex(src);

  state.paperSrc = src;
  state.paperHash = doc.hash;
  state.paperFilename = filename;
  state.doc = doc;
  state.activePack = matchedPack; // cleanly drops PI05_PACK if non-pi05 .tex!
  state.lang = 'en';
  state.flips.clear();
  $('#langBtn').classList.remove('on');
  $('#langLabel').textContent = '原文 ⇄ 中文';

  const savedPaper = await storage.getPaper(doc.hash);
  state.collapsed = savedPaper && savedPaper.collapsed ? { ...savedPaper.collapsed } : {};
  state.translations = await storage.getTranslations(doc.hash);

  savePaperMeta();
  storage.setLastPaperHash(doc.hash);

  renderPaper();
  await hydrateAnnotationsForKey(doc.hash);
  resetView(false);

  if (!opts.silent) {
    showToast(matchedPack ? `已载入 ${filename}（已匹配 ${matchedPack.shortTitle} 推导包）` : `已载入 ${filename}（通用白纸模式）`);
  }
}

function handleDroppedFiles(fileList) {
  const file = fileList && fileList[0];
  if (!file) return;
  file.text().then((text) => loadTexSource(text, file.name));
}

vp.addEventListener('dragover', (e) => e.preventDefault());
vp.addEventListener('drop', (e) => {
  e.preventDefault();
  handleDroppedFiles(e.dataTransfer.files);
});

$('#loadBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', (e) => {
  handleDroppedFiles(e.target.files);
  e.target.value = '';
});

/* -------------------- Drawers, Settings Modal & Shortcuts -------------------- */
function closeDrawers() {
  $('#outlineDrawer').classList.remove('open');
  $('#notesDrawer').classList.remove('open');
}

$('#outlineBtn').addEventListener('click', () => {
  const open = $('#outlineDrawer').classList.contains('open');
  closeDrawers();
  if (!open) {
    renderOutlineDrawer();
    $('#outlineDrawer').classList.add('open');
  }
});

$('#notesBtn').addEventListener('click', () => {
  const open = $('#notesDrawer').classList.contains('open');
  closeDrawers();
  if (!open) {
    updateNotesSummary();
    $('#notesDrawer').classList.add('open');
  }
});

$$('[data-close-drawer]').forEach((btn) => {
  btn.addEventListener('click', () => $(`#${btn.dataset.closeDrawer}`).classList.remove('open'));
});

$('#copyMdBtn').addEventListener('click', copyAllAsMarkdown);
$('#langBtn').addEventListener('click', toggleGlobalLang);

$('#expandAllSecBtn').addEventListener('click', () => {
  if (!state.doc) return;
  state.doc.sections.forEach((s) => { state.collapsed[s.id] = false; });
  paperEl.querySelectorAll('.sec').forEach((el) => {
    el.classList.remove('is-collapsed');
    const b = el.querySelector('.sec-toggle');
    if (b) b.textContent = '收起';
  });
  savePaperMeta();
  renderOutlineDrawer();
  relayoutAnchors();
});

$('#collapseDefaultSecBtn').addEventListener('click', () => {
  if (!state.doc) return;
  state.doc.sections.forEach((s) => { state.collapsed[s.id] = s.defaultCollapsed; });
  paperEl.querySelectorAll('.sec[data-sec-id]').forEach((el) => {
    const col = !!state.collapsed[el.dataset.secId];
    el.classList.toggle('is-collapsed', col);
    const b = el.querySelector('.sec-toggle');
    if (b) b.textContent = col ? '展开原文' : '收起';
  });
  savePaperMeta();
  renderOutlineDrawer();
  relayoutAnchors();
});

$('#translateAllBtn').addEventListener('click', () => {
  if (!state.doc) {
    showToast('请先载入 .tex 原文');
    return;
  }
  closeDrawers();
  runTranslateUnits(state.doc.units.filter((u) => !state.translations[u.id]));
});

// Dock mode & zoom buttons
$$('#toolDock .dock-btn').forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});
$('#zoomInBtn').addEventListener('click', () => {
  const r = vp.getBoundingClientRect();
  zoomAt(state.view.k * 1.18, r.width / 2, r.height / 2);
});
$('#zoomOutBtn').addEventListener('click', () => {
  const r = vp.getBoundingClientRect();
  zoomAt(state.view.k / 1.18, r.width / 2, r.height / 2);
});
$('#zoomResetBtn').addEventListener('click', () => resetView(true));

// Ink sub-bar
$$('#inkToolGroup .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.inkTool = btn.dataset.inkTool;
    $$('#inkToolGroup .seg-btn').forEach((b) => b.classList.toggle('on', b === btn));
    vp.classList.toggle('ink-eraser', state.inkTool === 'eraser');
    renderInkSwatches();
  });
});
$$('#inkSizes .size-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.penWidth = parseFloat(btn.dataset.size) || 2.8;
    $$('#inkSizes .size-btn').forEach((b) => b.classList.toggle('on', b === btn));
  });
});
$('#undoBtn').addEventListener('click', () => {
  if (inkStore.undo(measureLayout())) {
    relayoutAnchors();
    scheduleSaveAnnotations();
  }
});
$('#redoBtn').addEventListener('click', () => {
  if (inkStore.redo(measureLayout())) {
    relayoutAnchors();
    scheduleSaveAnnotations();
  }
});

// Settings modal
async function refreshHealthBanner() {
  const h = await checkServerHealth('/api/health', hostAdapter?.fetchImpl || globalThis.fetch);
  state.serverHealth = h;
  const dot = $('#apiDot');
  const banner = $('#proxyStatusBanner');
  const hasAnyKey = Boolean(h.hasServerKey || (state.prefs.apiKey || '').trim() || state.prefs.hasSavedKey);

  dot.classList.remove('ready', 'warn');
  if (hostAdapter?.isMcpApp) {
    dot.classList.add(hasAnyKey || hostAdapter?.capabilities?.message ? 'ready' : 'warn');
    banner.className = hasAnyKey || hostAdapter?.capabilities?.message ? 'proxy-status ok' : 'proxy-status warn';
    banner.textContent = hasAnyKey
      ? 'MCP 侧栏/插件模式已连接 · 客户端 AI 与 DeepSeek 均就绪（可在下方切换翻译引擎）'
      : hostAdapter?.capabilities?.message
        ? 'MCP 侧栏模式已连接 · 划选追问、框选问答与 T/F 中英互译均直接用当前对话 AI（免 Key）'
        : 'MCP 全屏模式已连接（无绑定对话）· 切回对话右侧栏「论文白板」可免 Key 用客户端 AI，或在此填 DeepSeek Key';
    return;
  }
  if (!h.proxyAvailable) {
    dot.classList.add('warn');
    banner.className = 'proxy-status warn';
    banner.textContent = '未检测到本地 /api/chat 代理：请用 python server.py 启动（而不是 python -m http.server），以支持 DeepSeek 问答与翻译。';
  } else if (hasAnyKey) {
    dot.classList.add('ready');
    banner.className = 'proxy-status ok';
    banner.textContent = h.hasServerKey
      ? '代理已连接 · 已检测到服务端 DEEPSEEK_API_KEY（可直接问答与翻译）'
      : '代理已连接 · 将使用你填写的本地 API Key';
  } else {
    dot.classList.add('warn');
    banner.className = 'proxy-status warn';
    banner.textContent = '代理已连接 · 尚未填写 DeepSeek API Key，填写后即可框选提问与翻译。';
  }
}

function openSettingsModal() {
  $('#cfgApiKey').value = state.prefs.apiKey || '';
  $('#cfgApiKey').placeholder = state.prefs.hasSavedKey
    ? '已保存本机 Key（留空保持不变，输入新值可覆盖）'
    : 'sk-...（若服务端已配置 .env 可留空）';
  const clearBtn = $('#clearApiKeyBtn');
  if (clearBtn) clearBtn.hidden = !Boolean(state.prefs.hasSavedKey || (state.prefs.apiKey || '').trim());
  const tpField = $('#translateProviderField');
  const tpSel = $('#cfgTranslateProvider');
  if (tpField && tpSel) {
    tpField.hidden = !Boolean(hostAdapter?.isMcpApp && hostAdapter?.capabilities?.message);
    tpSel.value = state.prefs.translateProvider || 'auto';
  }
  $('#cfgModel').value = state.prefs.model || 'deepseek-chat';
  $('#cfgApiBase').value = state.prefs.apiBase || '';
  $('#cfgPenDirect').checked = state.prefs.penDirectDraw !== false;
  $('#settingsModal').hidden = false;
  refreshHealthBanner();
}

$('#settingsBtn').addEventListener('click', openSettingsModal);
$('#closeSettingsBtn').addEventListener('click', () => { $('#settingsModal').hidden = true; });
$('#settingsModal').addEventListener('click', (e) => {
  if (e.target.id === 'settingsModal') $('#settingsModal').hidden = true;
});
$('#resetViewBtn').addEventListener('click', () => {
  $('#settingsModal').hidden = true;
  resetView(true);
});
$('#clearApiKeyBtn')?.addEventListener('click', () => {
  state.prefs = storage.savePrefs({ apiKey: '', clearApiKey: true });
  $('#cfgApiKey').value = '';
  $('#cfgApiKey').placeholder = 'sk-...（若服务端已配置 .env 可留空）';
  $('#clearApiKeyBtn').hidden = true;
  refreshHealthBanner();
  showToast('已清除本机保存的 API Key');
});
$('#saveSettingsBtn').addEventListener('click', () => {
  const apiKey = $('#cfgApiKey').value.trim();
  const apiBase = $('#cfgApiBase').value.trim();
  if (apiBase && !apiKey && !state.prefs.hasSavedKey) {
    showToast('填写自定义 Base URL 时必须同时填写你自己的 API Key');
    return;
  }
  const patch = {
    apiBase,
    model: $('#cfgModel').value,
    penDirectDraw: $('#cfgPenDirect').checked,
  };
  const tpSel = $('#cfgTranslateProvider');
  if (tpSel && hostAdapter?.isMcpApp) patch.translateProvider = tpSel.value;
  if (apiKey) patch.apiKey = apiKey;
  else if (!hostAdapter?.isMcpApp) patch.apiKey = '';
  state.prefs = storage.savePrefs(patch);
  $('#settingsModal').hidden = true;
  refreshHealthBanner();
  showToast('设置已保存到本机');
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('input, textarea, [contenteditable="true"]')) {
    if (!state.spaceDown) {
      state.spaceDown = true;
      vp.classList.add('mode-pan');
    }
    e.preventDefault();
    return;
  }

  // Undo / Redo for ink
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea, [contenteditable="true"]')) {
    e.preventDefault();
    const changed = e.shiftKey ? inkStore.redo(measureLayout()) : inkStore.undo(measureLayout());
    if (changed) {
      relayoutAnchors();
      scheduleSaveAnnotations();
    }
    return;
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;

  const k = e.key.toLowerCase();
  if (k === 'v') setMode('read');
  else if (k === 'p') setMode('draw');
  else if (k === 'a') setMode('text');
  else if (k === 'q') setMode('ask');
  else if (k === 't') {
    e.preventDefault();
    toggleGlobalLang();
  } else if (k === 'f' && state.hoverUnitId) {
    e.preventDefault();
    flipUnit(state.hoverUnitId);
  } else if (k === 'escape') {
    closeDrawers();
    $('#settingsModal').hidden = true;
    setMode('read');
  }
});

document.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    state.spaceDown = false;
    vp.classList.remove('mode-pan');
  }
});

window.addEventListener('blur', () => {
  state.spaceDown = false;
  vp.classList.remove('mode-pan');
});

window.addEventListener('pagehide', flushSaveAnnotations);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSaveAnnotations();
});

window.addEventListener('resize', () => {
  relayoutAnchors();
});

/* -------------------- Boot -------------------- */
async function boot() {
  renderInkSwatches();
  setMode('read');

  const lastHash = storage.getLastPaperHash();
  if (lastHash) {
    const saved = await storage.getPaper(lastHash);
    if (saved && saved.src) {
      await loadTexSource(saved.src, saved.filename || 'main.tex', { silent: true });
      refreshHealthBanner();
      return;
    }
  }

  // Default pack-only landing mode
  renderPaper();
  await hydrateAnnotationsForKey(currentPersistKey());
  resetView(false);
  refreshHealthBanner();
}

// Read-only diagnostic hook for browser verification
window.__PAPER_CANVAS__ = {
  getState: () => ({
    mode: state.mode,
    view: { ...state.view },
    lang: state.lang,
    translating: state.translating,
    isMcpApp: Boolean(hostAdapter?.isMcpApp),
    capabilities: hostAdapter?.capabilities || null,
    activePackId: state.activePack?.id || null,
    hasDoc: !!state.doc,
    sectionCount: state.doc?.sections.length || 0,
    openChains: [...state.openChains],
    strokeCount: inkStore.strokes.length,
    textCount: state.texts.length,
    qaCount: state.qa.length,
  }),
  injectTranslationForTest: (unitId, zhText) => {
    state.translations[unitId] = zhText;
    applyUnitTranslationDom(unitId);
    relayoutAnchors();
  },
};

function jumpToSectionByQuery(query) {
  if (!state.doc || !query) return;
  const lower = String(query).trim().toLowerCase();
  const sec = state.doc.sections.find((s) =>
    renderInlineText(s.title, { html: false }).toLowerCase().includes(lower)
  );
  if (!sec) return;
  if (state.collapsed[sec.id]) toggleSection(sec.id, true);
  const secEl = paperEl.querySelector(`.sec[data-sec-id="${sec.id}"]`);
  if (secEl) {
    const rect = getElementWorldRect(secEl);
    frameWorldPoint(paperEl.offsetLeft + PAPER_WIDTH / 2, rect.y);
  }
}

export async function initPaperCanvas(adapter = null) {
  hostAdapter = adapter || null;
  if (adapter?.storage) {
    storage = adapter.storage;
    state.prefs = storage.getPrefs();
  }
  await boot();
  return {
    async openPaperByHash(hash, opts = {}) {
      let switched = false;
      if (hash) {
        const saved = await storage.getPaper(hash);
        if (saved && saved.src && saved.hash !== state.paperHash) {
          await loadTexSource(saved.src, saved.filename || 'main.tex', { silent: true });
          switched = true;
        }
      }
      if (!switched && opts.refreshAnnotations) {
        clearTimeout(saveTimer);
        saveTimer = null;
        clearDynamicCanvasNodes();
        await hydrateAnnotationsForKey(currentPersistKey());
        if (state.doc) {
          const freshTr = await storage.getTranslations(currentPersistKey());
          const newEntries = Object.entries(freshTr || {}).filter(([k, v]) => v && state.translations[k] !== v);
          if (newEntries.length) {
            preserveScrollAnchor(null, () => {
              for (const [uid, zh] of newEntries) {
                state.translations[uid] = zh;
                applyUnitTranslationDom(uid);
              }
            });
          }
        }
      }
      if (opts.section) jumpToSectionByQuery(opts.section);
      if (opts.formulaId) jumpToFormula(opts.formulaId, false);
    },
    flush: flushSaveAnnotations,
    jumpToFormula,
    jumpToSection: jumpToSectionByQuery,
  };
}

if (!globalThis.__PAPER_CANVAS_MANUAL_BOOT__) {
  boot();
}
