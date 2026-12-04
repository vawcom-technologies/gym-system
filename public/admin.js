let CUR = 'Rs';
const $ = (id) => document.getElementById(id);
const empty = (msg) => `<p class="empty">${msg}</p>`;
function initials(name) {
  return esc(String(name || '').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase());
}
function who(name) {
  return `<div class="who"><span class="avatar">${initials(name)}</span><b>${esc(name)}</b></div>`;
}
function paint(el, html) {
  if (!el || el._view === html) return;
  el._view = html;
  el.innerHTML = html;
}
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}
function putQr(el, svg) {
  const holder = document.createElement('template');
  holder.innerHTML = svg;
  el.replaceChildren(holder.content);
}

// ---------- Tabs ----------
const loaders = { dashboard: loadDashboard, members: loadMembers, attendance: loadAttendance, door: loadDoor, reminders: loadReminders };
function byWhom(source) {
  if (source === 'admin') return 'Front desk';
  if (source === 'qr') return 'QR code';
  return 'Self';
}
document.querySelectorAll('nav button').forEach((b) =>
  b.addEventListener('click', () => showTab(b.dataset.tab))
);
let doorTimer = null;
function showTab(tab) {
  if (document.querySelector('nav button.active')?.dataset.tab === tab) return;
  clearInterval(doorTimer);
  doorTimer = null;
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + tab));
  window.scrollTo(0, 0);
  loaders[tab]();
}
function refreshCurrent() {
  const t = document.querySelector('nav button.active').dataset.tab;
  loaders[t]();
}

// ---------- Dashboard ----------
async function loadDashboard() {
  const d = await api('/api/admin/dashboard');
  CUR = d.currency;
  setText($('dashDate'), new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }));
  paint($('stats'), [
    ['Active members', d.active_members, ''],
    ['Fees overdue', d.overdue, d.overdue ? 'bad' : 'ok'],
    ['Due in next 3 days', d.due_soon, d.due_soon ? 'warn' : ''],
    ['Check-ins today', d.checkins_today, ''],
    ['Collected this month', money(d.collected_this_month, CUR), 'ok'],
  ].map(([l, n, c]) => `<div class="stat ${c}"><div class="l">${l}</div><div class="n">${n}</div></div>`).join(''));

  const members = (await api('/api/admin/members')).filter((m) => m.active && m.fee_status !== 'paid');
  paint($('dueList'), members.length ? memberTable(members) : empty('Everyone is paid up.'));

  const att = await api('/api/admin/attendance');
  paint($('todayList'), att.length
    ? `<table><tr><th>Time</th><th>Member</th><th class="phone-hide">Phone</th><th>By</th></tr>${att
        .map((a) => `<tr class="click" onclick="openMember(${a.member_id})"><td>${fmtTime(a.check_in_time)}</td><td>${who(a.name)}</td><td class="phone-hide">${esc(a.phone)}</td><td class="muted">${byWhom(a.source)}</td></tr>`)
        .join('')}</table>`
    : empty('No check-ins yet today.'));
}

// ---------- Members ----------
function memberTable(rows) {
  return `<table>
    <tr><th>Name</th><th>Phone</th><th>Fee</th><th class="phone-hide">Next due</th><th class="phone-hide">Status</th><th class="phone-hide">Last visit</th></tr>
    ${rows.map((m) => `<tr class="click" onclick="openMember(${m.id})">
      <td>${who(m.name)}<div class="small muted phone-only">${m.active ? dueText(m) : 'Inactive'}</div></td>
      <td>${esc(m.phone)}</td>
      <td>${money(m.fee_amount, CUR)}${m.billing_months > 1 ? ` / ${m.billing_months} mo` : ''}</td>
      <td class="phone-hide">${fmtDate(m.next_due_date)}<div class="small muted">${m.active ? dueText(m) : ''}</div></td>
      <td class="phone-hide">${statusBadge(m)}</td>
      <td class="phone-hide muted">${m.last_check_in ? fmtDate(m.last_check_in) : 'Never'}</td>
    </tr>`).join('')}
  </table>`;
}

