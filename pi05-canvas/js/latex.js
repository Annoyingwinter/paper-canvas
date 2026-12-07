/**
 * Upgraded LaTeX-to-structured-paper parser for Paper Canvas v2.
 * Zero external dependencies; runs identically in Node tests and browser ES modules.
 */

export function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function normalizeKey(tex) {
  return String(tex || '').replace(/\s+/g, '');
}

export function hashText(str) {
  let h = 5381;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function findGroupEnd(s, openIdx) {
  let depth = 0;
  for (let j = openIdx; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return j;
    }
  }
  return s.length - 1;
}

function replaceCmd(s, names, fn) {
  const re = new RegExp('\\\\(' + names.join('|') + ')\\*?(\\[[^\\]]*\\])?\\{', 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findGroupEnd(s, openIdx);
    const inner = s.slice(openIdx + 1, closeIdx);
    out += s.slice(last, m.index) + fn(inner, m[1], m[2] || '');
    last = closeIdx + 1;
    re.lastIndex = closeIdx + 1;
  }
  return out + s.slice(last);
}

function skipCmd(s, name, argCount) {
  const needle = '\\' + name;
  let pos = 0;
  let idx;
  while ((idx = s.indexOf(needle, pos)) >= 0) {
    // Ensure command boundary (e.g. don't match \authors when looking for \author)
    const after = s[idx + needle.length];
    if (after && /[A-Za-z]/.test(after)) {
      pos = idx + needle.length;
      continue;
    }
    let j = idx + needle.length;
    if (s[j] === '*') j++;
    for (let k = 0; k < argCount; k++) {
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '[') {
        const endOpt = s.indexOf(']', j);
        if (endOpt >= 0) j = endOpt + 1;
        while (j < s.length && /\s/.test(s[j])) j++;
      }
      if (s[j] !== '{') break;
      j = findGroupEnd(s, j) + 1;
    }
    s = s.slice(0, idx) + s.slice(j);
    pos = idx;
  }
  return s;
}

function extractMacros(preamble) {
  const M = {};
  let m;
  const re1 = /\\(?:re)?newcommand\*?\{?\\([A-Za-z]+)\}?(?:\[\d+\])?\s*\{/g;
  while ((m = re1.exec(preamble))) {
    // Skip parameterized macros (e.g. [1], [2]) so #1 isn't expanded raw
    if (/\[\d+\]/.test(m[0])) continue;
    const st = m.index + m[0].length - 1;
    M[m[1]] = preamble.slice(st + 1, findGroupEnd(preamble, st));
  }
  const re2 = /\\def\s*\\([A-Za-z]+)\s*\{/g;
  while ((m = re2.exec(preamble))) {
    const st = m.index + m[0].length - 1;
    M[m[1]] = preamble.slice(st + 1, findGroupEnd(preamble, st));
  }
  return M;
}

function expandMacros(s, M) {
  const names = Object.keys(M).sort((a, b) => b.length - a.length);
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const n of names) {
      const re = new RegExp('\\\\' + n + '(?![A-Za-z])', 'g');
      if (re.test(s)) {
        changed = true;
        s = s.replace(re, () => M[n]);
      }
    }
    if (!changed) break;
  }
  return s;
}

function extractLabels(text, kind, labelText, labels) {
  const re = /\\label\{([^}]+)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const key = m[1].trim();
    if (key && !labels[key]) {
      labels[key] = { kind, labelText: String(labelText) };
    }
  }
}

function flattenListItems(inner) {
  // Handle nested itemize/enumerate cleanly
  let cleaned = inner.replace(/\\begin\{(itemize|enumerate)\}(\[[^\]]*\])?/g, '\n');
  cleaned = cleaned.replace(/\\end\{(itemize|enumerate)\}/g, '\n');
  const parts = cleaned.split(/\\item(?:\[([^\]]*)\])?\s*/);
  const items = [];
  for (let i = 1; i < parts.length; i += 2) {
    const opt = (parts[i] || '').trim();
    const body = (parts[i + 1] || '').trim();
    if (!body) continue;
    items.push(opt ? `[${opt}] ${body}` : body);
  }
  return items;
}

