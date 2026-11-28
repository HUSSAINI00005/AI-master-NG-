'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = +process.env.PORT || 3000, MAX = (+process.env.MAX_UPLOAD_MB || 8) * 1024 * 1024;
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const CFG = {
  price: 500, bank: process.env.BANK || 'OPay',
  account_name: process.env.ACCOUNT_NAME || 'Hussaini Abdussalam',
  account_no: process.env.ACCOUNT_NO || '9055666730',
  whatsapp: process.env.WHATSAPP || '2349055666730'
};
const PUB = {"kty":"EC","crv":"P-256","x":"3ng6b_N_6Ej7m48n4N2fi87WArSxUiHbsevN0mlrGyY","y":"44Ze5_voof-TE0RyvAmd5CiMPypA4elALHtUK4uI0Ds"}; // public key that verifies old signed access links

/* ---------- database (Postgres on Render, SQLite for local testing) ---------- */
let db;
async function initDb() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    let cs = process.env.DATABASE_URL, useSsl = process.env.PGSSL === '1';
    try { const u = new URL(cs); if (u.searchParams.has('sslmode')) useSsl = true; u.searchParams.delete('sslmode'); u.searchParams.delete('channel_binding'); cs = u.toString(); } catch (e) { }
    const pool = new Pool({ connectionString: cs, max: 5, connectionTimeoutMillis: 20000, idleTimeoutMillis: 10000, ssl: useSsl ? { rejectUnauthorized: process.env.PG_SSL_NOVERIFY !== '1' } : undefined });
    pool.on('error', e => console.error('Idle database connection closed:', e.message));
    const conv = s => { let i = 0; return s.replace(/\?/g, () => '$' + (++i)); };
    db = { blob: 'BYTEA', q: async (s, p = []) => (await pool.query(conv(s), p)).rows, run: async (s, p = []) => (await pool.query(conv(s), p)).rowCount };
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const s = new DatabaseSync(process.env.SQLITE_PATH || path.join(__dirname, 'dev.db'));
    s.exec('PRAGMA foreign_keys=ON');
    db = { blob: 'BLOB', q: async (q, p = []) => s.prepare(q).all(...p), run: async (q, p = []) => Number(s.prepare(q).run(...p).changes) };
  }
  const ddl = [
    `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,username TEXT UNIQUE NOT NULL,pass TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'student',active INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS modules(id TEXT PRIMARY KEY,title TEXT NOT NULL,category TEXT NOT NULL DEFAULT 'General',pos INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS lessons(id TEXT PRIMARY KEY,module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,title TEXT NOT NULL,lang TEXT NOT NULL DEFAULT 'en',body TEXT NOT NULL DEFAULT '',practice TEXT NOT NULL DEFAULT '',video TEXT NOT NULL DEFAULT '',free INTEGER NOT NULL DEFAULT 0,published INTEGER NOT NULL DEFAULT 1,pos INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,kind TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,data ${db.blob} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS progress(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,done TEXT NOT NULL,PRIMARY KEY(user_id,lesson_id))`
  ];
  for (const s of ddl) await db.run(s);
}
async function seed() {
  if (Number((await db.q('SELECT COUNT(*) AS n FROM modules'))[0].n) > 0) return;
  let m = []; try { m = JSON.parse(fs.readFileSync(path.join(__dirname, 'lessons.json'), 'utf8')); } catch (e) { return; }
  let i = 0;
  for (const x of m) {
    const mid = uid();
    await db.run('INSERT INTO modules(id,title,category,pos) VALUES(?,?,?,?)', [mid, x.t, 'AI Skills', ++i]);
    let j = 0;
    for (const l of x.l) await db.run('INSERT INTO lessons(id,module_id,title,lang,body,practice,video,free,published,pos,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)', [uid(), mid, l[0], 'en', l[1], l[2] || '', '', 0, 1, ++j, now()]);
  }
}
async function ensureAdmin() {
  const un = S(process.env.ADMIN_USERNAME, 80).toLowerCase(), pw = process.env.ADMIN_PASSWORD || '';
  if (!un || pw.length < 8) return console.warn('ADMIN_USERNAME / ADMIN_PASSWORD not set: no admin account created.');
  const r = await db.q('SELECT id FROM users WHERE username=?', [un]);
  if (r[0]) await db.run("UPDATE users SET role='admin',active=1 WHERE id=?", [r[0].id]);
  else await db.run('INSERT INTO users(id,name,username,pass,role,active,created) VALUES(?,?,?,?,?,?,?)', [uid(), 'Administrator', un, hash(pw), 'admin', 1, now()]);
}

