// Database traffic alert: a daily cron (vercel.json) reads this month's network transfer from Neon and emails once per billing
// period when it passes the limit. Reading it does not wake the database compute.
// Env: NEON_API_KEY (a key limited to this project), USAGE_ALERT_EMAIL, optional USAGE_ALERT_GB (default 10).
import crypto from 'node:crypto';
import { q } from './db.js';
import { json } from './http.js';
import { sendEmail } from './mail.js';

const GB = 1e9;
const store = {
  // true only for the first caller with this key, so each alert goes out once
  async claim(key) {
    await q('create table if not exists usage_alerts (key text primary key, sent_at timestamptz not null default now())');
    return (await q('insert into usage_alerts (key) values ($1) on conflict do nothing returning key', [key])).length > 0;
  },
  release: (key) => q('delete from usage_alerts where key = $1', [key]),
};

async function once(db, key, mail, send) {
  if (!(await db.claim(key))) return false;
  try { await send(mail); return true; } catch (e) { await db.release(key); throw e; }   // not sent: the next run tries again
}

export async function checkUsage({ env = process.env, fetcher = fetch, db = store, send = sendEmail, now = new Date() } = {}) {
  const key = env.NEON_API_KEY, project = env.DATABASE_NEON_PROJECT_ID, to = env.USAGE_ALERT_EMAIL;
  if (!key || !project || !to) return { ok: false, error: 'not_configured' };
  const limit = Number(env.USAGE_ALERT_GB) || 10;
  const html = (t) => `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;white-space:pre-line">${t}</div>`;

  let p = null, why = '';
  try {
    const r = await fetcher(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(project)}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (r.ok) p = (await r.json()).project; else why = 'HTTP ' + r.status;
    if (r.ok && !Number.isFinite(p?.data_transfer_bytes)) { p = null; why = 'no data_transfer_bytes'; }
  } catch (e) { why = String(e?.message || e).slice(0, 100); }

  if (!p) {
    console.error('neon usage check failed:', why);
    // a revoked key must not silence the alert: say so, once a month (a passing outage, 5xx or timeout, is only logged)
    if (/^HTTP 4/.test(why) && why !== 'HTTP 429') {
      const t = `בדיקת התעבורה של בסיס הנתונים של פרוטאין סטוק נכשלה (${why}).\nכנראה שהמפתח NEON_API_KEY ב-Vercel לא תקף. עד שיוחלף לא יישלחו התראות.`;
      await once(db, 'error-' + now.toISOString().slice(0, 7), { to, subject: 'פרוטאין סטוק: בדיקת התעבורה של Neon לא עובדת', text: t, html: html(t) }, send);
    }
    return { ok: false, error: 'neon_unavailable' };
  }

  const used = p.data_transfer_bytes / GB;
  console.log(`neon usage: ${used.toFixed(2)} GB of ${limit} GB`);
  if (used < limit) return { ok: true, over: false, sent: false };
  const period = String(p.consumption_period_start || now.toISOString()).slice(0, 10);
  const t = `בסיס הנתונים של פרוטאין סטוק עבר ${limit}GB של תעבורה בתקופת החיוב הנוכחית.\nנוצלו עד עכשיו: ${used.toFixed(1)}GB (התקופה התחילה ב-${period}).\n\nפירוט: https://console.neon.tech/app/projects/${project}`;
  const sent = await once(db, `transfer-${limit}-${period}`, { to, subject: `פרוטאין סטוק: התעבורה ב-Neon הגיעה ל-${used.toFixed(1)}GB`, text: t, html: html(t) }, send);
  return { ok: true, over: true, sent };
}

export async function neonUsage(req, res) {
  // Vercel Cron sends the CRON_SECRET when it is set; without it a run is harmless (reads a number, one email per period at most)
  const want = process.env.CRON_SECRET, got = String(req.headers.authorization || '');
  if (want && (got.length !== want.length + 7 || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from('Bearer ' + want)))) return json(res, { error: 'unauthorized' }, 401);
  return json(res, await checkUsage());
}