function shouldCollapseByDefault(title, isAppendix) {
  if (isAppendix) return true;
  const t = String(title || '').toLowerCase();
  if (/preliminar|method|model|architecture|approach|training|formulation|algorithm|system/.test(t)) {
    return false;
  }
  if (/abstract|intro|related|background|experiment|evaluat|result|discuss|conclu|limit|acknowledg|appendix|future|ethic|broader/.test(t)) {
    return true;
  }
  return false;
}

function slugify(title, fallback) {
  const s = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return s || fallback;
}

function stripComments(src) {
  return String(src).replace(/(^|[^\\])%.*$/gm, '$1');
}

function extractEnvironments(s, blocks, labels, counters) {
  const re = /\\(begin\{(figure\*?|table\*?|equation\*?|align\*?|enumerate|itemize|abstract|lstlisting|algorithm|center)\}|setcounter\{([^}]+)\}\{(\d+)\})/;
  let m;
  while ((m = re.exec(s))) {
    // Track \setcounter{figure}{1} etc. in exact document order
    if (m[3]) {
      const cname = m[3].trim();
      const cval = parseInt(m[4], 10);
      if (cname in counters && Number.isFinite(cval)) {
        counters[cname] = cval;
      }
      s = s.slice(0, m.index) + s.slice(m.index + m[0].length);
      continue;
    }

    const name = m[2];
    const endTag = '\\end{' + name + '}';
    const startTag = '\\begin{' + name + '}';
    const st = m.index + m[0].length;
    let depth = 1;
    let i = st;
    let en = -1;
    while (depth > 0) {
      const nb = s.indexOf(startTag, i);
      const ne = s.indexOf(endTag, i);
      if (ne < 0) {
        en = s.length;
        break;
      }
      if (nb >= 0 && nb < ne) {
        depth++;
        i = nb + startTag.length;
      } else {
        depth--;
        en = ne;
        i = ne + endTag.length;
      }
    }

    const inner = s.slice(st, en);
    const base = name.replace('*', '');
    const starred = name.endsWith('*');
    let block = null;

    if (base === 'figure' || base === 'table') {
      const counterKey = base === 'figure' ? 'figure' : 'table';
      counters[counterKey]++;
      const num = counters[counterKey];
      extractLabels(inner, counterKey, String(num), labels);
      const caps = [];
      // Remove subfigure inner captions or join cleanly: prefer outer caption last, keep all
      replaceCmd(inner, ['caption'], (x) => {
        caps.push(x.trim());
        return '';
      });
      if (caps.length) {
        // When subfigures exist, the last caption is usually the main figure caption
        const mainCap = caps.length > 1 ? caps[caps.length - 1] : caps[0];
        block = { k: 'fig', text: mainCap, num, kindLabel: base === 'figure' ? 'Figure' : 'Table' };
      }
    } else if (base === 'equation' || base === 'align') {
      let num = null;
      const hasNumber = !starred && !/\\(notag|nonumber)\b/.test(inner.replace(/\\\\[\s\S]*/, '')) || (!starred && /\\label\{/.test(inner));
      if (!starred && hasNumber) {
        counters.equation++;
        num = counters.equation;
        extractLabels(inner, 'equation', String(num), labels);
      }
      let t = inner
        .replace(/\\label\{[^}]*\}/g, '')
        .replace(/\\(notag|nonumber)\b/g, '')
        .trim();
      if (base === 'align') {
        t = '\\begin{aligned}' + t + '\\end{aligned}';
      }
      block = { k: 'math', text: t, num };
    } else if (base === 'enumerate' || base === 'itemize') {
      block = { k: 'list', items: flattenListItems(inner) };
    } else if (base === 'abstract') {
      block = { k: 'abs', text: inner.trim() };
    } else if (base === 'lstlisting') {
      block = { k: 'code', text: inner.replace(/^\[[^\]]*\]/, '').trim() };
    } else if (base === 'center') {
      block = { k: 'p', text: inner.trim() };
    }

    let ph = '';
    if (block) {
      blocks.push(block);
      ph = `\n\n@@B${blocks.length - 1}@@\n\n`;
    }
    s = s.slice(0, m.index) + ph + s.slice(Math.min(s.length, en + endTag.length));
  }
  return s;
}

