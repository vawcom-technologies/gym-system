import { Router } from 'express';
import { db, withStatus } from '../db.js';
import { today, nowTime } from '../dates.js';

const r = Router();

const current = (req) => db.get(`SELECT * FROM members WHERE id = ? AND active = 1`, req.session.member_id);

r.get('/me', async (req, res) => {
  const m = await current(req);
  if (!m) return res.status(401).json({ error: 'Account inactive' });
  const t = today();
  const [checkedIn, monthVisits, attendance, payments] = await Promise.all([
    db.get(`SELECT check_in_time FROM attendance WHERE member_id = ? AND check_in_date = ?`, m.id, t),
    db.get(`SELECT COUNT(*) AS c FROM attendance WHERE member_id = ? AND check_in_date >= ?`, m.id, t.slice(0, 8) + '01'),
    db.all(`SELECT check_in_date, check_in_time FROM attendance WHERE member_id = ? ORDER BY check_in_date DESC LIMIT 31`, m.id),
    db.all(
      `SELECT amount, paid_on, period_from, period_to, method FROM payments WHERE member_id = ? ORDER BY paid_on DESC LIMIT 12`,
      m.id
    ),
  ]);
  res.json({
    member: withStatus(m),
    gym_name: process.env.GYM_NAME || 'Gym',
    currency: process.env.CURRENCY || 'Rs',
    today: t,
    checked_in_today: checkedIn || null,
    month_visits: monthVisits.c,
    attendance,
    payments,
  });
});

// One check-in per member per day.
r.post('/checkin', async (req, res) => {
  const m = await current(req);
  if (!m) return res.status(401).json({ error: 'Account inactive' });
  const t = today();
  const time = nowTime();
  const info = await db.run(
    `INSERT OR IGNORE INTO attendance (member_id, check_in_date, check_in_time, source) VALUES (?,?,?, 'member')`,
    m.id, t, time
  );
  if (info.changes === 0) {
    const row = await db.get(`SELECT check_in_time FROM attendance WHERE member_id = ? AND check_in_date = ?`, m.id, t);
    return res.json({ ok: true, already: true, time: row.check_in_time });
  }
  res.json({ ok: true, already: false, time, fee_status: withStatus(m).fee_status });
});

export default r;
