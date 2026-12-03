import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import { db, ready } from './db.js';
import { createSession, destroySession, loadSession, requireRole, safeEqual } from './auth.js';
import { runDueReminders, startReminderScheduler } from './reminders.js';
import adminRoutes from './routes/admin.js';
import memberRoutes from './routes/member.js';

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

app.post('/api/login', async (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { role, username, password } = req.body || {};
  if (role === 'admin') {
    if (safeEqual(String(username || '').trim(), ADMIN_USER) && safeEqual(password, ADMIN_PASSWORD)) {
      await createSession(req, res, 'admin');
      return res.json({ role: 'admin' });
    }
  } else {
    const m = await db.get(`SELECT * FROM members WHERE phone = ?`, String(username || '').trim());
    if (m && (await bcrypt.compare(String(password || ''), m.password_hash))) {
      if (!m.active) return res.status(403).json({ error: 'Your membership is inactive. Please contact the front desk.' });
      await createSession(req, res, 'member', m.id);
      return res.json({ role: 'member' });
    }
  }
  recordFail(req.ip);
  res.status(401).json({ error: 'Wrong login details' });
});

app.post('/api/logout', async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
  res.json({ role: req.session?.role || null, gym_name: process.env.GYM_NAME || 'Gym' });
});

app.use('/api/admin', requireRole('admin'), adminRoutes);
app.use('/api/member', requireRole('member'), memberRoutes);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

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
  app.listen(PORT, async () => {
    console.log(`🏋️  Gym system running at http://localhost:${PORT}`);
    await ready();
    startReminderScheduler();
  });
}