export function buildDigest(sections, maxChars = 45000) {
  const formatSec = (sec) => {
    const lines = [`## ${sec.title}`];
    for (const u of sec.units || []) {
      if (u.k === 'h') {
        lines.push(`${'#'.repeat(Math.min(4, (u.lv || 2) + 1))} ${renderInlineText(u.text, { html: false })}`);
      } else if (u.k === 'math') {
        lines.push(`$$${u.text}$$`);
      } else if (u.k === 'code') {
        lines.push('```\n' + u.text + '\n```');
      } else if (u.k === 'fig') {
        const prefix = u.num ? `[${u.kindLabel || 'Figure'} ${u.num}] ` : '[Figure] ';
        lines.push(prefix + renderInlineText(u.text, { html: false }));
      } else if (u.k === 'li') {
        lines.push('- ' + renderInlineText(u.text, { html: false }));
      } else {
        lines.push(renderInlineText(u.text, { html: false }));
      }
    }
    return lines.join('\n');
  };

  const kept = (sections || []).filter((s) => !/acknowledg/i.test(s.title));
  const mainSecs = kept.filter((s) => !s.isAppendix);
  const appSecs = kept.filter((s) => s.isAppendix);

  const mainText = mainSecs.map(formatSec).join('\n\n');
  const appText = appSecs.map(formatSec).join('\n\n');
  const full = appText ? `${mainText}\n\n${appText}` : mainText;

  if (full.length <= maxChars) {
    return { digest: full, truncated: false };
  }

  // Keep main body first, trim appendix before touching main body
  if (mainText.length + 120 < maxChars) {
    const remain = Math.max(0, maxChars - mainText.length - 80);
    const trimmedApp = appText.slice(0, remain).trimEnd();
    return {
      digest: `${mainText}\n\n${trimmedApp}\n\n[附录其余部分因长度已截断]`,
      truncated: true,
    };
  }

  return {
    digest: full.slice(0, Math.max(0, maxChars - 40)).trimEnd() + '\n\n[全文过长已截断]',
    truncated: true,
  };
}

