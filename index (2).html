'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { routes, me, err, send } = require('./lib');
const { initDb, seed, ensureAdmin } = require('./db');
require('./routes-user'); require('./routes-admin');
const PORT = +process.env.PORT || 3000;

/* ---------- server ---------- */
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/admin': 'admin.html', '/admin.html': 'admin.html', '/style.css': 'style.css' };
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'same-origin');
    if (req.method === 'GET' && PAGES[p]) {
      const f = PAGES[p];
      res.writeHead(200, { 'Content-Type': f.endsWith('css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, f)));
    }
    if (!p.startsWith('/api/')) throw err(404, 'Not found');
    if (req.method !== 'GET' && req.headers['x-csrf'] !== '1') throw err(403, 'Forbidden');
    const r = routes.find(r => r.m === req.method && r.re.test(p));
    if (!r) throw err(404, 'Not found');
    const user = await me(req);
    if (r.role && !user) throw err(401, 'Please log in.');
    if (r.role === 'admin' && user.role !== 'admin') throw err(403, 'Administrators only.');
    await r.f({ req, res, u, g: p.match(r.re).groups || {}, user });
  } catch (e) {
    if (!e.code || typeof e.code !== 'number') console.error(e);
    if (!res.headersSent) send(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'Server error. Please try again.' });
  }
}).on('clientError', (e, s) => s.destroy());

(async () => {
  await initDb(); await seed(); await ensureAdmin();
  server.listen(PORT, () => console.log('AI Master NG running on port ' + PORT));
})().catch(e => { console.error('Startup failed:', e); process.exit(1); });
