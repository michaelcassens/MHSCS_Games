'use strict';
// Montana High School Championship Series – league manager. Zero dependencies.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
const SECURE = process.env.TRUST_PROXY === '1';
let ADMIN_PIN = process.env.ADMIN_PIN;
if (!ADMIN_PIN) { ADMIN_PIN = crypto.randomBytes(4).toString('hex'); console.log('No ADMIN_PIN set. Temporary admin PIN for this run: ' + ADMIN_PIN); }
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });

// teamSize = starters on the main roster (subs are extra). scoring: 'result' = win/draw/loss only,
// 'score' = a score is required, 'optional' = win/loss required with an optional score.
const TITLES = [
  { id: 'valorant', name: 'Valorant', teamSize: 6, scoring: 'optional', scoreLabel: 'rounds / maps' },
  { id: 'chess', name: 'Chess', teamSize: 2, scoring: 'result', draws: true, note: 'Win, draw or loss only.' },
  { id: 'rocket-league', name: 'Rocket League', teamSize: 3, scoring: 'score', scoreLabel: 'games or goals' },
  { id: 'overwatch-2', name: 'Overwatch 2', teamSize: 5, scoring: 'optional', scoreLabel: 'maps' },
  { id: 'smash', name: 'Super Smash Bros.', teamSize: 3, scoring: 'optional', scoreLabel: 'games or stocks' },
];
const MAX_SUBS = 8;
const titleOk = t => TITLES.some(x => x.id === t);

// ---------- storage (SQLite via store.js) ----------
const store = require('./store.js').open(DATA_DIR);
let db = store.load();
if (!Object.keys(db.schools).length && !process.env.NO_SEED) {
  try { for (const r of JSON.parse(fs.readFileSync(path.join(__dirname, 'schools-seed.json'), 'utf8'))) { const id = crypto.randomBytes(6).toString('hex'); db.schools[id] = { id, name: r.name, city: r.city || '', username: null, status: 'unclaimed', advisor: { name: '', email: '', phone: '' }, contacts: [], titles: [], teams: [] }; } } catch (e) {}
}
// Attach bundled school logos (from schools-seed.json) to matching schools, including on an existing database.
try { const seedList = JSON.parse(fs.readFileSync(path.join(__dirname, 'schools-seed.json'), 'utf8')); for (const r of seedList) { if (!r.logo) continue; const sc = Object.values(db.schools).find(x => x.name.toLowerCase() === r.name.toLowerCase()); if (sc && !sc.seedLogo) sc.seedLogo = r.logo; } } catch (e) {}
db.seeding = db.seeding || {};
let saveT = null, dirty = false;
// save() marks data changed; it is written to SQLite (one transaction) right after the request finishes.
function save() { dirty = true; clearTimeout(saveT); saveT = setTimeout(flushNow, 50); }
function flushNow() { clearTimeout(saveT); if (!dirty) return; try { store.flush(db); dirty = false; } catch (e) { console.error('DATABASE WRITE FAILED:', e); } }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { flushNow(); process.exit(0); });
save(); flushNow(); // persist first-run seed data

const uid = () => crypto.randomBytes(6).toString('hex');
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'school';
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);

