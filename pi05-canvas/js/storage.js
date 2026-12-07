/**
 * IndexedDB persistence layer per paper hash + localStorage user prefs.
 * Falls back cleanly to in-memory storage when IndexedDB is unavailable.
 */

const DB_NAME = 'paper-canvas-v2';
const DB_VERSION = 1;
const PREFS_KEY = 'pcv2-prefs';

const DEFAULT_PREFS = {
  apiKey: '',
  apiBase: '',
  model: 'deepseek-chat',
  endpoint: '/api/chat',
  penDirectDraw: true,
  lastPaperHash: '',
};

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('papers')) db.createObjectStore('papers', { keyPath: 'hash' });
      if (!db.objectStoreNames.contains('translations')) db.createObjectStore('translations', { keyPath: 'hash' });
      if (!db.objectStoreNames.contains('annotations')) db.createObjectStore('annotations', { keyPath: 'hash' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

function idbGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, storeName, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export function createStorage(opts = {}) {
  const forceMemory = !!opts.forceMemory;
  const mem = {
    papers: new Map(),
    translations: new Map(),
    annotations: new Map(),
    prefs: { ...DEFAULT_PREFS },
  };
  let dbPromise = null;

  async function getDb() {
    if (forceMemory || typeof indexedDB === 'undefined') return null;
    if (!dbPromise) {
      dbPromise = openDb().catch(() => null);
    }
    return dbPromise;
  }

  function readLocalPrefs() {
    if (forceMemory || typeof localStorage === 'undefined') return { ...mem.prefs };
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return { ...DEFAULT_PREFS };
      return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function writeLocalPrefs(next) {
    mem.prefs = { ...DEFAULT_PREFS, ...next };
    if (forceMemory || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(mem.prefs));
    } catch {
      // Ignore quota or storage restriction errors
    }
  }

  return {
    async getPaper(hash) {
      if (!hash) return null;
      const db = await getDb();
      if (db) {
        try {
          const row = await idbGet(db, 'papers', hash);
          if (row) return row;
        } catch {
          // fall through to memory
        }
      }
      return mem.papers.get(hash) || null;
    },

    async savePaper(record) {
      if (!record || !record.hash) return;
      const copy = { ...record, updatedAt: Date.now() };
      mem.papers.set(record.hash, copy);
      const db = await getDb();
      if (db) {
        try {
          await idbPut(db, 'papers', copy);
        } catch {
          // keep memory fallback
        }
      }
    },

    async getTranslations(hash) {
      if (!hash) return {};
      const db = await getDb();
      if (db) {
        try {
          const row = await idbGet(db, 'translations', hash);
          if (row && row.map) return row.map;
        } catch {
          // fall through
        }
      }
      return mem.translations.get(hash) || {};
    },

    async saveTranslations(hash, map) {
      if (!hash) return;
      const copy = { ...(map || {}) };
      mem.translations.set(hash, copy);
      const db = await getDb();
      if (db) {
        try {
          await idbPut(db, 'translations', { hash, map: copy, updatedAt: Date.now() });
        } catch {
          // keep memory fallback
        }
      }
    },

    async getAnnotations(hash) {
      const empty = { strokes: [], texts: [], notes: [], qa: [], chains: {}, openChains: [] };
      if (!hash) return empty;
      const db = await getDb();
      if (db) {
        try {
          const row = await idbGet(db, 'annotations', hash);
          if (row && row.data) return { ...empty, ...row.data };
        } catch {
          // fall through
        }
      }
      const m = mem.annotations.get(hash);
      return m ? { ...empty, ...m } : empty;
    },

    async saveAnnotations(hash, data) {
      if (!hash) return;
      const copy = JSON.parse(JSON.stringify(data || {}));
      mem.annotations.set(hash, copy);
      const db = await getDb();
      if (db) {
        try {
          await idbPut(db, 'annotations', { hash, data: copy, updatedAt: Date.now() });
        } catch {
          // keep memory fallback
        }
      }
    },

    getPrefs() {
      return readLocalPrefs();
    },

    savePrefs(patch) {
      const merged = { ...readLocalPrefs(), ...(patch || {}) };
      writeLocalPrefs(merged);
      return merged;
    },

    getLastPaperHash() {
      return readLocalPrefs().lastPaperHash || '';
    },

    setLastPaperHash(hash) {
      return this.savePrefs({ lastPaperHash: hash || '' });
    },
  };
}
