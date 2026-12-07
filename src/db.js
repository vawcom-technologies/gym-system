// Database: SQLite via libSQL.
//  - Locally (no TURSO_DATABASE_URL): uses the file data/gym.db
//  - Online (Vercel): uses a free Turso database (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN)
import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import { today, daysBetween } from './dates.js';

const remoteUrl = process.env.TURSO_DATABASE_URL;
if (!remoteUrl && process.env.VERCEL)
  throw new Error('TURSO_DATABASE_URL is not set. Add it in Vercel → Settings → Environment Variables.');

let url = remoteUrl;
if (!url) {
  const file = process.env.DB_FILE || path.resolve('data/gym.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  url = 'file:' + file;
}
const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS members (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  phone          TEXT NOT NULL UNIQUE,
  email          TEXT,
  password_hash  TEXT NOT NULL,
  fee_amount     REAL NOT NULL DEFAULT 0,
  billing_months INTEGER NOT NULL DEFAULT 1,
  join_date      TEXT NOT NULL,
  next_due_date  TEXT NOT NULL,
  active         INTEGER NOT NULL DEFAULT 1,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id   INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  amount      REAL NOT NULL,
  paid_on     TEXT NOT NULL,
  period_from TEXT NOT NULL,
  period_to   TEXT NOT NULL,
  method      TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS attendance (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id     INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  check_in_date TEXT NOT NULL,
  check_in_time TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'member',
  UNIQUE (member_id, check_in_date)
);
CREATE TABLE IF NOT EXISTS reminders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id  INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  due_date   TEXT NOT NULL,
  stage      TEXT NOT NULL,
  channel    TEXT NOT NULL,
  status     TEXT NOT NULL,
  error      TEXT,
  sent_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  role       TEXT NOT NULL,
  member_id  INTEGER REFERENCES members(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS door_codes (
  token      TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(check_in_date);
CREATE INDEX IF NOT EXISTS idx_pay_member ON payments(member_id);
`;

// Creates tables once per server start (safe to run repeatedly).
let readyPromise;
export function ready() {
  readyPromise ??= (async () => {
    await client.executeMultiple(SCHEMA);
    await client.execute('ALTER TABLE members ADD COLUMN pin_code TEXT').catch((e) => {
      if (!/duplicate column/i.test(String(e.message))) throw e;
    });
  })().catch((e) => {
    readyPromise = undefined;
    throw e;
  });
  return readyPromise;
}

// Turns libSQL result rows into plain objects.
function toObjects(rs) {
  return rs.rows.map((row) => Object.fromEntries(rs.columns.map((c, i) => [c, row[i]])));
}

function wrap(exec) {
  const q = (sql, args) => exec.execute({ sql, args: args.map((a) => (a === undefined ? null : a)) });
  return {
    all: async (sql, ...args) => toObjects(await q(sql, args)),
    get: async (sql, ...args) => toObjects(await q(sql, args))[0],
    run: async (sql, ...args) => {
      const r = await q(sql, args);
      return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
    },
  };
}

export const db = wrap(client);

// Runs fn(db) inside a write transaction.
export async function tx(fn) {
  const t = await client.transaction('write');
  try {
    const result = await fn(wrap(t));
    await t.commit();
    return result;
  } catch (e) {
    await t.rollback().catch(() => {});
    throw e;
  } finally {
    t.close();
  }
}

export const SOON_DAYS = 3;

// Adds a computed fee status to a member row and drops the password hash.
export function withStatus(m) {
  if (!m) return m;
  const { password_hash, ...rest } = m;
  const days = daysBetween(today(), m.next_due_date);
  let fee_status;
  if (days < 0) fee_status = 'overdue';
  else if (days === 0) fee_status = 'due_today';
  else if (days <= SOON_DAYS) fee_status = 'due_soon';
  else fee_status = 'paid';
  return { ...rest, days_until_due: days, fee_status };
}
