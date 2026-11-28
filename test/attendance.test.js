// End-to-end: device pushes over ADMS, rules apply, staff overrides, student views.
process.env.DB_FILE = ':memory:';
process.env.SUPERADMIN_PASSWORD = 'secret';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { apiHandler } = await import('../src/api.js');
const { admsHandler } = await import('../src/adms.js');
const web = http.createServer(apiHandler).listen(0);
const push = http.createServer(admsHandler).listen(0);
const W = `http://localhost:${web.address().port}`; const P = `http://localhost:${push.address().port}`;
test.after(() => { web.close(); push.close(); });

const jar = {};
async function call(who, method, path, body) {
  const r = await fetch(W + path, { method, headers: { 'Content-Type': 'application/json', cookie: jar[who] || '' }, body: body && JSON.stringify(body) });
  const c = r.headers.get('set-cookie'); if (c) jar[who] = c.split(';')[0];
  const data = await r.json(); if (!r.ok) throw Object.assign(new Error(data.error), { status: r.status });
  return data;
}
const login = (who, username, password) => call(who, 'POST', '/api/login', { username, password });
const D = '2026-11-02';
const punch = (sn, lines) => fetch(`${P}/iclock/cdata?SN=${sn}&table=ATTLOG&Stamp=1`, { method: 'POST',
  body: lines.map(([pin, t]) => `${pin}\t${D} ${t}\t0\t15\t0\t0`).join('\n') }).then((r) => r.text());

let co, subj, lab, staff, students = [];
test('super admin sets up a college', async () => {
  await login('su', 'superadmin', 'secret');
  co = (await call('su', 'POST', '/api/companies', { name: 'Test College' })).id;
  const q = `?company_id=${co}`;
  const theory = (await call('su', 'POST', '/api/categories' + q, { name: 'Theory' })).id;
  const labc = (await call('su', 'POST', '/api/categories' + q, { name: 'Lab' })).id;
  staff = (await call('su', 'POST', '/api/users' + q, { name: 'Staff One', username: 'staff1', password: 'pw1234', role: 'staff' })).id;
  subj = (await call('su', 'POST', '/api/subjects' + q, { code: 'CS1', name: 'Algorithms', category_id: theory, staff_id: staff, auth_pin: '900' })).id;
  lab = (await call('su', 'POST', '/api/subjects' + q, { code: 'CS1L', name: 'Algo Lab', category_id: labc, staff_id: staff, auth_pin: '901' })).id;
  for (const i of [1, 2, 3]) students.push((await call('su', 'POST', '/api/users' + q, { name: 'S' + i, username: 's' + i, password: 'pw1234', role: 'student', pin: String(100 + i), roll_no: 'R' + i })).id);
  await call('su', 'PUT', `/api/subjects/${subj}/enrollments${q}`, { student_ids: students });
  await call('su', 'PUT', `/api/subjects/${lab}/enrollments${q}`, { student_ids: students.slice(0, 2) });
});

test('device handshake auto-registers device; assign to company', async () => {
  const hs = await fetch(`${P}/iclock/cdata?SN=DEVA&options=all`).then((r) => r.text());
  assert.match(hs, /GET OPTION FROM: DEVA/);
  await fetch(`${P}/iclock/cdata?SN=DEVB&options=all`);
  const devs = await call('su', 'GET', '/api/devices');
  for (const d of devs) await call('su', 'PUT', `/api/devices/${d.id}`, { company_id: co });
});

test('20-minute window after the authorisation card, across devices', async () => {
  assert.equal(await punch('DEVA', [['101', '08:55:00']]), 'OK: 1'); // before card: ignored
  await punch('DEVA', [['900', '09:00:00']]);                          // card on Device A
  await punch('DEVB', [['101', '09:05:00'], ['102', '09:20:00'], ['103', '09:21:00']]); // B: 101,102 in; 103 late
  const [s] = await call('su', 'GET', `/api/sessions?company_id=${co}&from=${D}`);
  assert.equal(s.present, 2); assert.equal(s.enrolled, 3); assert.equal(s.end_ts, `${D} 09:20:00`);
  // A second card punch the same day does not open another class.
  await punch('DEVB', [['900', '11:00:00']]);
  assert.equal((await call('su', 'GET', `/api/sessions?company_id=${co}&from=${D}`)).length, 1);
});

test('late-arriving card punch sweeps earlier student punches; enrolment is respected', async () => {
  await punch('DEVA', [['101', '13:02:00'], ['103', '13:03:00']]); // 103 not enrolled in lab
  await punch('DEVB', [['901', '13:00:00']]);
  const s = (await call('su', 'GET', `/api/sessions?company_id=${co}&from=${D}&subject_id=${lab}`))[0];
  assert.equal(s.present, 1);
});

test('staff sees own classes and can mark a punched student absent', async () => {
  await login('st', 'staff1', 'pw1234');
  const list = await call('st', 'GET', `/api/sessions?from=${D}`);
  assert.equal(list.length, 2);
  const theory = list.find((x) => x.subject_id === subj);
  await call('st', 'PUT', `/api/sessions/${theory.id}/attendance`, { student_id: students[0], status: 'A', note: 'left early' });
  const { roster } = await call('st', 'GET', `/api/sessions/${theory.id}`);
  assert.equal(roster.find((r) => r.id === students[0]).status, 'A');
  // Device data replayed does not undo the manual mark.
  await call('su', 'POST', `/api/reprocess?company_id=${co}`, { from: D, to: D });
  assert.equal((await call('st', 'GET', `/api/sessions/${theory.id}`)).roster.find((r) => r.id === students[0]).status, 'A');
});

test('feature flag can stop staff from marking absent', async () => {
  await call('su', 'PUT', '/api/settings', { company_id: co, values: { staff_can_mark_absent: 0 } });
  const [s] = await call('st', 'GET', `/api/sessions?from=${D}&subject_id=${subj}`);
  await assert.rejects(call('st', 'PUT', `/api/sessions/${s.id}/attendance`, { student_id: students[1], status: 'A' }), /disabled/);
  await call('su', 'PUT', '/api/settings', { company_id: co, values: { staff_can_mark_absent: null } });
});

test('student views per-subject attendance; category report', async () => {
  await login('s2', 's2', 'pw1234');
  const me = await call('s2', 'GET', '/api/my/attendance');
  const algo = me.subjects.find((x) => x.id === subj);
  assert.deepEqual([algo.attended, algo.held], [1, 1]);
  await assert.rejects(call('s2', 'GET', '/api/sessions'), /Forbidden/);
  const rep = await call('su', 'GET', `/api/reports/categories?company_id=${co}`);
  assert.deepEqual(rep.map((r) => r.category).sort(), ['Lab', 'Theory']);
  const m = await call('su', 'GET', `/api/reports/students?company_id=${co}`);
  assert.equal(m.students.find((x) => x.id === students[1]).pct, 50); // 102 attended theory, missed lab
});

test('super admin can impersonate and override roles', async () => {
  await call('su', 'PUT', `/api/users/${staff}`, { role: 'admin' });
  await call('su', 'POST', '/api/impersonate', { user_id: staff });
  const me = await call('su', 'GET', '/api/me');
  assert.equal(me.user.role, 'admin'); assert.equal(me.actor.role, 'superadmin');
  await call('su', 'POST', '/api/impersonate/stop');
  assert.equal((await call('su', 'GET', '/api/me')).user.role, 'superadmin');
});
