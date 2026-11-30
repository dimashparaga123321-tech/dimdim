const site = 'https://dimashparaga123321-tech.github.io';
const photo = /^[a-f0-9]{64}\.(webp|jpg|png)$/;
const types = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };
const headers = {
  'Access-Control-Allow-Origin': site,
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', value);
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const method = request.method;
    const json = (value, status = 200) => Response.json(value, { headers, status });
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (!env.CATALOG) return json({ error: 'Storage not configured' }, 503);
    const filename = path.startsWith('/photos/') ? path.slice(8) : '';
    if (photo.test(filename) && ['GET', 'HEAD'].includes(method)) {
      const item = await env.CATALOG.prepare('SELECT bytes FROM photos WHERE name=?').bind(filename).first();
      if (!item) return json({ error: 'Not found' }, 404);
      return new Response(method === 'HEAD' ? null : new Uint8Array(item.bytes), { headers: { ...headers,
        'Content-Type': types[filename.split('.').pop()], 'Cache-Control': 'public, max-age=31536000, immutable' } });
    }
    if (path === '/catalog' && method === 'GET') {
      const item = await env.CATALOG.prepare('SELECT body FROM catalog WHERE id=1').first();
      return json(item ? JSON.parse(item.body) : { revision: 0, content: { works: {}, texts: {}, hidden: [] } });
    }
    const password = request.headers.get('Authorization')?.slice(7);
    if (!env.EDITOR_PASSWORD || !request.headers.get('Authorization')?.startsWith('Bearer ') ||
        !password || password.length > 256 || password !== env.EDITOR_PASSWORD) return json({ error: 'Unauthorized' }, 401);
    if (path === '/session' && method === 'POST') return json(true);
    if (photo.test(filename) && method === 'PUT') {
      if (Number(request.headers.get('Content-Length')) > 286720) return json({ error: 'Photo too large' }, 413);
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > 286720 || await digest(bytes) !== filename.split('.')[0]) {
        return json({ error: 'Invalid photo' }, 400);
      }
      await env.CATALOG.prepare('INSERT OR IGNORE INTO photos(name,bytes) VALUES (?,?)').bind(filename, bytes).run();
      return json({ filename });
    }
    if (path === '/catalog' && method === 'PUT') {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 1900000) return json({ error: 'Catalog too large' }, 413);
      let next;
      try { next = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }
      const content = next?.content;
      if (!Number.isSafeInteger(next?.revision) || !content?.works || !content.texts || !Array.isArray(content.hidden) ||
          Object.values(content.works).some(work => !Array.isArray(work?.photos) || !work.photos.length ||
            work.photos.some(name => typeof name !== 'string' || !photo.test(name)))) return json({ error: 'Invalid catalog' }, 400);
      const saved = await env.CATALOG.prepare('UPDATE catalog SET revision=?, body=? WHERE id=1 AND revision=?')
        .bind(next.revision, raw, next.revision - 1).run();
      return saved.meta.changes === 1 ? json(next) : json({ error: 'Conflict' }, 409);
    }
    return json({ error: 'Not found' }, 404);
  }
};