export function parseTex(rawSrc) {
  const src = stripComments(rawSrc || '');
  const hash = hashText(rawSrc || '');

  const docParts = src.split('\\begin{document}');
  const preamble = docParts.length > 1 ? docParts[0] : '';
  let body = docParts.length > 1 ? docParts.slice(1).join('\\begin{document}') : src;
  body = body.split('\\end{document}')[0];

  const M = extractMacros(preamble);

  const labels = {};
  const counters = { figure: 0, table: 0, equation: 0, section: 0, subsection: 0, appendix: 0 };

  // Preserve teaser figure labels inside \makeatletter...\makeatother (e.g. \label{fig:teaser})
  body = body.replace(/\\makeatletter([\s\S]*?)\\makeatother/g, (_, inner) => {
    if (/\\caption\{/.test(inner) && /\\label\{/.test(inner)) {
      counters.figure++;
      extractLabels(inner, 'figure', String(counters.figure), labels);
    }
    return '';
  });
  body = body.replace(/\\ifx[\s\S]*?\\fi\b/g, '');

  let title = '';
  body = replaceCmd(body, ['title'], (x) => {
    title = x.trim();
    return '';
  });

  body = skipCmd(body, 'pdfinfo', 1);
  body = skipCmd(body, 'epigraph', 2);
  body = skipCmd(body, 'bibliographystyle', 1);
  body = skipCmd(body, 'bibliography', 1);
  body = skipCmd(body, 'author', 1);

  // Remove \def lines from body BEFORE expanding macros so \def\cameraready{0} never produces "00"
  body = body.replace(/\\def\s*\\[A-Za-z]+[^\n]*/g, '');
  body = body
    .replace(/\\(maketitle|IEEEpeerreviewmaketitle|centering|noindent|newpage|clearpage|hfill|vfill)\b/g, '')
    .replace(/\\vspace\*?\{[^}]*\}/g, '')
    .replace(/\\hspace\*?\{[^}]*\}/g, '');

  body = expandMacros(body, M);
  title = expandMacros(title, M).replace(/\s+/g, ' ').trim();

  const blocks = [];

  body = extractEnvironments(body, blocks, labels, counters);

  // Mark \appendix and headings while preserving adjacent \label{...}
  body = body.replace(/\\appendix\b/g, '\n\n@@APPENDIX@@\n\n');
  body = replaceCmd(body, ['section', 'subsection', 'subsubsection', 'paragraph'], (x, name) => {
    const lv = name === 'section' ? 1 : name === 'subsection' ? 2 : 3;
    const clean = x.replace(/\s*\n\s*/g, ' ').trim();
    return `\n\n@@H${lv}:${clean}@@\n\n`;
  });

  const sections = [];
  const units = [];
  const seenIds = {};
  let inAppendix = false;
  let curSec = null;
  let lastHeadingLabelTarget = null;

  const ensureSection = (secTitle, extra = {}) => {
    const id = `sec-${sections.length + 1}-${slugify(secTitle, 'section')}`;
    const sec = {
      id,
      title: secTitle,
      level: 1,
      slug: slugify(secTitle, id),
      isAppendix: !!extra.isAppendix,
      defaultCollapsed: extra.defaultCollapsed ?? shouldCollapseByDefault(secTitle, !!extra.isAppendix),
      units: [],
      num: extra.num || '',
    };
    sections.push(sec);
    curSec = sec;
    return sec;
  };

  const addUnit = (k, text, extra = {}) => {
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    if (!curSec) {
      ensureSection('Overview', { defaultCollapsed: false });
    }
    let id = k + hashText(trimmed);
    if (seenIds[id]) id += '_' + seenIds[id]++;
    else seenIds[id] = 1;
    const u = { id, k, text: trimmed, secId: curSec.id, ...extra };
    units.push(u);
    curSec.units.push(u);
    return u;
  };

  for (const chunk of body.split(/\n\s*\n/)) {
    let c = chunk.trim();
    if (!c) continue;

    if (c === '@@APPENDIX@@') {
      inAppendix = true;
      counters.appendix = 0;
      counters.subsection = 0;
      ensureSection('Appendix', { isAppendix: true, defaultCollapsed: true, num: 'A' });
      lastHeadingLabelTarget = { kind: 'appendix', labelText: 'A' };
      continue;
    }

    // Attach standalone leading \label{...} to the preceding heading
    const leadLabels = [];
    c = c.replace(/^(\s*\\label\{([^}]+)\}\s*)+/, (all) => {
      let lm;
      const lre = /\\label\{([^}]+)\}/g;
      while ((lm = lre.exec(all))) leadLabels.push(lm[1].trim());
      return '';
    }).trim();
    if (leadLabels.length && lastHeadingLabelTarget) {
      for (const lk of leadLabels) {
        if (!labels[lk]) labels[lk] = { ...lastHeadingLabelTarget };
      }
    }
    if (!c) continue;

    let m;
    if ((m = c.match(/^@@H(\d):([\s\S]*?)@@([\s\S]*)$/))) {
      const lv = +m[1];
      let headingText = m[2].trim();
      const tail = m[3].trim();

      // Extract any \label inside heading or immediately after
      const inlineLabels = [];
      headingText = headingText.replace(/\\label\{([^}]+)\}/g, (_, k) => {
        inlineLabels.push(k.trim());
        return '';
      }).trim();
      let cleanTail = tail.replace(/\\label\{([^}]+)\}/g, (_, k) => {
        inlineLabels.push(k.trim());
        return '';
      }).trim();

      if (lv === 1) {
        if (inAppendix) {
          counters.appendix++;
          const letter = String.fromCharCode(64 + counters.appendix);
          counters.subsection = 0;
          lastHeadingLabelTarget = { kind: 'appendix', labelText: letter };
          if (headingText) {
            if (curSec && curSec.isAppendix && curSec.title === 'Appendix' && curSec.units.length === 0) {
              curSec.title = `Appendix ${letter}: ${headingText}`;
              curSec.num = letter;
            } else {
              ensureSection(`Appendix ${letter}: ${headingText}`, { isAppendix: true, defaultCollapsed: true, num: letter });
            }
          }
        } else {
          counters.section++;
          counters.subsection = 0;
          const num = String(counters.section);
          lastHeadingLabelTarget = { kind: 'section', labelText: num };
          ensureSection(headingText || `Section ${num}`, { isAppendix: false, num });
        }
      } else if (lv === 2) {
        counters.subsection++;
        const prefix = inAppendix
          ? `${String.fromCharCode(64 + Math.max(1, counters.appendix))}.${counters.subsection}`
          : `${Math.max(1, counters.section)}.${counters.subsection}`;
        lastHeadingLabelTarget = { kind: inAppendix ? 'appendix' : 'section', labelText: prefix };
        addUnit('h', headingText, { lv: 2, num: prefix });
      } else {
        addUnit('h', headingText, { lv: 3 });
      }

      for (const lk of inlineLabels) {
        if (lastHeadingLabelTarget && !labels[lk]) labels[lk] = { ...lastHeadingLabelTarget };
      }

      if (cleanTail) {
        addUnit('p', cleanTail.replace(/\s*\n\s*/g, ' '));
      }
      continue;
    }

    if ((m = c.match(/^@@B(\d+)@@$/))) {
      const b = blocks[+m[1]];
      if (!b) continue;
      if (b.k === 'abs') {
        ensureSection('Abstract', { defaultCollapsed: true });
        addUnit('p', b.text.replace(/\s*\n\s*/g, ' '));
      } else if (b.k === 'list') {
        b.items.forEach((it) => addUnit('li', it.replace(/\s*\n\s*/g, ' ')));
      } else if (b.k === 'fig') {
        addUnit('fig', b.text.replace(/\s*\n\s*/g, ' '), { num: b.num, kindLabel: b.kindLabel });
      } else if (b.k === 'math') {
        addUnit('math', b.text, { num: b.num });
      } else {
        addUnit(b.k, b.text);
      }
      continue;
    }

    // Regular paragraph (strip residual stray \label{})
    const cleanedPara = c.replace(/\\label\{[^}]*\}/g, '').replace(/\s*\n\s*/g, ' ').trim();
    if (cleanedPara) {
      addUnit('p', cleanedPara);
    }
  }

  // Pre-build a deterministic paper-wide citation map so EN and incremental ZH match
  const citeMap = new Map();
  const citeRe = /\\(?:citep|cite|citet|citealp|citeauthor)\*?(?:\[[^\]]*\])?\{([^}]+)\}/g;
  for (const u of units) {
    if (u.k === 'math' || u.k === 'code') continue;
    let cm;
    citeRe.lastIndex = 0;
    while ((cm = citeRe.exec(u.text))) {
      for (const key of cm[1].split(',').map((k) => k.trim()).filter(Boolean)) {
        if (!citeMap.has(key)) citeMap.set(key, citeMap.size + 1);
      }
    }
  }

  const { digest, truncated: digestTruncated } = buildDigest(sections);
  return {
    hash,
    title,
    sections,
    units,
    labels,
    citeMap,
    digest,
    digestTruncated,
  };
}

