import crypto from 'node:crypto';
import { db } from './db.js';

const COOKIE = 'gym_session';
const DAY_MS = 86400000;

export async function createSession(req, res, role, memberId = null) {
  const token = crypto.randomBytes(32).toString('hex');
  const days = role === 'admin' ? 1 : 30;
  await db.run(`DELETE FROM sessions WHERE expires_at < ?`, Date.now()); // tidy up old sessions
  await db.run(
    `INSERT INTO sessions (token, role, member_id, expires_at) VALUES (?,?,?,?)`,
    token, role, memberId, Date.now() + days * DAY_MS
  );
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: days * DAY_MS });
}

export async function destroySession(req, res) {
  const token = req.cookies?.[COOKIE];
  if (token) await db.run(`DELETE FROM sessions WHERE token = ?`, token);
  res.clearCookie(COOKIE);
}

export async function loadSession(req, _res, next) {
  const token = req.cookies?.[COOKIE];
  if (token) {
    const s = await db.get(`SELECT * FROM sessions WHERE token = ?`, token);
    if (s && s.expires_at > Date.now()) req.session = s;
    else if (s) await db.run(`DELETE FROM sessions WHERE token = ?`, token);
  }
  next();
}

export function requireRole(role) {
  return (req, res, next) => {
    if (req.session?.role !== role) return res.status(401).json({ error: 'Please log in' });
    next();
  };
}

// Constant-time string comparison
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
