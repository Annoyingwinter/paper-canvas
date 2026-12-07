import zlib from 'node:zlib';

const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024; // 30 MiB cap
const MAX_DECOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MiB zip-bomb guard
const MAX_EXPANDED_CHARS = 20 * 1024 * 1024; // 20M char \input expansion cap
const MAX_REDIRECTS = 5;
const ALLOWED_ARXIV_HOSTS = new Set(['arxiv.org', 'www.arxiv.org', 'export.arxiv.org']);

const ARXIV_ID_RE = /^(?:\d{4}\.\d{4,5}|[a-z][a-z\-]+(?:\.[a-z\-]+)?\/\d{7})(?:v\d+)?$/i;

export function normalizeArxivId(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new Error('请提供合法的 arXiv ID 或链接（例如 2504.16054）');

  if (/^https?:\/\//i.test(raw)) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      throw new Error('arXiv 链接格式不合法');
    }
    const host = u.hostname.toLowerCase();
    if (host !== 'arxiv.org' && host !== 'www.arxiv.org' && host !== 'export.arxiv.org') {
      throw new Error('仅支持从 arxiv.org 拉取论文源码');
    }
    const m = u.pathname.match(/^\/(?:abs|pdf|e-print|src|html)\/(.+?)(?:\.pdf)?\/?$/i);
    if (!m) throw new Error('无法从该 arXiv 链接提取论文 ID');
    raw = m[1];
  }

  raw = raw.replace(/^arXiv:/i, '').replace(/\.pdf$/i, '').trim();
  if (raw.includes('..') || raw.includes('\\') || !ARXIV_ID_RE.test(raw)) {
    throw new Error(`不合法的 arXiv ID：${input}`);
  }
  return raw;
}

function isSafeArchivePath(entryName) {
  if (!entryName || entryName.startsWith('/') || entryName.startsWith('\\') || /^[a-zA-Z]:/.test(entryName)) {
    return false;
  }
  const segs = entryName.replace(/\\/g, '/').split('/');
  return !segs.some((s) => s === '..');
}

function parseTarChecksum(header) {
  const raw = header.toString('ascii', 148, 156).replace(/\0.*$/, '').trim();
  if (!raw || !/^[0-7]+$/.test(raw)) return false;
  const expected = parseInt(raw, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  return sum === expected;
}

function extractTarEntries(buf) {
  if (buf.length < 512) return null;
  if (!parseTarChecksum(buf.subarray(0, 512))) return null;

  const files = new Map();
  let offset = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    // End of archive: two zero blocks
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;
    if (!parseTarChecksum(header)) break;

    const namePart = header.toString('utf-8', 0, 100).replace(/\0.*$/, '');
    const prefixPart = header.toString('utf-8', 345, 500).replace(/\0.*$/, '');
    const fullName = (prefixPart ? `${prefixPart}/${namePart}` : namePart).replace(/^\.\//, '');
    const sizeRaw = header.toString('ascii', 124, 136).replace(/\0.*$/, '').trim();
    const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 0);

    offset += 512;
    if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) break;

    if ((typeFlag === '0' || typeFlag === '\0') && isSafeArchivePath(fullName)) {
      if (/\.tex$/i.test(fullName)) {
        files.set(fullName.replace(/\\/g, '/'), buf.subarray(offset, offset + size).toString('utf-8'));
      }
    }

    offset += size;
    const rem = size % 512;
    if (rem) offset += 512 - rem;
  }
  return files;
}