function defaultTexRender(tex, disp) {
  return disp ? `<span class="math-fallback">$$${escHtml(tex)}$$</span>` : `<span class="math-fallback">$${escHtml(tex)}$</span>`;
}

export function wrapFormulaHtml(tex, disp, renderTex, matchFormula) {
  const rendered = (renderTex || defaultTexRender)(tex, disp);
  const match = matchFormula ? matchFormula(tex) : null;
  if (!match) return rendered;
  const title = match.title || match.id;
  return `<span class="fa" data-f="${escHtml(match.id)}" title="${escHtml(title)}：点击或拖出推导">${rendered}</span>`;
}

function formatCitations(rawKeys, citeMap, html) {
  const keys = rawKeys.split(',').map((k) => k.trim()).filter(Boolean);
  if (!keys.length) return '';
  const nums = keys.map((k) => {
    if (!citeMap) return k;
    if (!citeMap.has(k)) citeMap.set(k, citeMap.size + 1);
    return citeMap.get(k);
  });
  const label = `[${nums.join(', ')}]`;
  return html ? `\u0002C${label}\u0002c` : label;
}

function formatRef(rawKey, cmdName, labels) {
  const key = rawKey.trim();
  const info = labels && labels[key];
  const val = info ? info.labelText : '?';
  if (cmdName === 'eqref') return `(${val})`;
  if (cmdName === 'Cref' || cmdName === 'cref' || cmdName === 'autoref') {
    const prefixMap = { figure: 'Figure ', table: 'Table ', equation: 'Eq. ', section: 'Section ', appendix: 'Appendix ' };
    const pref = info && prefixMap[info.kind] ? prefixMap[info.kind] : '';
    return info && info.kind === 'equation' ? `${pref}(${val})` : `${pref}${val}`;
  }
  return val;
}

