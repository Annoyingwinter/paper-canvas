import test from 'node:test';
import assert from 'node:assert/strict';

import {
  smoothPointsToPath,
  hitTestStroke,
  classifyAnchor,
  resolveAnchoredPos,
  createInkStore,
} from '../pi05-canvas/js/ink.js';

function makeLayout({ s1Collapsed = false, s2Top = 1200, u2Lang = 'en' } = {}) {
  return {
    paperLeft: 100,
    paperRight: 840, // 740px wide
    sections: new Map([
      ['s1', { top: 200, height: s1Collapsed ? 60 : 950, collapsed: s1Collapsed }],
      ['s2', { top: s2Top, height: 600, collapsed: false }],
    ]),
    units: new Map([
      ['u1', { secId: 's1', left: 140, top: 260, width: 660, height: 120, lang: 'en' }],
      ['u2', { secId: 's2', left: 140, top: s2Top + 60, width: 660, height: 140, lang: u2Lang }],
    ]),
  };
}

test('smoothPointsToPath generates valid SVG path for 1, 2, and many points', () => {
  assert.equal(smoothPointsToPath([]), '');
  assert.ok(smoothPointsToPath([{ x: 10, y: 20 }]).startsWith('M10 20'));
  assert.equal(smoothPointsToPath([{ x: 0, y: 0 }, { x: 10, y: 15 }]), 'M0 0 L10 15');
  const curve = smoothPointsToPath([
    { x: 0, y: 0 },
    { x: 10, y: 20 },
    { x: 30, y: 10 },
    { x: 50, y: 40 },
  ]);
  assert.ok(curve.startsWith('M0 0'));
  assert.ok(curve.includes('Q'));
});

test('classifyAnchor distinguishes paper-body (en/zh), margin ±120px (both), and blank canvas (world)', () => {
  const layout = makeLayout({ u2Lang: 'en' });

  // Inside u2 paper body
  const body = classifyAnchor({ x: 200, y: 1300, w: 120, h: 10 }, layout);
  assert.equal(body.anchorType, 'section');
  assert.equal(body.sectionId, 's2');
  assert.equal(body.unitId, 'u2');
  assert.equal(body.lang, 'en');
  assert.equal(body.dx, 60);
  assert.equal(body.dy, 40);

  // Within +120px right margin beside s2
  const margin = classifyAnchor({ x: 900, y: 1320, w: 60, h: 20 }, layout);
  assert.equal(margin.anchorType, 'section');
  assert.equal(margin.sectionId, 's2');
  assert.equal(margin.lang, 'both');

  // Far right blank canvas (>120px beyond paperRight=840 -> >960)
  const world = classifyAnchor({ x: 1100, y: 1320, w: 80, h: 30 }, layout);
  assert.equal(world.anchorType, 'world');
  assert.equal(world.lang, 'both');
  assert.equal(world.x, 1100);
  assert.equal(world.y, 1320);
});

test('resolveAnchoredPos shifts downstream objects by exact deltaY on section collapse and hides items inside collapsed section', () => {
  const expanded = makeLayout({ s1Collapsed: false, s2Top: 1200 });
  const collapsed = makeLayout({ s1Collapsed: true, s2Top: 310 }); // shifted up by 890px

  const itemInS1 = { anchorType: 'section', sectionId: 's1', unitId: 'u1', dx: 20, dy: 30, lang: 'en' };
  const itemInS2 = { anchorType: 'section', sectionId: 's2', unitId: 'u2', dx: 50, dy: 40, lang: 'en' };
  const cardOnS2 = { anchorType: 'section', sectionId: 's2', unitId: 'u2', dx: 720, dy: 0, lang: 'both' };

  assert.deepEqual(resolveAnchoredPos(itemInS1, expanded), { x: 160, y: 290, visible: true });
  assert.equal(resolveAnchoredPos(itemInS1, collapsed).visible, false);

  const p2Before = resolveAnchoredPos(itemInS2, expanded);
  const p2After = resolveAnchoredPos(itemInS2, collapsed);
  assert.equal(p2Before.y, 1300);
  assert.equal(p2After.y, 410);
  assert.equal(p2Before.y - p2After.y, 890);

  const cardBefore = resolveAnchoredPos(cardOnS2, expanded);
  const cardAfter = resolveAnchoredPos(cardOnS2, collapsed);
  assert.equal(cardBefore.y - cardAfter.y, 890);
});

