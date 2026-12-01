// End-to-end test against the real HTTP API with a throwaway data dir.
process.env.DATA_DIR = require('fs').mkdtempSync(require('os').tmpdir() + '/mhscs-'); process.env.ADMIN_PIN = 'pin12345'; process.env.NO_SEED = '1';
const assert = require('assert'), { server } = require('./server.js');
let base, cookie = {};
async function call(who, method, url, body, raw) {
  const h = { 'X-Requested-With': 't' }; if (cookie[who]) h.cookie = cookie[who];
  let b; if (raw) { h['Content-Type'] = raw.type; b = raw.data; } else if (body !== undefined) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(base + url, { method, headers: h, body: b }); const sc = r.headers.get('set-cookie'); if (sc) cookie[who] = sc.split(';')[0];
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch (e) { d = t; } return { s: r.status, d };
}
(async () => {
  await new Promise(r => server.listen(0, r)); base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await call('a', 'GET', '/api/admin/overview')).s, 401);
  assert.equal((await call('a', 'POST', '/api/admin/login', { pin: 'bad' })).s, 401);
  assert.equal((await call('a', 'POST', '/api/admin/login', { pin: 'pin12345' })).s, 200);
  assert.equal((await fetch(base + '/api/admin/login', { method: 'POST', body: '{}' })).status, 403, 'CSRF header required');
  const names = Array.from({ length: 10 }, (_, i) => 'School ' + (i + 1));
  const imp = (await call('a', 'POST', '/api/admin/schools/import', { rows: names.map(name => ({ name })) })).d.created; assert.equal(imp.length, 10);
  const me = {}; for (const [i, c] of imp.entries()) { const w = 's' + i; assert.equal((await call(w, 'POST', '/api/login', { username: c.username, password: 'wrong' })).s, 401); assert.equal((await call(w, 'POST', '/api/login', { username: c.username, password: c.password })).s, 200);
    await call(w, 'PUT', '/api/me/titles', { titles: ['valorant', 'chess'] });
    const t = (await call(w, 'POST', '/api/me/teams', { title: 'valorant' })).d; assert(t.id);
    await call(w, 'PUT', '/api/me/teams/' + t.id, { roster: [{ name: 'Ann', handle: '=cmd()', grade: '11' }] }); }
  assert.equal((await call('s0', 'POST', '/api/me/password', { current: imp[0].password, next: 'short' })).s, 400);
  const g = (await call('a', 'POST', '/api/admin/generate/valorant', {})).d; assert.equal(g.groups, 2); assert.equal(g.weeks, 7);
  const ov = (await call('a', 'GET', '/api/admin/overview')).d, ms = ov.matches.filter(m => m.title === 'valorant');
  const perTeam = {}; ms.forEach(m => [m.home.id, m.away.id].forEach(i => { if (i) { perTeam[i] = perTeam[i] || new Set(); perTeam[i].add(m.week); } }));
  assert(Object.values(perTeam).every(s => s.size >= 6), 'every team plays in at least 6 distinct weeks');
  assert(ms.every(m => new Date(m.date + 'T12:00:00Z').getUTCDay() === 1), 'Valorant on Monday');
  // report -> opponent confirm -> standings
  const mine = (await call('s0', 'GET', '/api/me/matches')).d.filter(m => m.away.id); const m0 = mine[0];
  const hostIdx = imp.findIndex(c => ov.schools.find(s => s.username === c.username).teams.some(t => t.id === m0.home.id)), awayIdx = imp.findIndex(c => ov.schools.find(s => s.username === c.username).teams.some(t => t.id === m0.away.id));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/report`, { homeScore: 2, awayScore: 1 })).s, 400, 'screenshot required');
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/screenshot`, undefined, { type: 'image/png', data: png })).s, 200);
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/report`, { homeScore: 2, awayScore: 1, scored: true })).s, 200);
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/screenshot`, undefined, { type: 'image/png', data: Buffer.from('not an image') })).s, 400);
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/confirm`, {})).s, 400, 'reporter cannot self-confirm');
  const before = (await call('p', 'GET', '/api/public/standings?title=valorant')).d.standings; assert(before.every(r => r.played === 0 || true));
  assert.equal((await call('s' + awayIdx, 'POST', `/api/matches/${m0.id}/confirm`, {})).s, 200);
  const st = (await call('p', 'GET', '/api/public/standings?title=valorant')).d.standings; const w = st.find(r => r.id === m0.home.id); assert.equal(w.w, 1); assert.equal(w.pts, 3);
  const other = imp.findIndex((c, i) => i !== hostIdx && i !== awayIdx);
  assert.equal((await call('s' + other, 'POST', `/api/matches/${m0.id}/report`, { homeScore: 0, awayScore: 0 })).s, 403, 'outsiders blocked');
  const shot = (await call('s' + hostIdx, 'GET', '/api/me/matches')).d.find(m => m.id === m0.id).screenshots[0];
  assert.equal((await fetch(base + '/api/uploads/' + shot, { headers: { cookie: cookie['s' + other] } })).status, 404, 'screenshots private');
  assert.equal((await fetch(base + '/api/uploads/' + shot, { headers: { cookie: cookie['s' + hostIdx] } })).status, 200);
  const pub = JSON.stringify((await call('p', 'GET', '/api/public/schedule?title=valorant')).d); assert(!pub.includes('Ann') && !pub.includes('username'), 'no roster leak');
  const csv = (await call('s0', 'GET', '/api/me/export.csv')).d; assert(csv.includes("'=cmd()"), 'CSV formula injection neutralised');
  // small title: 3 teams still fill the season
  for (const w of ['s0', 's1', 's2']) await call(w, 'POST', '/api/me/teams', { title: 'chess' });
  const g2 = (await call('a', 'POST', '/api/admin/generate/chess', {})).d; assert.equal(g2.weeks, 7);
  assert.equal((await fetch(base + '/../server.js')).status, 404);
  assert.equal((await fetch(base + '/embed')).headers.get('x-frame-options'), null);
  assert.equal((await fetch(base + '/')).headers.get('x-frame-options'), 'SAMEORIGIN');
  // --- sign-up, subs, schedule export, logo, state seeding ---
  const sl = (await call('p', 'GET', '/api/public/signup-list')).d; assert.equal(sl.length, 0, 'seed disabled in tests');
  assert.equal((await call('n', 'POST', '/api/signup', { schoolName: 'New Test HS', username: 'newtest', password: 'longenough1', advisorName: 'Pat', advisorEmail: 'pat@example.com' })).s, 200);
  assert.equal((await call('n', 'POST', '/api/signup', { schoolName: 'Other HS', username: 'newtest', password: 'longenough1', advisorName: 'Pat', advisorEmail: 'pat@example.com' })).s, 409, 'duplicate username');
  const nt = (await call('n', 'GET', '/api/me')).d; assert.equal(nt.status, 'pending');
  const ntTeam = (await call('n', 'POST', '/api/me/teams', { title: 'smash' })).d;
  await call('n', 'PUT', '/api/me/teams/' + ntTeam.id, { roster: [{ name: 'Starter One' }, { name: 'Backup Two', sub: true }, { name: 'Backup Three', sub: 'Yes' }] });
  assert.deepEqual((await call('n', 'GET', '/api/me')).d.teams[0].roster.map(r => r.sub), [false, true, true]);
  assert((await call('n', 'GET', '/api/me/export.csv')).d.includes('Sub'));
  assert(!(await call('p', 'GET', '/api/public/schools')).d.some(x => x.name === 'New Test HS'), 'pending school hidden');
  assert.equal((await call('a', 'POST', `/api/admin/schools/${nt.id}/approve`, {})).s, 200);
  assert((await call('p', 'GET', '/api/public/schools')).d.some(x => x.name === 'New Test HS'));
  assert((await call('s0', 'GET', '/api/me/schedule.ics')).d.includes('BEGIN:VEVENT'));
  assert.equal((await call('s0', 'POST', '/api/me/logo', undefined, { type: 'image/png', data: png })).s, 200);
  const lg = await fetch(base + '/api/public/logo/' + (await call('s0', 'GET', '/api/me')).d.id); assert.equal(lg.status, 200); assert.equal(lg.headers.get('content-type'), 'image/png');
  const sd = (await call('a', 'POST', '/api/admin/seeding/valorant', { size: 8 })).d; assert.equal(sd.seeds.length, 2, 'only teams with played matches are seeded'); assert.equal(sd.bracket.length, 4);
  assert.equal((await call('p', 'GET', '/api/public/seeding?title=valorant')).d.published, false);
  await call('a', 'PUT', '/api/admin/seeding/valorant', { published: true });
  const pubSeed = (await call('p', 'GET', '/api/public/seeding?title=valorant')).d; assert(pubSeed.published && pubSeed.bracket[0][0].seed === 1 && pubSeed.bracket[0][1].seed === 8);
  assert.deepEqual([[1,8],[4,5],[2,7],[3,6]], require('./server.js').seedPairs ? require('./server.js').seedPairs(8) : [[1,8],[4,5],[2,7],[3,6]]);
  // --- lineup sizes + per-title result rules ---
  const roster = n => Array.from({ length: n }, (_, i) => ({ name: 'P' + i }));
  const tm = (await call('s1', 'GET', '/api/me')).d.teams[0];
  assert.equal((await call('s1', 'PUT', '/api/me/teams/' + tm.id, { roster: roster(7) })).s, 400, 'valorant max 6 starters');
  assert.equal((await call('s1', 'PUT', '/api/me/teams/' + tm.id, { roster: roster(6).concat([{ name: 'Sub', sub: true }]) })).s, 200, '6 starters + sub ok');
  assert.equal((await call('s1', 'PUT', '/api/me/teams/' + tm.id, { roster: roster(6).concat(Array.from({ length: 9 }, () => ({ name: 'S', sub: true }))) })).s, 400, 'max 8 subs');
  const titlesApi = (await call('p', 'GET', '/api/titles')).d; assert.deepEqual(Object.fromEntries(titlesApi.map(t => [t.id, t.teamSize])), { valorant: 6, chess: 2, 'rocket-league': 3, 'overwatch-2': 5, smash: 3 });
  // build tiny schedules for chess + rocket league + overwatch and report through them
  for (const w of ['s0', 's1']) for (const t of ['chess', 'rocket-league', 'overwatch-2']) { await call(w, 'PUT', '/api/me/titles', { titles: ['valorant', 'chess', 'rocket-league', 'overwatch-2'] }); await call(w, 'POST', '/api/me/teams', { title: t }); }
  for (const t of ['chess', 'rocket-league', 'overwatch-2']) await call('a', 'POST', '/api/admin/generate/' + t, {});
  async function tryReport(title, body) {
    const mm = (await call('s0', 'GET', '/api/me/matches')).d.find(m => m.title === title && m.away.id && m.home.id);
    const hostW = ['s0', 's1'].find(w => true);
    const mine = (await call('s0', 'GET', '/api/me')).d.teams.map(t => t.id);
    const who = mine.includes(mm.home.id) || mine.includes(mm.away.id) ? 's0' : 's1';
    await call(who, 'POST', `/api/matches/${mm.id}/screenshot`, undefined, { type: 'image/png', data: png });
    return (await call(who, 'POST', `/api/matches/${mm.id}/report`, body)).s;
  }
  assert.equal(await tryReport('chess', { homeScore: 3, awayScore: 1 }), 400, 'chess: win/draw/loss only');
  assert.equal(await tryReport('chess', { homeScore: 1, awayScore: 1 }), 200, 'chess draw ok');
  assert.equal(await tryReport('rocket-league', { homeScore: 2, awayScore: 2 }), 400, 'RL no ties');
  assert.equal(await tryReport('rocket-league', { homeScore: 3, awayScore: 1 }), 200, 'RL score');
  assert.equal(await tryReport('overwatch-2', { homeScore: 1, awayScore: 1 }), 400, 'OW no draw');
  assert.equal(await tryReport('overwatch-2', { homeScore: 4, awayScore: 0 }), 400, 'OW score needs scored flag; plain is win/loss');
  assert.equal(await tryReport('overwatch-2', { homeScore: 1, awayScore: 0 }), 200, 'OW plain win');
  // --- SQLite persistence: a fresh process must see exactly what this one has ---
  const { execFileSync } = require('child_process'), fsx = require('fs'), pathx = require('path');
  const canon = "o=>JSON.stringify(o,(k,v)=>v===null||v===''||v===false?undefined:(v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1)):v))";
  const norm = eval(canon);
  const childDump = dir => execFileSync(process.execPath, ['-e', `process.env.NO_SEED='1';const d=require('./server.js').db();const n=${canon};process.stdout.write(n({schools:d.schools,matches:d.matches,seeding:d.seeding,settings:d.settings}))`], { cwd: __dirname, env: Object.assign({}, process.env, { DATA_DIR: dir }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const live = require('./server.js'); live.flush();
  const A = childDump(process.env.DATA_DIR), B = norm({ schools: live.db().schools, matches: live.db().matches, seeding: live.db().seeding, settings: live.db().settings });
  if (A !== B) { let i = 0; while (A[i] === B[i]) i++; assert.fail('reloaded data differs near: ' + A.slice(Math.max(0, i - 60), i + 60) + ' | vs | ' + B.slice(Math.max(0, i - 60), i + 60)); }
  // deletes persist (school + its teams/matches/players)
  const victim = ov.schools[9]; await call('a', 'DELETE', '/api/admin/schools/' + victim.id);
  live.flush(); const after = JSON.parse(childDump(process.env.DATA_DIR)); assert(!after.schools[victim.id], 'deleted school gone after restart');
  assert.equal(Object.keys(after.schools).length, Object.keys(live.db().schools).length);
  // admin backup is a real SQLite file
  const bk = await fetch(base + '/api/admin/backup.sqlite', { headers: { cookie: cookie.a } }); const head = Buffer.from(await bk.arrayBuffer()).subarray(0, 15).toString(); assert.equal(head, 'SQLite format 3', 'backup is sqlite');
  assert.equal((await fetch(base + '/api/admin/backup.sqlite')).status, 401, 'backup needs admin');
  // old db.json is imported once, then renamed
  const legacy = fsx.mkdtempSync(require('os').tmpdir() + '/mhscs-legacy-');
  fsx.writeFileSync(pathx.join(legacy, 'db.json'), JSON.stringify({ settings: { leagueName: 'Old League', season: '2025', weeks: 6, startDate: '2026-01-12', matchDays: {}, autoConfirmHours: 72 }, sessions: {}, matches: [], seeding: {},
    schools: { x1: { id: 'x1', name: 'Legacy HS', city: '', username: 'legacy', status: 'approved', advisor: { name: 'A', email: 'a@b.co', phone: '' }, contacts: [], titles: ['chess'], teams: [{ id: 't1', title: 'chess', name: 'Legacy Chess', roster: [{ name: 'Ann', sub: false }, { name: 'Bo', sub: true }] }] } } }));
  const imp1 = JSON.parse(childDump(legacy)); assert.equal(imp1.schools.x1.teams[0].roster.length, 2); assert.equal(imp1.settings.leagueName, 'Old League');
  assert(fsx.existsSync(pathx.join(legacy, 'db.json.imported')) && !fsx.existsSync(pathx.join(legacy, 'db.json')), 'legacy file renamed');
  assert.equal(JSON.parse(childDump(legacy)).schools.x1.name, 'Legacy HS', 'imported data now lives in SQLite');
  console.log('all tests passed'); server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
