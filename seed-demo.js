// Demo data: turns the first 8 real schools into approved demo accounts with fake teams/rosters and some scores.
// Usage: DATA_DIR=./data-demo ADMIN_PIN=demo node seed-demo.js   (don't use on real league data!)
process.env.ADMIN_PIN = process.env.ADMIN_PIN || 'demo'; const { generate, db, flush } = require('./server.js'); const d = db(), crypto = require('crypto');
const NAMES = { valorant: 'Valorant', chess: 'Chess', 'rocket-league': 'Rocket League', 'overwatch-2': 'Overwatch 2' }, SIZE = { valorant: 6, chess: 2, 'rocket-league': 3, 'overwatch-2': 5 };
Object.values(d.schools).slice(0, 8).forEach((s, i) => { const salt = 's';
  Object.assign(s, { status: 'approved', username: 'demo' + i, salt, hash: crypto.scryptSync('demo1234', salt, 32).toString('hex'), titles: Object.keys(NAMES), advisor: { name: 'Pat Advisor', email: 'advisor@example.com', phone: '' } });
  s.teams = Object.keys(NAMES).map(t => ({ id: s.id + t.slice(0, 3), title: t, name: s.name.replace(/ (High School|Public Schools)/, '') + ' ' + NAMES[t], roster: Array.from({ length: SIZE[t] + 1 }, (_, n) => ({ name: 'Sample Player ' + (n + 1), handle: 'tag' + (n + 1), grade: '11', email: '', role: '', sub: n === SIZE[t] })) })); });
Object.keys(NAMES).forEach(generate);
d.matches.filter(m => m.title === 'valorant' && m.week <= 2 && m.home && m.away).forEach((m, i) => { m.status = 'confirmed'; m.report = { by: 'admin', homeScore: i % 3 ? 2 : 0, awayScore: i % 3 ? 1 : 2, screenshots: [], at: Date.now() }; });
setTimeout(() => { require('./server.js').flush(); console.log('Demo seeded. School logins: demo0..demo7 / demo1234'); process.exit(0); }, 200);
