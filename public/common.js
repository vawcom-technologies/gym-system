// Shared helpers for all pages
async function api(url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    cache: 'no-store',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (res.status === 401 && !opts.noRedirect) location.href = '/';
    throw err;
  }
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(s) {
  if (!s) return '—';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function money(n, cur = 'Rs') {
  return `${cur} ${Number(n || 0).toLocaleString()}`;
}

const STATUS_LABEL = { paid: 'Paid', due_soon: 'Due soon', due_today: 'Due today', overdue: 'Overdue', inactive: 'Inactive' };
function statusBadge(m) {
  const s = m.active === 0 ? 'inactive' : m.fee_status;
  return `<span class="badge b-${s}">${STATUS_LABEL[s]}</span>`;
}

function dueText(m) {
  const d = m.days_until_due;
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} overdue`;
  if (d === 0) return 'Due today';
  return `in ${d} day${d === 1 ? '' : 's'}`;
}

function toast(msg, isErr = false) {
  document.querySelectorAll('.toast').forEach((el) => el.remove());
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.setAttribute('role', 'status');
  el.textContent = msg;
  // A modal dialog paints above the rest of the page, so the snackbar has to live inside it.
  const host = document.querySelector('dialog[open]') || document.body;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function logout() {
  await api('/api/logout', { method: 'POST' });
  location.href = '/';
}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
