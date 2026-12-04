import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import { db, ready } from './db.js';
import { today } from './dates.js';
import { createSession, destroySession, loadSession, requireRole, safeEqual } from './auth.js';
import { runDueReminders, startReminderScheduler } from './reminders.js';
import adminRoutes from './routes/admin.js';
import memberRoutes from './routes/member.js';
import doorRoutes from './routes/door.js';
import { lanIp } from './door.js';

const app = express();
app.set('trust proxy', 1); // behind Vercel's proxy: correct client IP + https detection
app.use(express.json());
app.use(cookieParser());
app.use(async (_req, _res, next) => {
  await ready(); // make sure tables exist
  next();
});

// ---------- Daily reminders (called by Vercel Cron, see vercel.json) ----------
app.get('/api/cron/reminders', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !safeEqual(req.get('authorization') || '', `Bearer ${secret}`))
    return res.status(401).json({ error: 'Unauthorized' });
  const results = await runDueReminders();
  res.json({ processed: results.length, results });
});

app.use(loadSession);

// There is exactly one admin. Its login comes from ADMIN_USER / ADMIN_PASSWORD (.env locally, Vercel env vars online).
const ADMIN_USER = (process.env.ADMIN_USER || 'admin').trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me';
if (ADMIN_PASSWORD === 'change-me') console.warn('⚠️  Change ADMIN_PASSWORD before using this for real.');

// Simple brute-force protection: max 10 failed logins per IP per 15 minutes.
const fails = new Map();
const WINDOW = 15 * 60000;
function tooMany(ip) {
  const f = fails.get(ip);
  return f && f.count >= 10 && Date.now() - f.first < WINDOW;
}
function recordFail(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.first > WINDOW) fails.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

function digits(s) {
  return String(s || '').replace(/\D/g, '');
}

// Matches the number as typed, or the same digits with spaces and dashes removed.
async function memberByPhone(input) {
  const raw = String(input || '').trim();
  const key = digits(raw);
  if (!raw) return;
  const exact = await db.get(`SELECT * FROM members WHERE phone = ?`, raw);
  if (exact) return exact;
  if (key.length < 7) return;
  const rows = await db.all(`SELECT id, phone FROM members`);
  const hit = rows.find((r) => digits(r.phone) === key);
  return hit ? db.get(`SELECT * FROM members WHERE id = ?`, hit.id) : undefined;
}

app.post('/api/login', async (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { role, username, password } = req.body || {};
  if (role === 'admin') {
    if (safeEqual(String(username || '').trim(), ADMIN_USER) && safeEqual(password, ADMIN_PASSWORD)) {
      await createSession(req, res, 'admin');
      return res.json({ role: 'admin' });
    }
  } else {
    const m = await memberByPhone(username);
    if (m && (await bcrypt.compare(String(password || ''), m.password_hash))) {
      if (!m.active) return res.status(403).json({ error: 'Your membership is inactive. Please contact the front desk.' });
      await createSession(req, res, 'member', m.id);
      return res.json({ role: 'member' });
    }
  }
  recordFail(req.ip);
  res.status(401).json({ error: 'Wrong login details' });
});

const signups = new Map();
app.post('/api/signup', async (req, res) => {
  if (tooManySignups(req.ip))
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  recordSignup(req.ip);
  const name = String(req.body?.name || '').trim();
  const phone = digits(req.body?.phone);
  const pin = String(req.body?.pin || '').trim();
  if (!name || name.length > 80) return res.status(400).json({ error: 'Enter your name' });
  if (phone.length < 7 || phone.length > 15) return res.status(400).json({ error: 'Enter a phone number, 7 to 15 digits' });
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN must be 4 digits' });
  if (await memberByPhone(phone))
    return res.status(400).json({ error: 'An account with this phone number already exists. Sign in instead.' });

  const hash = await bcrypt.hash(pin, 10);
  const t = today();
  try {
    await db.run(
      `INSERT INTO members (name, phone, password_hash, fee_amount, billing_months, join_date, next_due_date)
       VALUES (?,?,?,?,?,?,?)`,
      name, phone, hash, 0, 1, t, t
    );
  } catch (e) {
    if (String(e.message).includes('UNIQUE'))
      return res.status(400).json({ error: 'An account with this phone number already exists. Sign in instead.' });
    throw e;
  }
  res.status(201).json({ ok: true });
});

function tooManySignups(ip) {
  const f = signups.get(ip);
  return f && f.count >= 10 && Date.now() - f.first < WINDOW;
}
function recordSignup(ip) {
  const f = signups.get(ip);
  if (!f || Date.now() - f.first > WINDOW) signups.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

app.post('/api/logout', async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
  res.json({ role: req.session?.role || null, gym_name: process.env.GYM_NAME || 'Gym' });
});

app.use('/api/door', doorRoutes);
app.use('/api/admin', requireRole('admin'), adminRoutes);
app.use('/api/member', requireRole('member'), memberRoutes);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Phone QR lands here: sign in as a member if needed, mark today's visit, then open the member page.
app.get('/in', (_req, res) => {
  res.sendFile(path.resolve('public/in.html'));
});

// Locally Express serves the pages; on Vercel the public/ folder is served by Vercel's CDN.
app.use(express.static(path.resolve('public')));

app.use((err, _req, res, _next) => {
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

export default app;

// Running on your own computer/server (not Vercel): start listening + local reminder schedule.
if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', async () => {
    console.log(`🏋️  Gym system running at http://localhost:${PORT}`);
    const ip = lanIp();
    if (ip) console.log(`📱  Phone check-in QR: http://${ip}:${PORT}/in`);
    await ready();
    startReminderScheduler();
  });
}
