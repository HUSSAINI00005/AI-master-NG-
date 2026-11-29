'use strict';
const fs = require('fs'), path = require('path');
const { db, uid, now, S, hash, newRef } = require('./lib');
async function initDb() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    let cs = process.env.DATABASE_URL, useSsl = process.env.PGSSL === '1';
    try { const u = new URL(cs); if (u.searchParams.has('sslmode')) useSsl = true; u.searchParams.delete('sslmode'); u.searchParams.delete('channel_binding'); cs = u.toString(); } catch (e) { }
    const pool = new Pool({ connectionString: cs, max: 5, connectionTimeoutMillis: 20000, idleTimeoutMillis: 10000, ssl: useSsl ? { rejectUnauthorized: process.env.PG_SSL_NOVERIFY !== '1' } : undefined });
    pool.on('error', e => console.error('Idle database connection closed:', e.message));
    const conv = s => { let i = 0; return s.replace(/\?/g, () => '$' + (++i)); };
    db.impl = { blob: 'BYTEA', q: async (s, p = []) => (await pool.query(conv(s), p)).rows, run: async (s, p = []) => (await pool.query(conv(s), p)).rowCount };
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const s = new DatabaseSync(process.env.SQLITE_PATH || path.join(__dirname, 'dev.db'));
    s.exec('PRAGMA foreign_keys=ON');
    db.impl = { blob: 'BLOB', q: async (q, p = []) => s.prepare(q).all(...p), run: async (q, p = []) => Number(s.prepare(q).run(...p).changes) };
  }
  const ddl = [
    `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,username TEXT UNIQUE NOT NULL,pass TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'student',active INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS modules(id TEXT PRIMARY KEY,title TEXT NOT NULL,category TEXT NOT NULL DEFAULT 'General',pos INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS lessons(id TEXT PRIMARY KEY,module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,title TEXT NOT NULL,lang TEXT NOT NULL DEFAULT 'en',body TEXT NOT NULL DEFAULT '',practice TEXT NOT NULL DEFAULT '',video TEXT NOT NULL DEFAULT '',free INTEGER NOT NULL DEFAULT 0,published INTEGER NOT NULL DEFAULT 1,pos INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,kind TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,data ${db.blob} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS payouts(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,milestone INTEGER NOT NULL,amount INTEGER NOT NULL,paid TEXT NOT NULL,PRIMARY KEY(user_id,milestone))`,
    `CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS progress(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,done TEXT NOT NULL,PRIMARY KEY(user_id,lesson_id))`
  ];
  for (const s of ddl) await db.run(s);
  for (const c of ['ref_code TEXT', 'referred_by TEXT']) { try { await db.run('ALTER TABLE users ADD COLUMN ' + c); } catch (e) { } }
  await db.run('CREATE UNIQUE INDEX IF NOT EXISTS users_ref ON users(ref_code)');
  for (const u of await db.q('SELECT id FROM users WHERE ref_code IS NULL')) await db.run('UPDATE users SET ref_code=? WHERE id=?', [await newRef(), u.id]);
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


module.exports = { initDb, seed, ensureAdmin };
