# Gym System

A simple gym management web app: members, fees, payment history, automatic fee reminders, and member self check-in.

## Run it

```bash
npm install
cp .env.example .env     # then edit .env (set ADMIN_PASSWORD, GYM_NAME, email settings)
npm start
```

Open http://localhost:3000

- **Admin**: switch to the "Admin" tab and log in with `ADMIN_USER` / `ADMIN_PASSWORD` from `.env`.
- **Members**: log in with their phone number and the PIN the admin set for them, then press **Check In**.

Requires Node.js 22.13 or newer. It uses Node's built-in SQLite, so there's no database to install. Data lives in `data/gym.db`; back up that file to back up everything.

## How fees work

- Each member has a **fee amount**, a **billing period** (1/3/6/12 months) and a **next due date**.
- Recording a payment covers N months **starting from the current due date** and moves the due date forward.
- Status: **Paid** · **Due soon** (≤3 days) · **Due today** · **Overdue**.
- "Undo" on a payment removes it and moves the due date back.

## Fee reminders

- Run daily at `REMINDER_CRON` (default 9:00 AM) and once at server start, to catch up on missed days.
- Each member gets at most one "before due" reminder (`REMINDER_DAYS_BEFORE` days early) and one "due" reminder per due date.
- Admins can also send a reminder manually from a member's page, or run all pending ones from the Reminders tab.
- Every reminder is logged with its result: sent, printed, skipped (no email) or failed.
- **Email setup:** fill in `SMTP_*` in `.env`. For Gmail, turn on 2-step verification, create an
  [App Password](https://myaccount.google.com/apppasswords), and use `smtp.gmail.com`, port `465`.
  If SMTP is not set up, reminders are printed in the server terminal instead.

## Attendance

- Members check in once per day from their phone. The front desk can also check a member in from the admin panel.
- Every check-in is stored with its date, time and source (self or front desk). Admins can view it by date range or per member.

## API (all JSON)

| Method | Path | Who |
|---|---|---|
| POST | `/api/login` `{role, username, password}` / `/api/logout` | all |
| GET | `/api/admin/dashboard` | admin |
| GET/POST | `/api/admin/members` (`?q=&status=`) | admin |
| GET/PUT/DELETE | `/api/admin/members/:id` | admin |
| POST | `/api/admin/members/:id/payments` `{amount, months, paid_on, method}` | admin |
| DELETE | `/api/admin/payments/:id` | admin |
| POST | `/api/admin/members/:id/checkin` · `/remind` | admin |
| GET | `/api/admin/attendance?from=&to=` | admin |
| GET | `/api/admin/reminders` · POST `/api/admin/reminders/run` | admin |
| GET | `/api/member/me` · POST `/api/member/checkin` | member |

## Deploy for free (Vercel + Turso)

The app runs on **Vercel** (free Hobby plan) with a free **Turso** database (online SQLite).
Fee reminders run once a day with **Vercel Cron** (`vercel.json`, `0 4 * * *` = 04:00 UTC = 9:00 AM Pakistan time).

1. **Database:** sign up at https://turso.tech, create a database, then copy its **URL** (`libsql://...`) and create an **auth token**.
2. **Deploy:** in this folder run `npx vercel` and follow the prompts (log in, accept the defaults).
3. **Settings:** in the Vercel dashboard go to Project → Settings → Environment Variables and add:
   `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `ADMIN_USER`, `ADMIN_PASSWORD`, `GYM_NAME`, `CURRENCY`,
   `GYM_TIMEZONE`, `CRON_SECRET`, `REMINDER_DAYS_BEFORE`, and the `SMTP_*` values if you want real emails.
4. **Go live:** run `npx vercel --prod`. Tables are created automatically on first use.

Notes:
- Locally, leave `TURSO_DATABASE_URL` empty and the app uses `data/gym.db` as before.
- `.vercelignore` keeps `.env` and the local database from being uploaded.
- Vercel's free Hobby plan is meant for personal, non-commercial use. A paying gym is technically commercial, so check that this is acceptable to you.
