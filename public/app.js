// Pulse Attendance - single-page front end, no framework.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toLocaleString('sv-SE').slice(0, 10);
const hhmm = (ts) => (ts || '').slice(11, 16);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
let ME = null; let COMPANY = null; let timer = null;
const isSuper = () => ME?.user.role === 'superadmin';
try { COMPANY = +localStorage.getItem('company') || null; } catch {}

async function api(path, { method = 'GET', body } = {}) {
  let url = path;
  if (isSuper() && COMPANY && !/company_id=/.test(url)) url += (url.includes('?') ? '&' : '?') + 'company_id=' + COMPANY;
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { ME = null; render(); }
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
function toast(msg, err) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => (t.className = 'toast'), 3200);
}
const tryDo = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r ?? true; } catch (e) { toast(e.message, true); return null; } };
const bar = (p, min = 0) => `<div class="bar ${p != null && p < min ? 'low' : ''}"><i style="width:${Math.min(100, p || 0)}%"></i></div>`;
const ring = (p, min, big) => `<div class="ring ${big ? 'big' : ''}" style="--p:${p || 0};--c:${p == null ? 'var(--muted)' : p < min ? 'var(--red)' : p < min + 10 ? 'var(--amber)' : 'var(--green)'}"><b>${p == null ? '--' : Math.round(p) + '%'}</b></div>`;
const opts = (list, sel, blank = '— none —') => (blank === false ? '' : `<option value="">${blank}</option>`) +
  list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(sel ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
const csvLink = (path) => { const u = path + (path.includes('?') ? '&' : '?') + 'format=csv' + (isSuper() && COMPANY ? '&company_id=' + COMPANY : ''); return u; };

// ---------- modal & generic form ----------
function modal(html, wide) {
  const m = $('#modal'); m.innerHTML = `<div class="card glow ${wide ? 'wide' : ''}">${html}</div>`; m.classList.remove('hidden');
  m.onclick = (e) => { if (e.target === m) closeModal(); };
  return m.firstElementChild;
}
const closeModal = () => $('#modal').classList.add('hidden');
// fields: [{k, l, type: text|number|date|password|select|bool|textarea, options:[[v,l]], req}]
function form(title, fields, values = {}, submitLabel = 'Save') {
  return new Promise((resolve) => {
    const box = modal(`<h2>${esc(title)}</h2><form style="margin-top:18px">${fields.map((f) => {
      const v = values[f.k] ?? f.def ?? '';
      if (f.type === 'bool') return `<label class="row" style="justify-content:space-between">${esc(f.l)}<span class="switch"><input type="checkbox" name="${f.k}" ${v ? 'checked' : ''}><span></span></span></label>`;
      if (f.type === 'select') return `<label>${esc(f.l)}<select name="${f.k}" ${f.req ? 'required' : ''}>${opts(f.options, v, f.blank ?? '— none —')}</select></label>`;
      if (f.type === 'textarea') return `<label>${esc(f.l)}<textarea name="${f.k}" rows="${f.rows || 6}" placeholder="${esc(f.ph || '')}">${esc(v)}</textarea></label>`;
      return `<label>${esc(f.l)}<input name="${f.k}" type="${f.type || 'text'}" value="${esc(v)}" placeholder="${esc(f.ph || '')}" ${f.req ? 'required' : ''}></label>`;
    }).join('')}<div class="modal-f"><button type="button" class="ghost" data-x>Cancel</button><button class="primary">${esc(submitLabel)}</button></div></form>`);
    $('[data-x]', box).onclick = () => { closeModal(); resolve(null); };
    $('form', box).onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) { const el = e.target.elements[f.k]; out[f.k] = f.type === 'bool' ? (el.checked ? 1 : 0) : el.value.trim(); }
      closeModal(); resolve(out);
    };
    $('input,select,textarea', box)?.focus();
  });
}
const confirmBox = (msg) => form(msg, [], {}, 'Confirm').then((r) => r !== null);

