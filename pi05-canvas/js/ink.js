/**
 * Section-anchored, language-scoped vector handwriting core for Paper Canvas v2.
 * Pure geometry & anchor functions run in both Node tests and browser SVG layer.
 */

const MARGIN_BAND = 120;

function round1(n) {
  return Math.round(n * 10) / 10;
}

export function smoothPointsToPath(points) {
  if (!points || points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M${round1(p.x)} ${round1(p.y)} L${round1(p.x + 0.2)} ${round1(p.y + 0.2)}`;
  }
  if (points.length === 2) {
    return `M${round1(points[0].x)} ${round1(points[0].y)} L${round1(points[1].x)} ${round1(points[1].y)}`;
  }
  let d = `M${round1(points[0].x)} ${round1(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const curr = points[i];
    const next = points[i + 1];
    const mx = (curr.x + next.x) / 2;
    const my = (curr.y + next.y) / 2;
    d += ` Q${round1(curr.x)} ${round1(curr.y)} ${round1(mx)} ${round1(my)}`;
  }
  const last = points[points.length - 1];
  d += ` L${round1(last.x)} ${round1(last.y)}`;
  return d;
}

export function effectiveStrokeWidth(points, baseWidth = 2) {
  if (!points || !points.length) return baseWidth;
  const pressures = points.map((p) => p.p).filter((p) => typeof p === 'number' && p > 0 && Math.abs(p - 0.5) > 0.02);
  if (!pressures.length) return baseWidth;
  const avg = pressures.reduce((a, b) => a + b, 0) / pressures.length;
  return round1(Math.max(baseWidth * 0.65, Math.min(baseWidth * 1.65, baseWidth * (0.65 + avg * 0.9))));
}

function distSqPointToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return (p.x - px) ** 2 + (p.y - py) ** 2;
}

export function hitTestStroke(worldPoints, eraserPt, radius = 12) {
  if (!worldPoints || !worldPoints.length) return false;
  const r2 = radius * radius;
  if (worldPoints.length === 1) {
    return (eraserPt.x - worldPoints[0].x) ** 2 + (eraserPt.y - worldPoints[0].y) ** 2 <= r2;
  }
  for (let i = 0; i < worldPoints.length - 1; i++) {
    if (distSqPointToSegment(eraserPt, worldPoints[i], worldPoints[i + 1]) <= r2) {
      return true;
    }
  }
  return false;
}

export function classifyAnchor(bbox, layout) {
  if (!layout || !layout.sections || layout.sections.size === 0) {
    return { anchorType: 'world', x: bbox.x, y: bbox.y, lang: 'both' };
  }

  const cx = bbox.x + (bbox.w || 0) / 2;
  const cy = bbox.y + (bbox.h || 0) / 2;
  const paperLeft = layout.paperLeft ?? 0;
  const paperRight = layout.paperRight ?? 740;

  // 1. Inside paper body -> anchor to overlapping unit with its active language (2A)
  if (cx >= paperLeft && cx <= paperRight && layout.units) {
    let bestUnit = null;
    let bestDist = Infinity;
    for (const [unitId, u] of layout.units.entries()) {
      const sec = layout.sections.get(u.secId);
      if (sec && sec.collapsed) continue;
      if (cy >= u.top - 4 && cy <= u.top + u.height + 4) {
        return {
          anchorType: 'section',
          sectionId: u.secId,
          unitId,
          dx: round1(bbox.x - u.left),
          dy: round1(bbox.y - u.top),
          lang: u.lang || 'en',
        };
      }
      const midY = u.top + u.height / 2;
      const d = Math.abs(cy - midY);
      if (d < bestDist && d < 36) {
        bestDist = d;
        bestUnit = { unitId, u };
      }
    }
    if (bestUnit) {
      const { unitId, u } = bestUnit;
      return {
        anchorType: 'section',
        sectionId: u.secId,
        unitId,
        dx: round1(bbox.x - u.left),
        dy: round1(bbox.y - u.top),
        lang: u.lang || 'en',
      };
    }
  }

  // 2. Within paper width + ±120px side margin -> anchor to expanded section, visible in both languages
  if (cx >= paperLeft - MARGIN_BAND && cx <= paperRight + MARGIN_BAND) {
    let bestSec = null;
    let bestDist = Infinity;
    for (const [secId, sec] of layout.sections.entries()) {
      if (sec.collapsed) continue;
      if (cy >= sec.top - 16 && cy <= sec.top + sec.height + 16) {
        return {
          anchorType: 'section',
          sectionId: secId,
          unitId: null,
          dx: round1(bbox.x - paperLeft),
          dy: round1(bbox.y - sec.top),
          lang: 'both',
        };
      }
      const midY = sec.top + sec.height / 2;
      const d = Math.abs(cy - midY);
      if (d < bestDist) {
        bestDist = d;
        bestSec = { secId, sec };
      }
    }
    if (bestSec && bestDist < 120) {
      return {
        anchorType: 'section',
        sectionId: bestSec.secId,
        unitId: null,
        dx: round1(bbox.x - paperLeft),
        dy: round1(bbox.y - bestSec.sec.top),
        lang: 'both',
      };
    }
  }

  // 3. Far blank canvas -> world coordinates
  return {
    anchorType: 'world',
    x: round1(bbox.x),
    y: round1(bbox.y),
    lang: 'both',
  };
}

export function resolveAnchoredPos(item, layout) {
  if (!item) return { x: 0, y: 0, visible: false };
  if (item.anchorType !== 'section' || !item.sectionId) {
    return { x: item.x ?? 0, y: item.y ?? 0, visible: true };
  }
  if (!layout || !layout.sections) {
    return { x: item.x ?? 0, y: item.y ?? 0, visible: true };
  }

  const sec = layout.sections.get(item.sectionId);
  if (!sec || sec.collapsed) {
    return { x: 0, y: 0, visible: false, hiddenByCollapse: true };
  }

  if (item.unitId && layout.units) {
    const u = layout.units.get(item.unitId);
    if (!u) {
      return { x: 0, y: 0, visible: false, hiddenByCollapse: true };
    }
    const x = round1(u.left + (item.dx || 0));
    const y = round1(u.top + (item.dy || 0));
    if (item.lang && item.lang !== 'both' && u.lang && u.lang !== item.lang) {
      return { x, y, visible: false, hiddenByLang: item.lang };
    }
    return { x, y, visible: true };
  }

  const paperLeft = layout.paperLeft ?? 0;
  return {
    x: round1(paperLeft + (item.dx || 0)),
    y: round1(sec.top + (item.dy || 0)),
    visible: true,
  };
}

function strokeInActiveLayer(stroke, layout) {
  return resolveAnchoredPos(stroke, layout).visible;
}

export function createInkStore(initialStrokes = []) {
  const strokes = Array.isArray(initialStrokes) ? initialStrokes.map((s) => ({ ...s })) : [];
  const undoStack = [];
  const redoStack = [];

  return {
    strokes,

    load(nextStrokes) {
      strokes.length = 0;
      undoStack.length = 0;
      redoStack.length = 0;
      for (const s of nextStrokes || []) strokes.push({ ...s });
    },

    addStroke(stroke) {
      const st = { ...stroke };
      strokes.push(st);
      undoStack.push({ op: 'add', stroke: st });
      redoStack.length = 0;
      return st;
    },

    isVisible(stroke, layout) {
      return strokeInActiveLayer(stroke, layout);
    },

    eraseAt(worldPt, radius, layout) {
      const removed = [];
      for (let i = strokes.length - 1; i >= 0; i--) {
        const st = strokes[i];
        const pos = resolveAnchoredPos(st, layout);
        if (!pos.visible) continue;
        const worldPts = (st.points || []).map((pt) => ({ x: pos.x + pt.x, y: pos.y + pt.y }));
        const hitRadius = radius + (st.width || 2) * 0.5;
        if (hitTestStroke(worldPts, worldPt, hitRadius)) {
          strokes.splice(i, 1);
          removed.push(st);
          undoStack.push({ op: 'remove', stroke: st });
        }
      }
      if (removed.length) redoStack.length = 0;
      return removed;
    },

    undo(layout) {
      for (let i = undoStack.length - 1; i >= 0; i--) {
        const entry = undoStack[i];
        if (!strokeInActiveLayer(entry.stroke, layout)) continue;
        undoStack.splice(i, 1);
        if (entry.op === 'add') {
          const idx = strokes.findIndex((s) => s.id === entry.stroke.id);
          if (idx >= 0) strokes.splice(idx, 1);
        } else if (entry.op === 'remove') {
          if (!strokes.some((s) => s.id === entry.stroke.id)) {
            strokes.push(entry.stroke);
          }
        }
        redoStack.push(entry);
        return true;
      }
      return false;
    },

    redo(layout) {
      for (let i = redoStack.length - 1; i >= 0; i--) {
        const entry = redoStack[i];
        if (!strokeInActiveLayer(entry.stroke, layout)) continue;
        redoStack.splice(i, 1);
        if (entry.op === 'add') {
          if (!strokes.some((s) => s.id === entry.stroke.id)) {
            strokes.push(entry.stroke);
          }
        } else if (entry.op === 'remove') {
          const idx = strokes.findIndex((s) => s.id === entry.stroke.id);
          if (idx >= 0) strokes.splice(idx, 1);
        }
        undoStack.push(entry);
        return true;
      }
      return false;
    },

    getHiddenLangBadges(layout) {
      const badges = new Map();
      for (const st of strokes) {
        if (!st.unitId) continue;
        const res = resolveAnchoredPos(st, layout);
        if (res.hiddenByLang && !badges.has(st.unitId)) {
          badges.set(st.unitId, res.hiddenByLang);
        }
      }
      return badges;
    },

    countInRect(rect, layout) {
      let count = 0;
      for (const st of strokes) {
        const pos = resolveAnchoredPos(st, layout);
        if (!pos.visible) continue;
        const hit = (st.points || []).some((pt) => {
          const wx = pos.x + pt.x;
          const wy = pos.y + pt.y;
          return wx >= rect.x && wx <= rect.x + rect.w && wy >= rect.y && wy <= rect.y + rect.h;
        });
        if (hit) count++;
      }
      return count;
    },
  };
}

export function renderInkLayer(svgEl, store, layout) {
  if (!svgEl || !store) return;
  const hiParts = [];
  const penParts = [];

  for (const st of store.strokes) {
    const pos = resolveAnchoredPos(st, layout);
    if (!pos.visible) continue;
    const d = st.d || smoothPointsToPath(st.points);
    if (!d) continue;
    const w = st.tool === 'highlighter' ? (st.width || 16) : effectiveStrokeWidth(st.points, st.width || 2.2);
    const pathEl = `<path d="${d}" transform="translate(${pos.x},${pos.y})" fill="none" stroke="${st.color || '#18181b'}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
    if (st.tool === 'highlighter') hiParts.push(pathEl);
    else penParts.push(pathEl);
  }

  svgEl.innerHTML =
    `<g class="ink-hi" opacity="0.42" style="mix-blend-mode:multiply">${hiParts.join('')}</g>` +
    `<g class="ink-pen">${penParts.join('')}</g>`;
}
