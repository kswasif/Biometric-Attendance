// Builds a single self-contained HTML demo: the real server code (db, engine, API, ADMS receiver)
// runs in the browser on sql.js, the real UI talks to it through a fetch shim, and a device
// simulator panel pushes punches. Output: demo/pulse-attendance-demo.html
//   node scripts/build-demo.js
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const strip = (src) => src.replace(/^import .*?;\s*$/gm, '').replace(/^export (?=const|function|async function)/gm, '');

let db = strip(read('src/db.js'))
  .replace(/const file = process\.env\.DB_FILE[^\n]*\n/, "const file = ':memory:';\n")
  .replace(/if \(file !== ':memory:'\) fs\.mkdirSync[^\n]*\n/, '');
const server = [db, strip(read('src/engine.js')), strip(read('src/adms.js')), strip(read('src/api.js'))].join('\n');

let app = read('public/app.js')
  .replace(/location\.hash/g, 'HASHNAV.hash')
  .replace("window.addEventListener('hashchange', () => { closeModal(); route(); });", '')
  .replace('<button class="primary" style="width:100%;justify-content:center;padding:11px">Authenticate</button></form>',
    `<button class="primary" style="width:100%;justify-content:center;padding:11px">Authenticate</button></form>
      <div class="demo-logins"><div class="muted small">Demo accounts (tap to sign in)</div>
      <button class="sm" data-demo="superadmin:admin@123">Super admin</button><button class="sm" data-demo="admin:admin123">College admin</button>
      <button class="sm" data-demo="meera:staff123">Staff</button><button class="sm" data-demo="23cs002:23cs002">Student</button></div>`)
  .replace(/\nboot\(\);\s*$/, '\n');
if (app.includes('location.hash')) throw new Error('hash replace failed');

const css = read('public/style.css') + `
.demo-logins { margin-top: 18px; display: flex; flex-wrap: wrap; gap: 6px; } .demo-logins div { width: 100%; }
.sim-btn { position: fixed; left: calc(16px + env(safe-area-inset-left, 0px)); bottom: calc(16px + env(safe-area-inset-bottom, 0px)); z-index: 40;
  background: linear-gradient(90deg, #ff4fd8, #a66bff); border: 0; color: #fff; font-weight: 600; box-shadow: 0 0 22px rgba(255,79,216,.45); }
.sim { position: fixed; left: calc(16px + env(safe-area-inset-left, 0px)); bottom: calc(66px + env(safe-area-inset-bottom, 0px)); z-index: 40;
  width: min(360px, calc(100vw - 32px)); max-height: calc(100vh - 100px); overflow-y: auto; }
.sim .log { font: 12px ui-monospace, Consolas, monospace; color: var(--muted); max-height: 120px; overflow-y: auto; margin-top: 10px; white-space: pre-wrap; }
.demo-tag { position: fixed; left: calc(16px + env(safe-area-inset-left, 0px)); bottom: calc(62px + env(safe-area-inset-bottom, 0px)); z-index: 30; }`;

const shim = `
const process = { env: {} };
const Buffer = { from: (s) => String(s), concat: (a) => ({ toString: () => a.join('') }) };
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomBytes = (n) => ({ toString: () => hex(n) });
const scryptSync = (pw, salt) => { let h = 2166136261; for (const c of pw + '|' + salt) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return { toString: () => h.toString(16) }; };
const timingSafeEqual = (a, b) => String(a) === String(b);
let SQLJS;
class DatabaseSync {
  constructor() { this.d = new SQLJS.Database(); }
  exec(s) { this.d.exec(s); }
  prepare(sql) {
    const d = this.d;
    const all = (...p) => { const st = d.prepare(sql); st.bind(p); const out = []; while (st.step()) out.push(st.getAsObject()); st.free(); return out; };
    return { all, get: (...p) => all(...p)[0],
      run: (...p) => { d.run(sql, p); return { changes: d.getRowsModified(), lastInsertRowid: d.exec('SELECT last_insert_rowid()')[0].values[0][0] }; } };
  }
}`;

