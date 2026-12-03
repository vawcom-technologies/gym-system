import nodemailer from 'nodemailer';
import { db } from './db.js';
import { today, addDays, daysBetween, parse, nowStamp } from './dates.js';

const GYM = () => process.env.GYM_NAME || 'Our Gym';
const CUR = () => process.env.CURRENCY || 'Rs';

let transporter = null;
if (process.env.SMTP_HOST) {
  const port = Number(process.env.SMTP_PORT || 465);
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

const pretty = (s) =>
  parse(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function buildMessage(m) {
  const days = daysBetween(today(), m.next_due_date);
  const amount = `${CUR()} ${m.fee_amount}`;
  let subject, line;
  if (days > 0) {
    subject = `${GYM()}: fee due on ${pretty(m.next_due_date)}`;
    line = `your membership fee of ${amount} is due on ${pretty(m.next_due_date)} (in ${days} day${days === 1 ? '' : 's'}).`;
  } else if (days === 0) {
    subject = `${GYM()}: fee due today`;
    line = `your membership fee of ${amount} is due today.`;
  } else {
    subject = `${GYM()}: fee overdue`;
    line = `your membership fee of ${amount} was due on ${pretty(m.next_due_date)} and is now ${-days} day${days === -1 ? '' : 's'} overdue.`;
  }
  const text = `Hi ${m.name},\n\nThis is a friendly reminder from ${GYM()} that ${line}\n\nPlease pay at the front desk at your earliest convenience. If you have already paid, please ignore this message.\n\nThank you,\n${GYM()}`;
  return { subject, text };
}

// Sends one reminder and records it in the reminders table.
export async function sendReminder(member, stage) {
  const { subject, text } = buildMessage(member);
  let channel = transporter ? 'email' : 'console';
  let status, error = null;

  if (!member.email) {
    status = 'skipped';
    error = 'No email address on file';
  } else if (transporter) {
    try {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: member.email,
        subject,
        text,
      });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = e.message;
    }
  } else {
    console.log(`\n[reminder → ${member.email}] ${subject}\n${text}\n`);
    status = 'logged';
  }

  await db.run(
    `INSERT INTO reminders (member_id, due_date, stage, channel, status, error, sent_at) VALUES (?,?,?,?,?,?,?)`,
    member.id, member.next_due_date, stage, channel, status, error, nowStamp()
  );

  return { status, error, channel };
}

// Finds members who need a reminder today and sends it.
// Each member gets at most one 'upcoming' and one 'due' reminder per due date,
// so running this many times a day is safe.
export async function runDueReminders() {
  const t = today();
  const daysBefore = Math.max(0, Number(process.env.REMINDER_DAYS_BEFORE ?? 0));
  const members = await db.all(
    `SELECT * FROM members WHERE active = 1 AND next_due_date <= ?`,
    addDays(t, daysBefore)
  );
  const alreadySent = (id, due, stage) =>
    db.get(
      `SELECT 1 FROM reminders WHERE member_id = ? AND due_date = ? AND stage = ? AND status IN ('sent','logged') LIMIT 1`,
      id, due, stage
    );

  const results = [];
  for (const m of members) {
    const stage = m.next_due_date > t ? 'upcoming' : 'due';
    if (await alreadySent(m.id, m.next_due_date, stage)) continue;
    const r = await sendReminder(m, stage);
    results.push({ member_id: m.id, name: m.name, stage, ...r });
  }
  if (results.length) console.log(`[reminders] processed ${results.length} reminder(s)`);
  return results;
}

// Local/always-on servers only. On Vercel, Vercel Cron calls /api/cron/reminders instead.
export async function startReminderScheduler() {
  const { default: cron } = await import('node-cron');
  const expr = process.env.REMINDER_CRON || '0 9 * * *';
  cron.schedule(expr, () => runDueReminders().catch((e) => console.error('[reminders]', e)), {
    timezone: process.env.GYM_TIMEZONE || undefined,
  });
  console.log(
    `[reminders] scheduled "${expr}" via ${transporter ? 'email (SMTP)' : 'console only (SMTP not configured)'}`
  );
  // Catch up on anything missed while the server was off.
  runDueReminders().catch((e) => console.error('[reminders]', e));
}