// Generic list + create/edit/delete page.
async function crudPage(el, cfg) {
  const rows = await api(cfg.api + (cfg.query || ''));
  const fields = typeof cfg.fields === 'function' ? await cfg.fields() : cfg.fields;
  el.innerHTML = `<div class="card glow"><div class="card-h"><h2>${esc(cfg.title)}</h2><span class="chip">${rows.length}</span><div class="grow"></div>
    ${cfg.tools || ''}${cfg.readonly ? '' : '<button class="primary" data-add>+ Add</button>'}</div>
    ${cfg.intro ? `<p class="muted small" style="margin-top:-6px">${cfg.intro}</p>` : ''}
    <div class="tbl-wrap"><table><thead><tr>${cfg.cols.map((c) => `<th>${esc(c.l)}</th>`).join('')}<th></th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr>${cfg.cols.map((c) => `<td>${c.html ? c.html(r) : esc(r[c.k])}</td>`).join('')}
      <td class="actions">${cfg.actions ? cfg.actions(r) : ''}${cfg.readonly ? '' : `<button class="sm" data-edit="${i}">Edit</button><button class="sm danger" data-del="${i}">Delete</button>`}</td></tr>`).join('')
      || `<tr><td colspan="${cfg.cols.length + 1}" class="empty">Nothing here yet.</td></tr>`}
    </tbody></table></div></div>`;
  const reload = () => crudPage(el, cfg);
  $('[data-add]', el)?.addEventListener('click', async () => {
    const v = await form('Add ' + cfg.one, fields, cfg.defaults || {});
    if (v && await tryDo(() => api(cfg.api, { method: 'POST', body: { ...v, ...(cfg.fixed || {}) } }), 'Saved')) reload();
  });
  $$('[data-edit]', el).forEach((b) => (b.onclick = async () => {
    const r = rows[b.dataset.edit];
    const v = await form('Edit ' + cfg.one, fields.map((f) => (f.type === 'password' ? { ...f, req: false, l: f.l + ' (leave blank to keep)' } : f)), r);
    if (v && await tryDo(() => api(`${cfg.api}/${r.id}`, { method: 'PUT', body: v }), 'Saved')) reload();
  }));
  $$('[data-del]', el).forEach((b) => (b.onclick = async () => {
    const r = rows[b.dataset.del];
    if (await confirmBox(`Delete ${cfg.one} "${r.name || r.sn}"?`) && await tryDo(() => api(`${cfg.api}/${r.id}`, { method: 'DELETE' }), 'Deleted')) reload();
  }));
  cfg.bind?.(el, rows, reload);
}
const lookups = async (...names) => Object.fromEntries(await Promise.all(names.map(async (n) => {
  const path = { staff: '/api/users?role=staff,admin', students: '/api/users?role=student' }[n] || '/api/' + n;
  return [n, await api(path)];
})));

// ---------- pages ----------
const PAGES = {
  async dashboard(el) {
    const d = await api('/api/dashboard');
    const min = ME.settings.min_percentage;
    el.innerHTML = `<div class="grid g4">
      ${[['Students', d.students, 'var(--cyan)'], ['Subjects', d.subjects, 'var(--violet)'], ['Classes today', d.sessions.length, 'var(--pink)'],
        ['Present marks today', d.present_today, 'var(--green)'], ['Punches today', d.punches_today, 'var(--amber)'],
        ['Devices online', `${d.devices.online}/${d.devices.n}`, 'var(--cyan)']]
        .filter((_, i) => ME.user.role !== 'staff' || [1, 2, 3].includes(i))
        .map(([l, v, c]) => `<div class="card stat" style="--c:${c}"><h3>${l}</h3><div class="v">${esc(v)}</div></div>`).join('')}
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card glow"><div class="card-h"><h2>Today's classes</h2><div class="grow"></div><span class="chip">${today()}</span></div>
        ${sessionCards(d.sessions, min) || '<div class="empty">No authorisation card punched yet today.</div>'}</div>
      ${ME.user.role === 'staff' ? '' : `<div class="card glow"><div class="card-h"><h2>Live punch feed</h2><div class="grow"></div><span class="live small">LIVE</span></div>
        <div class="feed">${d.recent.map(punchRow).join('') || '<div class="empty">Waiting for devices to push data…</div>'}</div></div>`}
    </div>`;
    bindSessions(el, d.sessions);
    timer = setTimeout(() => location.hash.startsWith('#/dashboard') && route(), 15000);
  },

  async companies(el) {
    await crudPage(el, { title: 'Companies / Colleges', one: 'company', api: '/api/companies',
      intro: 'Each company has its own subjects (departments), students, staff and devices.',
      cols: [{ k: 'name', l: 'Name' }, { k: 'address', l: 'Address' }, { k: 'subjects', l: 'Subjects' }, { k: 'students', l: 'Students' }, { k: 'devices', l: 'Devices' }],
      fields: [{ k: 'name', l: 'Company / college name', req: true }, { k: 'address', l: 'Address' }],
      actions: (r) => `<button class="sm" data-open="${r.id}">Open</button>`,
      bind: (el) => $$('[data-open]', el).forEach((b) => (b.onclick = () => { setCompany(+b.dataset.open); location.hash = '#/dashboard'; })),
    });
  },

  async subjects(el) {
    const L = await lookups('categories', 'semesters', 'staff');
    await crudPage(el, { title: 'Subjects (departments)', one: 'subject', api: '/api/subjects', readonly: ME.user.role === 'staff',
      intro: 'The <b>authorisation card ID</b> is the User ID enrolled on the device for the staff card of this subject. Punching it on any device opens the class; students punching within the window are marked present.',
      cols: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Subject' }, { k: 'category', l: 'Category', html: (r) => r.category ? `<span class="chip violet">${esc(r.category)}</span>` : '<span class="muted">—</span>' },
        { k: 'semester', l: 'Semester' }, { k: 'staff', l: 'Staff' }, { k: 'auth_pin', l: 'Auth card ID', html: (r) => r.auth_pin ? `<span class="mono">${esc(r.auth_pin)}</span>` : '<span class="chip red">not set</span>' },
        { k: 'enrolled', l: 'Enrolled' }, { k: 'held', l: 'Classes' }],
      fields: [{ k: 'code', l: 'Subject code', ph: 'CS301' }, { k: 'name', l: 'Subject name', req: true },
        { k: 'category_id', l: 'Category', type: 'select', options: L.categories.map((c) => [c.id, c.name]) },
        { k: 'semester_id', l: 'Semester', type: 'select', options: L.semesters.map((c) => [c.id, c.name]) },
        { k: 'staff_id', l: 'Staff in charge', type: 'select', options: L.staff.map((c) => [c.id, c.name]) },
        { k: 'auth_pin', l: 'Authorisation card ID (device User ID)', ph: 'e.g. 9001' }],
      actions: (r) => ME.user.role === 'staff' ? '' : `<button class="sm" data-enrol="${r.id}">Students</button>`,
      bind: (el) => $$('[data-enrol]', el).forEach((b) => (b.onclick = () => { location.hash = '#/enrolment/' + b.dataset.enrol; })),
    });
  },

  async categories(el) {
    await crudPage(el, { title: 'Subject categories', one: 'category', api: '/api/categories',
      intro: 'Classify subjects (e.g. Theory, Practical / Lab, Elective, Tutorial). Reports are generated per category.',
      cols: [{ k: 'name', l: 'Category' }, { k: 'description', l: 'Description' }],
      fields: [{ k: 'name', l: 'Name', req: true }, { k: 'description', l: 'Description' }] });
  },

  async semesters(el) {
    await crudPage(el, { title: 'Semesters', one: 'semester', api: '/api/semesters', defaults: { active: 1 },
      cols: [{ k: 'name', l: 'Semester' }, { k: 'start_date', l: 'Starts' }, { k: 'end_date', l: 'Ends' }, { k: 'active', l: 'Status', html: (r) => r.active ? '<span class="chip green">active</span>' : '<span class="chip">closed</span>' }],
      fields: [{ k: 'name', l: 'Name', req: true, ph: 'Semester 3 (2026-27)' }, { k: 'start_date', l: 'Start date', type: 'date' }, { k: 'end_date', l: 'End date', type: 'date' }, { k: 'active', l: 'Active', type: 'bool' }] });
  },

  async students(el) {
    await crudPage(el, { title: 'Students', one: 'student', api: '/api/users', query: '?role=student', fixed: { role: 'student' }, defaults: { active: 1 },
      intro: 'The <b>device ID</b> must match the User ID enrolled for the student on the AiFace device.',
      tools: '<button data-import>Bulk import</button>',
      cols: [{ k: 'roll_no', l: 'Roll no' }, { k: 'name', l: 'Name' }, { k: 'pin', l: 'Device ID', html: (r) => `<span class="mono">${esc(r.pin)}</span>` }, { k: 'username', l: 'Login' },
        { k: 'active', l: '', html: (r) => r.active ? '' : '<span class="chip red">disabled</span>' }],
      fields: [{ k: 'name', l: 'Full name', req: true }, { k: 'roll_no', l: 'Roll number' }, { k: 'pin', l: 'Device User ID', req: true }, { k: 'email', l: 'Email' },
        { k: 'username', l: 'Login username', req: true }, { k: 'password', l: 'Password', type: 'password', req: true }, { k: 'active', l: 'Active', type: 'bool' }],
      bind: (el, rows, reload) => ($('[data-import]', el).onclick = async () => {
        const v = await form('Bulk import students', [{ k: 'lines', l: 'One student per line: name, roll no, device ID[, username, password]. Default login is the roll number for both.', type: 'textarea', rows: 10, ph: 'Asha Kumar, 23CS001, 1001\nRavi Shankar, 23CS002, 1002' }], {}, 'Import');
        if (!v) return;
        const r = await tryDo(() => api('/api/users/import', { method: 'POST', body: { role: 'student', lines: v.lines } }));
        if (r) { toast(`Imported ${r.added}` + (r.errors.length ? `, ${r.errors.length} skipped` : ''), !!r.errors.length); if (r.errors.length) console.warn(r.errors); reload(); }
      }),
    });
  },

  async staff(el) {
    await crudPage(el, { title: 'Staff & administrators', one: 'staff member', api: '/api/users', query: '?role=staff,admin', defaults: { active: 1, role: 'staff' },
      intro: 'Staff see the classes of the subjects assigned to them and can mark students absent or present. Admins manage this company.',
      cols: [{ k: 'name', l: 'Name' }, { k: 'role', l: 'Role', html: (r) => `<span class="chip ${r.role === 'admin' ? 'violet' : 'cyan'}">${r.role}</span>` }, { k: 'username', l: 'Login' }, { k: 'email', l: 'Email' }],
      fields: [{ k: 'name', l: 'Full name', req: true }, { k: 'role', l: 'Role', type: 'select', blank: false, options: [['staff', 'Staff'], ['admin', 'Company admin']] },
        { k: 'email', l: 'Email' }, { k: 'username', l: 'Login username', req: true }, { k: 'password', l: 'Password', type: 'password', req: true }, { k: 'active', l: 'Active', type: 'bool' }],
    });
  },

  async enrolment(el, id) {
    const [subjects, students] = [await api('/api/subjects'), await api('/api/users?role=student')];
    const sid = +id || subjects[0]?.id;
    const chosen = new Set(sid ? await api(`/api/subjects/${sid}/enrollments`) : []);
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Enrolment</h2><div class="grow"></div>
      <select id="subj" style="width:auto;min-width:240px">${opts(subjects.map((s) => [s.id, `${s.code ? s.code + ' · ' : ''}${s.name}`]), sid, false)}</select></div>
      <p class="muted small">Tick the students who take this subject. Only enrolled students are counted for it. A subject with nobody enrolled accepts any student.</p>
      <div class="row" style="margin-bottom:12px"><input id="q" placeholder="Search name / roll no" style="max-width:280px">
        <button class="sm" data-all>Select all</button><button class="sm ghost" data-none>Clear</button><div style="flex:1"></div>
        <span class="chip cyan" id="cnt"></span><button class="primary" data-save ${sid ? '' : 'disabled'}>Save</button></div>
      <div class="grid g3" id="list">${students.map((s) => `<label class="row card" style="padding:10px 12px;margin:0" data-n="${esc((s.name + ' ' + s.roll_no).toLowerCase())}">
        <input type="checkbox" value="${s.id}" ${chosen.has(s.id) ? 'checked' : ''} style="width:auto;margin:0"><span><b>${esc(s.name)}</b><br><span class="muted small">${esc(s.roll_no || '')} · ID ${esc(s.pin || '-')}</span></span></label>`).join('')
        || '<div class="empty">Add students first.</div>'}</div></div>`;
    const count = () => ($('#cnt').textContent = $$('#list input:checked').length + ' selected');
    count(); $('#list').onchange = count;
    $('#subj').onchange = (e) => (location.hash = '#/enrolment/' + e.target.value);
    $('#q').oninput = (e) => $$('#list [data-n]').forEach((x) => x.classList.toggle('hidden', !x.dataset.n.includes(e.target.value.toLowerCase())));
    $('[data-all]', el).onclick = () => { $$('#list [data-n]:not(.hidden) input').forEach((c) => (c.checked = true)); count(); };
    $('[data-none]', el).onclick = () => { $$('#list input').forEach((c) => (c.checked = false)); count(); };
    $('[data-save]', el).onclick = () => tryDo(() => api(`/api/subjects/${sid}/enrollments`, { method: 'PUT', body: { student_ids: $$('#list input:checked').map((c) => +c.value) } }), 'Enrolment saved');
  },

  async classes(el) {
    const subjects = await api('/api/subjects');
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    const from = q.get('from') || today(); const to = q.get('to') || from; const sid = q.get('subject') || '';
    const list = await api(`/api/sessions?from=${from}&to=${to}${sid ? '&subject_id=' + sid : ''}`);
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>${ME.user.role === 'staff' ? 'My classes' : 'Classes'}</h2><div class="grow"></div>
      <div class="row"><input type="date" id="f" value="${from}" style="width:auto"><span class="muted">to</span><input type="date" id="t" value="${to}" style="width:auto">
      <select id="s" style="width:auto">${opts(subjects.map((s) => [s.id, s.name]), sid, 'All subjects')}</select></div></div>
      <p class="muted small" style="margin-top:-4px">A class appears when its authorisation card is punched. Open one to see who attended and to correct attendance.</p>
      ${sessionCards(list, ME.settings.min_percentage) || '<div class="empty">No classes in this range.</div>'}</div>`;
    const go = () => (location.hash = `#/classes?from=${$('#f').value}&to=${$('#t').value}&subject=${$('#s').value}`);
    $('#f').onchange = go; $('#t').onchange = go; $('#s').onchange = go;
    bindSessions(el, list);
  },

  async reports(el) {
    const L = await lookups('categories', 'semesters');
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    const f = { semester_id: q.get('semester_id') || '', category_id: q.get('category_id') || '', from: q.get('from') || '', to: q.get('to') || '', view: q.get('view') || 'category' };
    const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && k !== 'view')).toString();
    const min = ME.settings.min_percentage;
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Reports</h2><div class="grow"></div>
      <div class="tabs" style="margin:0"><button data-v="category" class="${f.view === 'category' ? 'on' : ''}">By category</button><button data-v="students" class="${f.view === 'students' ? 'on' : ''}">Student-wise</button></div></div>
      <div class="row" style="margin-bottom:16px">
        <label>Semester<select id="sem">${opts(L.semesters.map((s) => [s.id, s.name]), f.semester_id, 'All semesters')}</select></label>
        <label>Category<select id="cat">${opts(L.categories.map((s) => [s.id, s.name]), f.category_id, 'All categories')}</select></label>
        <label>From<input type="date" id="from" value="${f.from}"></label><label>To<input type="date" id="to" value="${f.to}"></label>
        <div style="flex:1"></div><a class="btn" id="csv">⇩ CSV</a></div><div id="out"></div></div>`;
    const go = (view = f.view) => (location.hash = `#/reports?view=${view}&semester_id=${$('#sem').value}&category_id=${$('#cat').value}&from=${$('#from').value}&to=${$('#to').value}`);
    $$('#sem,#cat,#from,#to', el).forEach((x) => (x.onchange = () => go()));
    $$('[data-v]', el).forEach((b) => (b.onclick = () => go(b.dataset.v)));
    const out = $('#out');
    if (f.view === 'category') {
      const rows = await api('/api/reports/categories?' + qs);
      $('#csv').href = csvLink('/api/reports/categories?' + qs);
      const groups = {}; rows.forEach((r) => (groups[r.category] ||= []).push(r));
      out.innerHTML = Object.entries(groups).map(([cat, list]) => {
        const held = list.reduce((a, r) => a + r.held, 0);
        const poss = list.reduce((a, r) => a + r.held * r.enrolled, 0); const pres = list.reduce((a, r) => a + r.present, 0);
        return `<div class="card" style="margin-bottom:14px"><div class="card-h"><span class="chip violet">${esc(cat)}</span><span class="muted small">${list.length} subjects · ${held} classes</span>
          <div class="grow"></div><span class="small muted">Average</span><div style="width:140px">${bar(pct(pres, poss), min)}</div><b>${pct(pres, poss) ?? '--'}%</b></div>
          <div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Subject</th><th>Staff</th><th>Enrolled</th><th>Classes</th><th>Present marks</th><th>Avg attendance</th></tr></thead><tbody>
          ${list.map((r) => `<tr><td class="mono">${esc(r.code)}</td><td>${esc(r.name)}</td><td>${esc(r.staff)}</td><td>${r.enrolled}</td><td>${r.held}</td><td>${r.present}</td>
            <td><div class="row">${bar(r.avg_pct, min)}<span>${r.avg_pct ?? '--'}%</span></div></td></tr>`).join('')}</tbody></table></div></div>`;
      }).join('') || '<div class="empty">No subjects match.</div>';
    } else {
      const d = await api('/api/reports/students?' + qs);
      $('#csv').href = csvLink('/api/reports/students?' + qs);
      out.innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>Roll</th><th>Student</th>${d.subjects.map((s) => `<th title="${esc(s.name)}">${esc(s.code || s.name)}<br><span class="muted">${s.held} cls</span></th>`).join('')}<th>Overall</th></tr></thead><tbody>
        ${d.students.map((s) => `<tr><td class="mono">${esc(s.roll_no)}</td><td>${esc(s.name)}</td>${d.subjects.map((j) => {
          if (!(j.id in s.cells)) return '<td class="muted">–</td>';
          const p = pct(s.cells[j.id], j.held); return `<td style="color:${p != null && p < d.min_percentage ? 'var(--red)' : 'inherit'}">${s.cells[j.id]}/${j.held}</td>`;
        }).join('')}<td><div class="row">${bar(s.pct, d.min_percentage)}<b>${s.pct ?? '--'}%</b>${s.pct != null && s.pct < d.min_percentage ? '<span class="chip red">shortage</span>' : ''}</div></td></tr>`).join('')
        || `<tr><td colspan="${d.subjects.length + 3}" class="empty">No enrolled students.</td></tr>`}</tbody></table></div>`;
    }
  },

  async devices(el) {
    const companies = isSuper() ? await api('/api/companies') : [];
    const host = location.hostname;
    await crudPage(el, { title: 'Biometric devices', one: 'device', api: '/api/devices',
      intro: `On each eSSL AiFace device open <b>Menu → COMM → Cloud Server Setting</b> (ADMS), set Server Address to <span class="mono">${esc(host)}</span> (this PC's LAN IP), Server Port <span class="mono">87</span>, and save. Devices appear here automatically on first contact.`,
      cols: [{ k: 'online', l: '', html: (r) => `<span class="dot ${r.online ? 'on' : ''}"></span>` }, { k: 'name', l: 'Name' }, { k: 'sn', l: 'Serial no', html: (r) => `<span class="mono">${esc(r.sn)}</span>` },
        { k: 'location', l: 'Location' }, ...(isSuper() ? [{ k: 'company', l: 'Company', html: (r) => r.company ? esc(r.company) : '<span class="chip amber">unassigned</span>' }] : []),
        { k: 'last_seen', l: 'Last seen' }, { k: 'ip', l: 'IP' }, { k: 'punches', l: 'Logs' }],
      fields: [{ k: 'sn', l: 'Serial number (SN)', req: true }, { k: 'name', l: 'Name', ph: 'Device A - Main block' }, { k: 'location', l: 'Location' },
        ...(isSuper() ? [{ k: 'company_id', l: 'Company', type: 'select', options: companies.map((c) => [c.id, c.name]) }] : [])],
      actions: (r) => `<button class="sm" data-cmd="${r.id}">Commands</button>`,
      bind: (el, rows) => $$('[data-cmd]', el).forEach((b) => (b.onclick = async () => {
        const v = await form('Send command to device', [{ k: 'command', l: 'Command', type: 'select', blank: false, options: [['reupload', 'Re-upload all attendance logs'], ['query', 'Pull logs for a date range'], ['info', 'Refresh device info'], ['reboot', 'Reboot device']] },
          { k: 'from', l: 'From (date range pull)', type: 'date', def: today() }, { k: 'to', l: 'To', type: 'date', def: today() }], {}, 'Queue');
        if (v) { const r = await tryDo(() => api(`/api/devices/${b.dataset.cmd}/command`, { method: 'POST', body: v })); if (r) toast(r.message); }
      })),
    });
  },

  async punches(el) {
    const q = new URLSearchParams(location.hash.split('?')[1] || ''); const date = q.get('date') || today();
    const rows = await api('/api/punches?date=' + date);
    const kind = { card: ['violet', 'auth card'], student: ['cyan', 'student'], staff: ['green', 'staff'], admin: ['green', 'admin'], unknown: ['amber', 'unknown ID'] };
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Punch log</h2><span class="chip">${rows.length}</span><div class="grow"></div>
      <input type="date" id="d" value="${date}" style="width:auto"><button data-re>Reprocess day</button><a class="btn" href="${csvLink('/api/punches?date=' + date)}">⇩ CSV</a></div>
      <p class="muted small" style="margin-top:-4px">Raw logs received from devices. Use <b>Reprocess</b> after adding students or fixing card IDs so earlier punches are counted.</p>
      <div class="tbl-wrap"><table><thead><tr><th>Time</th><th>Device</th><th>Device ID</th><th>Who</th><th>Type</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="mono">${esc(r.ts)}</td><td>${esc(r.device)}</td><td class="mono">${esc(r.pin)}</td><td>${esc(r.who || '')}</td>
        <td><span class="chip ${kind[r.kind][0]}">${kind[r.kind][1]}</span></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No punches on this day.</td></tr>'}</tbody></table></div></div>`;
    $('#d').onchange = (e) => (location.hash = '#/punches?date=' + e.target.value);
    $('[data-re]', el).onclick = async () => { const r = await tryDo(() => api('/api/reprocess', { method: 'POST', body: { from: date, to: date } })); if (r) { toast(`Reprocessed ${r.processed} punches`); route(); } };
  },

  async mine(el) {
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    const d = await api('/api/my/attendance' + (q.get('semester') ? '?semester_id=' + q.get('semester') : ''));
    const held = d.subjects.reduce((a, s) => a + s.held, 0); const att = d.subjects.reduce((a, s) => a + s.attended, 0);
    const min = d.min_percentage;
    el.innerHTML = `<div class="card glow"><div class="row" style="gap:24px">${ring(pct(att, held), min, true)}
      <div style="flex:1;min-width:200px"><h3>Overall this semester</h3><h1 style="margin:6px 0">${att} / ${held} classes</h1>
      <span class="muted">Minimum required: ${min}%</span></div>
      <label>Semester<select id="sem">${opts(d.semesters.map((s) => [s.id, s.name]), d.semester_id, false)}</select></label></div></div>
      <div class="grid g3" style="margin-top:16px">${d.subjects.map((s) => {
        const p = pct(s.attended, s.held); const need = s.held ? Math.max(0, Math.ceil((min * s.held - 100 * s.attended) / (100 - min))) : 0;
        return `<div class="card session" data-s="${s.id}"><div class="row" style="flex-wrap:nowrap">${ring(p, min)}<div style="min-width:0">
          <span class="chip violet small">${esc(s.category || 'General')}</span><h2 style="margin:6px 0 2px;font-size:14px">${esc(s.name)}</h2>
          <div class="muted small">${esc(s.code || '')} ${s.staff ? '· ' + esc(s.staff) : ''}</div>
          <div class="small" style="margin-top:4px">${s.attended} of ${s.held} attended${p != null && p < min ? ` · <span style="color:var(--red)">attend next ${need} to reach ${min}%</span>` : ''}</div></div></div></div>`;
      }).join('') || '<div class="card empty">You are not enrolled in any subject this semester.</div>'}</div>`;
    $('#sem').onchange = (e) => (location.hash = '#/mine?semester=' + e.target.value);
    $$('[data-s]', el).forEach((c) => (c.onclick = async () => {
      const s = d.subjects.find((x) => x.id === +c.dataset.s);
      const rows = await api('/api/my/attendance/' + s.id);
      const box = modal(`<div class="card-h"><h2>${esc(s.name)}</h2><div class="grow"></div><button class="ghost sm" data-x>Close</button></div>
        <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Class window</th><th>Status</th><th>Punched</th><th>Note</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${r.date}</td><td class="mono">${hhmm(r.start_ts)}–${hhmm(r.end_ts)}</td><td><span class="pa ${r.status || 'N'}">${r.status || 'A'}</span>${r.source === 'manual' ? ' <span class="chip small">by staff</span>' : ''}</td>
          <td class="mono">${hhmm(r.punch_ts)}</td><td class="small">${esc(r.note)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No classes yet.</td></tr>'}</tbody></table></div>`, true);
      $('[data-x]', box).onclick = closeModal;
    }));
  },

  async users(el) {
    const [rows, companies] = [await api('/api/users?company_id=0'), await api('/api/companies')];
    const q = new URLSearchParams(location.hash.split('?')[1] || ''); const role = q.get('role') || '';
    const list = rows.filter((r) => !role || r.role === role);
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Users &amp; roles</h2><span class="chip">${list.length}</span><div class="grow"></div>
      <select id="role" style="width:auto">${opts([['superadmin', 'Super admins'], ['admin', 'Admins'], ['staff', 'Staff'], ['student', 'Students']], role, 'All roles')}</select>
      <button class="primary" data-add>+ Add user</button></div>
      <p class="muted small" style="margin-top:-4px">Super admin override: change anyone's role or company, reset passwords, disable accounts, or log in as them to act on their behalf.</p>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Login</th><th>Company</th><th>Role</th><th>Active</th><th></th></tr></thead><tbody>
      ${list.map((r) => `<tr data-id="${r.id}"><td>${esc(r.name)}</td><td class="mono">${esc(r.username)}</td>
        <td><select data-f="company_id" ${r.role === 'superadmin' ? 'disabled' : ''}>${opts(companies.map((c) => [c.id, c.name]), r.company_id)}</select></td>
        <td><select data-f="role">${opts([['superadmin', 'Super admin'], ['admin', 'Admin'], ['staff', 'Staff'], ['student', 'Student']], r.role, false)}</select></td>
        <td><span class="switch"><input type="checkbox" data-f="active" ${r.active ? 'checked' : ''}><span></span></span></td>
        <td class="actions"><button class="sm" data-pw>Reset password</button>${r.id !== ME.user.id ? '<button class="sm" data-as>Log in as</button>' : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
    $('#role').onchange = (e) => (location.hash = '#/users?role=' + e.target.value);
    $$('[data-f]', el).forEach((x) => (x.onchange = () => {
      const id = x.closest('tr').dataset.id;
      tryDo(() => api(`/api/users/${id}`, { method: 'PUT', body: { [x.dataset.f]: x.type === 'checkbox' ? +x.checked : x.value } }), 'Updated');
    }));
    $$('[data-pw]', el).forEach((b) => (b.onclick = async () => {
      const v = await form('Reset password', [{ k: 'password', l: 'New password', type: 'password', req: true }]);
      if (v) tryDo(() => api(`/api/users/${b.closest('tr').dataset.id}`, { method: 'PUT', body: v }), 'Password reset');
    }));
    $$('[data-as]', el).forEach((b) => (b.onclick = async () => {
      if (await tryDo(() => api('/api/impersonate', { method: 'POST', body: { user_id: +b.closest('tr').dataset.id } }))) { location.hash = '#/'; boot(); }
    }));
    $('[data-add]', el).onclick = async () => {
      const v = await form('Add user', [{ k: 'name', l: 'Full name', req: true }, { k: 'role', l: 'Role', type: 'select', blank: false, options: [['admin', 'Company admin'], ['staff', 'Staff'], ['student', 'Student'], ['superadmin', 'Super admin']] },
        { k: 'company_id', l: 'Company', type: 'select', options: companies.map((c) => [c.id, c.name]) }, { k: 'pin', l: 'Device User ID (students)' }, { k: 'roll_no', l: 'Roll number' },
        { k: 'username', l: 'Login username', req: true }, { k: 'password', l: 'Password', type: 'password', req: true }]);
      if (v && await tryDo(() => api('/api/users?company_id=' + (v.company_id || 0), { method: 'POST', body: v }), 'User created')) route();
    };
  },

  async features(el) {
    const companies = await api('/api/companies');
    const q = new URLSearchParams(location.hash.split('?')[1] || ''); const c = +(q.get('company') || 0);
    const s = await api('/api/settings?company_id=' + c);
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Features &amp; rules</h2><div class="grow"></div>
      <select id="co" style="width:auto">${opts([[0, 'Global defaults'], ...companies.map((x) => [x.id, x.name])], c, false)}</select></div>
      <p class="muted small" style="margin-top:-4px">${c ? 'Overrides for this company. Untick "override" to inherit the global value.' : 'Defaults for every company. Companies can override them.'}</p>
      <form id="ff">${Object.entries(s.features).map(([k, f]) => `<div class="row card" style="margin:0 0 10px;padding:12px 14px">
        <div style="flex:1;min-width:200px"><b>${esc(f.label)}</b><div class="muted small mono">${k}</div></div>
        ${c ? `<label class="row small" style="min-width:0">override <input type="checkbox" data-ov="${k}" ${k in s.overrides ? 'checked' : ''} style="width:auto;margin:0"></label>` : ''}
        ${f.type === 'bool' ? `<span class="switch"><input type="checkbox" name="${k}" ${s.values[k] ? 'checked' : ''}><span></span></span>`
          : `<input type="number" name="${k}" value="${s.values[k]}" style="width:110px">`}</div>`).join('')}
      <div class="modal-f"><button class="primary">Save</button></div></form></div>`;
    $('#co').onchange = (e) => (location.hash = '#/features?company=' + e.target.value);
    $('#ff').onsubmit = (e) => {
      e.preventDefault(); const values = {};
      for (const k of Object.keys(s.features)) {
        const inp = e.target.elements[k];
        values[k] = c && !$(`[data-ov="${k}"]`).checked ? null : inp.type === 'checkbox' ? +inp.checked : +inp.value;
      }
      tryDo(() => api('/api/settings', { method: 'PUT', body: { company_id: c, values } }), 'Saved').then(() => boot());
    };
  },

  async audit(el) {
    const rows = await api('/api/audit');
    el.innerHTML = `<div class="card glow"><div class="card-h"><h2>Audit trail</h2></div><div class="tbl-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="mono">${esc(r.ts)}</td><td>${esc(r.user)}</td><td><span class="chip">${esc(r.action)}</span></td><td class="small muted" style="word-break:break-all">${esc(r.detail)}</td></tr>`).join('')
      || '<tr><td colspan="4" class="empty">No activity yet.</td></tr>'}</tbody></table></div></div>`;
  },

  async account(el) {
    el.innerHTML = `<div class="card glow" style="max-width:480px"><h2>My account</h2><p class="muted">${esc(ME.user.name)} · ${esc(ME.user.username)} · ${ME.user.role}</p>
      <form id="pw"><label>Current password<input type="password" name="current" required></label><label>New password<input type="password" name="password" required minlength="6"></label>
      <button class="primary">Change password</button></form></div>`;
    $('#pw').onsubmit = (e) => { e.preventDefault(); tryDo(() => api('/api/me/password', { method: 'POST', body: { current: e.target.current.value, password: e.target.password.value } }), 'Password changed').then(() => e.target.reset()); };
  },
};

// ---------- class sessions ----------
function sessionCards(list, min) {
  if (!list.length) return '';
  const now = new Date().toLocaleString('sv-SE').slice(0, 19);
  return `<div class="grid g3">${list.map((s, i) => {
    const total = s.enrolled || s.present + s.marked_absent; const p = pct(s.present, total);
    const live = now >= s.start_ts && now <= s.end_ts;
    return `<div class="card session" data-sess="${i}" style="margin:0"><div class="row"><span class="chip violet small">${esc(s.category || 'General')}</span><div style="flex:1"></div>
      ${live ? '<span class="live small">window open</span>' : `<span class="muted small">${s.date}</span>`}</div>
      <h2 style="margin:10px 0 2px;font-size:14px">${esc(s.code ? s.code + ' · ' : '')}${esc(s.subject)}</h2>
      <div class="muted small">${esc(s.staff || 'No staff')} · ${esc(s.device || s.sn || '')} · <span class="mono">${hhmm(s.start_ts)}–${hhmm(s.end_ts)}</span></div>
      <div class="row" style="margin-top:12px;flex-wrap:nowrap"><div style="flex:1">${bar(p, min)}</div><b style="font-family:var(--head)">${s.present}</b><span class="muted">/ ${total || '?'}</span></div></div>`;
  }).join('')}</div>`;
}
function bindSessions(el, list) {
  $$('[data-sess]', el).forEach((c) => (c.onclick = () => openSession(list[c.dataset.sess].id)));
}
async function openSession(id) {
  const { session: s, roster } = await api('/api/sessions/' + id);
  const f = ME.settings; const staff = ME.user.role === 'staff';
  const canA = !staff || f.staff_can_mark_absent; const canP = !staff || f.staff_can_mark_present;
  const present = roster.filter((r) => r.status === 'P').length;
  const box = modal(`<div class="card-h"><div><span class="chip violet small">${esc(s.category || 'General')}</span>
      <h2 style="margin-top:8px">${esc(s.subject)}</h2><div class="muted small">${s.date} · window <span class="mono">${hhmm(s.start_ts)}–${hhmm(s.end_ts)}</span> · card punched on ${esc(s.device || s.sn)}</div></div>
      <div class="grow"></div><div style="text-align:right"><div style="font:700 28px var(--head);color:var(--green)">${present}<span class="muted" style="font-size:16px"> / ${roster.length}</span></div><div class="muted small">students attended</div></div></div>
    <div class="row" style="margin-bottom:10px"><input id="rq" placeholder="Search" style="max-width:240px"><div style="flex:1"></div><button class="ghost sm" data-x>Close</button></div>
    <div class="tbl-wrap"><table><thead><tr><th>Roll</th><th>Student</th><th>Status</th><th>Punch</th><th>Source</th><th></th></tr></thead><tbody>
    ${roster.map((r) => `<tr data-n="${esc((r.name + ' ' + r.roll_no).toLowerCase())}"><td class="mono">${esc(r.roll_no)}</td><td>${esc(r.name)}</td>
      <td><span class="pa ${r.status || 'N'}">${r.status || '–'}</span></td><td class="mono">${hhmm(r.punch_ts)}</td>
      <td class="small">${r.source === 'manual' ? `<span class="chip amber">manual · ${esc(r.marked_by || '')}</span>${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}` : r.status ? '<span class="muted">device</span>' : '<span class="muted">not punched</span>'}</td>
      <td class="actions">${r.status !== 'A' && canA ? `<button class="sm danger" data-mark="A" data-id="${r.id}">Mark absent</button>` : ''}${r.status !== 'P' && canP ? `<button class="sm" data-mark="P" data-id="${r.id}">Mark present</button>` : ''}</td></tr>`).join('')
      || '<tr><td colspan="6" class="empty">No students enrolled or punched.</td></tr>'}</tbody></table></div>`, true);
  $('[data-x]', box).onclick = () => { closeModal(); route(); };
  $('#rq', box).oninput = (e) => $$('[data-n]', box).forEach((x) => x.classList.toggle('hidden', !x.dataset.n.includes(e.target.value.toLowerCase())));
  $$('[data-mark]', box).forEach((b) => (b.onclick = async () => {
    const v = await form(b.dataset.mark === 'A' ? 'Mark absent' : 'Mark present', [{ k: 'note', l: 'Reason (optional)', ph: b.dataset.mark === 'A' ? 'Left class early / proxy punch' : 'Card failed to read' }], {}, 'Confirm');
    if (v === null) return openSession(id);
    if (await tryDo(() => api(`/api/sessions/${id}/attendance`, { method: 'PUT', body: { student_id: +b.dataset.id, status: b.dataset.mark, note: v.note } }), 'Attendance updated')) openSession(id);
    else openSession(id);
  }));
}
const punchRow = (p) => `<div><time>${hhmm(p.ts)}<span class="muted">${p.ts.slice(16)}</span></time>
  <span style="flex:1">${p.kind === 'card' ? `<b style="color:var(--violet)">◆ ${esc(p.who)}</b> <span class="muted small">authorisation card</span>` : esc(p.who || 'Unknown ID ' + p.pin)}</span>
  <span class="muted small">${esc(p.device)}</span></div>`;

// ---------- shell ----------
const NAV = {
  superadmin: [['BACKEND', [['companies', 'Companies'], ['users', 'Users & roles'], ['features', 'Features & rules']]],
    ['COLLEGE', [['dashboard', 'Dashboard'], ['subjects', 'Subjects'], ['categories', 'Categories'], ['semesters', 'Semesters'], ['students', 'Students'], ['staff', 'Staff'], ['enrolment', 'Enrolment']]],
    ['ATTENDANCE', [['classes', 'Classes'], ['reports', 'Reports'], ['devices', 'Devices'], ['punches', 'Punch log'], ['audit', 'Audit trail']]]],
  admin: [['COLLEGE', [['dashboard', 'Dashboard'], ['subjects', 'Subjects'], ['categories', 'Categories'], ['semesters', 'Semesters'], ['students', 'Students'], ['staff', 'Staff'], ['enrolment', 'Enrolment']]],
    ['ATTENDANCE', [['classes', 'Classes'], ['reports', 'Reports'], ['devices', 'Devices'], ['punches', 'Punch log'], ['audit', 'Audit trail']]]],
  staff: [['TEACHING', [['dashboard', 'Today'], ['classes', 'My classes'], ['subjects', 'My subjects'], ['reports', 'Reports']]]],
  student: [['ME', [['mine', 'My attendance']]]],
};
const NO_COMPANY_OK = ['companies', 'users', 'features', 'audit', 'devices', 'account'];
function setCompany(id) { COMPANY = id || null; try { localStorage.setItem('company', COMPANY || ''); } catch {} }

async function boot(go = true) {
  try { ME = await api('/api/me'); } catch { ME = null; }
  if (ME && isSuper()) {
    ME.companies = await api('/api/companies');
    if (COMPANY && !ME.companies.some((c) => c.id === COMPANY)) setCompany(null);
    if (COMPANY) ME.settings = (await api('/api/settings?company_id=' + COMPANY)).values;
  }
  render(go);
}
function render(go = true) {
  clearTimeout(timer);
  if (!ME) {
    $('#app').innerHTML = `<div class="login"><div class="card glow"><div class="scanner"><svg width="54" height="54" viewBox="0 0 24 24" fill="none" stroke="#37e8ff" stroke-width="1.2" stroke-linecap="round">
      <path d="M12 3a8 8 0 0 0-8 8v2"/><path d="M20 13v-2a8 8 0 0 0-3-6.2"/><path d="M8 20c1-1.6 1-3.5 1-5v-4a3 3 0 0 1 6 0v1"/><path d="M12 11v4c0 2.5-.6 4.4-2 6"/><path d="M15 15c0 2-.3 3.8-1 5.5"/><path d="M18 14.5c0 1.5-.2 3-.6 4.3"/></svg></div>
      <h1 style="text-align:center">PULSE<span style="color:var(--cyan)">·</span>ATTEND</h1><p class="muted" style="text-align:center;margin:6px 0 24px">Biometric subject attendance</p>
      <form id="lf"><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary" style="width:100%;justify-content:center;padding:11px">Authenticate</button></form></div></div>`;
    $('#lf').onsubmit = async (e) => {
      e.preventDefault();
      if (await tryDo(() => api('/api/login', { method: 'POST', body: { username: e.target.username.value, password: e.target.password.value } }))) { location.hash = '#/'; boot(); }
    };
    return;
  }
  const role = ME.user.role;
  const coName = isSuper() ? ME.companies.find((c) => c.id === COMPANY)?.name : ME.company?.name;
  $('#app').innerHTML = `<div class="shell"><aside class="side"><div class="logo"><span class="orb"></span><span>PULSE<b>·</b>ATTEND</span></div>
    <nav class="nav">${NAV[role].map(([sec, items]) => `<div class="sec">${sec}</div>` + items.map(([k, l]) => `<a href="#/${k}" data-k="${k}">${l}</a>`).join('')).join('')}
      <div class="sec">ACCOUNT</div><a href="#/account" data-k="account">My account</a><a href="#" id="logout">Log out</a></nav></aside>
    <main class="main">${ME.actor ? `<div class="banner">You are logged in as <b>${esc(ME.user.name)}</b> (${role}) by super admin ${esc(ME.actor.name)}.<button class="sm" id="unimp">Return to super admin</button></div>` : ''}
      <div class="top"><h1 id="ttl"></h1><div class="grow"></div>
      ${isSuper() ? `<select id="co" style="width:auto;min-width:220px">${opts(ME.companies.map((c) => [c.id, c.name]), COMPANY, '— select company —')}</select>` : coName ? `<span class="chip cyan">${esc(coName)}</span>` : ''}
      <span class="chip violet">${role}</span><span class="muted small">${esc(ME.user.name)}</span></div><div id="page"></div></main></div>`;
  $('#logout').onclick = async (e) => { e.preventDefault(); await api('/api/logout', { method: 'POST' }).catch(() => {}); ME = null; render(); };
  $('#unimp')?.addEventListener('click', async () => { await tryDo(() => api('/api/impersonate/stop', { method: 'POST' })); location.hash = '#/users'; boot(); });
  $('#co')?.addEventListener('change', (e) => { setCompany(+e.target.value); boot(); });
  if (go) route();
}
async function route() {
  if (!ME) return;
  clearTimeout(timer);
  const [k, arg] = (location.hash.replace(/^#\/?/, '').split('?')[0] || '').split('/');
  const items = [...NAV[ME.user.role].flatMap(([, i]) => i), ['account', 'My account']];
  const page = items.find(([x]) => x === k) ? k : items[0][0];
  $$('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.k === page));
  $('#ttl').textContent = items.find(([x]) => x === page)[1];
  const el = $('#page');
  if (isSuper() && !COMPANY && !NO_COMPANY_OK.includes(page)) {
    el.innerHTML = `<div class="card glow empty">Select a company at the top right${ME.companies.length ? '' : ' — first <a href="#/companies">create one</a>'}.</div>`; return;
  }
  try { await PAGES[page](el, arg); } catch (e) { el.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', () => { closeModal(); route(); });
boot();