let searchTimer;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadMembers, 250); });
$('statusFilter').addEventListener('change', loadMembers);

async function loadMembers() {
  const qs = new URLSearchParams({ q: $('search').value, status: $('statusFilter').value });
  const rows = await api('/api/admin/members?' + qs);
  setText($('memberCount'), `${rows.length} member${rows.length === 1 ? '' : 's'}`);
  paint($('membersTable'), rows.length ? memberTable(rows) : empty('No members found.'));
}

function openAdd() {
  $('addForm').reset();
  $('addForm').join_date.value = localToday();
  $('addErr').textContent = '';
  $('addDlg').showModal();
}

$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = Object.fromEntries(new FormData(f));
  body.paid_now = f.paid_now.checked;
  try {
    const m = await api('/api/admin/members', { method: 'POST', body });
    $('addDlg').close();
    toast(`${m.name} added`);
    refreshCurrent();
  } catch (ex) {
    $('addErr').textContent = ex.message;
  }
});

// ---------- Member detail ----------
let current;
async function openMember(id) {
  const d = await api('/api/admin/members/' + id);
  current = d;
  const m = d.member;
  const dlg = $('memDlg');
  const top = dlg.open ? dlg.scrollTop : 0;
  paint($('memTitle'), `<span>${esc(m.name)}</span>${statusBadge(m)}`);
  const html = `
    <div class="row">
      <button onclick="recordPaymentForm()">Record payment</button>
      <button class="secondary" onclick="adminCheckin()">Check in now</button>
      <button class="secondary" onclick="remindNow()">Send fee reminder</button>
    </div>
    <div id="payFormBox"></div>

    <p class="mem-summary">
      Next fee: <b>${money(m.fee_amount, CUR)}</b> due <b>${fmtDate(m.next_due_date)}</b>
      <span class="muted">(${dueText(m)})</span><br/>
      <span class="muted small">Member since ${fmtDate(m.join_date)} · ${d.attendance_total} total visit${d.attendance_total === 1 ? '' : 's'}</span>
    </p>

    <div class="section-title">Details</div>
    <form id="editForm">
      <div class="grid2">
        <label>Full name<input name="name" value="${esc(m.name)}" required /></label>
        <label>Phone<input name="phone" value="${esc(m.phone)}" required /></label>
        <label>Email<input name="email" type="email" value="${esc(m.email)}" /></label>
        <label>New PIN (leave blank to keep)<input name="pin" minlength="4" /></label>
        <label>Fee amount<input name="fee_amount" type="number" min="0" step="any" value="${m.fee_amount}" /></label>
        <label>Billing period
          <select name="billing_months">
            ${[1, 3, 6, 12].map((n) => `<option value="${n}" ${m.billing_months === n ? 'selected' : ''}>${n === 1 ? 'Monthly' : n === 12 ? 'Yearly' : `Every ${n} months`}</option>`).join('')}
          </select>
        </label>
        <label>Next due date<input name="next_due_date" type="date" value="${m.next_due_date}" /></label>
        <label>Status
          <select name="active"><option value="1" ${m.active ? 'selected' : ''}>Active</option><option value="0" ${!m.active ? 'selected' : ''}>Inactive</option></select>
        </label>
      </div>
      <label>Notes<textarea name="notes" rows="2">${esc(m.notes)}</textarea></label>
      <div class="error" id="editErr"></div>
      <div class="row">
        <button type="button" class="link" style="color:var(--bad)" onclick="deleteMember()">Delete member</button>
        <span class="spacer"></span><button>Save changes</button>
      </div>
    </form>

    <div class="section-title">Payments</div>
    ${d.payments.length ? `<div class="table-wrap"><table>
      <tr><th>Paid on</th><th>Amount</th><th>Covers</th><th>Method</th><th></th></tr>
      ${d.payments.map((p) => `<tr><td>${fmtDate(p.paid_on)}</td><td>${money(p.amount, CUR)}</td>
        <td class="small">${fmtDate(p.period_from)} – ${fmtDate(p.period_to)}</td><td>${esc(p.method)}</td>
        <td><button class="link" onclick="deletePayment(${p.id})">Undo</button></td></tr>`).join('')}
    </table></div>` : empty('No payments recorded.')}

    <div class="section-title">Attendance (last 90 visits)</div>
    ${d.attendance.length ? `<div class="table-wrap"><table>
      <tr><th>Date</th><th>Time</th><th>By</th></tr>
      ${d.attendance.map((a) => `<tr><td>${fmtDate(a.check_in_date)}</td><td>${fmtTime(a.check_in_time)}</td><td class="muted">${byWhom(a.source)}</td></tr>`).join('')}
    </table></div>` : empty('No visits yet.')}

    <div class="section-title">Reminders sent</div>
    ${d.reminders.length ? `<div class="table-wrap"><table>
      <tr><th>When</th><th>For due date</th><th>Type</th><th>Result</th></tr>
      ${d.reminders.map((r) => reminderRow(r, false)).join('')}
    </table></div>` : empty('No reminders yet.')}
  `;
  if ($('memBody')._view !== html) {
    $('memBody')._view = html;
    $('memBody').innerHTML = html;
    $('editForm').addEventListener('submit', saveMember);
  }
  if (!dlg.open) dlg.showModal();
  else dlg.scrollTop = top;
}

