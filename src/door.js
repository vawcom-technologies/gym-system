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

// One code is shared by every door screen. It stays the same and does not expire.
export async function currentDoorCode() {
  const live = await db.get(`SELECT token FROM door_codes ORDER BY expires_at DESC LIMIT 1`);
  if (live) return { token: live.token };
  const token = crypto.randomBytes(16).toString('base64url');
  await db.run(`INSERT INTO door_codes (token, expires_at) VALUES (?, ?)`, token, Number.MAX_SAFE_INTEGER);
  return { token };
}

export async function doorCodeValid(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return false;
  const current = await currentDoorCode();
  return current.token === token;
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
  return { url, svg };
}
