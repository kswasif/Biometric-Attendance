// Loads a demo college so you can explore the app. Safe to run once on an empty database.
import { get, run, hashPw } from '../src/db.js';

if (get("SELECT 1 FROM companies WHERE name = 'Demo Engineering College'")) { console.log('Demo data already present.'); process.exit(0); }
const c = run("INSERT INTO companies (name, address) VALUES ('Demo Engineering College', 'Main Campus')").lastInsertRowid;
const cat = Object.fromEntries(['Theory', 'Practical / Lab', 'Elective'].map((n) => [n, run('INSERT INTO categories (company_id, name) VALUES (?,?)', c, n).lastInsertRowid]));
const sem = run("INSERT INTO semesters (company_id, name, start_date, end_date, active) VALUES (?, 'Semester 3', '2026-07-01', '2026-12-31', 1)", c).lastInsertRowid;
const user = (role, name, username, pw, extra = {}) => run('INSERT INTO users (company_id, role, name, username, pass_hash, pin, roll_no) VALUES (?,?,?,?,?,?,?)',
  c, role, name, username, hashPw(pw), extra.pin, extra.roll).lastInsertRowid;
user('admin', 'College Admin', 'admin', 'admin123');
const s1 = user('staff', 'Dr. Meera Iyer', 'meera', 'staff123');
const s2 = user('staff', 'Prof. Arjun Rao', 'arjun', 'staff123');
const subjects = [
  ['CS301', 'Data Structures', 'Theory', s1, '9001'], ['CS302', 'Operating Systems', 'Theory', s2, '9002'],
  ['CS381', 'DS Lab', 'Practical / Lab', s1, '9003'], ['CS350', 'Machine Learning', 'Elective', s2, '9004'],
].map(([code, name, k, st, pin]) => run('INSERT INTO subjects (company_id, code, name, category_id, semester_id, staff_id, auth_pin) VALUES (?,?,?,?,?,?,?)',
  c, code, name, cat[k], sem, st, pin).lastInsertRowid);
const names = ['Asha Kumar', 'Ravi Shankar', 'Fatima Noor', 'John Mathew', 'Priya Das', 'Karthik S', 'Sneha Pillai', 'Imran Khan'];
names.forEach((n, i) => {
  const roll = `23CS${String(i + 1).padStart(3, '0')}`;
  const id = user('student', n, roll.toLowerCase(), roll.toLowerCase(), { pin: String(1001 + i), roll });
  subjects.forEach((sid, j) => (j < 3 || i % 2 === 0) && run('INSERT INTO enrollments (subject_id, student_id) VALUES (?,?)', sid, id));
});
run("INSERT INTO devices (sn, company_id, name, location) VALUES ('DEVA001', ?, 'Device A', 'Block A'), ('DEVB002', ?, 'Device B', 'Block B')", c, c);
console.log(`Demo college created.
  admin / admin123      staff: meera / staff123, arjun / staff123      student: 23cs001 / 23cs001
  Authorisation cards: 9001 CS301, 9002 CS302, 9003 CS381, 9004 CS350. Student device IDs 1001-1008.
  Try: npm start, then  node scripts/simulate.js DEVA001 localhost:87 9001@09:00 1001@09:05 1002@09:12 1003@09:30`);
