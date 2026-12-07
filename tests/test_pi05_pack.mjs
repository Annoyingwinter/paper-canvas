import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_TEX_PATH = path.resolve(__dirname, '..', 'src', 'pi05', 'main.tex');

import { parseTex, normalizeKey } from '../pi05-canvas/js/latex.js';
import { PI05_PACK, matchPackForTex, findChainForTex } from '../pi05-canvas/papers/pi05.js';
import { TOY_REGISTRY } from '../pi05-canvas/js/toys.js';

test('matchPackForTex matches real pi05 main.tex and returns null for unrelated LaTeX', () => {
  const samplePi05 = fs.existsSync(MAIN_TEX_PATH)
    ? fs.readFileSync(MAIN_TEX_PATH, 'utf-8')
    : '\\def \\ModelSymbol {$\\pi_{0.5}$}\\begin{document}\\title{\\ModelSymbol: Open-World Generalization}\\end{document}';
  assert.equal(matchPackForTex(samplePi05)?.id, 'pi05');

  const otherSrc = '\\documentclass{article}\\begin{document}\\title{Attention Is All You Need}\\section{Intro}Transformers.\\end{document}';
  assert.equal(matchPackForTex(otherSrc), null);
});

test('pack embeds zero verbatim paper paragraphs from main.tex', (t) => {
  if (!fs.existsSync(MAIN_TEX_PATH)) {
    t.skip('Local copyrighted src/pi05/main.tex not present (gitignored)');
    return;
  }
  const mainSrc = fs.readFileSync(MAIN_TEX_PATH, 'utf-8');
  const serialized = JSON.stringify(PI05_PACK);
  // Check 120-char windows from Abstract and Introduction
  const sampleSnippets = [
    'In order for robots to be useful, they must perform practically relevant tasks in the real world, outside of the lab.',
    'Open-world generalization represents one of the biggest open problems in physical intelligence: embodied systems such as',
    'Recent works have demonstrated that broadening the training data distribution for robot manipulation policies from narrow',
  ];
  for (const snippet of sampleSnippets) {
    assert.ok(mainSrc.includes(snippet), 'Sanity check: snippet exists in main.tex');
    assert.ok(!serialized.includes(snippet), `Pack must not embed verbatim paper text: ${snippet}`);
  }
});

test('every derivation chain F1..F9 matches at least one real formula in main.tex', (t) => {
  if (!fs.existsSync(MAIN_TEX_PATH)) {
    t.skip('Local copyrighted src/pi05/main.tex not present (gitignored)');
    return;
  }
  const mainSrc = fs.readFileSync(MAIN_TEX_PATH, 'utf-8');
  const doc = parseTex(mainSrc);

  // Extract all math strings (display + inline) from parsed units
  const allMath = [];
  for (const u of doc.units) {
    if (u.k === 'math') {
      allMath.push(u.text);
    } else {
      const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
      let m;
      while ((m = re.exec(u.text))) {
        allMath.push((m[1] || m[2]).trim());
      }
    }
  }

  const hitIds = new Set();
  for (const tex of allMath) {
    const ch = findChainForTex(PI05_PACK, tex);
    if (ch) hitIds.add(ch.id);
  }

  for (const ch of PI05_PACK.chains) {
    assert.ok(hitIds.has(ch.id), `Chain ${ch.id} (${ch.title}) did not match any formula in main.tex`);
  }
  assert.equal(PI05_PACK.chains.length, 9);
});

test('no chain step formula contains curly quotes inside \\text{...} and F5 step 1 uses multiline aligned form', () => {
  for (const ch of PI05_PACK.chains) {
    for (const st of ch.steps) {
      assert.ok(
        !/\\text\{[^}]*[“”]/.test(st.tex),
        `Curly quotes inside \\text{} in ${ch.id}: ${st.tex}`
      );
      assert.ok(st.kind === 'math' || st.kind === 'design', `Missing step kind in ${ch.id}`);
    }
  }
  const f5 = PI05_PACK.chains.find((c) => c.id === 'F5');
  assert.ok(f5.steps[0].tex.includes('\\begin{aligned}'), 'F5 step 1 must break onto two lines to avoid horizontal overflow');
});

test('every chain toy type exists in TOY_REGISTRY and overview/summary data is complete', () => {
  for (const ch of PI05_PACK.chains) {
    if (ch.toy) {
      assert.equal(typeof TOY_REGISTRY[ch.toy.type], 'function', `Missing toy handler: ${ch.toy.type}`);
    }
  }
  assert.equal(PI05_PACK.overview.takeaways.length, 3);
  assert.equal(PI05_PACK.overview.pipeline.length, 4);
  assert.equal(PI05_PACK.experimentsQA.length, 5);
  assert.ok(PI05_PACK.actComparison.length >= 5);
  assert.ok(PI05_PACK.pitfalls.length >= 3);
  assert.ok(PI05_PACK.skipFirstPass.length >= 4);
});
