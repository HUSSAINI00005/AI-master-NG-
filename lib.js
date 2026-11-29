'use strict';
const crypto = require('crypto');
const MAX = (+process.env.MAX_UPLOAD_MB || 8) * 1024 * 1024;
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
// shared database handle: filled in by db.js (Postgres on Render, SQLite for local testing)
const db = { impl: null, q: (...a) => db.impl.q(...a), run: (...a) => db.impl.run(...a), get blob() { return db.impl.blob; } };
const REWARDS = [{ n: 5, amount: 300 }, { n: 10, amount: 500 }]; // approved invites -> naira reward (paid by admin)
async function newRef() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) { const c = Array.from({ length: 6 }, () => A[crypto.randomInt(A.length)]).join(''); if (!(await db.q('SELECT 1 AS x FROM users WHERE ref_code=?', [c])).length) return c; }
}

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


const routes = [];
const R = (m, p, f, role) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), f, role });


module.exports = { db, MAX, SECRET, REWARDS, newRef, uid, now, S, eq, hash, verify, sign, token, cookie, err, readBody, json, send, blocked, fail, me, lessonFor, LF, routes, R };
