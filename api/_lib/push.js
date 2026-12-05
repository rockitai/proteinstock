// Admin alerts: phone/desktop push notifications for new paid orders and new leads, and the "new since you last looked" counts
// shown next to Orders and Leads in the admin menu. VAPID keys are made once and kept in site_settings ('push_vapid').
import { q, one } from './db.js';

const wp = () => import('web-push').then((m) => m.default || m);   // loaded only when needed, so checkout/leads never depend on it
let ready = null;
const ensure = () => ready || (ready = q(`create table if not exists admin_push_subs (
    endpoint text primary key, email text not null, sub jsonb not null, device text,
    created_at timestamptz not null default now(), last_ok_at timestamptz)`).catch((e) => { ready = null; throw e; }));

let keys = null;
export async function vapid() {
  if (keys) return keys;
  let row = await one(`select value from site_settings where key = 'push_vapid'`);
  if (!row) {
    const k = (await wp()).generateVAPIDKeys();
    await q(`insert into site_settings (key, value) values ('push_vapid', $1::jsonb) on conflict (key) do nothing`, [JSON.stringify(k)]);
    row = await one(`select value from site_settings where key = 'push_vapid'`);
  }
  keys = row.value;
  return keys;
}

export async function subscribe(email, sub, device) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) { const e = new Error('bad_subscription'); e.bad = true; throw e; }
  await ensure();
  await q(`insert into admin_push_subs (endpoint, email, sub, device) values ($1, $2, $3::jsonb, $4)
    on conflict (endpoint) do update set email = $2, sub = $3::jsonb, device = $4`, [sub.endpoint, email, JSON.stringify(sub), String(device || '').slice(0, 120)]);
}
export async function unsubscribe(email, endpoint) {
  await ensure();
  await q('delete from admin_push_subs where endpoint = $1 and email = $2', [String(endpoint || ''), email]);
}
export async function devices(email) {
  await ensure();
  return q('select endpoint, device, created_at, last_ok_at from admin_push_subs where email = $1 order by created_at', [email]);
}

// Send to every admin device (or one admin's devices). Never throws, never waits more than a few seconds.
export async function notifyAdmins(msg, onlyEmail) {
  try {
    await ensure();
    const subs = await q(`select endpoint, sub from admin_push_subs where ($1::text is null or email = $1)
      and lower(email) in (select lower(email) from admins)`, [onlyEmail || null]);
    if (!subs.length) return { sent: 0 };
    const k = await vapid();
    const opts = { vapidDetails: { subject: 'mailto:info@proteinstock.co.il', publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 86400, urgency: 'high', timeout: 4000 };
    const body = JSON.stringify(msg);
    const webpush = await wp();
    let sent = 0;
    await Promise.race([
      Promise.allSettled(subs.map(async (s) => {
        try {
          await webpush.sendNotification(s.sub, body, opts);
          sent++;
          await q('update admin_push_subs set last_ok_at = now() where endpoint = $1', [s.endpoint]);
        } catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) await q('delete from admin_push_subs where endpoint = $1', [s.endpoint]);   // the phone turned it off
          else console.error('push failed', e.statusCode || '', e.body || e.message);
        }
      })),
      new Promise((r) => setTimeout(r, 6000)),
    ]);
    return { sent, devices: subs.length };
  } catch (e) { console.error('push', e); return { sent: 0, error: e.message }; }
}

const money = (n) => '₪' + Number(n || 0).toLocaleString('he-IL', { maximumFractionDigits: 2 });
const LEAD_SRC = { contact: 'צור קשר', 'business-wholesale': 'לעסקים', 'transaction-cancellation': 'ביטול עסקה' };

export async function notifyPaidOrder(number) {
  const o = await one('select number, customer_name, total from orders where number = $1', [number]).catch(() => null);
  if (!o) return;
  return notifyAdmins({ title: 'הזמנה חדשה ששולמה', body: `#${o.number} · ${o.customer_name || ''} · ${money(o.total)}`, url: '/admin#order=' + encodeURIComponent(o.number), tag: 'order-' + o.number, kind: 'orders' });
}
export async function notifyLead(p) {
  const src = LEAD_SRC[p?.source] || 'צור קשר';
  const who = [String(p?.name || '').trim().slice(0, 60), String(p?.phone || '').trim().slice(0, 20)].filter(Boolean).join(' · ');
  return notifyAdmins({ title: 'ליד חדש: ' + src, body: who || 'פנייה חדשה מהאתר', url: '/admin#leads', tag: 'lead-' + Date.now(), kind: 'leads' });
}

// "new since you last looked": paid orders and leads after this admin's last visit to each list
export async function badges(email) {
  const row = await one(`select value from site_settings where key = 'admin_seen'`);
  const seen = row?.value?.[email];
  if (!seen) { await markSeen(email, ['orders', 'leads']); return { orders: 0, leads: 0 }; }
  const r = await one(`select
      (select count(*)::int from orders where status = 'paid' and paid_at > $1::timestamptz) orders,
      (select count(*)::int from leads where created_at > $2::timestamptz) leads`, [seen.orders || 'now', seen.leads || 'now']);
  return { orders: r.orders, leads: r.leads };
}
export async function markSeen(email, what) {
  const now = new Date().toISOString();
  const patch = Object.fromEntries(what.filter((w) => w === 'orders' || w === 'leads').map((w) => [w, now]));
  await q(`insert into site_settings (key, value) values ('admin_seen', jsonb_build_object($1::text, $2::jsonb))
    on conflict (key) do update set value = site_settings.value || jsonb_build_object($1::text, coalesce(site_settings.value -> $1, '{}'::jsonb) || $2::jsonb), updated_at = now()`,
    [email, JSON.stringify(patch)]);
}