// ---------- auth ----------
function hash(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }
function setPassword(s, pw) { s.salt = crypto.randomBytes(16).toString('hex'); s.hash = hash(pw, s.salt); }
function checkPassword(s, pw) { if (!s.hash) return false; const a = Buffer.from(hash(pw, s.salt), 'hex'), b = Buffer.from(s.hash, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const genPw = () => { const w = ['Grizzly', 'Elk', 'Bison', 'Trout', 'Eagle', 'Wolf', 'Moose', 'Cougar']; return w[crypto.randomInt(w.length)] + '-' + crypto.randomInt(1000, 9999) + '-' + w[crypto.randomInt(w.length)]; };
const fails = new Map();
function throttled(key) { const f = fails.get(key); return f && f.n >= 8 && Date.now() - f.t < 15 * 60e3; }
function noteFail(key) { const f = fails.get(key) || { n: 0 }; f.n++; f.t = Date.now(); fails.set(key, f); }

function session(req) {
  const m = /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  const s = m && db.sessions[m[1]];
  if (!s || s.exp < Date.now()) return null;
  return s;
}
function startSession(res, data) {
  const id = crypto.randomBytes(24).toString('hex');
  db.sessions[id] = Object.assign({ exp: Date.now() + 14 * 864e5 }, data); save();
  res.setHeader('Set-Cookie', `sid=${id}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${14 * 86400}${SECURE ? '; Secure' : ''}`);
}

// ---------- domain ----------
function findTeam(id) { for (const s of Object.values(db.schools)) { const t = s.teams.find(t => t.id === id); if (t) return { team: t, school: s }; } return null; }
const logoUrl = s => s.logoExt ? `/api/public/logo/${s.id}?v=${s.logoV}` : (s.seedLogo || null);
const approved = s => s.status === 'approved';
const teamLabel = id => { const f = findTeam(id); return f ? { id, name: f.team.name, school: f.school.name, schoolId: f.school.id, logo: logoUrl(f.school) } : { id, name: 'TBD', school: '' }; };

function matchStatus(m) {
  if (m.status === 'pending' && m.report && Date.now() - m.report.at > db.settings.autoConfirmHours * 36e5) return 'confirmed';
  return m.status;
}
function publicMatch(m) {
  const status = matchStatus(m), counted = status === 'confirmed';
  return { id: m.id, title: m.title, group: m.group, week: m.week, date: m.date, status, home: m.home ? teamLabel(m.home) : { name: 'BYE' }, away: m.away ? teamLabel(m.away) : { name: 'BYE' },
    detailed: !!(m.report && m.report.detailed),
    homeScore: m.report && (counted || status === 'pending') ? m.report.homeScore : null, awayScore: m.report && (counted || status === 'pending') ? m.report.awayScore : null };
}
function standings(title) {
  const rows = {};
  const ensure = (id, group) => rows[id] = rows[id] || Object.assign(teamLabel(id), { group, w: 0, l: 0, t: 0, gf: 0, ga: 0, pts: 0 });
  for (const m of db.matches) {
    if (m.title !== title || !m.home || !m.away) continue;
    const h = ensure(m.home, m.group), a = ensure(m.away, m.group);
    if (matchStatus(m) !== 'confirmed') continue;
    const { homeScore: hs, awayScore: as } = m.report;
    if (TITLES.find(x => x.id === title).scoring === 'score') { h.gf += hs; h.ga += as; a.gf += as; a.ga += hs; } else if (hs > as) { h.gf++; a.ga++; } else if (as > hs) { a.gf++; h.ga++; }
    if (hs > as) { h.w++; a.l++; h.pts += 3; } else if (as > hs) { a.w++; h.l++; a.pts += 3; } else { h.t++; a.t++; h.pts++; a.pts++; }
  }
  const out = Object.values(rows).map(r => Object.assign(r, { played: r.w + r.l + r.t, diff: r.gf - r.ga }));
  out.sort((x, y) => x.group.localeCompare(y.group) || y.pts - x.pts || y.diff - x.diff || y.gf - x.gf || x.school.localeCompare(y.school));
  return out;
}
function matchDate(title, week) {
  const [y, mo, d] = db.settings.startDate.split('-').map(Number);
  const start = new Date(Date.UTC(y, mo - 1, d, 12));
  const want = db.settings.matchDays[title] ?? 1;
  start.setUTCDate(start.getUTCDate() + ((want - start.getUTCDay() + 7) % 7) + (week - 1) * 7);
  return start.toISOString().slice(0, 10);
}
// Circle-method round robin. Pods of 7–8 teams give 7 rounds; smaller pods repeat pairings to fill the season.
function generate(title) {
  const teams = [];
  for (const s of Object.values(db.schools)) if (approved(s) && s.titles.includes(title)) for (const t of s.teams) if (t.title === title) teams.push(t.id);
  db.matches = db.matches.filter(m => m.title !== title);
  if (teams.length < 2) { save(); return { teams: teams.length, matches: 0 }; }
  for (let i = teams.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [teams[i], teams[j]] = [teams[j], teams[i]]; }
  const weeks = Math.max(1, Math.min(10, +db.settings.weeks || 7));
  const pods = Math.max(1, Math.ceil(teams.length / 8));
  const groups = Array.from({ length: pods }, () => []);
  teams.forEach((t, i) => groups[i % pods].push(t));
  groups.forEach((g, gi) => {
    const name = pods === 1 ? 'League' : 'Group ' + String.fromCharCode(65 + gi);
    const arr = g.slice(); if (arr.length % 2) arr.push(null);
    const n = arr.length, base = [];
    for (let r = 0; r < n - 1; r++) {
      const round = [];
      for (let i = 0; i < n / 2; i++) { let a = arr[i], b = arr[n - 1 - i]; if (r % 2 && i === 0) [a, b] = [b, a]; round.push([a, b]); }
      base.push(round); arr.splice(1, 0, arr.pop());
    }
    for (let w = 1; w <= weeks; w++) {
      const leg = Math.floor((w - 1) / base.length);
      for (const [a, b] of base[(w - 1) % base.length]) {
        if (!a && !b) continue;
        db.matches.push({ id: uid(), title, group: name, week: w, date: matchDate(title, w), home: leg % 2 ? b : a, away: leg % 2 ? a : b, status: 'scheduled' });
      }
    }
  });
  save();
  return { teams: teams.length, groups: pods, weeks, matches: db.matches.filter(m => m.title === title).length };
}
// Ranking for state seeding: points per match played (fair across pods), then differential, then games won.
function standingsRank(title) {
  return standings(title).filter(r => r.played > 0).sort((a, b) => (b.pts / b.played) - (a.pts / a.played) || b.diff - a.diff || b.gf - a.gf || a.school.localeCompare(b.school));
}
function seedPairs(size) { let o = [1]; while (o.length < size) { const n = o.length * 2 + 1; o = o.flatMap(x => [x, n - x]); } const out = []; for (let i = 0; i < o.length; i += 2) out.push([o[i], o[i + 1]]); return out; }
function seedingView(title, admin) {
  const sd = db.seeding[title] || { size: 8, order: [], published: false }, rank = new Map(standings(title).map(r => [r.id, r]));
  const seeds = sd.order.filter(id => rank.has(id)).map((id, i) => Object.assign({ seed: i + 1, qualified: i < sd.size }, rank.get(id)));
  const bySeed = n => seeds[n - 1] ? { seed: n, id: seeds[n - 1].id, name: seeds[n - 1].name, school: seeds[n - 1].school, logo: seeds[n - 1].logo } : { seed: n, name: 'BYE', school: '' };
  const bracket = seedPairs(sd.size).map(([a, b]) => [bySeed(a), bySeed(b)]);
  const out = { title, size: sd.size, published: !!sd.published, seeds: seeds.map(r => admin ? r : { seed: r.seed, qualified: r.qualified, name: r.name, school: r.school, logo: r.logo, w: r.w, l: r.l, pts: r.pts }), bracket };
  if (admin) out.unseeded = [...rank.values()].filter(r => r.played > 0 && !sd.order.includes(r.id)).map(r => ({ id: r.id, name: r.name, school: r.school }));
  return out;
}
function schoolView(s) { const { hash, salt, ...rest } = s; return rest; }
function csvCell(v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
const toCsv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
function rosterRows(schools) {
  const rows = [['School', 'Advisor', 'Advisor Email', 'Title', 'Team', 'Player', 'Gamertag/Handle', 'Grade', 'Email', 'Role/Board', 'Starter/Sub']];
  for (const s of schools) for (const t of s.teams) { const T = TITLES.find(x => x.id === t.title).name;
    if (!t.roster.length) rows.push([s.name, s.advisor.name, s.advisor.email, T, t.name, '', '', '', '', '', '']);
    for (const p of t.roster) rows.push([s.name, s.advisor.name, s.advisor.email, T, t.name, p.name, p.handle, p.grade, p.email, p.role, p.sub ? 'Sub' : 'Starter']); }
  return toCsv(rows);
}

// ---------- http helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json' };
const send = (res, code, body, type = 'application/json', extra = {}) => { res.writeHead(code, Object.assign({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }, extra)); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req, limit) {
  return new Promise((ok, no) => { const c = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > limit) { no(Object.assign(new Error('Too large'), { code: 413 })); req.destroy(); } else c.push(d); });
    req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });
}
const readJson = async req => { const b = await readBody(req, 2e6); try { return b.length ? JSON.parse(b) : {}; } catch (e) { throw Object.assign(new Error('Bad JSON'), { code: 400 }); } };
const IMG = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const magicOk = b => (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8) || (b.slice(0, 4).toString() === 'RIFF') || b.slice(0, 3).toString() === 'GIF';