async function saveMember(e) {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  body.active = body.active === '1';
  if (!body.pin) delete body.pin;
  try {
    await api('/api/admin/members/' + current.member.id, { method: 'PUT', body });
    toast('Saved');
    await openMember(current.member.id);
    refreshCurrent();
  } catch (ex) {
    $('editErr').textContent = ex.message;
  }
}

function recordPaymentForm() {
  const m = current.member;
  $('payFormBox').innerHTML = `
    <form class="card pay-form" id="payForm">
      <div class="grid2">
        <label>Amount<input name="amount" type="number" min="0" step="any" value="${m.fee_amount}" required /></label>
        <label>Months covered<input name="months" type="number" min="1" value="${m.billing_months}" required /></label>
        <label>Paid on<input name="paid_on" type="date" value="${localToday()}" /></label>
        <label>Method<select name="method"><option>cash</option><option>card</option><option>bank transfer</option><option>other</option></select></label>
      </div>
      <p class="small muted" style="margin-top:0">This moves the due date forward from ${fmtDate(m.next_due_date)}.</p>
      <div class="row"><span class="spacer"></span><button type="button" class="secondary" onclick="payFormBox.innerHTML=''">Cancel</button><button>Save payment</button></div>
    </form>`;
  $('payForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/admin/members/${m.id}/payments`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast(`Payment saved. Next due ${fmtDate(r.member.next_due_date)}`);
      await openMember(m.id);
      refreshCurrent();
    } catch (ex) { toast(ex.message, true); }
  });
}

async function deletePayment(id) {
  if (!confirm('Undo this payment? If it was the latest one, the due date moves back.')) return;
  await api('/api/admin/payments/' + id, { method: 'DELETE' });
  toast('Payment removed');
  await openMember(current.member.id);
  refreshCurrent();
}

async function adminCheckin() {
  const r = await api(`/api/admin/members/${current.member.id}/checkin`, { method: 'POST' });
  toast(r.already ? 'Already checked in today' : 'Checked in');
  await openMember(current.member.id);
  refreshCurrent();
}

async function remindNow() {
  const r = await api(`/api/admin/members/${current.member.id}/remind`, { method: 'POST' });
  const msg = { sent: 'Reminder email sent', logged: 'Email not set up yet — reminder printed in the server terminal', skipped: 'No email on file for this member', failed: 'Sending failed: ' + r.error }[r.status];
  toast(msg, r.status === 'failed' || r.status === 'skipped');
  await openMember(current.member.id);
}

async function deleteMember() {
  if (!confirm(`Permanently delete ${current.member.name} and all their payments and attendance? (Tip: set them to Inactive instead to keep their history.)`)) return;
  await api('/api/admin/members/' + current.member.id, { method: 'DELETE' });
  $('memDlg').close();
  toast('Member deleted');
  refreshCurrent();
}

