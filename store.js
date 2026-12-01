'use strict';
// SQLite persistence (Node's built-in node:sqlite, so there are still no npm dependencies).
// The server works on an in-memory copy of the league data; flush() writes only the rows that
// changed, inside one transaction, so a crash can never leave half-written data.
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = { leagueName: 'Montana High School Championship Series', season: '2026-27', weeks: 7, startDate: '2027-01-11', matchDays: { valorant: 1, chess: 2, 'rocket-league': 3, 'overwatch-2': 4, smash: 4 }, autoConfirmHours: 72 };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT, username TEXT UNIQUE, status TEXT NOT NULL,
  salt TEXT, hash TEXT, advisor_name TEXT, advisor_email TEXT, advisor_phone TEXT,
  titles TEXT NOT NULL, contacts TEXT NOT NULL, logo_ext TEXT, logo_v INTEGER, seed_logo TEXT);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  title TEXT NOT NULL, name TEXT NOT NULL, pos INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS players (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, pos INTEGER NOT NULL,
  name TEXT NOT NULL, handle TEXT, grade TEXT, email TEXT, role TEXT, is_sub INTEGER NOT NULL,
  PRIMARY KEY (team_id, pos));
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, grp TEXT, week INTEGER, date TEXT, home TEXT, away TEXT,
  status TEXT NOT NULL, report_by TEXT, home_score INTEGER, away_score INTEGER, note TEXT, detailed INTEGER, report_at INTEGER);
