/**
 * Shared Web-Standard DeepSeek proxy core for Vercel Edge Functions & Cloudflare Workers.
 * Matches server.py HTTP contract & security guards identically.
 */

const DEFAULT_API_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function errorResponse(status, code, message) {
  return jsonResponse(status, { error: { code, message } });
}

function isDisallowedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / cloud metadata 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / AWS-GCP metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isDisallowedIpv6(rawHost) {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true; // ULA
  if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) return true; // link-local
  if (host.startsWith('ff')) return true; // multicast
  // IPv4-mapped IPv6: ::ffff:a.b.c.d or ::ffff:7f00:1
  const mappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDotted) return isDisallowedIpv4(mappedDotted[1]);
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isDisallowedIpv4(ipv4);
  }
  return false;
}

export function validateApiBase(rawUrl, allowCustom = true) {
  if (!allowCustom) {
    const err = new Error('自定义 API Base URL 已被服务端禁用');
    err.code = 'custom_base_disabled';
    throw err;
  }
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    const err = new Error('自定义 API Base URL 格式不合法');
    err.code = 'invalid_api_base';
    throw err;
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    const err = new Error('自定义 API Base URL 必须使用 https://');
    err.code = 'invalid_api_base';
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error('API Base URL 不能包含认证凭据');
    err.code = 'invalid_api_base';
    throw err;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isDisallowedIpv4(host) ||
    isDisallowedIpv6(host)
  ) {
    const err = new Error('不允许访问本地、私网或内网保留地址');
    err.code = 'invalid_api_base';
    throw err;
  }
  return cleaned;
}

function buildCompletionsUrl(base) {
  const b = String(base || DEFAULT_API_BASE).replace(/\/+$/, '');
  return b.endsWith('/chat/completions') ? b : `${b}/chat/completions`;
}

function parseAllowCustom(env = {}) {
  const raw = env.ALLOW_CUSTOM_API_BASE;
  if (raw == null || raw === '') return true;
  return !['0', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}

export function handleHealth(env = {}) {
  return jsonResponse(200, {
    ok: true,
    hasServerKey: Boolean((env.DEEPSEEK_API_KEY || '').trim()),
    defaultModel: (env.DEEPSEEK_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL,
    allowCustomBase: parseAllowCustom(env),
  });
}

export async function handleChat(request, env = {}, fetchImpl = globalThis.fetch) {
  if (request.method !== 'POST') {
    return errorResponse(405, 'method_not_allowed', 'Only POST is supported');
  }

  const rawBody = await request.text();
  if (!rawBody || rawBody.length > MAX_BODY_BYTES) {
    return errorResponse(400, 'invalid_payload_size', '请求体为空或超过大小限制');
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return errorResponse(400, 'invalid_json', '请求体不是合法 JSON');
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.messages)) {
    return errorResponse(400, 'invalid_request', '请求体缺少 messages 数组');
  }

  const clientKey = (request.headers.get('X-Api-Key') || '').trim();
  const clientBase = (request.headers.get('X-Api-Base') || '').trim();
  const serverKey = (env.DEEPSEEK_API_KEY || '').trim();
  const defaultBase = (env.DEEPSEEK_API_BASE || DEFAULT_API_BASE).trim() || DEFAULT_API_BASE;
  const allowCustom = parseAllowCustom(env);

  let targetBase = defaultBase;
  let apiKey = clientKey || serverKey;

  if (clientBase) {
    if (!clientKey) {
      return errorResponse(
        400,
        'key_required_for_custom_base',
        '使用自定义 Base URL 时必须同时填写你自己的 API Key'
      );
    }
    try {
      targetBase = validateApiBase(clientBase, allowCustom);
    } catch (err) {
      const status = err.code === 'custom_base_disabled' ? 403 : 400;
      return errorResponse(status, err.code || 'invalid_api_base', err.message);
    }
    apiKey = clientKey;
  }

  if (!apiKey) {
    return errorResponse(
      401,
      'missing_api_key',
      '尚未配置 DeepSeek API Key，请在右上角「设置」中填写或配置服务端 DEEPSEEK_API_KEY'
    );
  }

  const upstreamPayload = {
    model: payload.model || (env.DEEPSEEK_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL,
    messages: payload.messages,
    stream: Boolean(payload.stream),
  };
  for (const k of ['temperature', 'max_tokens', 'top_p', 'response_format']) {
    if (payload[k] !== undefined && payload[k] !== null) {
      upstreamPayload[k] = payload[k];
    }
  }

  let resp;
  try {
    resp = await fetchImpl(buildCompletionsUrl(targetBase), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Accept: upstreamPayload.stream ? 'text/event-stream' : 'application/json',
        'User-Agent': 'paper-canvas-v2-edge/1.0',
      },
      body: JSON.stringify(upstreamPayload),
    });
  } catch (err) {
    return errorResponse(502, 'upstream_unreachable', `无法连接模型服务：${err?.message || 'network error'}`);
  }

  if (resp.status >= 300 && resp.status < 400) {
    return errorResponse(502, 'upstream_redirect_blocked', '安全策略拦截了上游重定向响应');
  }

  if (!resp.ok) {
    const rawErr = await resp.text().catch(() => '');
    let msg = rawErr.slice(0, 400) || `上游服务返回 HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(rawErr);
      if (parsed?.error?.message) msg = String(parsed.error.message);
      else if (typeof parsed?.error === 'string') msg = parsed.error;
    } catch {
      // plain text error
    }
    const code =
      resp.status === 401 || resp.status === 403
        ? 'upstream_auth_error'
        : resp.status === 429
          ? 'rate_limited'
          : 'upstream_error';
    return errorResponse(resp.status, code, msg);
  }

  if (upstreamPayload.stream) {
    return new Response(resp.body, {
      status: resp.status,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  return new Response(resp.body, {
    status: resp.status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
