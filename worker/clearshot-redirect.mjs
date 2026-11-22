const destination = 'https://pixpress.classtools.vn/#metadata';

export default {
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/health' && request.method === 'GET') {
      return Response.json(
        { ok: true, service: 'clearshot', runtime: 'cloudflare-workers', redirect: destination },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    return new Response(null, {
      status: 302,
      headers: { Location: destination, 'Cache-Control': 'no-store' }
    });
  }
};