function cleanRoster(list) {
  return (Array.isArray(list) ? list : []).slice(0, 30).map(p => ({ name: str(p.name, 80), handle: str(p.handle, 60), grade: str(p.grade, 10), email: str(p.email, 120), role: str(p.role, 40), sub: p.sub === true || /^(y|yes|true|1|sub|x)$/i.test(String(p.sub || '')) })).filter(p => p.name);
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname, M = req.method, q = url.searchParams;
  res.setHeader('Cache-Control', 'no-store');
  if (p.startsWith('/api/public/')) res.setHeader('Access-Control-Allow-Origin', '*');
  if (M !== 'GET' && M !== 'OPTIONS' && !req.headers['x-requested-with']) return fail(res, 403, 'Missing X-Requested-With header');
  const sess = session(req);
  const school = sess && sess.role === 'school' ? db.schools[sess.schoolId] : null;
  const admin = !!(sess && sess.role === 'admin');

  // ---- public (safe to embed: no rosters, no contact info) ----
  if (p === '/api/public/meta') { const s = db.settings; return send(res, 200, { leagueName: s.leagueName, season: s.season, weeks: s.weeks, titles: TITLES.map(t => Object.assign({}, t, { teams: Object.values(db.schools).filter(approved).reduce((n, sc) => n + sc.teams.filter(x => x.title === t.id).length, 0), matchDay: s.matchDays[t.id] })) }); }
  if (p === '/api/public/standings') { const t = q.get('title'); if (!titleOk(t)) return fail(res, 400, 'Unknown title'); const rows = standings(t); if (q.get('format') === 'csv') return send(res, 200, toCsv([['Group', 'Team', 'School', 'W', 'L', 'T', 'GF', 'GA', 'Pts']].concat(rows.map(r => [r.group, r.name, r.school, r.w, r.l, r.t, r.gf, r.ga, r.pts]))), 'text/csv', { 'Content-Disposition': `attachment; filename="${t}-standings.csv"` }); return send(res, 200, { title: t, standings: rows }); }
  if (p === '/api/public/schedule') { const t = q.get('title'); if (!titleOk(t)) return fail(res, 400, 'Unknown title'); return send(res, 200, { title: t, scoring: TITLES.find(x => x.id === t).scoring, matches: db.matches.filter(m => m.title === t).map(publicMatch).sort((a, b) => a.week - b.week || a.group.localeCompare(b.group)) }); }
  if (p === '/api/public/schools') return send(res, 200, Object.values(db.schools).filter(s => s.status !== 'pending').map(s => ({ id: s.id, name: s.name, city: s.city, status: s.status, logo: logoUrl(s), titles: s.titles, teams: s.teams.length, players: s.teams.reduce((n, t) => n + t.roster.length, 0) })).sort((a, b) => a.name.localeCompare(b.name)));
  let pm;
  if ((pm = /^\/api\/public\/logo\/(\w+)$/.exec(p))) { const sc = db.schools[pm[1]]; if (!sc || !sc.logoExt) return fail(res, 404, 'No logo'); return send(res, 200, fs.readFileSync(path.join(DATA_DIR, 'uploads', `logo-${sc.id}.${sc.logoExt}`)), sc.logoExt === 'jpg' ? 'image/jpeg' : 'image/' + sc.logoExt, { 'Cache-Control': 'public, max-age=86400', 'Content-Security-Policy': "default-src 'none'" }); }
  if (p === '/api/public/seeding') { const t = q.get('title'); if (!titleOk(t)) return fail(res, 400, 'Unknown title'); const sd = db.seeding[t]; if (!sd || !sd.published) return send(res, 200, { title: t, published: false, seeds: [], bracket: [] }); return send(res, 200, seedingView(t)); }
  if (p === '/api/public/signup-list') return send(res, 200, Object.values(db.schools).filter(s => s.status === 'unclaimed').map(s => ({ id: s.id, name: s.name, city: s.city })).sort((a, b) => a.name.localeCompare(b.name)));

  // ---- school sign-up (claim a listed school or add a new one; admin approves) ----
  if (p === '/api/signup' && M === 'POST') {
    const b = await readJson(req), key = 'signup|' + req.socket.remoteAddress;
    if (throttled(key)) return fail(res, 429, 'Too many sign-ups from this network. Try again later.');
    noteFail(key); const f = fails.get(key); if (f.n > 7) f.n = 8;
    const user = str(b.username).toLowerCase(), email = str(b.advisorEmail, 120);
    if (!/^[a-z0-9_.-]{3,30}$/.test(user)) return fail(res, 400, 'Username: 3–30 letters, numbers, . _ -');
    if (Object.values(db.schools).some(s => s.username === user)) return fail(res, 409, 'That username is taken');
    if (String(b.password || '').length < 8) return fail(res, 400, 'Password must be at least 8 characters');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !str(b.advisorName)) return fail(res, 400, 'Enter the advisor name and a valid email');
    let s = b.schoolId ? db.schools[b.schoolId] : null;
    if (b.schoolId && (!s || s.status !== 'unclaimed')) return fail(res, 409, 'That school has already been claimed. Contact the league admin.');
    if (!s) { const name = str(b.schoolName, 100); if (!name) return fail(res, 400, 'Enter your school name'); if (Object.values(db.schools).some(x => x.name.toLowerCase() === name.toLowerCase())) return fail(res, 409, 'A school with that name exists — pick it from the list.'); s = { id: uid(), name, city: '', advisor: {}, contacts: [], titles: [], teams: [] }; db.schools[s.id] = s; }
    if (b.city) s.city = str(b.city, 60);
    Object.assign(s, { username: user, status: 'pending', advisor: { name: str(b.advisorName, 80), email, phone: str(b.advisorPhone, 30) } }); setPassword(s, b.password);
    startSession(res, { role: 'school', schoolId: s.id }); save(); return send(res, 200, { ok: true });
  }

  // ---- login ----
  if (p === '/api/login' && M === 'POST') {
    const b = await readJson(req), key = req.socket.remoteAddress + '|' + str(b.username).toLowerCase();
    if (throttled(key)) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    const s = Object.values(db.schools).find(x => x.username === str(b.username).toLowerCase());
    if (!s || !checkPassword(s, String(b.password || ''))) { noteFail(key); return fail(res, 401, 'Wrong username or password'); }
    fails.delete(key); startSession(res, { role: 'school', schoolId: s.id }); return send(res, 200, { ok: true });
  }
  if (p === '/api/admin/login' && M === 'POST') {
    const b = await readJson(req), key = req.socket.remoteAddress + '|admin';
    if (throttled(key)) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    const a = Buffer.from(hash(String(b.pin || ''), 'admin'), 'hex'), c = Buffer.from(hash(ADMIN_PIN, 'admin'), 'hex');
    if (!crypto.timingSafeEqual(a, c)) { noteFail(key); return fail(res, 401, 'Wrong PIN'); }
    fails.delete(key); startSession(res, { role: 'admin' }); return send(res, 200, { ok: true });
  }
  if (p === '/api/logout' && M === 'POST') { const m = /sid=([a-f0-9]+)/.exec(req.headers.cookie || ''); if (m) { delete db.sessions[m[1]]; save(); } res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0'); return send(res, 200, { ok: true }); }

  // ---- admin ----
  if (p.startsWith('/api/admin/')) {
    if (!admin) return fail(res, 401, 'Admin login required');
    if (p === '/api/admin/overview') return send(res, 200, { settings: db.settings, titles: TITLES, schools: Object.values(db.schools).map(schoolView), matches: db.matches.map(m => Object.assign(publicMatch(m), { rawStatus: m.status, report: m.report ? Object.assign({}, m.report) : null })) });
    if (p === '/api/admin/settings' && M === 'PUT') {
      const b = await readJson(req), s = db.settings;
      if (b.leagueName) s.leagueName = str(b.leagueName, 100); if (b.season) s.season = str(b.season, 20);
      if (b.weeks) s.weeks = Math.min(10, Math.max(1, +b.weeks | 0)); if (/^\d{4}-\d\d-\d\d$/.test(b.startDate || '')) s.startDate = b.startDate;
      if (b.autoConfirmHours != null) s.autoConfirmHours = Math.min(720, Math.max(1, +b.autoConfirmHours | 0));
      if (b.matchDays) for (const t of TITLES) if (b.matchDays[t.id] != null) s.matchDays[t.id] = Math.min(6, Math.max(0, +b.matchDays[t.id] | 0));
      save(); return send(res, 200, s);
    }
    if (p === '/api/admin/schools/import' && M === 'POST') {
      const b = await readJson(req), out = [];
      for (const r of (b.rows || []).slice(0, 500)) {
        const name = str(r.name, 100); if (!name) continue;
        let existing = Object.values(db.schools).find(s => s.name.toLowerCase() === name.toLowerCase());
        if (existing) { if (r.city) existing.city = str(r.city, 60); if (existing.status === 'unclaimed') { let u = slug(r.username || name), base = u, i = 2; while (Object.values(db.schools).some(s => s.username === u)) u = base + i++; const pw = genPw(); existing.username = u; existing.status = 'approved'; setPassword(existing, pw); out.push({ name, username: u, password: pw }); } continue; }
        let u = slug(r.username || name), base = u, i = 2; while (Object.values(db.schools).some(s => s.username === u)) u = base + i++;
        const s = { id: uid(), name, status: 'approved', city: str(r.city, 60), username: u, advisor: { name: str(r.advisor, 80), email: str(r.email, 120), phone: '' }, contacts: [], titles: [], teams: [] };
        const pw = genPw(); setPassword(s, pw); db.schools[s.id] = s; out.push({ name, username: u, password: pw });
      }
      save(); return send(res, 200, { created: out });
    }
    let m;
    if ((m = /^\/api\/admin\/schools\/(\w+)\/reset$/.exec(p)) && M === 'POST') { const s = db.schools[m[1]]; if (!s) return fail(res, 404, 'No such school'); const pw = genPw(); if (!s.username) s.username = slug(s.name); if (s.status === 'unclaimed') s.status = 'approved'; setPassword(s, pw); for (const [k, v] of Object.entries(db.sessions)) if (v.schoolId === s.id) delete db.sessions[k]; save(); return send(res, 200, { username: s.username, password: pw }); }
    if ((m = /^\/api\/admin\/schools\/(\w+)\/approve$/.exec(p)) && M === 'POST') { const s = db.schools[m[1]]; if (!s || !s.hash) return fail(res, 404, 'No pending school'); s.status = 'approved'; save(); return send(res, 200, { ok: true }); }
    if ((m = /^\/api\/admin\/seeding\/([\w-]+)$/.exec(p))) {
      if (!titleOk(m[1])) return fail(res, 400, 'Unknown title');
      if (M === 'GET') return send(res, 200, seedingView(m[1], true));
      if (M === 'POST') { const b = await readJson(req), size = [2, 4, 8, 16, 32].includes(+b.size) ? +b.size : 8; db.seeding[m[1]] = { size, order: standingsRank(m[1]).map(r => r.id), published: false }; save(); return send(res, 200, seedingView(m[1], true)); }
      if (M === 'PUT') { const b = await readJson(req), cur = db.seeding[m[1]] || { size: 8, order: [], published: false }; const valid = new Set(standingsRank(m[1]).map(r => r.id));
        if (Array.isArray(b.order)) cur.order = [...new Set(b.order.filter(i => valid.has(i)))]; if ([2, 4, 8, 16, 32].includes(+b.size)) cur.size = +b.size; if (b.published != null) cur.published = !!b.published; db.seeding[m[1]] = cur; save(); return send(res, 200, seedingView(m[1], true)); }
    }
    if ((m = /^\/api\/admin\/schools\/(\w+)$/.exec(p)) && M === 'DELETE') { const s = db.schools[m[1]]; if (!s) return fail(res, 404, 'No such school'); const ids = new Set(s.teams.map(t => t.id)); db.matches = db.matches.filter(x => !ids.has(x.home) && !ids.has(x.away)); delete db.schools[m[1]]; save(); return send(res, 200, { ok: true }); }
    if ((m = /^\/api\/admin\/generate\/([\w-]+)$/.exec(p)) && M === 'POST') { if (!titleOk(m[1])) return fail(res, 400, 'Unknown title'); return send(res, 200, generate(m[1])); }
    if ((m = /^\/api\/admin\/matches\/(\w+)$/.exec(p)) && M === 'PUT') {
      const mt = db.matches.find(x => x.id === m[1]); if (!mt) return fail(res, 404, 'No such match'); const b = await readJson(req);
      if (/^\d{4}-\d\d-\d\d$/.test(b.date || '')) mt.date = b.date;
      if (b.homeScore != null && b.awayScore != null) { const h = +b.homeScore, a = +b.awayScore; if (!(h >= 0 && a >= 0 && h <= 99 && a <= 99)) return fail(res, 400, 'Bad score'); mt.report = Object.assign(mt.report || { screenshots: [], by: 'admin' }, { homeScore: h | 0, awayScore: a | 0, at: Date.now() }); mt.status = 'confirmed'; }
      if (b.clear) { mt.report = null; mt.status = 'scheduled'; }
      save(); return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/seeding.csv') { const rows = [['Title', 'Seed', 'Team', 'School', 'Record', 'Pts']]; for (const t of TITLES) { const sd = db.seeding[t.id]; if (!sd) continue; seedingView(t.id, true).seeds.forEach(r => rows.push([t.name, r.seed, r.name, r.school, r.w + '-' + r.l, r.pts])); } return send(res, 200, toCsv(rows), 'text/csv', { 'Content-Disposition': 'attachment; filename="mhscs-state-seeds.csv"' }); }
    if (p === '/api/admin/backup.sqlite') {
      flushNow(); const tmp = path.join(DATA_DIR, `backup-${Date.now()}.tmp`);
      try { store.backup(tmp); return send(res, 200, fs.readFileSync(tmp), 'application/octet-stream', { 'Content-Disposition': 'attachment; filename="mhscs-backup.sqlite"' }); } finally { try { fs.unlinkSync(tmp); } catch (e) {} }
    }
    if (p === '/api/admin/export.csv') return send(res, 200, rosterRows(Object.values(db.schools)), 'text/csv', { 'Content-Disposition': 'attachment; filename="mhscs-all-rosters.csv"' });
    if (p === '/api/admin/credentials.csv') return fail(res, 410, 'Credentials are shown once at creation/reset and are not stored in readable form.');
    return fail(res, 404, 'Not found');
  }

  // ---- school (one login per school) ----
  if (p === '/api/titles') return send(res, 200, TITLES);
  if (p.startsWith('/api/me') || p.startsWith('/api/matches/') || p.startsWith('/api/uploads/')) {
    if (!school && !(admin && p.startsWith('/api/uploads/'))) return fail(res, 401, 'Please log in');
    let m;
    if (p === '/api/me' && M === 'GET') return send(res, 200, schoolView(school));
    if (p === '/api/me' && M === 'PUT') {
      const b = await readJson(req), a = b.advisor || {};
      school.advisor = { name: str(a.name, 80), email: str(a.email, 120), phone: str(a.phone, 30) };
      school.contacts = (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 10).map(c => ({ name: str(c.name, 80), role: str(c.role, 60), email: str(c.email, 120), phone: str(c.phone, 30) })).filter(c => c.name || c.email);
      school.city = str(b.city, 60); save(); return send(res, 200, schoolView(school));
    }
    if (p === '/api/me/password' && M === 'POST') {
      const b = await readJson(req); if (!checkPassword(school, String(b.current || ''))) return fail(res, 403, 'Current password is wrong');
      if (String(b.next || '').length < 8) return fail(res, 400, 'New password must be at least 8 characters');
      setPassword(school, b.next); save(); return send(res, 200, { ok: true });
    }
    if (p === '/api/me/titles' && M === 'PUT') {
      const b = await readJson(req), ts = [...new Set((b.titles || []).filter(titleOk))];
      school.titles = ts; save(); return send(res, 200, schoolView(school));
    }
    if (p === '/api/me/teams' && M === 'POST') {
      const b = await readJson(req); if (!titleOk(b.title)) return fail(res, 400, 'Pick a title');
      if (!school.titles.includes(b.title)) school.titles.push(b.title);
      if (school.teams.length >= 25) return fail(res, 400, 'Team limit reached');
      const n = school.teams.filter(t => t.title === b.title).length;
      const t = { id: uid(), title: b.title, name: str(b.name, 60) || `${school.name} ${TITLES.find(x => x.id === b.title).name} ${n ? String.fromCharCode(65 + n) : ''}`.trim(), roster: [] };
      school.teams.push(t); save(); return send(res, 200, t);
    }
    if ((m = /^\/api\/me\/teams\/(\w+)$/.exec(p))) {
      const t = school.teams.find(x => x.id === m[1]); if (!t) return fail(res, 404, 'No such team');
      if (M === 'PUT') { const b = await readJson(req); if (b.name) t.name = str(b.name, 60); if (b.roster) { const r = cleanRoster(b.roster), T = TITLES.find(x => x.id === t.title), st = r.filter(p => !p.sub).length; if (st > T.teamSize) return fail(res, 400, `${T.name} has ${T.teamSize} starting spots. Move ${st - T.teamSize} to the bench.`); if (r.length - st > MAX_SUBS) return fail(res, 400, `At most ${MAX_SUBS} substitutes per team.`); t.roster = r; } save(); return send(res, 200, t); }
      if (M === 'DELETE') { if (db.matches.some(x => x.home === t.id || x.away === t.id)) return fail(res, 409, 'This team is already on the schedule. Ask the league admin to remove it.'); school.teams = school.teams.filter(x => x !== t); save(); return send(res, 200, { ok: true }); }
    }
    if (p === '/api/me/matches') {
      const mine = new Set(school.teams.map(t => t.id));
      return send(res, 200, db.matches.filter(x => mine.has(x.home) || mine.has(x.away)).map(x => Object.assign(publicMatch(x), { rawStatus: x.status, mine: mine.has(x.home) ? 'home' : 'away', reportedByMe: !!(x.report && x.report.by === school.id), note: x.report && x.report.note, screenshots: x.report ? x.report.screenshots : [] })).sort((a, b) => a.week - b.week));
    }
    if (p === '/api/me/schedule.ics') {
      const mine = new Set(school.teams.map(t => t.id)), esc = x => String(x).replace(/[,;\\]/g, c => '\\' + c);
      const ev = db.matches.filter(x => (mine.has(x.home) || mine.has(x.away)) && x.home && x.away).map(x => { const pm = publicMatch(x), d = x.date.replace(/-/g, ''); return ['BEGIN:VEVENT', `UID:${x.id}@mhscs`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`, `DTSTART;VALUE=DATE:${d}`, `SUMMARY:${esc(TITLES.find(t => t.id === x.title).name + ': ' + pm.home.name + ' vs ' + pm.away.name)}`, `DESCRIPTION:Week ${x.week}`, 'END:VEVENT'].join('\r\n'); });
      return send(res, 200, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MHSCS//League//EN'].concat(ev, 'END:VCALENDAR').join('\r\n') + '\r\n', 'text/calendar', { 'Content-Disposition': 'attachment; filename="mhscs-schedule.ics"' });
    }
    if (p === '/api/me/logo' && (M === 'POST' || M === 'DELETE')) {
      if (school.logoExt) { try { fs.unlinkSync(path.join(DATA_DIR, 'uploads', `logo-${school.id}.${school.logoExt}`)); } catch (e) {} school.logoExt = null; }
      if (M === 'POST') {
        const ext = IMG[(req.headers['content-type'] || '').split(';')[0]]; if (!ext) return fail(res, 400, 'Logo must be PNG, JPG, WEBP or GIF');
        const body = await readBody(req, 1.5e6); if (!magicOk(body)) return fail(res, 400, 'File is not a valid image');
        fs.writeFileSync(path.join(DATA_DIR, 'uploads', `logo-${school.id}.${ext}`), body); school.logoExt = ext; school.logoV = Date.now();
      }
      save(); return send(res, 200, schoolView(school));
    }
    if (p === '/api/me/export.csv') return send(res, 200, rosterRows([school]), 'text/csv', { 'Content-Disposition': `attachment; filename="${school.username}-roster.csv"` });
    if (p === '/api/me/export.json') return send(res, 200, { exportedAt: new Date().toISOString(), league: db.settings.leagueName, season: db.settings.season, school: schoolView(school), standings: Object.fromEntries(school.titles.map(t => [t, standings(t).filter(r => r.schoolId === school.id)])) }, 'application/json', { 'Content-Disposition': `attachment; filename="${school.username}-export.json"` });

    if ((m = /^\/api\/matches\/(\w+)\/(report|screenshot|confirm|dispute)$/.exec(p)) && M === 'POST') {
      const mt = db.matches.find(x => x.id === m[1]); if (!mt) return fail(res, 404, 'No such match');
      const mine = new Set(school.teams.map(t => t.id)); if (!mine.has(mt.home) && !mine.has(mt.away)) return fail(res, 403, 'Not your match');
      if (!mt.home || !mt.away) return fail(res, 400, 'Bye week');
      const st = matchStatus(mt);
      if (m[2] === 'report') {
        if (st === 'confirmed') return fail(res, 409, 'Already confirmed. Contact the league admin to change it.');
        const b = await readJson(req), h = +b.homeScore, a = +b.awayScore;
        if (!(Number.isInteger(h) && Number.isInteger(a) && h >= 0 && a >= 0 && h <= 99 && a <= 99)) return fail(res, 400, 'Enter whole-number scores');
        const T = TITLES.find(x => x.id === mt.title), detailed = T.scoring === 'score' || (T.scoring === 'optional' && b.scored === true);
        if (T.scoring === 'result') { const ok = (h === 1 && a === 0) || (h === 0 && a === 1) || (T.draws && h === 1 && a === 1); if (!ok) return fail(res, 400, 'Choose win, draw or loss'); }
        else if (h === a) return fail(res, 400, 'Matches cannot end tied. Check the scores.');
        else if (T.scoring === 'optional' && !detailed && h + a !== 1) return fail(res, 400, 'Choose win or loss');
        const shots = mt.report ? mt.report.screenshots : [];
        if (!shots.length) return fail(res, 400, 'Upload a screenshot of the result first');
        mt.report = { by: school.id, homeScore: h, awayScore: a, note: str(b.note, 300), detailed, screenshots: shots, at: Date.now() };
        mt.status = 'pending'; save(); return send(res, 200, { ok: true });
      }
      if (m[2] === 'screenshot') {
        if (st === 'confirmed') return fail(res, 409, 'Already confirmed');
        const ext = IMG[(req.headers['content-type'] || '').split(';')[0]]; if (!ext) return fail(res, 400, 'Upload a PNG, JPG, WEBP or GIF');
        const body = await readBody(req, 8e6); if (!magicOk(body)) return fail(res, 400, 'File is not a valid image');
        mt.report = mt.report || { by: school.id, homeScore: null, awayScore: null, screenshots: [], at: Date.now() };
        if (mt.report.screenshots.length >= 6) return fail(res, 400, 'Max 6 screenshots per match');
        const file = `${mt.id}-${uid()}.${ext}`; fs.writeFileSync(path.join(DATA_DIR, 'uploads', file), body);
        mt.report.screenshots.push(file); save(); return send(res, 200, { file });
      }
      if (!mt.report || mt.report.homeScore == null) return fail(res, 400, 'No score reported yet');
      if (mt.report.by === school.id) return fail(res, 400, 'The opposing school must confirm or dispute your report');
      mt.status = m[2] === 'confirm' ? 'confirmed' : 'disputed'; save(); return send(res, 200, { ok: true });
    }
    if ((m = /^\/api\/uploads\/([\w-]+\.(?:png|jpg|webp|gif))$/.exec(p))) {
      const mid = m[1].split('-')[0], mt = db.matches.find(x => x.id === mid);
      const mine = school && new Set(school.teams.map(t => t.id));
      if (!mt || !mt.report || !mt.report.screenshots.includes(m[1]) || (!admin && !mine.has(mt.home) && !mine.has(mt.away))) return fail(res, 404, 'Not found');
      const ext = path.extname(m[1]).slice(1); return send(res, 200, fs.readFileSync(path.join(DATA_DIR, 'uploads', m[1])), ext === 'jpg' ? 'image/jpeg' : 'image/' + ext, { 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'" });
    }
  }
  return fail(res, 404, 'Not found');
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET' }); return res.end(); }
    if (url.pathname.startsWith('/api/')) { try { return await api(req, res, url); } finally { flushNow(); } }
    if (req.method !== 'GET') return fail(res, 405, 'Method not allowed');
    let rel = decodeURIComponent(url.pathname); if (rel === '/') rel = '/index.html'; else if (!path.extname(rel)) rel += '.html';
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', 'text/plain');
    const headers = { 'Cache-Control': 'no-cache' };
    if (!rel.startsWith('/embed')) headers['X-Frame-Options'] = 'SAMEORIGIN'; // only the embed page may be framed by other sites
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream', headers);
  } catch (e) { if (e.code === 413 || e.code === 400) return fail(res, e.code, e.message); console.error(e); fail(res, 500, 'Server error'); }
});
if (require.main === module) server.listen(PORT, () => console.log('MHSCS league on http://localhost:' + PORT));
module.exports = { server, generate, seedPairs, flush: flushNow, db: () => db };