function extractMathSpans(s, mt) {
  // Mask escaped \$ first so it never triggers math mode
  s = s.replace(/\\\$/g, '\u0004');
  // Match $$...$$, \[...\], $...$ (single line/non-empty), or \(...\)
  s = s.replace(
    /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g,
    (_, dispDollar, dispBracket, inlineMath, parenMath) => {
      const disp = dispDollar ?? dispBracket;
      const tex = (disp ?? inlineMath ?? parenMath).trim();
      if (!tex) return '';
      mt.push([tex, disp != null]);
      return `\u0003${mt.length - 1}\u0003`;
    }
  );
  return s;
}

export function renderInlineText(raw, opts = {}) {
  const { html = true, labels = null, citeMap = null, renderTex = null, matchFormula = null } = opts;
  const mt = [];
  let s = extractMathSpans(String(raw || ''), mt);

  s = replaceCmd(s, ['citep', 'cite', 'citet', 'citealp', 'citeauthor'], (x) => formatCitations(x, citeMap, html));
  s = replaceCmd(s, ['eqref', 'ref', 'Cref', 'cref', 'autoref'], (x, name) => formatRef(x, name, labels));
  s = replaceCmd(s, ['textbf'], (x) => `\u0001B${x}\u0001b`);
  s = replaceCmd(s, ['emph', 'textit'], (x) => `\u0001I${x}\u0001i`);
  s = replaceCmd(s, ['texttt'], (x) => `\u0001C${x}\u0001c`);
  s = replaceCmd(s, ['url'], (x) => x);
  s = replaceCmd(s, ['href'], (x) => x);
  s = replaceCmd(s, ['footnote'], (x) => `（${x}）`);

  // Unwrap unknown simple single-arg commands without adding spaces
  for (let p = 0; p < 3; p++) {
    s = replaceCmd(s, ['[A-Za-z]+'], (x) => x);
  }

  s = s
    .replace(/\\([%&_#])/g, '$1')
    .replace(/\\[A-Za-z]+\*?(?=\s|$|[^A-Za-z])/g, '')
    .replace(/\\\\/g, ' ')
    .replace(/\\ /g, ' ')
    .replace(/~/g, ' ')
    .replace(/``/g, '“')
    .replace(/''/g, '”')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/[{}]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!html) {
    s = s
      .replace(/\u0001[BbIiCc]/g, '')
      .replace(/\u0002[Cc]/g, '')
      .replace(/\u0003(\d+)\u0003/g, (_, i) => (mt[+i][1] ? `$$${mt[+i][0]}$$` : `$${mt[+i][0]}$`));
    return s.replace(/\u0004/g, '$');
  }

  s = escHtml(s)
    .replace(/\u0001B/g, '<b>')
    .replace(/\u0001b/g, '</b>')
    .replace(/\u0001I/g, '<i>')
    .replace(/\u0001i/g, '</i>')
    .replace(/\u0001C/g, '<code>')
    .replace(/\u0001c/g, '</code>')
    .replace(/\u0002C/g, '<sup class="cite">')
    .replace(/\u0002c/g, '</sup>')
    .replace(/\u0004/g, '$');

  return s.replace(/\u0003(\d+)\u0003/g, (_, i) =>
    wrapFormulaHtml(mt[+i][0], mt[+i][1], renderTex, matchFormula)
  );
}

export function renderZhHtml(zh, opts = {}) {
  const { renderTex = null, matchFormula = null } = opts;
  const mt = [];
  let s = extractMathSpans(String(zh || ''), mt);
  s = escHtml(s).replace(/\u0004/g, '$');
  return s.replace(/\u0003(\d+)\u0003/g, (_, i) =>
    wrapFormulaHtml(mt[+i][0], mt[+i][1], renderTex, matchFormula)
  );
}
