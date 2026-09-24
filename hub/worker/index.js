// US Pizza Operations hub — Worker
//   /api/*          -> hub API (empty for now; add metrics endpoints here later)
//   everything else -> the React app (./dist)

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/api/health') return json({ ok: true });
    // e.g. if (pathname === '/api/summary') return handleSummary(request, env);

    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
