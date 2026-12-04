import crypto from 'node:crypto';
import os from 'node:os';
import QRCode from 'qrcode';
import { db } from './db.js';

// Phones cannot open localhost. Use this computer's Wi-Fi address instead.
export function lanIp() {
  const nets = os.networkInterfaces();
  const found = [];
  for (const [name, list] of Object.entries(nets)) {
    for (const net of list || []) {
      if ((net.family === 'IPv4' || net.family === 4) && !net.internal) found.push({ name, address: net.address });
    }
  }
  const preferred = ['en0', 'en1', 'wlan0', 'eth0'].map((name) => found.find((n) => n.name === name)).find(Boolean);
  return (preferred || found[0])?.address || '';
}

export function reachableOrigin(req) {
  const host = req.get('host') || '';
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const local = name === 'localhost' || name === '127.0.0.1' || name === '::1';
  if (local) {
    const ip = lanIp();
    if (ip) {
      const port = host.includes(':') ? host.split(':').pop() : String(process.env.PORT || 3000);
      return `http://${ip}:${port}`;
    }
  }
  return `${req.protocol}://${host}`;
}

const MIN_SECONDS = 30;
const MAX_SECONDS = 300;
// Show a fresh code this long before the current one dies, so a scan already in progress still counts.
const ROTATE_EARLY_MS = 15000;

function ttlMs() {
  const n = Number(process.env.DOOR_CODE_SECONDS || 120);
  const seconds = Number.isFinite(n) ? Math.min(Math.max(n, MIN_SECONDS), MAX_SECONDS) : 120;
  return seconds * 1000;
}

// One code is shared by every door screen. It can be scanned by many members until it expires.
export async function currentDoorCode() {
  const now = Date.now();
  await db.run(`DELETE FROM door_codes WHERE expires_at <= ?`, now);
  const live = await db.get(
    `SELECT token, expires_at FROM door_codes WHERE expires_at > ? ORDER BY expires_at DESC LIMIT 1`,
    now + ROTATE_EARLY_MS
  );
  if (live) return { token: live.token, expires_at: Number(live.expires_at) };
  const token = crypto.randomBytes(16).toString('base64url');
  const expires_at = now + ttlMs();
  await db.run(`INSERT INTO door_codes (token, expires_at) VALUES (?, ?)`, token, expires_at);
  return { token, expires_at };
}

export async function doorCodeValid(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return false;
  const row = await db.get(`SELECT expires_at FROM door_codes WHERE token = ?`, token);
  return !!(row && Number(row.expires_at) > Date.now());
}

export async function doorQr(req) {
  const code = await currentDoorCode();
  const url = `${reachableOrigin(req)}/scan.html?t=${encodeURIComponent(code.token)}`;
  const svg = (await QRCode.toString(url, {
    type: 'svg',
    margin: 2,
    errorCorrectionLevel: 'Q',
    color: { dark: '#161513', light: '#ffffff' },
  })).replace(/<\?xml[\s\S]*?\?>/i, '').replace(/<!DOCTYPE[^>]*>/i, '').trim();
  return { url, expires_at: code.expires_at, svg };
}