// ---------- Attendance ----------
async function loadAttendance() {
  if (!$('attFrom').value) $('attFrom').value = $('attTo').value = localToday();
  const rows = await api(`/api/admin/attendance?from=${$('attFrom').value}&to=${$('attTo').value}`);
  setText($('attCount'), `${rows.length} check-in${rows.length === 1 ? '' : 's'}`);
  paint($('attTable'), rows.length
    ? `<table><tr><th>Date</th><th>Time</th><th>Member</th><th class="phone-hide">Phone</th><th>By</th></tr>${rows
        .map((a) => `<tr class="click" onclick="openMember(${a.member_id})"><td>${fmtDate(a.check_in_date)}</td><td>${fmtTime(a.check_in_time)}</td><td>${who(a.name)}</td><td class="phone-hide">${esc(a.phone)}</td><td class="muted">${byWhom(a.source)}</td></tr>`)
        .join('')}</table>`
    : empty('No check-ins in this period.'));
}

// ---------- Door QR ----------
let doorExpires = 0;
let doorUrl = '';
async function pullDoor() {
  const d = await api('/api/admin/door-qr');
  doorExpires = d.expires_at;
  if (d.url !== doorUrl) {
    doorUrl = d.url;
    putQr($('doorQr'), d.svg);
  }
  $('doorWarn').hidden = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(d.url);
  const left = Math.max(0, Math.ceil((doorExpires - Date.now()) / 1000));
  setText($('doorCount'), left ? `Expires in ${left}s` : 'Refreshing…');
}
async function loadDoor() {
  await pullDoor();
  if (document.querySelector('nav button.active')?.dataset.tab !== 'door') return;
  clearInterval(doorTimer);
  doorTimer = setInterval(() => {
    pullDoor().catch((ex) => toast(ex.message, true));
  }, 2000);
  if (!loadDoor.clock) {
    loadDoor.clock = setInterval(() => {
      if ($('tab-door').classList.contains('hidden') || !doorExpires) return;
      const left = Math.max(0, Math.ceil((doorExpires - Date.now()) / 1000));
      setText($('doorCount'), left ? `Expires in ${left}s` : 'Refreshing…');
    }, 1000);
  }
}

// ---------- Reminders ----------
const STAGE = { upcoming: 'Before due', due: 'Due / overdue', manual: 'Manual' };
function reminderRow(r, withName) {
  return `<tr>
    <td>${esc(r.sent_at)}</td>
    ${withName ? `<td class="click" onclick="openMember(${r.member_id})"><div class="who"><span class="avatar">${initials(r.name)}</span><span><b>${esc(r.name)}</b><span class="small muted" style="display:block">${esc(r.email || 'no email')}</span></span></div></td>` : ''}
    <td>${fmtDate(r.due_date)}</td><td>${STAGE[r.stage]}</td>
    <td><span class="badge b-${r.status}">${r.status === 'logged' ? 'printed (no email setup)' : r.status}</span>${r.error ? `<div class="small muted">${esc(r.error)}</div>` : ''}</td>
  </tr>`;
}
async function loadReminders() {
  const rows = await api('/api/admin/reminders');
  setText($('remCount'), `${rows.length} sent`);
  paint($('remTable'), rows.length
    ? `<table><tr><th>When</th><th>Member</th><th>For due date</th><th>Type</th><th>Result</th></tr>${rows.map((r) => reminderRow(r, true)).join('')}</table>`
    : empty('No reminders sent yet.'));
}
async function runReminders() {
  const r = await api('/api/admin/reminders/run', { method: 'POST' });
  toast(r.length ? `Processed ${r.length} reminder(s)` : 'No reminders pending right now');
  loadReminders();
}

// ---------- Start ----------
api('/api/session').then(async (s) => {
  if (s.role !== 'admin') return (location.href = '/');
  $('gymName').textContent = s.gym_name;
  document.title = s.gym_name + ' · Front desk';
  await loadDashboard();
  document.body.classList.remove('booting');
}).catch(() => document.body.classList.remove('booting'));
