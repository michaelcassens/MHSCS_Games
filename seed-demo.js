// Fills a fresh data dir with FAKE demo schools so you can click around. Usage: DATA_DIR=./data node seed-demo.js
process.env.ADMIN_PIN = process.env.ADMIN_PIN || 'demo'; const { generate, db } = require('./server.js'); const d = db(), crypto = require('crypto');
const names = ['Demo Grizzlies HS', 'Demo Elk Creek HS', 'Demo Big Sky HS', 'Demo Treasure State HS', 'Demo Glacier HS', 'Demo Yellowstone HS', 'Demo Flathead HS', 'Demo Bitterroot HS'];
names.forEach((n, i) => { const id = 'd' + i, salt = 's'; d.schools[id] = { id, name: n, city: '', username: 'demo' + i, salt, hash: crypto.scryptSync('demo1234', salt, 32).toString('hex'), advisor: { name: 'Pat Advisor', email: 'advisor@example.com', phone: '' }, contacts: [], titles: ['valorant', 'rocket-league'], teams: ['valorant', 'rocket-league'].map(t => ({ id: id + t.slice(0, 2), title: t, name: n.replace(' HS', '') + ' ' + t, roster: [{ name: 'Sample Player', handle: 'sample', grade: '11', email: '', role: '' }] })) }; });
generate('valorant'); generate('rocket-league');
d.matches.filter(m => m.title === 'valorant' && m.week <= 2 && m.home && m.away).forEach((m, i) => { m.status = 'confirmed'; m.report = { by: 'admin', homeScore: i % 3 ? 2 : 0, awayScore: i % 3 ? 1 : 2, screenshots: [], at: Date.now() }; });
setTimeout(() => { console.log('Demo seeded. School logins: demo0..demo7 / demo1234'); process.exit(0); }, 200);
