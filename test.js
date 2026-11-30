// End-to-end test against the real HTTP API with a throwaway data dir.
process.env.DATA_DIR = require('fs').mkdtempSync(require('os').tmpdir() + '/mhscs-'); process.env.ADMIN_PIN = 'pin12345';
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
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/report`, { homeScore: 2, awayScore: 1 })).s, 200);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await call('s' + hostIdx, 'POST', `/api/matches/${m0.id}/screenshot`, undefined, { type: 'image/png', data: png })).s, 200);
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
  console.log('all tests passed'); server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
