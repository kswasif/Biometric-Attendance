// SQLite storage (built into Node 22+, no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const file = process.env.DB_FILE || path.resolve('data', 'attendance.db');
if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
export const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, address TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('superadmin','admin','staff','student')),
  name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
  pin TEXT, roll_no TEXT, email TEXT, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE (company_id, pin));
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT, UNIQUE (company_id, name));
CREATE TABLE IF NOT EXISTS semesters (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL, start_date TEXT, end_date TEXT, active INTEGER NOT NULL DEFAULT 1);
-- A subject is a department of the company. auth_pin is the device User ID of the
-- staff authorisation card for this subject.
CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code TEXT, name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  semester_id INTEGER REFERENCES semesters(id) ON DELETE SET NULL,
  staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  auth_pin TEXT, UNIQUE (company_id, auth_pin));
CREATE TABLE IF NOT EXISTS enrollments (
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (subject_id, student_id));
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, sn TEXT NOT NULL UNIQUE,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  name TEXT, location TEXT, ip TEXT, info TEXT, attlog_stamp TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS device_commands (
  id INTEGER PRIMARY KEY, sn TEXT NOT NULL, cmd TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', result TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')), sent_at TEXT);
CREATE TABLE IF NOT EXISTS punches (
  id INTEGER PRIMARY KEY, sn TEXT NOT NULL, pin TEXT NOT NULL, ts TEXT NOT NULL,
  status TEXT, verify TEXT, raw TEXT, processed INTEGER NOT NULL DEFAULT 0,
  received_at TEXT DEFAULT (datetime('now','localtime')), UNIQUE (sn, pin, ts));
CREATE INDEX IF NOT EXISTS punches_ts ON punches(ts);
CREATE TABLE IF NOT EXISTS class_sessions (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  date TEXT NOT NULL, start_ts TEXT NOT NULL, end_ts TEXT NOT NULL, window_min INTEGER NOT NULL,
  sn TEXT, auth_punch_id INTEGER);
CREATE INDEX IF NOT EXISTS sessions_window ON class_sessions(start_ts, end_ts);
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('P','A')), punch_ts TEXT, sn TEXT,
  source TEXT NOT NULL DEFAULT 'device', marked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT, updated_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE (session_id, student_id));
CREATE TABLE IF NOT EXISTS settings (
  company_id INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL, value TEXT, PRIMARY KEY (company_id, key));
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, ts TEXT DEFAULT (datetime('now','localtime')),
  user_id INTEGER, company_id INTEGER, action TEXT, detail TEXT);
`);

// Tiny query helpers with a prepared-statement cache. undefined/booleans are normalised.
const cache = new Map();
const stmt = (sql) => cache.get(sql) || cache.set(sql, db.prepare(sql)).get(sql);
const norm = (p) => p.map((v) => (v === undefined || v === '' ? null : typeof v === 'boolean' ? +v : v));
export const all = (sql, ...p) => stmt(sql).all(...norm(p));
export const get = (sql, ...p) => stmt(sql).get(...norm(p));
export const run = (sql, ...p) => stmt(sql).run(...norm(p));
export const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

export const hashPw = (pw) => { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(String(pw), salt, 32).toString('hex'); };
export const verifyPw = (pw, stored) => {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(String(pw), salt, 32));
};

// Feature flags & rules. Super admin edits them globally (company 0) or per company.
export const FEATURES = {
  window_minutes: { def: 20, label: 'Attendance window after authorisation card (minutes)', type: 'number' },
  one_session_per_day: { def: 1, label: 'Only one class per subject per day', type: 'bool' },
  staff_can_mark_absent: { def: 1, label: 'Staff can manually mark students absent', type: 'bool' },
  staff_can_mark_present: { def: 1, label: 'Staff can manually mark students present', type: 'bool' },
  student_portal: { def: 1, label: 'Students can log in and view their attendance', type: 'bool' },
  min_percentage: { def: 75, label: 'Minimum attendance % (shortage warning)', type: 'number' },
  auto_register_devices: { def: 1, label: 'Auto-register unknown devices that push data', type: 'bool' },
};
export function settings(companyId = 0) {
  const out = {};
  for (const [k, f] of Object.entries(FEATURES)) out[k] = f.def;
  for (const r of all('SELECT key, value FROM settings WHERE company_id = 0')) if (r.key in out) out[r.key] = +r.value;
  if (companyId) for (const r of all('SELECT key, value FROM settings WHERE company_id = ?', companyId)) if (r.key in out) out[r.key] = +r.value;
  return out;
}
export const setting = (companyId, key) => settings(companyId)[key];

export const audit = (userId, companyId, action, detail) =>
  run('INSERT INTO audit (user_id, company_id, action, detail) VALUES (?,?,?,?)', userId, companyId, action, typeof detail === 'string' ? detail : JSON.stringify(detail));

// First run: create the backend super admin.
if (!get("SELECT 1 FROM users WHERE role = 'superadmin'")) {
  const pw = process.env.SUPERADMIN_PASSWORD || 'admin@123';
  run("INSERT INTO users (role, name, username, pass_hash) VALUES ('superadmin','Super Admin','superadmin',?)", hashPw(pw));
  if (file !== ':memory:') console.log(`Created super admin -> username: superadmin  password: ${pw}  (change it after first login)`);
}
