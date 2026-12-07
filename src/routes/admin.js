import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, withStatus, tx, SOON_DAYS } from '../db.js';
import { today, nowTime, addMonths, addDays, isDate } from '../dates.js';
import { sendReminder, runDueReminders } from '../reminders.js';
import { touchSession } from '../auth.js';
import { doorQr } from '../door.js';

const r = Router();

const bad = (res, msg) => res.status(400).json({ error: msg });
const getMember = (id) => db.get(`SELECT * FROM members WHERE id = ?`, Number(id));

// ---------- Dashboard ----------
r.get('/dashboard', async (_req, res) => {
  const t = today();
  const monthStart = t.slice(0, 8) + '01';
  const one = async (sql, ...p) => Object.values((await db.get(sql, ...p)) || {})[0] ?? 0;
  const [active, overdue, dueSoon, checkins, collected] = await Promise.all([
    one(`SELECT COUNT(*) FROM members WHERE active = 1`),
    one(`SELECT COUNT(*) FROM members WHERE active = 1 AND next_due_date < ?`, t),
    one(`SELECT COUNT(*) FROM members WHERE active = 1 AND next_due_date BETWEEN ? AND ?`, t, addDays(t, SOON_DAYS)),
    one(`SELECT COUNT(*) FROM attendance WHERE check_in_date = ?`, t),
    one(`SELECT COALESCE(SUM(amount),0) FROM payments WHERE paid_on >= ?`, monthStart),
  ]);
  res.json({
    today: t,
    active_members: active,
    overdue,
    due_soon: dueSoon,
    checkins_today: checkins,
    collected_this_month: collected,
    currency: process.env.CURRENCY || 'Rs',
  });
});

// ---------- Members ----------
r.get('/members', async (req, res) => {
  const q = `%${(req.query.q || '').trim()}%`;
  const rows = (
    await db.all(
      `SELECT m.*, (SELECT MAX(check_in_date) FROM attendance a WHERE a.member_id = m.id) AS last_check_in
       FROM members m
       WHERE (m.name LIKE ? OR m.phone LIKE ? OR IFNULL(m.email,'') LIKE ?)
       ORDER BY m.active DESC, m.next_due_date ASC, m.name ASC`,
      q, q, q
    )
  ).map(withStatus);
  const f = req.query.status;
  res.json(f ? rows.filter((m) => (f === 'inactive' ? !m.active : m.active && m.fee_status === f)) : rows);
});