/* ---------- helpers ---------- */
const uid = () => crypto.randomUUID(), now = () => new Date().toISOString();
const S = (x, n) => String(x == null ? '' : x).trim().slice(0, n);
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const hash = pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + crypto.scryptSync(pw, s, 64).toString('hex'); };
const verify = (pw, h) => { try { const [s, k] = h.split(':'); return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); } catch (e) { return false; } };
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const token = id => { const b = id + '.' + (Date.now() + 30 * 864e5); return b + '.' + sign(b); };
const cookie = (req, t, age = 2592000) => `s=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}` + (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');
const err = (code, msg) => Object.assign(new Error(msg), { code });
function readBody(req, limit) {
  return new Promise((ok, no) => {
    const c = []; let n = 0, over = false;
    req.on('data', d => { n += d.length; if (n > limit) over = true; else c.push(d); });
    req.on('end', () => over ? no(err(413, 'File is too large (max ' + (MAX / 1048576) + ' MB).')) : ok(Buffer.concat(c)));
    req.on('error', no);
  });
}
const json = async req => { try { return JSON.parse((await readBody(req, 1e6)).toString() || '{}'); } catch (e) { throw e.code ? e : err(400, 'Bad request'); } };
const send = (res, code, data, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...h }); res.end(JSON.stringify(data)); };
const fails = new Map();
const ip = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const blocked = req => { const t = fails.get(ip(req)); return t && Date.now() < t.r && t.n >= 10; };
const fail = req => { const k = ip(req), t = fails.get(k); if (!t || Date.now() > t.r) fails.set(k, { n: 1, r: Date.now() + 9e5 }); else t.n++; };
async function me(req) {
  const c = /(?:^|;\s*)s=([^;]+)/.exec(req.headers.cookie || ''); if (!c) return null;
  const [id, exp, sig] = c[1].split('.');
  if (!sig || !eq(sign(id + '.' + exp), sig) || Date.now() > +exp) return null;
  return (await db.q('SELECT id,name,username,role,active FROM users WHERE id=?', [id]))[0] || null;
}
async function lessonFor(id, user) {
  const r = (await db.q('SELECT * FROM lessons WHERE id=?', [id]))[0], adm = user.role === 'admin';
  if (!r || (!r.published && !adm)) throw err(404, 'Lesson not found');
  if (!(adm || user.active || r.free)) throw err(402, 'Please complete payment to unlock this lesson.');
  return r;
}
const LF = b => {
  const v = S(b.video, 500);
  if (v && !/^https?:\/\//i.test(v)) throw err(400, 'Video link must start with http:// or https://');
  const title = S(b.title, 160); if (!title) throw err(400, 'Lesson title is required.');
  return { title, lang: b.lang === 'ha' ? 'ha' : 'en', body: String(b.body || '').slice(0, 50000), practice: S(b.practice, 1000), video: v, free: b.free ? 1 : 0, published: b.published === false ? 0 : 1 };
};

/* ---------- routes ---------- */
const routes = [];
const R = (m, p, f, role) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), f, role });

