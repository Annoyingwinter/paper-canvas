import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PREFS = {
  apiKey: '',
  apiBase: '',
  model: 'deepseek-chat',
  endpoint: '/api/chat',
  penDirectDraw: true,
  translateProvider: 'auto',
  lastPaperHash: '',
};

const EMPTY_ANNOTATIONS = {
  strokes: [],
  texts: [],
  notes: [],
  qa: [],
  openChains: [],
  chainAnchors: {},
  chainSourceRef: {},
  chainCustomPos: {},
};

function safeFileKey(raw) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) throw new Error('Invalid storage key');
  return cleaned;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function createDiskStore(dataDir) {
  const root = path.resolve(dataDir);
  const dirs = {
    papers: path.join(root, 'papers'),
    translations: path.join(root, 'translations'),
    annotations: path.join(root, 'annotations'),
  };
  const prefsPath = path.join(root, 'prefs.json');

  for (const d of Object.values(dirs)) {
    fs.mkdirSync(d, { recursive: true });
  }

  return {
    root,

    getPaper(hash) {
      if (!hash) return null;
      return readJsonSafe(path.join(dirs.papers, `${safeFileKey(hash)}.json`), null);
    },

    savePaper(record) {
      if (!record || !record.hash) throw new Error('Paper record requires hash');
      const prev = this.getPaper(record.hash) || {};
      const next = {
        ...prev,
        ...record,
        updatedAt: Date.now(),
      };
      writeJsonAtomic(path.join(dirs.papers, `${safeFileKey(record.hash)}.json`), next);
      return next;
    },

    listPapers() {
      if (!fs.existsSync(dirs.papers)) return [];
      const out = [];
      for (const name of fs.readdirSync(dirs.papers)) {
        if (!name.endsWith('.json')) continue;
        const p = readJsonSafe(path.join(dirs.papers, name), null);
        if (!p || !p.hash) continue;
        const ann = this.getAnnotations(p.hash);
        out.push({
          hash: p.hash,
          filename: p.filename || 'main.tex',
          title: p.title || p.filename || p.hash,
          arxivId: p.arxivId || null,
          sectionCount: p.sectionCount || 0,
          noteCount: (ann.notes?.length || 0) + (ann.texts?.filter((t) => t.text?.trim()).length || 0) + (ann.qa?.length || 0),
          strokeCount: ann.strokes?.length || 0,
          updatedAt: p.updatedAt || 0,
        });
      }
      return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },

    getTranslations(hash) {
      if (!hash) return {};
      const row = readJsonSafe(path.join(dirs.translations, `${safeFileKey(hash)}.json`), null);
      return row && row.map ? row.map : {};
    },

    saveTranslations(hash, map) {
      if (!hash) return;
      writeJsonAtomic(path.join(dirs.translations, `${safeFileKey(hash)}.json`), {
        hash,
        map: { ...(map || {}) },
        updatedAt: Date.now(),
      });
    },

    mergeTranslations(hash, patchMap) {
      if (!hash) throw new Error('hash required');
      const existing = this.getTranslations(hash);
      const merged = { ...existing };
      let addedCount = 0;
      for (const [uid, val] of Object.entries(patchMap || {})) {
        if (typeof val !== 'string') continue;
        const trimmed = val.trim();
        if (!trimmed) continue;
        merged[uid] = trimmed;
        addedCount++;
      }
      this.saveTranslations(hash, merged);
      return { merged, addedCount, totalCount: Object.keys(merged).length };
    },

    getAnnotations(hash) {
      if (!hash) return structuredClone(EMPTY_ANNOTATIONS);
      const row = readJsonSafe(path.join(dirs.annotations, `${safeFileKey(hash)}.json`), null);
      if (!row || !row.data) return structuredClone(EMPTY_ANNOTATIONS);
      return { ...structuredClone(EMPTY_ANNOTATIONS), ...row.data };
    },

    saveAnnotations(hash, data) {
      if (!hash) return;
      writeJsonAtomic(path.join(dirs.annotations, `${safeFileKey(hash)}.json`), {
        hash,
        data: { ...structuredClone(EMPTY_ANNOTATIONS), ...(data || {}) },
        updatedAt: Date.now(),
      });
    },

    appendNote(hash, { quote = '', text = '', sectionTitle = '' } = {}) {
      if (!hash) throw new Error('hash required');
      const ann = this.getAnnotations(hash);
      const note = {
        id: 'n-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        anchorType: 'world',
        x: 796,
        y: 120 + (ann.notes.length % 8) * 140,
        lang: 'both',
        quote: String(quote || ''),
        text: String(text || ''),
        sectionTitle: String(sectionTitle || ''),
        unitId: null,
        createdAt: Date.now(),
      };
      ann.notes.push(note);
      this.saveAnnotations(hash, ann);
      return note;
    },

    getPrefs() {
      return { ...DEFAULT_PREFS, ...readJsonSafe(prefsPath, {}) };
    },

    getPublicPrefs() {
      const p = this.getPrefs();
      const { apiKey, ...rest } = p;
      return { ...rest, hasSavedKey: Boolean((apiKey || '').trim()) };
    },

    savePrefs(patch) {
      const merged = { ...this.getPrefs(), ...(patch || {}) };
      writeJsonAtomic(prefsPath, merged);
      return merged;
    },
  };
}