r.post('/members', async (req, res) => {
  const b = req.body || {};
  const name = (b.name || '').trim();
  const phone = (b.phone || '').trim();
  const pin = String(b.pin || '').trim();
  if (!name) return bad(res, 'Name is required');
  if (!phone) return bad(res, 'Phone is required');
  if (pin.length < 4) return bad(res, 'PIN/password must be at least 4 characters');
  const fee = Number(b.fee_amount || 0);
  const months = Math.max(1, parseInt(b.billing_months || 1, 10));
  const join = isDate(b.join_date) ? b.join_date : today();
  if (!(fee >= 0)) return bad(res, 'Invalid fee');
  if (await db.get(`SELECT 1 FROM members WHERE phone = ?`, phone)) return bad(res, 'A member with this phone already exists');

  // If the first fee was paid now, they're covered until join + period; otherwise the fee is due on the join date.
  const paidNow = !!b.paid_now;
  const hash = await bcrypt.hash(pin, 10);
  const id = await tx(async (t) => {
    const nextDue = paidNow ? addMonths(join, months) : join;
    const { lastInsertRowid } = await t.run(
      `INSERT INTO members (name, phone, email, password_hash, pin_code, fee_amount, billing_months, join_date, next_due_date, notes)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      name, phone, (b.email || '').trim() || null, hash, pin, fee, months, join, nextDue, b.notes || null
    );
    if (paidNow) {
      await t.run(
        `INSERT INTO payments (member_id, amount, paid_on, period_from, period_to, method, note) VALUES (?,?,?,?,?,?,?)`,
        lastInsertRowid, fee, today(), join, nextDue, b.method || 'cash', 'Joining payment'
      );
    }
    return lastInsertRowid;
  });
  res.status(201).json(withStatus(await getMember(id)));
});

r.get('/members/:id', async (req, res) => {
  const m = await getMember(req.params.id);
  if (!m) return res.status(404).json({ error: 'Member not found' });
  const [payments, attendance, total, reminders] = await Promise.all([
    db.all(`SELECT * FROM payments WHERE member_id = ? ORDER BY paid_on DESC, id DESC`, m.id),
    db.all(`SELECT * FROM attendance WHERE member_id = ? ORDER BY check_in_date DESC LIMIT 90`, m.id),
    db.get(`SELECT COUNT(*) AS c FROM attendance WHERE member_id = ?`, m.id),
    db.all(`SELECT * FROM reminders WHERE member_id = ? ORDER BY id DESC LIMIT 20`, m.id),
  ]);
  res.json({ member: withStatus(m), payments, attendance, attendance_total: total.c, reminders });
});

r.put('/members/:id', async (req, res) => {
  const m = await getMember(req.params.id);
  if (!m) return res.status(404).json({ error: 'Member not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : m.name;
  const phone = b.phone !== undefined ? String(b.phone).trim() : m.phone;
  if (!name || !phone) return bad(res, 'Name and phone are required');
  if (phone !== m.phone && (await db.get(`SELECT 1 FROM members WHERE phone = ? AND id != ?`, phone, m.id)))
    return bad(res, 'Another member already uses this phone');
  if (b.next_due_date !== undefined && !isDate(b.next_due_date)) return bad(res, 'Invalid due date');
  if (b.pin && String(b.pin).length < 4) return bad(res, 'PIN/password must be at least 4 characters');
  const fee = b.fee_amount !== undefined ? Number(b.fee_amount) : m.fee_amount;
  if (!(fee >= 0)) return bad(res, 'Invalid fee');

  await db.run(
    `UPDATE members SET name=?, phone=?, email=?, fee_amount=?, billing_months=?, next_due_date=?, active=?, notes=? WHERE id=?`,
    name,
    phone,
    b.email !== undefined ? String(b.email).trim() || null : m.email,
    fee,
    b.billing_months !== undefined ? Math.max(1, parseInt(b.billing_months, 10) || 1) : m.billing_months,
    b.next_due_date ?? m.next_due_date,
    b.active !== undefined ? (b.active ? 1 : 0) : m.active,
    b.notes !== undefined ? b.notes || null : m.notes,
    m.id
  );
  if (b.pin) {
    const pin = String(b.pin);
    await db.run(`UPDATE members SET password_hash = ?, pin_code = ? WHERE id = ?`, await bcrypt.hash(pin, 10), pin, m.id);
  }
  if (b.pin || b.active === false) await db.run(`DELETE FROM sessions WHERE member_id = ?`, m.id); // log them out
  res.json(withStatus(await getMember(m.id)));
});

// Deletes a member and all their records.
r.delete('/members/:id', async (req, res) => {
  const id = Number(req.params.id);
  const found = await tx(async (t) => {
    for (const table of ['payments', 'attendance', 'reminders', 'sessions'])
      await t.run(`DELETE FROM ${table} WHERE member_id = ?`, id);
    return (await t.run(`DELETE FROM members WHERE id = ?`, id)).changes;
  });
  if (!found) return res.status(404).json({ error: 'Member not found' });
  res.json({ ok: true });
});

// ---------- Payments ----------
// Records a payment. It covers `months` months starting from the current due date
// and moves the due date forward.
r.post('/members/:id/payments', async (req, res) => {
  const b = req.body || {};
  const result = await tx(async (t) => {
    const m = await t.get(`SELECT * FROM members WHERE id = ?`, Number(req.params.id));
    if (!m) return null;
    const amount = Number(b.amount ?? m.fee_amount);
    const months = Math.max(1, parseInt(b.months ?? m.billing_months, 10) || 1);
    if (!(amount >= 0)) throw Object.assign(new Error('Invalid amount'), { status: 400 });
    const paidOn = isDate(b.paid_on) ? b.paid_on : today();
    const from = m.next_due_date;
    const to = addMonths(from, months);
    const { lastInsertRowid } = await t.run(
      `INSERT INTO payments (member_id, amount, paid_on, period_from, period_to, method, note) VALUES (?,?,?,?,?,?,?)`,
      m.id, amount, paidOn, from, to, b.method || 'cash', b.note || null
    );
    await t.run(`UPDATE members SET next_due_date = ? WHERE id = ?`, to, m.id);
    return {
      payment: await t.get(`SELECT * FROM payments WHERE id = ?`, lastInsertRowid),
      member: withStatus(await t.get(`SELECT * FROM members WHERE id = ?`, m.id)),
    };
  });
  if (!result) return res.status(404).json({ error: 'Member not found' });
  res.status(201).json(result);
});

// Deletes a payment. If it was the latest one, the due date moves back to where it was.
r.delete('/payments/:id', async (req, res) => {
  const found = await tx(async (t) => {
    const p = await t.get(`SELECT * FROM payments WHERE id = ?`, Number(req.params.id));
    if (!p) return false;
    await t.run(`DELETE FROM payments WHERE id = ?`, p.id);
    await t.run(`UPDATE members SET next_due_date = ? WHERE id = ? AND next_due_date = ?`, p.period_from, p.member_id, p.period_to);
    return true;
  });
  if (!found) return res.status(404).json({ error: 'Payment not found' });
  res.json({ ok: true });
});

// ---------- Attendance ----------
r.get('/attendance', async (req, res) => {
  const from = isDate(req.query.from) ? req.query.from : today();
  const to = isDate(req.query.to) ? req.query.to : from;
  res.json(
    await db.all(
      `SELECT a.*, m.name, m.phone FROM attendance a JOIN members m ON m.id = a.member_id
       WHERE a.check_in_date BETWEEN ? AND ? ORDER BY a.check_in_date DESC, a.check_in_time DESC`,
      from, to
    )
  );
});

r.post('/members/:id/checkin', async (req, res) => {
  const m = await getMember(req.params.id);
  if (!m) return res.status(404).json({ error: 'Member not found' });
  const info = await db.run(
    `INSERT OR IGNORE INTO attendance (member_id, check_in_date, check_in_time, source) VALUES (?,?,?, 'admin')`,
    m.id, today(), nowTime()
  );
  res.json({ ok: true, already: info.changes === 0 });
});

r.delete('/attendance/:id', async (req, res) => {
  await db.run(`DELETE FROM attendance WHERE id = ?`, Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Reminders ----------
r.get('/reminders', async (_req, res) => {
  res.json(
    await db.all(
      `SELECT r.*, m.name, m.email FROM reminders r JOIN members m ON m.id = r.member_id ORDER BY r.id DESC LIMIT 200`
    )
  );
});

r.post('/reminders/run', async (_req, res) => {
  res.json(await runDueReminders());
});

r.post('/members/:id/remind', async (req, res) => {
  const m = await getMember(req.params.id);
  if (!m) return res.status(404).json({ error: 'Member not found' });
  res.json(await sendReminder(m, 'manual'));
});

// Live QR for the tablet at the entrance. Polling this keeps that screen signed in.
r.get('/door-qr', async (req, res) => {
  await touchSession(req, res, 7);
  res.set('Cache-Control', 'no-store');
  res.json(await doorQr(req));
});

export default r;