CREATE INDEX IF NOT EXISTS matches_title ON matches(title);
CREATE TABLE IF NOT EXISTS screenshots (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE, pos INTEGER NOT NULL, file TEXT NOT NULL,
  PRIMARY KEY (match_id, pos));
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, role TEXT NOT NULL, school_id TEXT, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS seeding (title TEXT PRIMARY KEY, size INTEGER NOT NULL, published INTEGER NOT NULL, order_json TEXT NOT NULL);
`;

// Parents before children. [table, columns, primary key columns]
const SPEC = [
  ['settings', ['key', 'value'], ['key']],
  ['schools', ['id', 'name', 'city', 'username', 'status', 'salt', 'hash', 'advisor_name', 'advisor_email', 'advisor_phone', 'titles', 'contacts', 'logo_ext', 'logo_v', 'seed_logo'], ['id']],
  ['teams', ['id', 'school_id', 'title', 'name', 'pos'], ['id']],
  ['players', ['team_id', 'pos', 'name', 'handle', 'grade', 'email', 'role', 'is_sub'], ['team_id', 'pos']],
  ['matches', ['id', 'title', 'grp', 'week', 'date', 'home', 'away', 'status', 'report_by', 'home_score', 'away_score', 'note', 'detailed', 'report_at'], ['id']],
  ['screenshots', ['match_id', 'pos', 'file'], ['match_id', 'pos']],
  ['sessions', ['id', 'role', 'school_id', 'exp'], ['id']],
  ['seeding', ['title', 'size', 'published', 'order_json'], ['title']],
];

const v = x => (x === undefined ? null : typeof x === 'boolean' ? +x : x);

function snapshot(db) {
  const rows = new Map(), add = (ti, vals) => { const [t, cols, pk] = SPEC[ti]; const pkv = pk.map(c => vals[cols.indexOf(c)]); rows.set(t + '|' + pkv.join('\u0001'), { ti, pk: pkv, vals, sig: JSON.stringify(vals) }); };
  for (const [k, val] of Object.entries(db.settings)) add(0, [k, JSON.stringify(val)]);
  for (const s of Object.values(db.schools)) {
    const a = s.advisor || {};
    add(1, [s.id, s.name, s.city, s.username, s.status, s.salt, s.hash, a.name, a.email, a.phone, JSON.stringify(s.titles || []), JSON.stringify(s.contacts || []), s.logoExt, s.logoV, s.seedLogo].map(v));
    s.teams.forEach((t, ti) => {
      add(2, [t.id, s.id, t.title, t.name, ti]);
      t.roster.forEach((p, pi) => add(3, [t.id, pi, p.name, p.handle, p.grade, p.email, p.role, p.sub].map(v)));
    });
  }
  for (const m of db.matches) {
    const r = m.report;
    add(4, [m.id, m.title, m.group, m.week, m.date, m.home, m.away, m.status, r ? r.by : null, r ? r.homeScore : null, r ? r.awayScore : null, r ? r.note : null, r ? r.detailed : null, r ? r.at : null].map(v));
    if (r && r.screenshots) r.screenshots.forEach((f, i) => add(5, [m.id, i, f]));
  }
  const now = Date.now();
  for (const [id, s] of Object.entries(db.sessions)) if (s.exp > now) add(6, [id, s.role, s.schoolId, s.exp].map(v));
  for (const [t, sd] of Object.entries(db.seeding || {})) add(7, [t, sd.size, sd.published, JSON.stringify(sd.order || [])].map(v));
  return rows;
}

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'league.sqlite');
  const sdb = new DatabaseSync(file);
  sdb.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  sdb.exec(SCHEMA);
  const upsert = SPEC.map(([t, cols, pk]) => { const upd = cols.filter(c => !pk.includes(c)).map(c => `${c}=excluded.${c}`).join(', ');
    return sdb.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(${pk.join(',')}) DO ${upd ? 'UPDATE SET ' + upd : 'NOTHING'}`); });
  const del = SPEC.map(([t, , pk]) => sdb.prepare(`DELETE FROM ${t} WHERE ${pk.map(c => c + ' = ?').join(' AND ')}`));
  let last = new Map();
  const all = sql => sdb.prepare(sql).all();

  function load() {
    const db = { settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), schools: {}, matches: [], sessions: {}, seeding: {} };
    for (const r of all('SELECT * FROM settings')) db.settings[r.key] = JSON.parse(r.value);
    for (const r of all('SELECT * FROM schools ORDER BY rowid')) db.schools[r.id] = { id: r.id, name: r.name, city: r.city || '', username: r.username, status: r.status, salt: r.salt, hash: r.hash,
      advisor: { name: r.advisor_name || '', email: r.advisor_email || '', phone: r.advisor_phone || '' }, titles: JSON.parse(r.titles), contacts: JSON.parse(r.contacts), logoExt: r.logo_ext, logoV: r.logo_v, seedLogo: r.seed_logo, teams: [] };
    const teams = {};
    for (const r of all('SELECT * FROM teams ORDER BY school_id, pos')) { const t = { id: r.id, title: r.title, name: r.name, roster: [] }; teams[r.id] = t; if (db.schools[r.school_id]) db.schools[r.school_id].teams.push(t); }
    for (const r of all('SELECT * FROM players ORDER BY team_id, pos')) if (teams[r.team_id]) teams[r.team_id].roster.push({ name: r.name, handle: r.handle || '', grade: r.grade || '', email: r.email || '', role: r.role || '', sub: !!r.is_sub });
    const shots = {};
    for (const r of all('SELECT * FROM screenshots ORDER BY match_id, pos')) (shots[r.match_id] = shots[r.match_id] || []).push(r.file);
    for (const r of all('SELECT * FROM matches ORDER BY rowid')) {
      const m = { id: r.id, title: r.title, group: r.grp, week: r.week, date: r.date, home: r.home, away: r.away, status: r.status };
      if (r.report_by != null) m.report = { by: r.report_by, homeScore: r.home_score, awayScore: r.away_score, note: r.note || '', detailed: !!r.detailed, screenshots: shots[r.id] || [], at: r.report_at };
      db.matches.push(m);
    }
    for (const r of all('SELECT * FROM sessions WHERE exp > ' + Date.now())) db.sessions[r.id] = { role: r.role, schoolId: r.school_id, exp: r.exp };
    for (const r of all('SELECT * FROM seeding')) db.seeding[r.title] = { size: r.size, published: !!r.published, order: JSON.parse(r.order_json) };
    // One-time import of the old JSON file used by earlier versions.
    const legacy = path.join(dataDir, 'db.json');
    if (!Object.keys(db.schools).length && !db.matches.length && fs.existsSync(legacy)) {
      try { const old = JSON.parse(fs.readFileSync(legacy, 'utf8')); Object.assign(db, old); db.settings = Object.assign({}, DEFAULT_SETTINGS, old.settings); db.seeding = old.seeding || {};
        last = new Map(); flush(db); fs.renameSync(legacy, legacy + '.imported'); process.stderr.write('Imported legacy db.json into SQLite (kept as db.json.imported).\n'); } catch (e) { console.error('Legacy import failed:', e.message); }
    }
    last = snapshot(db);
    return db;
  }

  function flush(db) {
    const snap = snapshot(db), ups = [], dels = [];
    for (const [k, r] of snap) { const o = last.get(k); if (!o || o.sig !== r.sig) ups.push(r); }
    for (const [k, r] of last) if (!snap.has(k)) dels.push(r);
    if (!ups.length && !dels.length) return 0;
    dels.sort((a, b) => b.ti - a.ti);
    sdb.exec('BEGIN IMMEDIATE');
    try { for (const r of dels) del[r.ti].run(...r.pk); for (const r of ups) upsert[r.ti].run(...r.vals); sdb.exec('COMMIT'); }
    catch (e) { try { sdb.exec('ROLLBACK'); } catch (x) {} throw e; }
    last = snap;
    return ups.length + dels.length;
  }

  // Consistent copy of the whole database for download (screenshots live in uploads/ and are not included).
  function backup(toFile) { sdb.exec(`VACUUM INTO '${toFile.replace(/'/g, "''")}'`); }

  return { load, flush, backup, close: () => sdb.close(), file };
}
module.exports = { open };