const demo = `
// ---- in-browser "network": the UI's fetch() calls go to the real API code ----
let COOKIE = '';
function call(handler, url, method = 'GET', body) {
  return new Promise((resolve) => {
    const h = {};
    const req = { url, method, headers: { cookie: COOKIE }, socket: { remoteAddress: '192.168.1.50' },
      on(ev, cb) { h[ev] = cb; if (ev === 'end') { if (body && h.data) h.data(body); cb(); } } };
    let code = 200;
    const res = { setHeader(k, v) { if (k === 'Set-Cookie') COOKIE = /Max-Age=0/.test(v) ? '' : v.split(';')[0]; },
      writeHead(c) { code = c; }, end(b) { resolve(new Response(b ?? '', { status: code })); } };
    Promise.resolve(handler(req, res));
  });
}
window.fetch = (url, o = {}) => {
  const u = String(url);
  if (u.startsWith('/api/')) return call(apiHandler, u, o.method || 'GET', o.body);
  return Promise.reject(new Error('offline demo'));
};
const HASHNAV = { _h: '#/', get hash() { return this._h; }, set hash(v) { this._h = v; closeModal(); route(); } };
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (a && a.getAttribute('href').startsWith('#/')) { e.preventDefault(); HASHNAV.hash = a.getAttribute('href'); }
  else if (a && a.getAttribute('href').startsWith('/api/')) { e.preventDefault(); toast('CSV export downloads a file in the installed app.'); }
  const d = e.target.closest('[data-demo]');
  if (d) { const [u, p] = d.dataset.demo.split(':'); const f = document.querySelector('#lf'); f.username.value = u; f.password.value = p; f.requestSubmit(); }
});

// ---- sample college with two weeks of history ----
function seed() {
  const c = run("INSERT INTO companies (name, address) VALUES ('Demo Engineering College', 'Main Campus')").lastInsertRowid;
  const cat = Object.fromEntries(['Theory', 'Practical / Lab', 'Elective'].map((n) => [n, run('INSERT INTO categories (company_id, name) VALUES (?,?)', c, n).lastInsertRowid]));
  const sem = run("INSERT INTO semesters (company_id, name, start_date, end_date, active) VALUES (?, 'Semester 3', '2026-07-01', '2026-12-31', 1)", c).lastInsertRowid;
  const user = (role, name, username, pw, pin, roll) => run('INSERT INTO users (company_id, role, name, username, pass_hash, pin, roll_no) VALUES (?,?,?,?,?,?,?)', c, role, name, username, hashPw(pw), pin, roll).lastInsertRowid;
  user('admin', 'College Admin', 'admin', 'admin123');
  const s1 = user('staff', 'Dr. Meera Iyer', 'meera', 'staff123'); const s2 = user('staff', 'Prof. Arjun Rao', 'arjun', 'staff123');
  const subj = [['CS301', 'Data Structures', 'Theory', s1, '9001', '09:00'], ['CS302', 'Operating Systems', 'Theory', s2, '9002', '10:00'],
    ['CS381', 'DS Lab', 'Practical / Lab', s1, '9003', '11:15'], ['CS350', 'Machine Learning', 'Elective', s2, '9004', '14:00']]
    .map(([code, name, k, st, pin, at]) => ({ id: run('INSERT INTO subjects (company_id, code, name, category_id, semester_id, staff_id, auth_pin) VALUES (?,?,?,?,?,?,?)', c, code, name, cat[k], sem, st, pin).lastInsertRowid, pin, at }));
  const names = ['Asha Kumar', 'Ravi Shankar', 'Fatima Noor', 'John Mathew', 'Priya Das', 'Karthik S', 'Sneha Pillai', 'Imran Khan', 'Divya Menon', 'Rahul Verma', 'Ananya Rao', 'Vikram Singh'];
  const studs = names.map((n, i) => { const roll = '23CS' + String(i + 1).padStart(3, '0'); return { id: user('student', n, roll.toLowerCase(), roll.toLowerCase(), String(1001 + i), roll), pin: String(1001 + i), skill: 0.7 + ((i * 37) % 29) / 100 }; });
  subj.forEach((s, j) => studs.forEach((st, i) => (j < 3 || i % 2 === 0) && run('INSERT INTO enrollments (subject_id, student_id) VALUES (?,?)', s.id, st.id)));
  run("INSERT INTO devices (sn, company_id, name, location, last_seen, ip) VALUES ('DEVA001', ?, 'Device A', 'Block A entrance', datetime('now','localtime'), '192.168.1.21'), ('DEVB002', ?, 'Device B', 'Block B lab wing', datetime('now','localtime'), '192.168.1.22')", c, c);
  let r = 7; const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  const fmtD = (d) => d.toLocaleString('sv-SE').slice(0, 10);
  for (let back = 14; back >= 1; back--) {
    const d = new Date(); d.setDate(d.getDate() - back); if ([0, 6].includes(d.getDay())) continue;
    const day = fmtD(d);
    for (const s of subj) {
      if (s.pin === '9004' && d.getDay() % 2) continue;
      const sn = rnd() < 0.5 ? 'DEVA001' : 'DEVB002';
      const rows = [{ pin: s.pin, ts: day + ' ' + s.at + ':00' }];
      for (const st of studs) if (rnd() < st.skill) {
        const m = Math.floor(rnd() * 24) - 2; const t = addMinutes(day + ' ' + s.at + ':00', m);
        rows.push({ pin: st.pin, ts: t });
      }
      ingest(rnd() < 0.5 ? 'DEVA001' : 'DEVB002', rows.slice(1).filter((_, i) => i % 2)); ingest(sn, [rows[0], ...rows.slice(1).filter((_, i) => !(i % 2))]);
    }
  }
  // Today: Data Structures started 8 minutes ago and its window is still open.
  const now = new Date(); const ts = (m) => { const x = new Date(now.getTime() + m * 60000); return x.toLocaleString('sv-SE').slice(0, 19); };
  ingest('DEVA001', [{ pin: '9001', ts: ts(-8) }, { pin: '1001', ts: ts(-10) }, { pin: '1002', ts: ts(-7) }, { pin: '1003', ts: ts(-6) }]);
  ingest('DEVB002', [{ pin: '1004', ts: ts(-5) }, { pin: '1005', ts: ts(-3) }, { pin: '1007', ts: ts(-2) }]);
  run('DELETE FROM audit');
}

// ---- device simulator ----
function simulator() {
  const people = [...all('SELECT auth_pin pin, code, name FROM subjects ORDER BY auth_pin').map((s) => [s.pin, '◆ Card ' + s.pin + ' · ' + s.code + ' ' + s.name]),
    ...all("SELECT pin, roll_no, name FROM users WHERE role = 'student' ORDER BY pin").map((s) => [s.pin, 'Student ' + s.pin + ' · ' + s.name]), ['5555', 'Unknown ID 5555']];
  const wrap = document.createElement('div');
  wrap.innerHTML = \`<button class="sim-btn" id="simToggle">⚡ Device simulator</button>
    <div class="card glow sim hidden" id="sim"><div class="card-h"><h2>Device simulator</h2><div class="grow"></div><button class="ghost sm" id="simClose">Close</button></div>
    <p class="muted small" style="margin-top:-6px">Sends a punch exactly as an AiFace device would, through the ADMS receiver.</p>
    <label>Device<select id="simDev"><option value="DEVA001">Device A · Block A</option><option value="DEVB002">Device B · Block B</option></select></label>
    <label>Who punches<select id="simWho">\${people.map(([v, l]) => \`<option value="\${v}">\${l}</option>\`).join('')}</select></label>
    <label>Time (today)<input type="time" id="simTime" step="60"></label>
    <div class="row"><button class="primary" id="simGo">Punch</button><button id="simNow" class="sm ghost">Set time to now</button></div>
    <div style="margin-top:12px" class="row"><button class="sm" id="simClass">Start Operating Systems now + 5 students</button></div>
    <div class="log" id="simLog"></div></div>\`;
  document.body.append(wrap);
  const $s = (id) => document.getElementById(id);
  const nowHm = () => new Date().toLocaleString('sv-SE').slice(11, 16);
  $s('simTime').value = nowHm();
  $s('simToggle').onclick = () => $s('sim').classList.toggle('hidden');
  $s('simClose').onclick = () => $s('sim').classList.add('hidden');
  $s('simNow').onclick = () => ($s('simTime').value = nowHm());
  const send = async (sn, lines) => {
    const res = await call(admsHandler, '/iclock/cdata?SN=' + sn + '&table=ATTLOG&Stamp=' + Date.now(), 'POST', lines.join('\\n'));
    const txt = await res.text();
    $s('simLog').textContent = \`POST /iclock/cdata?SN=\${sn}&table=ATTLOG\\n\${lines.join('\\n')}\\n→ \${txt}\\n\\n\` + $s('simLog').textContent;
    if (ME) route();
  };
  const today = () => new Date().toLocaleString('sv-SE').slice(0, 10);
  $s('simGo').onclick = () => send($s('simDev').value, [[$s('simWho').value, today() + ' ' + ($s('simTime').value || nowHm()) + ':00', 0, 15, 0, 0].join('\\t')]);
  $s('simClass').onclick = async () => {
    const t = (m) => new Date(Date.now() + m * 60000).toLocaleString('sv-SE').slice(0, 19);
    await send('DEVB002', [['9002', t(0), 0, 15].join('\\t')]);
    await send('DEVA001', ['1001', '1003', '1006'].map((p, i) => [p, t(0), 0, 15].join('\\t')));
    await send('DEVB002', ['1008', '1010'].map((p) => [p, t(0), 0, 15].join('\\t')));
    toast('Card 9002 punched on Device B, 5 students on Devices A and B');
  };
}
`;