R('GET', '/api/me', async ({ res, user }) => send(res, 200, { user, config: CFG }));
R('POST', '/api/register', async ({ req, res }) => {
  const b = await json(req), name = S(b.name, 80), un = S(b.username, 80).toLowerCase(), pw = String(b.password || '');
  if (!name || !un || pw.length < 6) throw err(400, 'Enter your name, phone or email, and a password of at least 6 characters.');
  if ((await db.q('SELECT 1 AS x FROM users WHERE username=?', [un])).length) throw err(409, 'That phone or email is already registered. Please log in.');
  const id = uid();
  await db.run('INSERT INTO users(id,name,username,pass,role,active,created) VALUES(?,?,?,?,?,?,?)', [id, name, un, hash(pw), 'student', 0, now()]);
  send(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, token(id)) });
});
R('POST', '/api/login', async ({ req, res }) => {
  if (blocked(req)) throw err(429, 'Too many wrong attempts. Try again in 15 minutes.');
  const b = await json(req), r = (await db.q('SELECT id,pass FROM users WHERE username=?', [S(b.username, 80).toLowerCase()]))[0];
  if (!r || !verify(String(b.password || ''), r.pass)) { fail(req); throw err(401, 'Wrong phone/email or password.'); }
  send(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, token(r.id)) });
});
R('POST', '/api/logout', async ({ req, res }) => send(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) }));
R('POST', '/api/password', async ({ req, res, user }) => {
  const b = await json(req), r = (await db.q('SELECT pass FROM users WHERE id=?', [user.id]))[0];
  if (!verify(String(b.old || ''), r.pass)) throw err(400, 'Current password is wrong.');
  if (String(b.new || '').length < 8) throw err(400, 'New password must be at least 8 characters.');
  await db.run('UPDATE users SET pass=? WHERE id=?', [hash(String(b.new)), user.id]); send(res, 200, { ok: true });
}, 'user');
const getCode = async () => ((await db.q("SELECT v FROM settings WHERE k='access_code'"))[0] || { v: '' }).v;
R('POST', '/api/redeem', async ({ req, res, user }) => {
  if (blocked(req)) throw err(429, 'Too many wrong attempts. Try again in 15 minutes.');
  const b = await json(req), raw = String(b.token || '').trim(), code = await getCode();
  let ok = !!code && eq(raw.toLowerCase(), code.toLowerCase());
  if (!ok) { const [p, s] = raw.split('t=').pop().split('.'); try { ok = crypto.verify('sha256', Buffer.from(p), { key: crypto.createPublicKey({ key: PUB, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')); } catch (e) { } }
  if (!ok) { fail(req); throw err(400, 'That access code is not valid.'); }
  await db.run('UPDATE users SET active=1 WHERE id=?', [user.id]); send(res, 200, { ok: true });
}, 'user');
R('GET', '/api/admin/code', async ({ res }) => send(res, 200, { code: await getCode() }), 'admin');
R('PUT', '/api/admin/code', async ({ req, res }) => {
  const c = S((await json(req)).code, 40);
  if (c && c.length < 4) throw err(400, 'Code must be at least 4 characters (or leave empty to turn it off).');
  await db.run("INSERT INTO settings(k,v) VALUES('access_code',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", [c]); send(res, 200, { ok: true });
}, 'admin');

R('GET', '/api/courses', async ({ res, user }) => {
  const adm = user.role === 'admin';
  const mods = await db.q('SELECT id,title,category FROM modules ORDER BY pos,title');
  const ls = await db.q('SELECT id,module_id,title,lang,free,published FROM lessons ORDER BY pos,created');
  const dn = new Set((await db.q('SELECT lesson_id FROM progress WHERE user_id=?', [user.id])).map(r => r.lesson_id));
  const out = mods.map(m => ({ ...m, lessons: ls.filter(l => l.module_id === m.id && (l.published || adm)).map(l => ({ id: l.id, title: l.title, lang: l.lang, free: !!l.free, published: !!l.published, locked: !(adm || user.active || l.free), done: dn.has(l.id) })) })).filter(m => adm || m.lessons.length);
  send(res, 200, { modules: out });
}, 'user');
R('GET', '/api/lessons/:id', async ({ res, g, user }) => {
  const r = await lessonFor(g.id, user);
  const files = await db.q('SELECT id,kind,name,mime,size FROM files WHERE lesson_id=? ORDER BY name', [r.id]);
  send(res, 200, { lesson: { id: r.id, module_id: r.module_id, title: r.title, lang: r.lang, body: r.body, practice: r.practice, video: r.video, free: !!r.free, published: !!r.published, files: files.map(f => ({ ...f, size: Number(f.size) })) } });
}, 'user');
R('POST', '/api/lessons/:id/complete', async ({ res, g, user }) => {
  await lessonFor(g.id, user);
  await db.run('INSERT INTO progress(user_id,lesson_id,done) VALUES(?,?,?) ON CONFLICT(user_id,lesson_id) DO NOTHING', [user.id, g.id, now()]); send(res, 200, { ok: true });
}, 'user');
R('DELETE', '/api/lessons/:id/complete', async ({ res, g, user }) => { await db.run('DELETE FROM progress WHERE user_id=? AND lesson_id=?', [user.id, g.id]); send(res, 200, { ok: true }); }, 'user');
R('GET', '/api/files/:id', async ({ req, res, g, user }) => {
  const f = (await db.q('SELECT id,lesson_id,kind,name,mime,data FROM files WHERE id=?', [g.id]))[0];
  if (!f) throw err(404, 'File not found'); await lessonFor(f.lesson_id, user);
  const d = Buffer.from(f.data), inl = f.kind !== 'material';
  const h = { 'Content-Type': inl ? f.mime : 'application/octet-stream', 'Content-Disposition': (inl ? 'inline' : 'attachment') + `; filename*=UTF-8''` + encodeURIComponent(f.name), 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; sandbox" };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    const a = m[1] === '' ? d.length - +m[2] : +m[1], b = Math.min(m[1] !== '' && m[2] !== '' ? +m[2] : d.length - 1, d.length - 1);
    if (a > b || a < 0) { res.writeHead(416, { 'Content-Range': 'bytes */' + d.length }); return res.end(); }
    res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${d.length}`, 'Content-Length': b - a + 1 }); return res.end(d.subarray(a, b + 1));
  }
  res.writeHead(200, { ...h, 'Content-Length': d.length }); res.end(d);
}, 'user');

/* admin (every route below is checked on the server) */
R('POST', '/api/admin/modules', async ({ req, res }) => {
  const b = await json(req), t = S(b.title, 120); if (!t) throw err(400, 'Module title is required.');
  const id = uid(), pos = Number((await db.q('SELECT COALESCE(MAX(pos),0)+1 AS n FROM modules'))[0].n);
  await db.run('INSERT INTO modules(id,title,category,pos) VALUES(?,?,?,?)', [id, t, S(b.category, 60) || 'General', pos]); send(res, 200, { id });
}, 'admin');
R('PUT', '/api/admin/modules/:id', async ({ req, res, g }) => {
  const b = await json(req), t = S(b.title, 120); if (!t) throw err(400, 'Module title is required.');
  await db.run('UPDATE modules SET title=?,category=? WHERE id=?', [t, S(b.category, 60) || 'General', g.id]); send(res, 200, { ok: true });
}, 'admin');
R('DELETE', '/api/admin/modules/:id', async ({ res, g }) => { await db.run('DELETE FROM modules WHERE id=?', [g.id]); send(res, 200, { ok: true }); }, 'admin');
R('POST', '/api/admin/lessons', async ({ req, res }) => {
  const b = await json(req), f = LF(b);
  if (!(await db.q('SELECT 1 AS x FROM modules WHERE id=?', [b.module_id])).length) throw err(400, 'Choose a module.');
  const id = uid(), pos = Number((await db.q('SELECT COALESCE(MAX(pos),0)+1 AS n FROM lessons WHERE module_id=?', [b.module_id]))[0].n);
  await db.run('INSERT INTO lessons(id,module_id,title,lang,body,practice,video,free,published,pos,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)', [id, b.module_id, f.title, f.lang, f.body, f.practice, f.video, f.free, f.published, pos, now()]); send(res, 200, { id });
}, 'admin');
R('PUT', '/api/admin/lessons/:id', async ({ req, res, g }) => {
  const b = await json(req), f = LF(b);
  if (!(await db.q('SELECT 1 AS x FROM modules WHERE id=?', [b.module_id])).length) throw err(400, 'Choose a module.');
  await db.run('UPDATE lessons SET module_id=?,title=?,lang=?,body=?,practice=?,video=?,free=?,published=? WHERE id=?', [b.module_id, f.title, f.lang, f.body, f.practice, f.video, f.free, f.published, g.id]); send(res, 200, { ok: true });
}, 'admin');
R('DELETE', '/api/admin/lessons/:id', async ({ res, g }) => { await db.run('DELETE FROM lessons WHERE id=?', [g.id]); send(res, 200, { ok: true }); }, 'admin');
R('POST', '/api/admin/lessons/:id/files', async ({ req, res, g, u }) => {
  const kind = u.searchParams.get('kind'), name = S(u.searchParams.get('name'), 120) || 'file', mime = S(req.headers['content-type'], 100).split(';')[0];
  if (!['image', 'video', 'material'].includes(kind)) throw err(400, 'Unknown file type.');
  if (kind === 'image' && !/^image\/(png|jpeg|gif|webp)$/.test(mime)) throw err(400, 'Images must be PNG, JPG, GIF or WebP.');
  if (kind === 'video' && !/^video\/(mp4|webm)$/.test(mime)) throw err(400, 'Videos must be MP4 or WebM.');
  if (!(await db.q('SELECT 1 AS x FROM lessons WHERE id=?', [g.id])).length) throw err(404, 'Lesson not found');
  const d = await readBody(req, MAX); if (!d.length) throw err(400, 'Empty file.');
  const id = uid();
  await db.run('INSERT INTO files(id,lesson_id,kind,name,mime,size,data) VALUES(?,?,?,?,?,?,?)', [id, g.id, kind, name, kind === 'material' ? 'application/octet-stream' : mime, d.length, d]); send(res, 200, { id });
}, 'admin');
R('GET', '/api/admin/storage', async ({ res }) => send(res, 200, { used: Number((await db.q('SELECT COALESCE(SUM(size),0) AS n FROM files'))[0].n), max: MAX }), 'admin');
R('DELETE', '/api/admin/files/:id', async ({ res, g }) => { await db.run('DELETE FROM files WHERE id=?', [g.id]); send(res, 200, { ok: true }); }, 'admin');
R('GET', '/api/admin/students', async ({ res }) => {
  const r = await db.q("SELECT u.id,u.name,u.username,u.active,u.created,(SELECT COUNT(*) FROM progress p WHERE p.user_id=u.id) AS done FROM users u WHERE u.role='student' ORDER BY u.created DESC");
  send(res, 200, { students: r.map(x => ({ ...x, active: !!x.active, done: Number(x.done) })) });
}, 'admin');
R('PUT', '/api/admin/students/:id', async ({ req, res, g }) => { const b = await json(req); await db.run("UPDATE users SET active=? WHERE id=? AND role='student'", [b.active ? 1 : 0, g.id]); send(res, 200, { ok: true }); }, 'admin');
R('DELETE', '/api/admin/students/:id', async ({ res, g }) => { await db.run("DELETE FROM users WHERE id=? AND role='student'", [g.id]); send(res, 200, { ok: true }); }, 'admin');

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