test('2A language scoping hides English body ink when paragraph flips to Chinese while keeping margin ink visible and reporting badge', () => {
  const enLayout = makeLayout({ u2Lang: 'en' });
  const zhLayout = makeLayout({ u2Lang: 'zh' });

  const store = createInkStore();
  store.addStroke({
    id: 'st-body-en',
    tool: 'highlighter',
    color: '#fde047',
    width: 14,
    anchorType: 'section',
    sectionId: 's2',
    unitId: 'u2',
    dx: 20,
    dy: 30,
    lang: 'en',
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
  });
  store.addStroke({
    id: 'st-margin',
    tool: 'pen',
    color: '#18181b',
    width: 2,
    anchorType: 'section',
    sectionId: 's2',
    dx: 800,
    dy: 80,
    lang: 'both',
    points: [{ x: 0, y: 0 }, { x: 40, y: 20 }],
  });

  assert.equal(store.isVisible(store.strokes[0], enLayout), true);
  assert.equal(store.isVisible(store.strokes[0], zhLayout), false);
  assert.equal(store.isVisible(store.strokes[1], zhLayout), true);

  const badges = store.getHiddenLangBadges(zhLayout);
  assert.equal(badges.get('u2'), 'en');
  assert.equal(store.getHiddenLangBadges(enLayout).size, 0);
});

test('eraser hitTestStroke removes only currently visible strokes and undo/redo respects language layer', () => {
  const enLayout = makeLayout({ u2Lang: 'en' });
  const zhLayout = makeLayout({ u2Lang: 'zh' });
  const store = createInkStore();

  store.addStroke({
    id: 'st-en',
    tool: 'pen',
    color: '#18181b',
    width: 2,
    anchorType: 'section',
    sectionId: 's2',
    unitId: 'u2',
    dx: 10,
    dy: 10,
    lang: 'en',
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
  });

  // Segment distance sanity check
  assert.equal(hitTestStroke([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 50, y: 4 }, 8), true);
  assert.equal(hitTestStroke([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 50, y: 20 }, 8), false);

  // In Chinese view, erasing at the English stroke's old location must NOT delete hidden English ink
  const removedInZh = store.eraseAt({ x: 190, y: 1270 }, 15, zhLayout);
  assert.equal(removedInZh.length, 0);
  assert.equal(store.strokes.length, 1);

  // Undo in Chinese view does not undo hidden English stroke
  assert.equal(store.undo(zhLayout), false);
  assert.equal(store.strokes.length, 1);

  // In English view, erasing hits and deletes it; undo restores it; redo removes it again
  const removedInEn = store.eraseAt({ x: 190, y: 1270 }, 15, enLayout);
  assert.equal(removedInEn.length, 1);
  assert.equal(store.strokes.length, 0);

  assert.equal(store.undo(enLayout), true);
  assert.equal(store.strokes.length, 1);

  assert.equal(store.redo(enLayout), true);
  assert.equal(store.strokes.length, 0);
});

test('strokes drawn over or beside a collapsed section fall back to world anchor and remain visible', () => {
  const collapsed = makeLayout({ s1Collapsed: true, s2Top: 310 });
  const anchor = classifyAnchor({ x: 200, y: 220, w: 60, h: 12 }, collapsed);
  assert.equal(anchor.anchorType, 'world');
  const pos = resolveAnchoredPos(anchor, collapsed);
  assert.equal(pos.visible, true);
  assert.equal(pos.x, 200);
  assert.equal(pos.y, 220);
});

test('unit-anchored margin card with lang="both" tracks intra-section unit reflow and stays visible across EN/ZH', () => {
  const before = makeLayout({ s2Top: 1200, u2Lang: 'en' });
  const afterFlip = makeLayout({ s2Top: 1200, u2Lang: 'zh' });
  // Simulate earlier paragraph inside s2 shrinking by 60px, pulling u2 up by 60px
  afterFlip.units.get('u2').top -= 60;

  const card = { anchorType: 'section', sectionId: 's2', unitId: 'u2', dx: 790, dy: 0, lang: 'both' };
  const pBefore = resolveAnchoredPos(card, before);
  const pAfter = resolveAnchoredPos(card, afterFlip);
  assert.equal(pBefore.visible, true);
  assert.equal(pAfter.visible, true);
  assert.equal(pBefore.y - pAfter.y, 60);
});
