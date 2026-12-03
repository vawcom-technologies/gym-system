// All dates are 'YYYY-MM-DD' strings in the gym's time zone (GYM_TIMEZONE, e.g. "Asia/Karachi").
// Hosting servers run on UTC, so we never rely on the server's own clock zone.
const pad = (n) => String(n).padStart(2, '0');

function nowParts() {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.GYM_TIMEZONE || undefined,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(f.formatToParts(new Date()).map((p) => [p.type, p.value]));
}

export function today() {
  const p = nowParts();
  return `${p.year}-${p.month}-${p.day}`;
}
export function nowTime() {
  const p = nowParts();
  return `${p.hour}:${p.minute}:${p.second}`;
}
export function nowStamp() {
  return `${today()} ${nowTime()}`;
}

// Pure calendar maths, done in UTC so DST never shifts a day.
export function parse(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function fmt(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s)) && fmt(parse(s)) === s;
}
export function addDays(s, n) {
  const d = parse(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
// Adds months, clamping to the last day of the month (Jan 31 + 1 month = Feb 28/29)
export function addMonths(s, n) {
  const d = parse(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fmt(d);
}
export function daysBetween(from, to) {
  return Math.round((parse(to) - parse(from)) / 86400000);
}
