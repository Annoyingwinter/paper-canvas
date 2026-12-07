import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_TEX_PATH = path.resolve(__dirname, '..', 'src', 'pi05', 'main.tex');

import {
  normalizeKey,
  hashText,
  parseTex,
  renderInlineText,
  renderZhHtml,
  buildDigest,
} from '../pi05-canvas/js/latex.js';

const fakeTex = (t, disp) => `<span class="mock-katex" data-disp="${disp ? 1 : 0}">${t}</span>`;

test('strips \\def lines before expansion so no "00" ghost paragraph appears', () => {
  const src = `
\\documentclass{article}
\\begin{document}
\\title{Test Paper}
\\def\\cameraready{0}
\\section{Method}
Hello world.
\\end{document}`;
  const doc = parseTex(src);
  const texts = doc.units.map((u) => u.text);
  assert.ok(!texts.some((t) => /^0+$/.test(t.trim())), `Found ghost 00 unit: ${JSON.stringify(texts)}`);
  assert.ok(texts.some((t) => t.includes('Hello world.')));
});

test('preserves inline formatting without inserting spaces in \\emph{M}obile', () => {
  const html = renderInlineText(
    '\\textbf{Diverse \\emph{M}obile \\emph{M}anipulator data (MM).}',
    { html: true, renderTex: fakeTex }
  );
  assert.ok(html.includes('<i>M</i>obile'), `Got: ${html}`);
  assert.ok(html.includes('<i>M</i>anipulator'), `Got: ${html}`);
  assert.ok(!html.includes('M obile'), `Unexpected space in: ${html}`);
});

test('resolves \\label and \\ref / \\eqref / \\Cref to real numbers instead of §', () => {
  const src = `
\\documentclass{article}
\\begin{document}
\\section{Intro}
\\label{sec:intro}
See Figure~\\ref{fig:demo}, Equation~\\eqref{eq:loss}, and Appendix~\\ref{app:more}.
\\begin{figure}
\\caption{Demo caption}
\\label{fig:demo}
\\end{figure}
\\section{Method}
\\begin{align}
  L = x + y \\label{eq:loss}
\\end{align}
\\appendix
\\section{Extra}
\\label{app:more}
Appendix body.
\\end{document}`;
  const doc = parseTex(src);
  const introP = doc.units.find((u) => u.text.includes('See Figure'));
  assert.ok(introP, 'Intro paragraph missing');
  const html = renderInlineText(introP.text, { html: true, labels: doc.labels, renderTex: fakeTex });
  assert.ok(!html.includes('§'), `Should not contain §: ${html}`);
  assert.ok(html.includes('1'), `Should resolve figure/equation numbers: ${html}`);
  assert.ok(html.includes('(1)'), `Should resolve \\eqref to (1): ${html}`);
  assert.ok(html.includes('A'), `Should resolve appendix ref to A: ${html}`);
});

test('renders compact readable citations instead of [引]', () => {
  const citeMap = new Map();
  const html = renderInlineText(
    'Prior VLAs~\\citep{black2024pi_0, pertsch2025fast} and \\citet{lipman2022flow}.',
    { html: true, citeMap, renderTex: fakeTex }
  );
  assert.ok(!html.includes('[引]'), `Should not contain [引]: ${html}`);
  assert.ok(html.includes('[1, 2]'), `Expected compact numeric citation [1, 2], got: ${html}`);
  assert.ok(html.includes('[3]'), `Expected [3], got: ${html}`);
});

test('handles \\paragraph{...} as subheading unit (lv === 3)', () => {
  const src = `
\\documentclass{article}
\\begin{document}
\\section{Experiments}
\\paragraph{Co-training recipe ablations}
To better understand the influence...
\\end{document}`;
  const doc = parseTex(src);
  const paraHead = doc.units.find((u) => u.k === 'h' && u.lv === 3);
  assert.ok(paraHead, 'Expected lv=3 heading for \\paragraph');
  assert.equal(paraHead.text, 'Co-training recipe ablations');
});

test('classifies defaultCollapsed sections and parses real pi05 main.tex cleanly', (t) => {
  if (!fs.existsSync(MAIN_TEX_PATH)) {
    t.skip('Local copyrighted src/pi05/main.tex not present (gitignored)');
    return;
  }
  const src = fs.readFileSync(MAIN_TEX_PATH, 'utf-8');
  const doc = parseTex(src);
  assert.ok(doc.hash.length > 0);
  assert.ok(doc.title.includes('\\pi_{0.5}'), `Unexpected title: ${doc.title}`);
  assert.ok(!doc.units.some((u) => /^0+$/.test(u.text.trim())), 'Found 00 ghost unit in main.tex');

  const byTitle = (re) => doc.sections.find((s) => re.test(s.title));
  assert.equal(byTitle(/Abstract/i)?.defaultCollapsed, true);
  assert.equal(byTitle(/Introduction/i)?.defaultCollapsed, true);
  assert.equal(byTitle(/Related Work/i)?.defaultCollapsed, true);
  assert.equal(byTitle(/Preliminaries/i)?.defaultCollapsed, false);
  assert.equal(byTitle(/Model and Training Recipe/i)?.defaultCollapsed, false);
  assert.equal(byTitle(/Experimental Evaluation/i)?.defaultCollapsed, true);
  assert.equal(byTitle(/Appendix/i)?.defaultCollapsed, true);

  // Verify Eq. (1) label resolved
  assert.equal(doc.labels['eq:cotrain']?.labelText, '1');
  const postTrainP = doc.units.find((u) => u.text.includes('\\eqref{eq:cotrain}'));
  assert.ok(postTrainP, 'Expected post-training paragraph referencing eq:cotrain');
  const rendered = renderInlineText(postTrainP.text, { html: true, labels: doc.labels, renderTex: fakeTex });
  assert.ok(rendered.includes('(1)'), `Expected (1) for eqref, got: ${rendered}`);
  assert.ok(!rendered.includes('§'), `Unexpected § in: ${rendered}`);
});

