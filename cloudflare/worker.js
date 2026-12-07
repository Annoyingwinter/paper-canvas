import { handleChat, handleHealth } from '../deploy/proxy-core.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return handleHealth(env);
    }
    if (url.pathname === '/api/chat') {
      return handleChat(request, env);
    }

    // Redirect root to /pi05-canvas/ for parity with local & Vercel URLs
    if (url.pathname === '/') {
      return Response.redirect(new URL('/pi05-canvas/', url), 302);
    }

    // Map /pi05-canvas/* cleanly onto the ./pi05-canvas assets directory
    if (url.pathname.startsWith('/pi05-canvas')) {
      const stripped = url.pathname.slice('/pi05-canvas'.length) || '/';
      const assetUrl = new URL(stripped + url.search, url.origin);
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }

    return env.ASSETS.fetch(request);
  },
};