const html = `<title>Pulse Attendance</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Orbitron:wght@500;700&family=Exo+2:wght@300;400;500;600&display=swap" rel="stylesheet">
<style>:root { color-scheme: dark; }
${css}</style>
<div class="bg-grid"></div>
<div id="app"><div class="login"><div class="card glow empty">Loading demo…</div></div></div>
<div id="modal" class="modal hidden"></div>
<div id="toast" class="toast"></div>
<span class="chip amber demo-tag">Demo · data resets on reload</span>
<script src="https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/sql-asm.js"></script>
<script>
${shim}
initSqlJs().then((SQL) => {
SQLJS = SQL;
const { apiHandler, admsHandler, ingest, addMinutes, all, run, hashPw } = (() => {
${server}
return { apiHandler, admsHandler, ingest, addMinutes, all, run, hashPw };
})();
${demo}
${app}
seed();
simulator();
boot();
}).catch((e) => { document.getElementById('app').innerHTML = '<div class="login"><div class="card empty">Could not start the demo: ' + e.message + '</div></div>'; console.error(e); });
</script>
`;
fs.mkdirSync(path.join(root, 'demo'), { recursive: true });
fs.writeFileSync(path.join(root, 'demo', 'pulse-attendance-demo.html'), html);
console.log('Wrote demo/pulse-attendance-demo.html', (html.length / 1024).toFixed(0) + ' KB');
