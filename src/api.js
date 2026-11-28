// JSON API for the web app. Roles: superadmin > admin > staff > student.
import { randomBytes } from 'node:crypto';
import { all, get, run, tx, hashPw, verifyPw, settings, FEATURES, audit } from './db.js';
import { reprocess } from './engine.js';

const routes = [];
const route = (method, pattern, roles, fn) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, roles, fn });
};
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const today = () => new Date().toLocaleString('sv-SE').slice(0, 10);

// ---------- auth ----------
const cookieToken = (req) => (req.headers.cookie || '').match(/(?:^|;\s*)ba_token=([^;]+)/)?.[1];
function session(req) {
  const t = cookieToken(req);
  if (!t) return {};
  const row = get(`SELECT t.token, t.actor_id, u.* FROM tokens t JOIN users u ON u.id = t.user_id
    WHERE t.token = ? AND t.created_at > datetime('now','localtime','-7 days') AND u.active = 1`, t);
  if (!row) return {};
  const { token, actor_id, pass_hash, ...user } = row;
  return { token, user, actor: actor_id ? get('SELECT id, name, role FROM users WHERE id = ?', actor_id) : null };
}
const issue = (res, userId, actorId = null) => {
  const token = randomBytes(24).toString('hex');
  run('INSERT INTO tokens (token, user_id, actor_id) VALUES (?,?,?)', token, userId, actorId);
  res.setHeader('Set-Cookie', `ba_token=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
};

// Which company the request acts on. Super admin picks one with ?company_id=.
function cid(ctx, required = true) {
  if (ctx.user.role !== 'superadmin') return ctx.user.company_id;
  const c = +(ctx.body?.company_id || ctx.query.company_id || 0);
  if (!c && required) fail(400, 'Select a company first');
  return c || null;
}
const owned = (table, id, companyId) => {
  if (id == null || id === '') return;
  if (!get(`SELECT 1 FROM ${table} WHERE id = ? AND company_id = ?`, id, companyId)) fail(400, `Invalid ${table.replace(/s$/, '')}`);
};
const isStaff = (ctx) => ctx.user.role === 'staff';
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k] === '' ? null : o[k]]));

route('POST', '/api/login', null, ({ body, res }) => {
  const u = get('SELECT * FROM users WHERE username = ? AND active = 1', String(body.username || '').trim());
  if (!u || !verifyPw(body.password || '', u.pass_hash)) fail(401, 'Invalid username or password');
  if (u.role === 'student' && !settings(u.company_id).student_portal) fail(403, 'Student portal is disabled');
  issue(res, u.id);
  audit(u.id, u.company_id, 'login', u.username);
  return { ok: true };
});
route('POST', '/api/logout', [], ({ token, res }) => {
  run('DELETE FROM tokens WHERE token = ?', token);
  res.setHeader('Set-Cookie', 'ba_token=; Path=/; Max-Age=0');
  return { ok: true };
});
route('GET', '/api/me', [], ({ user, actor }) => ({
  user, actor, settings: settings(user.company_id || 0), features: FEATURES,
  company: user.company_id ? get('SELECT * FROM companies WHERE id = ?', user.company_id) : null,
}));
route('POST', '/api/me/password', [], ({ user, body }) => {
  const u = get('SELECT pass_hash FROM users WHERE id = ?', user.id);
  if (!verifyPw(body.current || '', u.pass_hash)) fail(400, 'Current password is wrong');
  if (String(body.password || '').length < 6) fail(400, 'Password must be at least 6 characters');
  run('UPDATE users SET pass_hash = ? WHERE id = ?', hashPw(body.password), user.id);
  return { ok: true };
});
// Super admin override: act as any user.
route('POST', '/api/impersonate', ['superadmin'], ({ user, body, res }) => {
  const t = get('SELECT * FROM users WHERE id = ?', body.user_id) || fail(404, 'User not found');
  issue(res, t.id, user.id);
  audit(user.id, t.company_id, 'impersonate', t.username);
  return { ok: true };
});
route('POST', '/api/impersonate/stop', [], ({ actor, token, res }) => {
  if (!actor) fail(400, 'Not impersonating');
  run('DELETE FROM tokens WHERE token = ?', token);
  issue(res, actor.id);
  return { ok: true };
});

// ---------- companies (super admin) ----------
route('GET', '/api/companies', ['superadmin', 'admin'], ({ user }) =>
  user.role === 'superadmin' ? all(`SELECT c.*,
    (SELECT COUNT(*) FROM subjects s WHERE s.company_id = c.id) subjects,
    (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.role = 'student') students,
    (SELECT COUNT(*) FROM devices d WHERE d.company_id = c.id) devices FROM companies c ORDER BY name`)
    : all('SELECT * FROM companies WHERE id = ?', user.company_id));
route('POST', '/api/companies', ['superadmin'], ({ body, user }) => {
  if (!body.name) fail(400, 'Name is required');
  const r = run('INSERT INTO companies (name, address) VALUES (?,?)', body.name, body.address);
  audit(user.id, r.lastInsertRowid, 'company.create', body.name);
  return { id: r.lastInsertRowid };
});
route('PUT', '/api/companies/:id', ['superadmin'], ({ params, body }) => {
  run('UPDATE companies SET name = COALESCE(?, name), address = ? WHERE id = ?', body.name, body.address, params.id);
  return { ok: true };
});
route('DELETE', '/api/companies/:id', ['superadmin'], ({ params, user }) => {
  run('DELETE FROM companies WHERE id = ?', params.id);
  audit(user.id, null, 'company.delete', params.id);
  return { ok: true };
});

// ---------- simple company-scoped resources ----------
const simple = {
  categories: ['name', 'description'],
  semesters: ['name', 'start_date', 'end_date', 'active'],
};
for (const [table, fields] of Object.entries(simple)) {
  route('GET', `/api/${table}`, ['superadmin', 'admin', 'staff'], (ctx) =>
    all(`SELECT * FROM ${table} WHERE company_id = ? ORDER BY ${table === 'semesters' ? 'start_date DESC,' : ''} name`, cid(ctx)));
  route('POST', `/api/${table}`, ['superadmin', 'admin'], (ctx) => {
    const v = pick(ctx.body, fields);
    if (!v.name) fail(400, 'Name is required');
    const r = run(`INSERT INTO ${table} (company_id, ${Object.keys(v)}) VALUES (?${',?'.repeat(Object.keys(v).length)})`, cid(ctx), ...Object.values(v));
    return { id: r.lastInsertRowid };
  });
  route('PUT', `/api/${table}/:id`, ['superadmin', 'admin'], (ctx) => {
    const v = pick(ctx.body, fields);
    if (!Object.keys(v).length) return { ok: true };
    run(`UPDATE ${table} SET ${Object.keys(v).map((k) => k + ' = ?')} WHERE id = ? AND company_id = ?`, ...Object.values(v), ctx.params.id, cid(ctx));
    return { ok: true };
  });
  route('DELETE', `/api/${table}/:id`, ['superadmin', 'admin'], (ctx) => {
    run(`DELETE FROM ${table} WHERE id = ? AND company_id = ?`, ctx.params.id, cid(ctx));
    return { ok: true };
  });
}

// ---------- subjects (departments) ----------
const subjectFields = ['code', 'name', 'category_id', 'semester_id', 'staff_id', 'auth_pin'];
function checkSubject(ctx, v, id) {
  const c = cid(ctx);
  owned('categories', v.category_id, c); owned('semesters', v.semester_id, c);
  if (v.staff_id && !get("SELECT 1 FROM users WHERE id = ? AND company_id = ? AND role IN ('staff','admin')", v.staff_id, c)) fail(400, 'Invalid staff');
  if (v.auth_pin) {
    if (get('SELECT 1 FROM subjects WHERE company_id = ? AND auth_pin = ? AND id != ?', c, v.auth_pin, id || 0)) fail(400, 'That authorisation card ID is used by another subject');
    if (get("SELECT 1 FROM users WHERE company_id = ? AND pin = ? AND role = 'student'", c, v.auth_pin)) fail(400, 'That authorisation card ID is a student\'s device ID');
  }
  return c;
}
route('GET', '/api/subjects', ['superadmin', 'admin', 'staff'], (ctx) => all(`SELECT j.*, c.name category, s.name semester, u.name staff,
    (SELECT COUNT(*) FROM enrollments e WHERE e.subject_id = j.id) enrolled,
    (SELECT COUNT(*) FROM class_sessions x WHERE x.subject_id = j.id) held
  FROM subjects j LEFT JOIN categories c ON c.id = j.category_id LEFT JOIN semesters s ON s.id = j.semester_id
  LEFT JOIN users u ON u.id = j.staff_id
  WHERE j.company_id = ? ${isStaff(ctx) ? 'AND j.staff_id = ' + ctx.user.id : ''} ORDER BY c.name, j.code, j.name`, cid(ctx)));
route('POST', '/api/subjects', ['superadmin', 'admin'], (ctx) => {
  const v = pick(ctx.body, subjectFields);
  if (!v.name) fail(400, 'Name is required');
  const c = checkSubject(ctx, v);
  const r = run(`INSERT INTO subjects (company_id, ${Object.keys(v)}) VALUES (?${',?'.repeat(Object.keys(v).length)})`, c, ...Object.values(v));
  return { id: r.lastInsertRowid };
});
route('PUT', '/api/subjects/:id', ['superadmin', 'admin'], (ctx) => {
  const v = pick(ctx.body, subjectFields);
  const c = checkSubject(ctx, v, +ctx.params.id);
  if (Object.keys(v).length) run(`UPDATE subjects SET ${Object.keys(v).map((k) => k + ' = ?')} WHERE id = ? AND company_id = ?`, ...Object.values(v), ctx.params.id, c);
  return { ok: true };
});
route('DELETE', '/api/subjects/:id', ['superadmin', 'admin'], (ctx) => {
  run('DELETE FROM subjects WHERE id = ? AND company_id = ?', ctx.params.id, cid(ctx));
  return { ok: true };
});
route('GET', '/api/subjects/:id/enrollments', ['superadmin', 'admin', 'staff'], (ctx) => {
  owned('subjects', ctx.params.id, cid(ctx));
  return all('SELECT student_id FROM enrollments WHERE subject_id = ?', ctx.params.id).map((r) => r.student_id);
});
route('PUT', '/api/subjects/:id/enrollments', ['superadmin', 'admin'], (ctx) => {
  const c = cid(ctx);
  owned('subjects', ctx.params.id, c);
  const ids = (ctx.body.student_ids || []).map(Number);
  tx(() => {
    run('DELETE FROM enrollments WHERE subject_id = ?', ctx.params.id);
    for (const s of ids) if (get("SELECT 1 FROM users WHERE id = ? AND company_id = ? AND role = 'student'", s, c))
      run('INSERT OR IGNORE INTO enrollments (subject_id, student_id) VALUES (?,?)', ctx.params.id, s);
  });
  return { ok: true, count: ids.length };
});

// ---------- users ----------
const userFields = ['name', 'username', 'role', 'pin', 'roll_no', 'email', 'active'];
function checkUser(ctx, v, target) {
  const sup = ctx.user.role === 'superadmin';
  if (v.role && !['admin', 'staff', 'student', ...(sup ? ['superadmin'] : [])].includes(v.role)) fail(400, 'Invalid role');
  if (!sup && target?.role === 'superadmin') fail(403, 'Only the super admin can change that account');
  if (v.pin && get('SELECT 1 FROM subjects WHERE company_id = ? AND auth_pin = ?', target?.company_id ?? cid(ctx), v.pin)) fail(400, 'That device ID is a subject authorisation card');
}
route('GET', '/api/users', ['superadmin', 'admin', 'staff'], (ctx) => {
  const roles = ctx.query.role ? String(ctx.query.role).split(',') : [];
  if (isStaff(ctx) && roles.join() !== 'student') fail(403, 'Forbidden');
  const byRole = roles.length ? `u.role IN (${roles.map(() => '?')})` : '1';
  if (ctx.user.role === 'superadmin' && !+ctx.query.company_id)
    return all(`SELECT u.id, u.company_id, u.role, u.name, u.username, u.pin, u.roll_no, u.email, u.active, c.name company
      FROM users u LEFT JOIN companies c ON c.id = u.company_id WHERE ${byRole} ORDER BY c.name, u.role, u.name`, ...roles);
  return all(`SELECT u.id, u.company_id, u.role, u.name, u.username, u.pin, u.roll_no, u.email, u.active FROM users u
    WHERE u.company_id = ? AND ${byRole} ORDER BY u.role, u.roll_no, u.name`, cid(ctx), ...roles);
});
route('POST', '/api/users', ['superadmin', 'admin'], (ctx) => {
  const v = pick(ctx.body, userFields);
  if (!v.name || !v.username || !ctx.body.password) fail(400, 'Name, username and password are required');
  checkUser(ctx, v);
  const company = v.role === 'superadmin' ? null : cid(ctx);
  try {
    const r = run(`INSERT INTO users (company_id, pass_hash, ${Object.keys(v)}) VALUES (?,?${',?'.repeat(Object.keys(v).length)})`,
      company, hashPw(ctx.body.password), ...Object.values(v));
    audit(ctx.user.id, company, 'user.create', v.username);
    return { id: r.lastInsertRowid };
  } catch (e) { fail(400, /UNIQUE/.test(e.message) ? 'Username or device ID already exists' : e.message); }
});
route('PUT', '/api/users/:id', ['superadmin', 'admin'], (ctx) => {
  const t = get('SELECT * FROM users WHERE id = ?', ctx.params.id) || fail(404, 'User not found');
  if (ctx.user.role !== 'superadmin' && t.company_id !== ctx.user.company_id) fail(404, 'User not found');
  const v = pick(ctx.body, userFields);
  if (ctx.user.role === 'superadmin' && 'company_id' in ctx.body) v.company_id = ctx.body.company_id || null;
  checkUser(ctx, v, t);
  if (ctx.body.password) v.pass_hash = hashPw(ctx.body.password);
  try {
    if (Object.keys(v).length) run(`UPDATE users SET ${Object.keys(v).map((k) => k + ' = ?')} WHERE id = ?`, ...Object.values(v), t.id);
  } catch (e) { fail(400, /UNIQUE/.test(e.message) ? 'Username or device ID already exists' : e.message); }
  audit(ctx.user.id, t.company_id, 'user.update', { id: t.id, ...v, pass_hash: v.pass_hash ? '(reset)' : undefined });
  return { ok: true };
});
route('DELETE', '/api/users/:id', ['superadmin', 'admin'], (ctx) => {
  const t = get('SELECT * FROM users WHERE id = ?', ctx.params.id) || fail(404, 'User not found');
  if (t.id === ctx.user.id) fail(400, 'You cannot delete yourself');
  if (ctx.user.role !== 'superadmin' && (t.company_id !== ctx.user.company_id || t.role === 'superadmin')) fail(404, 'User not found');
  run('DELETE FROM users WHERE id = ?', t.id);
  audit(ctx.user.id, t.company_id, 'user.delete', t.username);
  return { ok: true };
});
// Bulk import: one per line "name, roll_no, device_id[, username, password]".
route('POST', '/api/users/import', ['superadmin', 'admin'], (ctx) => {
  const c = cid(ctx); const role = ctx.body.role === 'staff' ? 'staff' : 'student';
  const out = { added: 0, errors: [] };
  for (const [i, line] of String(ctx.body.lines || '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const [name, roll, pin, username, password] = line.split(',').map((s) => s.trim());
    try {
      if (!name) throw new Error('name missing');
      run('INSERT INTO users (company_id, role, name, roll_no, pin, username, pass_hash) VALUES (?,?,?,?,?,?,?)',
        c, role, name, roll, pin, username || `c${c}_${roll || pin || name.replace(/\W/g, '')}`.toLowerCase(), hashPw(password || roll || pin || 'student123'));
      out.added++;
    } catch (e) { out.errors.push(`Line ${i + 1}: ${/UNIQUE/.test(e.message) ? 'duplicate username or device ID' : e.message}`); }
  }
  return out;
});

// ---------- devices ----------
const online = "CASE WHEN last_seen > datetime('now','localtime','-3 minutes') THEN 1 ELSE 0 END";
route('GET', '/api/devices', ['superadmin', 'admin'], (ctx) => {
  const c = cid(ctx, false);
  return all(`SELECT d.*, ${online} online, c.name company,
    (SELECT COUNT(*) FROM punches p WHERE p.sn = d.sn) punches FROM devices d LEFT JOIN companies c ON c.id = d.company_id
    ${c ? 'WHERE d.company_id = ?' : ''} ORDER BY d.name`, ...(c ? [c] : []));
});
route('POST', '/api/devices', ['superadmin', 'admin'], (ctx) => {
  const c = cid(ctx);
  if (!ctx.body.sn) fail(400, 'Serial number is required');
  const ex = get('SELECT * FROM devices WHERE sn = ?', ctx.body.sn.trim());
  if (ex && ex.company_id && ex.company_id !== c) fail(400, 'Device belongs to another company');
  if (ex) run('UPDATE devices SET company_id = ?, name = COALESCE(?, name), location = ? WHERE id = ?', c, ctx.body.name, ctx.body.location, ex.id);
  else run('INSERT INTO devices (sn, company_id, name, location) VALUES (?,?,?,?)', ctx.body.sn.trim(), c, ctx.body.name, ctx.body.location);
  reprocess({ sn: ctx.body.sn.trim() });
  return { ok: true };
});
route('PUT', '/api/devices/:id', ['superadmin', 'admin'], (ctx) => {
  const d = get('SELECT * FROM devices WHERE id = ?', ctx.params.id) || fail(404, 'Device not found');
  if (ctx.user.role !== 'superadmin' && d.company_id !== ctx.user.company_id) fail(404, 'Device not found');
  const company = ctx.user.role === 'superadmin' && 'company_id' in ctx.body ? (ctx.body.company_id || null) : d.company_id;
  run('UPDATE devices SET name = ?, location = ?, company_id = ? WHERE id = ?', ctx.body.name ?? d.name, ctx.body.location ?? d.location, company, d.id);
  if (company !== d.company_id) reprocess({ sn: d.sn });
  return { ok: true };
});
route('DELETE', '/api/devices/:id', ['superadmin', 'admin'], (ctx) => {
  const d = get('SELECT * FROM devices WHERE id = ?', ctx.params.id) || fail(404, 'Device not found');
  if (ctx.user.role !== 'superadmin' && d.company_id !== ctx.user.company_id) fail(404, 'Device not found');
  run('DELETE FROM devices WHERE id = ?', d.id);
  return { ok: true };
});
const COMMANDS = {
  reupload: () => 'CHECK',
  query: (b) => `DATA QUERY ATTLOG StartTime=${b.from || today()} 00:00:00\tEndTime=${b.to || today()} 23:59:59`,
  info: () => 'INFO',
  reboot: () => 'REBOOT',
};
route('POST', '/api/devices/:id/command', ['superadmin', 'admin'], (ctx) => {
  const d = get('SELECT * FROM devices WHERE id = ?', ctx.params.id) || fail(404, 'Device not found');
  if (ctx.user.role !== 'superadmin' && d.company_id !== ctx.user.company_id) fail(404, 'Device not found');
  const make = COMMANDS[ctx.body.command] || fail(400, 'Unknown command');
  if (ctx.body.command === 'reupload') run('UPDATE devices SET attlog_stamp = NULL WHERE id = ?', d.id);
  run('INSERT INTO device_commands (sn, cmd) VALUES (?,?)', d.sn, make(ctx.body));
  return { ok: true, message: 'Queued. The device picks it up on its next poll.' };
});

// ---------- punches & sessions ----------
const punchSql = `SELECT p.*, d.name device, COALESCE(u.name, j.name) who,
  CASE WHEN j.id IS NOT NULL THEN 'card' WHEN u.id IS NOT NULL THEN u.role ELSE 'unknown' END kind, u.roll_no
  FROM punches p JOIN devices d ON d.sn = p.sn
  LEFT JOIN users u ON u.company_id = d.company_id AND u.pin = p.pin
  LEFT JOIN subjects j ON j.company_id = d.company_id AND j.auth_pin = p.pin`;
route('GET', '/api/punches', ['superadmin', 'admin'], (ctx) => {
  const date = ctx.query.date || today();
  return all(`${punchSql} WHERE d.company_id = ? AND p.ts BETWEEN ? AND ? ORDER BY p.ts DESC LIMIT 1000`, cid(ctx), date + ' 00:00:00', date + ' 23:59:59');
});
route('POST', '/api/reprocess', ['superadmin', 'admin'], (ctx) => ({ processed: reprocess({ from: ctx.body.from, to: ctx.body.to }) }));

const sessionSql = `SELECT s.*, j.name subject, j.code, c.name category, u.name staff, d.name device,
  (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id AND a.status = 'P') present,
  (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id AND a.status = 'A') marked_absent,
  (SELECT COUNT(*) FROM enrollments e WHERE e.subject_id = s.subject_id) enrolled
  FROM class_sessions s JOIN subjects j ON j.id = s.subject_id LEFT JOIN categories c ON c.id = j.category_id
  LEFT JOIN users u ON u.id = s.staff_id LEFT JOIN devices d ON d.sn = s.sn`;
route('GET', '/api/sessions', ['superadmin', 'admin', 'staff'], (ctx) => {
  const from = ctx.query.from || today(); const to = ctx.query.to || from;
  const args = [cid(ctx), from, to];
  let extra = '';
  if (isStaff(ctx)) { extra += ' AND j.staff_id = ?'; args.push(ctx.user.id); }
  if (ctx.query.subject_id) { extra += ' AND s.subject_id = ?'; args.push(ctx.query.subject_id); }
  return all(`${sessionSql} WHERE j.company_id = ? AND s.date BETWEEN ? AND ? ${extra} ORDER BY s.start_ts DESC`, ...args);
});
function loadSession(ctx) {
  const s = get(`${sessionSql} WHERE s.id = ? AND j.company_id = ?`, ctx.params.id, cid(ctx)) || fail(404, 'Class not found');
  const subj = get('SELECT * FROM subjects WHERE id = ?', s.subject_id);
  if (isStaff(ctx) && subj.staff_id !== ctx.user.id) fail(403, 'Not your class');
  return s;
}
route('GET', '/api/sessions/:id', ['superadmin', 'admin', 'staff'], (ctx) => {
  const s = loadSession(ctx);
  const roster = all(`SELECT u.id, u.name, u.roll_no, u.pin, a.status, a.punch_ts, a.source, a.note, a.updated_at, m.name marked_by
    FROM users u LEFT JOIN attendance a ON a.student_id = u.id AND a.session_id = ? LEFT JOIN users m ON m.id = a.marked_by
    WHERE u.id IN (SELECT student_id FROM enrollments WHERE subject_id = ?) OR u.id IN (SELECT student_id FROM attendance WHERE session_id = ?)
    ORDER BY u.roll_no, u.name`, s.id, s.subject_id, s.id);
  return { session: s, roster };
});
route('PUT', '/api/sessions/:id/attendance', ['superadmin', 'admin', 'staff'], (ctx) => {
  const s = loadSession(ctx); const c = cid(ctx);
  const status = ctx.body.status === 'P' ? 'P' : 'A';
  const f = settings(c);
  if (isStaff(ctx) && !(status === 'A' ? f.staff_can_mark_absent : f.staff_can_mark_present)) fail(403, 'This action is disabled by the administrator');
  if (!get("SELECT 1 FROM users WHERE id = ? AND company_id = ? AND role = 'student'", ctx.body.student_id, c)) fail(400, 'Invalid student');
  run(`INSERT INTO attendance (session_id, student_id, status, source, marked_by, note, updated_at)
    VALUES (?,?,?,'manual',?,?,datetime('now','localtime'))
    ON CONFLICT (session_id, student_id) DO UPDATE SET status = excluded.status, source = 'manual',
    marked_by = excluded.marked_by, note = excluded.note, updated_at = excluded.updated_at`,
    s.id, ctx.body.student_id, status, ctx.user.id, ctx.body.note);
  audit(ctx.user.id, c, 'attendance.mark', { session: s.id, student: ctx.body.student_id, status, note: ctx.body.note });
  return { ok: true };
});

// ---------- student portal ----------
route('GET', '/api/my/attendance', ['student'], ({ user, query }) => {
  const sems = all('SELECT * FROM semesters WHERE company_id = ? ORDER BY active DESC, start_date DESC', user.company_id);
  const sem = query.semester_id ? +query.semester_id : sems[0]?.id;
  const subjects = all(`SELECT j.id, j.code, j.name, c.name category, u.name staff,
      (SELECT COUNT(*) FROM class_sessions s WHERE s.subject_id = j.id) held,
      (SELECT COUNT(*) FROM attendance a JOIN class_sessions s ON s.id = a.session_id
        WHERE s.subject_id = j.id AND a.student_id = ? AND a.status = 'P') attended
    FROM subjects j LEFT JOIN categories c ON c.id = j.category_id LEFT JOIN users u ON u.id = j.staff_id
    WHERE j.company_id = ? AND (j.semester_id IS ? OR ? IS NULL)
      AND (j.id IN (SELECT subject_id FROM enrollments WHERE student_id = ?)
        OR j.id IN (SELECT s.subject_id FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE a.student_id = ?))
    ORDER BY c.name, j.code`, user.id, user.company_id, sem, sem, user.id, user.id);
  return { semesters: sems, semester_id: sem, subjects, min_percentage: settings(user.company_id).min_percentage };
});
route('GET', '/api/my/attendance/:subject', ['student'], ({ user, params }) =>
  all(`SELECT s.date, s.start_ts, s.end_ts, a.status, a.punch_ts, a.source, a.note FROM class_sessions s
    JOIN subjects j ON j.id = s.subject_id LEFT JOIN attendance a ON a.session_id = s.id AND a.student_id = ?
    WHERE s.subject_id = ? AND j.company_id = ? ORDER BY s.start_ts DESC`, user.id, params.subject, user.company_id));

// ---------- dashboard & reports ----------
route('GET', '/api/dashboard', ['superadmin', 'admin', 'staff'], (ctx) => {
  const c = cid(ctx); const d = today();
  const staffOnly = isStaff(ctx) ? ` AND j.staff_id = ${ctx.user.id}` : '';
  const sessions = all(`${sessionSql} WHERE j.company_id = ? AND s.date = ? ${staffOnly} ORDER BY s.start_ts DESC`, c, d);
  return {
    students: get("SELECT COUNT(*) n FROM users WHERE company_id = ? AND role = 'student'", c).n,
    staff: get("SELECT COUNT(*) n FROM users WHERE company_id = ? AND role = 'staff'", c).n,
    subjects: get(`SELECT COUNT(*) n FROM subjects j WHERE company_id = ? ${staffOnly}`, c).n,
    devices: get(`SELECT COUNT(*) n, COALESCE(SUM(${online}),0) online FROM devices WHERE company_id = ?`, c),
    punches_today: get('SELECT COUNT(*) n FROM punches p JOIN devices d ON d.sn = p.sn WHERE d.company_id = ? AND p.ts >= ?', c, d).n,
    present_today: sessions.reduce((a, s) => a + s.present, 0),
    sessions,
    recent: isStaff(ctx) ? [] : all(`${punchSql} WHERE d.company_id = ? ORDER BY p.id DESC LIMIT 15`, c),
  };
});

// Category-wise report: every category, its subjects, classes held and average attendance.
route('GET', '/api/reports/categories', ['superadmin', 'admin', 'staff'], (ctx) => {
  const c = cid(ctx); const q = ctx.query;
  const from = q.from || '0000-01-01'; const to = q.to || '9999-12-31';
  const args = [from, to, from, to, c]; let extra = '';
  if (q.semester_id) { extra += ' AND j.semester_id = ?'; args.push(q.semester_id); }
  if (q.category_id) { extra += ' AND j.category_id = ?'; args.push(q.category_id); }
  if (isStaff(ctx)) { extra += ' AND j.staff_id = ?'; args.push(ctx.user.id); }
  const rows = all(`SELECT j.id, j.code, j.name, COALESCE(c.name, 'Uncategorised') category, u.name staff,
      (SELECT COUNT(*) FROM enrollments e WHERE e.subject_id = j.id) enrolled,
      (SELECT COUNT(*) FROM class_sessions s WHERE s.subject_id = j.id AND s.date BETWEEN ? AND ?) held,
      (SELECT COUNT(*) FROM attendance a JOIN class_sessions s ON s.id = a.session_id
        WHERE s.subject_id = j.id AND a.status = 'P' AND s.date BETWEEN ? AND ?) present
    FROM subjects j LEFT JOIN categories c ON c.id = j.category_id LEFT JOIN users u ON u.id = j.staff_id
    WHERE j.company_id = ? ${extra} ORDER BY category, j.code, j.name`, ...args);
  for (const r of rows) r.avg_pct = r.held && r.enrolled ? Math.round((r.present / (r.held * r.enrolled)) * 1000) / 10 : null;
  return rows;
});
// Student x subject matrix for one category (or all), with overall %.
route('GET', '/api/reports/students', ['superadmin', 'admin', 'staff'], (ctx) => {
  const c = cid(ctx); const q = ctx.query;
  const from = q.from || '0000-01-01'; const to = q.to || '9999-12-31';
  const args = [c]; let extra = '';
  if (q.semester_id) { extra += ' AND j.semester_id = ?'; args.push(q.semester_id); }
  if (q.category_id) { extra += ' AND j.category_id = ?'; args.push(q.category_id); }
  if (isStaff(ctx)) { extra += ' AND j.staff_id = ?'; args.push(ctx.user.id); }
  const subjects = all(`SELECT j.id, j.code, j.name, (SELECT COUNT(*) FROM class_sessions s WHERE s.subject_id = j.id AND s.date BETWEEN ? AND ?) held
    FROM subjects j WHERE j.company_id = ? ${extra} ORDER BY j.code, j.name`, from, to, ...args);
  const ids = subjects.map((s) => s.id);
  if (!ids.length) return { subjects, students: [], min_percentage: settings(c).min_percentage };
  const marks = all(`SELECT a.student_id, s.subject_id, COUNT(*) n FROM attendance a JOIN class_sessions s ON s.id = a.session_id
    WHERE a.status = 'P' AND s.date BETWEEN ? AND ? AND s.subject_id IN (${ids.map(() => '?')}) GROUP BY 1, 2`, from, to, ...ids);
  const enrolled = all(`SELECT student_id, subject_id FROM enrollments WHERE subject_id IN (${ids.map(() => '?')})`, ...ids);
  const map = new Map();
  const studentRow = (id) => map.get(id) || map.set(id, { id, cells: {} }).get(id);
  for (const e of enrolled) studentRow(e.student_id).cells[e.subject_id] = 0;
  for (const m of marks) studentRow(m.student_id).cells[m.subject_id] = m.n;
  const users = all("SELECT id, name, roll_no FROM users WHERE company_id = ? AND role = 'student'", c);
  const students = users.filter((u) => map.has(u.id)).map((u) => {
    const r = map.get(u.id); let held = 0; let att = 0;
    for (const s of subjects) if (s.id in r.cells) { held += s.held; att += r.cells[s.id]; }
    return { ...u, cells: r.cells, held, attended: att, pct: held ? Math.round((att / held) * 1000) / 10 : null };
  }).sort((a, b) => String(a.roll_no || a.name).localeCompare(String(b.roll_no || b.name), undefined, { numeric: true }));
  return { subjects, students, min_percentage: settings(c).min_percentage };
});

// ---------- settings / features (super admin) ----------
route('GET', '/api/settings', ['superadmin', 'admin'], (ctx) => {
  const c = ctx.user.role === 'superadmin' ? +(ctx.query.company_id || 0) : ctx.user.company_id;
  const own = Object.fromEntries(all('SELECT key, value FROM settings WHERE company_id = ?', c).map((r) => [r.key, +r.value]));
  return { company_id: c, values: settings(c), overrides: own, features: FEATURES };
});
route('PUT', '/api/settings', ['superadmin'], (ctx) => {
  const c = +(ctx.body.company_id || 0);
  tx(() => {
    for (const [k, v] of Object.entries(ctx.body.values || {})) {
      if (!(k in FEATURES)) continue;
      if (v === null || v === '') run('DELETE FROM settings WHERE company_id = ? AND key = ?', c, k);
      else run('INSERT INTO settings (company_id, key, value) VALUES (?,?,?) ON CONFLICT (company_id, key) DO UPDATE SET value = excluded.value', c, k, String(+v));
    }
  });
  audit(ctx.user.id, c || null, 'settings.update', ctx.body.values);
  return { ok: true };
});
route('GET', '/api/audit', ['superadmin', 'admin'], (ctx) => {
  const c = cid(ctx, false);
  return all(`SELECT a.*, u.name user FROM audit a LEFT JOIN users u ON u.id = a.user_id
    ${c ? 'WHERE a.company_id = ?' : ''} ORDER BY a.id DESC LIMIT 300`, ...(c ? [c] : []));
});

// ---------- dispatcher ----------
const readJson = (req) => new Promise((ok) => {
  const c = []; req.on('data', (d) => c.push(d));
  req.on('end', () => { try { ok(c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}); } catch { ok({}); } });
});
const toCsv = (rows) => {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\n');
};

export async function apiHandler(req, res) {
  const url = new URL(req.url, 'http://app');
  const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
  const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (!r) return send(404, { error: 'Not found' });
  try {
    const m = url.pathname.match(r.re);
    const ctx = { req, res, ...session(req), query: Object.fromEntries(url.searchParams), body: req.method === 'GET' ? {} : await readJson(req) };
    ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    if (r.roles) {
      if (!ctx.user) return send(401, { error: 'Please log in' });
      if (r.roles.length && !r.roles.includes(ctx.user.role)) return send(403, { error: 'Forbidden' });
    }
    const data = await r.fn(ctx);
    if (ctx.query.format === 'csv') {
      const rows = Array.isArray(data) ? data : (data.students || []).map(({ id, cells, ...s }) => ({
        roll_no: s.roll_no, name: s.name,
        ...Object.fromEntries(data.subjects.map((j) => [j.code || j.name, j.id in cells ? `${cells[j.id]}/${j.held}` : '-'])),
        attended: s.attended, held: s.held, pct: s.pct,
      }));
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="report.csv"' });
      return res.end(toCsv(rows));
    }
    send(200, data);
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status || 500, { error: e.status ? e.message : 'Server error' });
  }
}