test('renderZhHtml preserves clickable .fa formula triggers and handles escaped \\$ and odd $ safely', () => {
  const matcher = (tex) => (normalizeKey(tex).includes('\\alpha=0') ? { id: 'F5', title: '公式 (1)' } : null);
  const html = renderZhHtml('预训练阶段设置 $\\alpha=0$，硬件成本仅 \\$10，残留一个 $ 也不崩。', {
    renderTex: fakeTex,
    matchFormula: matcher,
  });
  assert.ok(html.includes('class="fa"'), `Expected .fa trigger in Chinese view, got: ${html}`);
  assert.ok(html.includes('data-f="F5"'), `Expected data-f="F5", got: ${html}`);
  assert.ok(html.includes('$10'), `Expected literal $10, got: ${html}`);
  assert.ok(html.includes('也不崩'), `Expected trailing text intact, got: ${html}`);
});

test('buildDigest truncates appendix first when exceeding maxChars', () => {
  const sections = [
    { id: 's1', title: 'Method', isAppendix: false, units: [{ k: 'p', text: 'Core method text '.repeat(50) }] },
    { id: 's2', title: 'Appendix', isAppendix: true, units: [{ k: 'p', text: 'Huge appendix '.repeat(500) }] },
  ];
  const { digest, truncated } = buildDigest(sections, 1500);
  assert.equal(truncated, true);
  assert.ok(digest.includes('Core method text'), 'Core method must be preserved');
  assert.ok(digest.length <= 1600, `Digest too long: ${digest.length}`);
});

test('extracts \\[...\\] display math without mangling LaTeX commands', () => {
  const html = renderInlineText('We compute \\[\\frac{a+b}{2} = \\sqrt{c}\\] cleanly.', {
    html: true,
    renderTex: fakeTex,
  });
  assert.ok(html.includes('data-disp="1"'), `Expected display math span, got: ${html}`);
  assert.ok(html.includes('\\frac{a+b}{2} = \\sqrt{c}'), `Math commands were mangled: ${html}`);
});

test('skipCmd skips \\author even when \\authors prefix appears earlier', () => {
  const src = `
\\documentclass{article}
\\begin{document}
\\authors{Ignored Plural}
\\author{Alice and Bob}
\\section{Method}
Body paragraph.
\\end{document}`;
  const doc = parseTex(src);
  const allText = doc.units.map((u) => u.text).join(' ');
  assert.ok(!allText.includes('Alice and Bob'), `\\author leaked into units: ${allText}`);
  assert.ok(allText.includes('Body paragraph.'));
});

test('preserves \\label{fig:teaser} from \\makeatletter and exposes paper-wide deterministic citeMap', (t) => {
  const mini = `
\\documentclass{article}
\\begin{document}
\\makeatletter
\\renewcommand{\\@maketitle}{\\captionsetup{type=figure}\\caption{Teaser}\\label{fig:teaser}}
\\makeatother
\\section{Intro}
See Figure~\\ref{fig:teaser} and prior work~\\citep{alpha2024, beta2025}.
\\section{Method}
As in \\citep{beta2025} and \\citep{gamma2026}.
\\end{document}`;
  const doc = parseTex(mini);
  assert.equal(doc.labels['fig:teaser']?.labelText, '1');
  assert.ok(doc.citeMap instanceof Map, 'Expected parseTex to expose paper-wide citeMap');
  const methodP = doc.units.find((u) => u.text.includes('gamma2026'));
  const html = renderInlineText(methodP.text, { html: true, labels: doc.labels, citeMap: doc.citeMap, renderTex: fakeTex });
  // beta2025 must stay [2], NOT restart at [1]
  assert.ok(html.includes('[2]'), `Expected beta2025 to keep global index [2], got: ${html}`);
  assert.ok(html.includes('[3]'), `Expected gamma2026 to be [3], got: ${html}`);

  if (fs.existsSync(MAIN_TEX_PATH)) {
    const mainDoc = parseTex(fs.readFileSync(MAIN_TEX_PATH, 'utf-8'));
    assert.equal(mainDoc.labels['fig:teaser']?.labelText, '1');
  }
});
