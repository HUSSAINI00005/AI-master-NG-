'use strict';
const { db, uid, now, S, MAX, REWARDS, err, readBody, json, send, LF, R } = require('./lib');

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
R('GET', '/api/admin/referrals', async ({ res }) => {
  const us = await db.q("SELECT id,name,username,active,referred_by FROM users WHERE role='student'");
  const paid = new Set((await db.q('SELECT user_id,milestone FROM payouts')).map(p => p.user_id + ':' + Number(p.milestone)));
  const by = {}; us.forEach(u => { if (u.referred_by) (by[u.referred_by] = by[u.referred_by] || []).push(u); });
  const out = us.filter(u => by[u.id]).map(u => { const k = by[u.id], a = k.filter(x => x.active).length; return { id: u.id, name: u.name, username: u.username, invited: k.length, approved: a, invitees: k.map(x => ({ name: x.name, username: x.username, active: !!x.active })), rewards: REWARDS.map(r => ({ n: r.n, amount: r.amount, reached: a >= r.n, paid: paid.has(u.id + ':' + r.n) })) }; });
  out.sort((a, b) => b.approved - a.approved); send(res, 200, { referrers: out });
}, 'admin');
R('PUT', '/api/admin/referrals/:uid/:n', async ({ req, res, g }) => {
  const b = await json(req), r = REWARDS.find(x => x.n === +g.n); if (!r) throw err(400, 'Unknown reward.');
  await db.run('DELETE FROM payouts WHERE user_id=? AND milestone=?', [g.uid, r.n]);
  if (b.paid) await db.run('INSERT INTO payouts(user_id,milestone,amount,paid) VALUES(?,?,?,?)', [g.uid, r.n, r.amount, now()]);
  send(res, 200, { ok: true });
}, 'admin');
R('GET', '/api/admin/storage', async ({ res }) => send(res, 200, { used: Number((await db.q('SELECT COALESCE(SUM(size),0) AS n FROM files'))[0].n), max: MAX }), 'admin');
R('DELETE', '/api/admin/files/:id', async ({ res, g }) => { await db.run('DELETE FROM files WHERE id=?', [g.id]); send(res, 200, { ok: true }); }, 'admin');
R('GET', '/api/admin/students', async ({ res }) => {
  const r = await db.q("SELECT u.id,u.name,u.username,u.active,u.created,(SELECT COUNT(*) FROM progress p WHERE p.user_id=u.id) AS done FROM users u WHERE u.role='student' ORDER BY u.created DESC");
  send(res, 200, { students: r.map(x => ({ ...x, active: !!x.active, done: Number(x.done) })) });
}, 'admin');
R('PUT', '/api/admin/students/:id', async ({ req, res, g }) => { const b = await json(req); await db.run("UPDATE users SET active=? WHERE id=? AND role='student'", [b.active ? 1 : 0, g.id]); send(res, 200, { ok: true }); }, 'admin');
R('DELETE', '/api/admin/students/:id', async ({ res, g }) => { await db.run("DELETE FROM users WHERE id=? AND role='student'", [g.id]); send(res, 200, { ok: true }); }, 'admin');
