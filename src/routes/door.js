import { Router } from 'express';
import { db, withStatus } from '../db.js';
import { today, nowTime } from '../dates.js';
import { doorCodeValid } from '../door.js';

const r = Router();

// The phone that scanned the door QR. The member must already be signed in on that phone.
r.post('/checkin', async (req, res) => {
  if (!(await doorCodeValid(String(req.body?.token || ''))))
    return res.status(410).json({ error: 'This code has expired. Scan the screen again.' });
  if (req.session?.role !== 'member')
    return res.status(401).json({ error: 'Log in with your phone number and PIN' });

  const m = await db.get(`SELECT * FROM members WHERE id = ?`, req.session.member_id);
  if (!m || !m.active)
    return res.status(403).json({ error: 'Your membership is inactive. Please contact the front desk.' });

  const info = await db.run(
    `INSERT OR IGNORE INTO attendance (member_id, check_in_date, check_in_time, source) VALUES (?,?,?, 'qr')`,
    m.id, today(), nowTime()
  );
  const row = await db.get(
    `SELECT check_in_time FROM attendance WHERE member_id = ? AND check_in_date = ?`,
    m.id, today()
  );
  const status = withStatus(m);
  res.json({
    ok: true,
    already: info.changes === 0,
    time: row.check_in_time,
    name: m.name,
    fee_status: status.fee_status,
    fee_amount: m.fee_amount,
    days_until_due: status.days_until_due,
  });
});

export default r;
