// Attendance rules.
// 1. A punch by a subject's authorisation card (subjects.auth_pin) opens a class session
//    for that subject on that day, on any device of the company (Device A, Device B, ...).
// 2. Every student punch from start_ts to start_ts + window (default 20 min) on any device
//    of the company is marked Present for that session. Punches before the card don't count.
// 3. Device data can arrive late or out of order, so opening a session also sweeps punches
//    already received, and every student punch checks for sessions that cover it.
// 4. Manual marks by staff are never overwritten by device data.
import { all, get, run, setting, tx } from './db.js';

const parse = (s) => new Date(s.replace(' ', 'T') + 'Z');
const fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
export const addMinutes = (ts, m) => fmt(new Date(parse(ts).getTime() + m * 60000));
export const normTs = (s) => {
  const m = String(s || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const p = (x) => String(x || 0).padStart(2, '0');
  return `${m[1]}-${p(m[2])}-${p(m[3])} ${p(m[4])}:${m[5]}:${p(m[6])}`;
};

// rows: [{ pin, ts, status, verify, raw }]. Returns number of new punches stored.
export function ingest(sn, rows) {
  let added = 0;
  tx(() => {
    for (const r of rows) {
      const ts = normTs(r.ts);
      if (!r.pin || !ts) continue;
      const info = run('INSERT OR IGNORE INTO punches (sn, pin, ts, status, verify, raw) VALUES (?,?,?,?,?,?)',
        sn, String(r.pin).trim(), ts, r.status, r.verify, r.raw);
      if (info.changes) { added++; processPunch(get('SELECT * FROM punches WHERE id = ?', info.lastInsertRowid)); }
    }
  });
  return added;
}

export function processPunch(p) {
  const dev = get('SELECT company_id FROM devices WHERE sn = ?', p.sn);
  if (!dev?.company_id) return; // unassigned device: kept unprocessed until assigned to a company
  const cid = dev.company_id;
  const subject = get('SELECT * FROM subjects WHERE company_id = ? AND auth_pin = ?', cid, p.pin);
  if (subject) openSession(subject, p, cid);
  else {
    const student = get("SELECT id FROM users WHERE company_id = ? AND pin = ? AND role = 'student' AND active = 1", cid, p.pin);
    if (student) {
      const sessions = all(`SELECT s.* FROM class_sessions s JOIN subjects j ON j.id = s.subject_id
        WHERE j.company_id = ? AND s.start_ts <= ? AND s.end_ts >= ?`, cid, p.ts, p.ts);
      for (const s of sessions) markPresent(s, student.id, p);
    }
  }
  run('UPDATE punches SET processed = 1 WHERE id = ?', p.id);
}

function openSession(subject, p, cid) {
  const date = p.ts.slice(0, 10);
  const sameDay = all('SELECT * FROM class_sessions WHERE subject_id = ? AND date = ? ORDER BY start_ts', subject.id, date);
  if (setting(cid, 'one_session_per_day')) {
    const s = sameDay[0];
    if (s) {
      // An earlier card punch arrived late: move the window back to it.
      if (p.ts < s.start_ts) {
        run('UPDATE class_sessions SET start_ts = ?, end_ts = ?, sn = ?, auth_punch_id = ? WHERE id = ?',
          p.ts, addMinutes(p.ts, s.window_min), p.sn, p.id, s.id);
        sweep(s.id);
      }
      return;
    }
  } else if (sameDay.some((s) => p.ts >= s.start_ts && p.ts <= s.end_ts)) return;
  const win = +setting(cid, 'window_minutes') || 20;
  const info = run(`INSERT INTO class_sessions (subject_id, staff_id, date, start_ts, end_ts, window_min, sn, auth_punch_id)
    VALUES (?,?,?,?,?,?,?,?)`, subject.id, subject.staff_id, date, p.ts, addMinutes(p.ts, win), win, p.sn, p.id);
  sweep(info.lastInsertRowid);
}

// Mark every already-received student punch inside the session window.
function sweep(sessionId) {
  const s = get('SELECT s.*, j.company_id FROM class_sessions s JOIN subjects j ON j.id = s.subject_id WHERE s.id = ?', sessionId);
  const rows = all(`SELECT p.*, u.id AS uid FROM punches p
    JOIN devices d ON d.sn = p.sn
    JOIN users u ON u.company_id = d.company_id AND u.pin = p.pin AND u.role = 'student' AND u.active = 1
    WHERE d.company_id = ? AND p.ts BETWEEN ? AND ? ORDER BY p.ts`, s.company_id, s.start_ts, s.end_ts);
  for (const r of rows) markPresent(s, r.uid, r);
}

function markPresent(s, studentId, p) {
  // If a subject has an enrolment list, only enrolled students count for it.
  const hasList = get('SELECT 1 FROM enrollments WHERE subject_id = ? LIMIT 1', s.subject_id);
  if (hasList && !get('SELECT 1 FROM enrollments WHERE subject_id = ? AND student_id = ?', s.subject_id, studentId)) return;
  run(`INSERT OR IGNORE INTO attendance (session_id, student_id, status, punch_ts, sn, source)
    VALUES (?,?,'P',?,?,'device')`, s.id, studentId, p.ts, p.sn);
}

// Re-run the rules over stored punches (after assigning a device, adding students, etc).
export function reprocess({ sn, from, to } = {}) {
  const where = []; const args = [];
  if (sn) { where.push('sn = ?'); args.push(sn); }
  if (from) { where.push('ts >= ?'); args.push(from + (from.length === 10 ? ' 00:00:00' : '')); }
  if (to) { where.push('ts <= ?'); args.push(to + (to.length === 10 ? ' 23:59:59' : '')); }
  const rows = all(`SELECT * FROM punches ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ts`, ...args);
  tx(() => rows.forEach(processPunch));
  return rows.length;
}
