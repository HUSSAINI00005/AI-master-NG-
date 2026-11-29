'use strict';
const crypto = require('crypto');
const { db, uid, now, S, eq, hash, verify, token, cookie, err, json, send, blocked, fail, lessonFor, REWARDS, newRef, R } = require('./lib');
const CFG = {
  price: 500, bank: process.env.BANK || 'OPay',
  account_name: process.env.ACCOUNT_NAME || 'Hussaini Abdussalam',
  account_no: process.env.ACCOUNT_NO || '9055666730',
  whatsapp: process.env.WHATSAPP || '2349055666730'
};
const PUB = {"kty":"EC","crv":"P-256","x":"3ng6b_N_6Ej7m48n4N2fi87WArSxUiHbsevN0mlrGyY","y":"44Ze5_voof-TE0RyvAmd5CiMPypA4elALHtUK4uI0Ds"}; // public key that verifies old signed access links


R('GET', '/api/me', async ({ res, user }) => send(res, 200, { user, config: CFG }));
R('POST', '/api/register', async ({ req, res }) => {
  const b = await json(req), name = S(b.name, 80), un = S(b.username, 80).toLowerCase(), pw = String(b.password || '');
  if (!name || !un || pw.length < 6) throw err(400, 'Enter your name, phone or email, and a password of at least 6 characters.');
  if ((await db.q('SELECT 1 AS x FROM users WHERE username=?', [un])).length) throw err(409, 'That phone or email is already registered. Please log in.');
  const id = uid(), ref = S(b.ref, 12).toUpperCase(); let by = null;
  if (ref) { const r = await db.q('SELECT id FROM users WHERE ref_code=?', [ref]); if (r[0]) by = r[0].id; }
  await db.run('INSERT INTO users(id,name,username,pass,role,active,created,ref_code,referred_by) VALUES(?,?,?,?,?,?,?,?,?)', [id, name, un, hash(pw), 'student', 0, now(), await newRef(), by]);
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

R('GET', '/api/referrals', async ({ res, user }) => {
  const code = (await db.q('SELECT ref_code FROM users WHERE id=?', [user.id]))[0].ref_code;
  const k = await db.q('SELECT active FROM users WHERE referred_by=?', [user.id]);
  const paid = new Set((await db.q('SELECT milestone FROM payouts WHERE user_id=?', [user.id])).map(r => Number(r.milestone)));
  const approved = k.filter(x => x.active).length;
  send(res, 200, { code, invited: k.length, approved, rewards: REWARDS.map(r => ({ ...r, reached: approved >= r.n, paid: paid.has(r.n) })) });
}, 'user');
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