function inlineLocalInputs(mainName, src, filesMap, depth = 0, visited = new Set([mainName]), budget = { remaining: MAX_EXPANDED_CHARS }) {
  if (depth > 3 || !filesMap || filesMap.size <= 1 || budget.remaining <= 0) return src;
  const baseDir = mainName.includes('/') ? mainName.slice(0, mainName.lastIndexOf('/') + 1) : '';
  return src.replace(/\\(?:input|include)\{([^}]+)\}/g, (full, target) => {
    if (budget.remaining <= 0) return full;
    const clean = target.trim().replace(/^\.\//, '');
    if (!isSafeArchivePath(clean)) return full;
    const candidates = [
      baseDir + clean,
      baseDir + clean + '.tex',
      clean,
      clean + '.tex',
    ];
    for (const c of candidates) {
      if (filesMap.has(c) && !visited.has(c)) {
        const piece = filesMap.get(c);
        if (piece.length > budget.remaining) {
          budget.remaining = 0;
          return full;
        }
        budget.remaining -= piece.length;
        const nextVisited = new Set(visited);
        nextVisited.add(c);
        return inlineLocalInputs(c, piece, filesMap, depth + 1, nextVisited, budget);
      }
    }
    return full;
  });
}

export function extractMainTexFromArchive(rawBuffer) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  let unpacked = buf;
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    unpacked = zlib.gunzipSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  }

  const tarTex = extractTarEntries(unpacked);
  if (tarTex && tarTex.size > 0) {
    const entries = [...tarTex.entries()];
    const withDoc = entries.filter(([, text]) => /\\begin\{document\}/.test(text));
    const pool = withDoc.length ? withDoc : entries;

    pool.sort(([nameA, textA], [nameB, textB]) => {
      const score = (n) => {
        const lower = n.toLowerCase();
        if (lower === 'main.tex') return 0;
        if (lower.endsWith('/main.tex')) return 1;
        if (lower === 'paper.tex') return 2;
        return 10 + n.split('/').length;
      };
      const diff = score(nameA) - score(nameB);
      return diff !== 0 ? diff : textB.length - textA.length;
    });

    const [filename, mainSrc] = pool[0];
    return {
      filename,
      src: inlineLocalInputs(filename, mainSrc, tarTex),
      texFiles: [...tarTex.keys()],
    };
  }

  const asText = unpacked.toString('utf-8');
  if (/\\begin\{document\}|\\section\*?\{/.test(asText)) {
    return { filename: 'main.tex', src: asText, texFiles: ['main.tex'] };
  }
  throw new Error('压缩包中未找到可解析的 LaTeX (.tex) 源码（该论文可能仅上传了 PDF）');
}

export async function fetchArxivLatex(input, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 30000;
  const arxivId = normalizeArxivId(input);
  let currentUrl = `https://arxiv.org/e-print/${arxivId}`;

  let resp = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    resp = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'paper-viz-mcp/1.0 (academic reader)' },
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers?.get('location');
      if (!loc) throw new Error('arXiv 重定向缺少 Location 头');
      if (hop === MAX_REDIRECTS) throw new Error('arXiv 重定向次数过多');
      let nextUrl;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        throw new Error('arXiv 重定向目标不合法');
      }
      if (nextUrl.protocol !== 'https:' || !ALLOWED_ARXIV_HOSTS.has(nextUrl.hostname.toLowerCase())) {
        throw new Error(`安全拦截：拒绝重定向到非 arxiv.org 地址（${nextUrl.origin}）`);
      }
      currentUrl = nextUrl.toString();
      continue;
    }
    break;
  }
  if (!resp || !resp.ok) {
    throw new Error(`从 arXiv 下载源码失败（HTTP ${resp?.status ?? 'unknown'}）：${arxivId}`);
  }

  const cl = Number(resp.headers?.get('content-length') || '0');
  if (cl > MAX_DOWNLOAD_BYTES) {
    throw new Error(`arXiv 源码包过大（超过 30 MiB 限制）`);
  }

  const chunks = [];
  let total = 0;
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DOWNLOAD_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error('arXiv 源码包过大（超过 30 MiB 限制）');
      }
      chunks.push(Buffer.from(value));
    }
  } else {
    const arrBuf = await resp.arrayBuffer();
    if (arrBuf.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error('arXiv 源码包过大（超过 30 MiB 限制）');
    }
    chunks.push(Buffer.from(arrBuf));
  }

  const { filename, src, texFiles } = extractMainTexFromArchive(Buffer.concat(chunks));
  return { arxivId, filename, src, texFiles };
}
