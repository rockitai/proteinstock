// Product reviews with stars (1-5). Only a customer whose email has a paid order containing the product may write one:
// signed in (ps_cust cookie, /api/auth scope "customer"), or through the signed link in the "rate your purchase" email
// (token = email + product, review rights only, no account sign-in). One review per customer per product (sending again edits it).
// Served by api/ops.js at /api/reviews.
//   POST {action:'list', product_id, token?}   -> { reviews, avg, count, me }   public; me says whether this visitor may write
//   POST {action:'summary'}                    -> { "<product_id>": [avg, count] } public; stars on product cards
//   POST {action:'submit', product_id, rating, name, text, token?}            buyer only
//   POST {action:'moderate', id, hidden}                                       admin (hide / show from the product page)
//   POST {action:'admin_list' | 'admin_update' | 'admin_delete' | 'invites_get' | 'invites_set' | 'invites_preview' | 'invites_test' | 'invites_run'}  admin screen
//   GET  ?cron=invites   daily (vercel.json crons): emails buyers N days (default 10) after payment, with a thank-you coupon, once per order, only when turned on
//   GET  ?stop=<token>   "don't send me these" link in the email
import crypto from 'node:crypto';
import { q, one } from './db.js';
import { json, readJson, origin } from './http.js';
import { adminEmail, customerEmail, signToken, readToken } from './auth.js';
import { sendEmail } from './mail.js';

let ready = null;
export const ensure = () => ready || (ready = q(`create table if not exists product_reviews (
    id bigint generated always as identity primary key,
    product_id text not null,
    email text not null,
    order_id uuid,
    display_name text not null check (char_length(display_name) between 2 and 30),
    rating smallint not null check (rating between 1 and 5),
    body text not null check (char_length(body) between 5 and 1000),
    hidden boolean not null default false,
    hidden_by text,
    hidden_at timestamptz,
    admin_edited_by text,
    created_at timestamptz not null default now(),
    updated_at timestamptz,
    unique (product_id, email))`)
  .then(() => q('create index if not exists product_reviews_product on product_reviews (product_id) where not hidden'))
  .then(() => q(`create table if not exists review_invites (
    order_id uuid primary key, email text not null, products text[] not null default '{}', sent_at timestamptz not null default now(),
    ok boolean not null, note text)`))
  .then(() => q(`create table if not exists review_optouts (email text primary key, at timestamptz not null default now())`))
  .then(() => q(`create table if not exists review_delivered (order_id uuid primary key, seen_at timestamptz not null default now())`))
  .catch((e) => { ready = null; throw e; }));

const err = (res, code, message, status = 400) => json(res, { error: { code, message } }, status);
const SITE = (req) => (process.env.SITE_URL || origin(req) || 'https://proteinstock.co.il').replace(/\/$/, '');
const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Plain text only: no HTML tags, no control characters, no links (spam); pages still escape it when they show it.
export function clean(s, max, multiline) {
  let t = String(s ?? '').normalize('NFC')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')   // control + bidi-override characters
    .replace(/\r\n?/g, '\n');
  t = multiline ? t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n') : t.replace(/\s+/g, ' ');
  return t.trim().slice(0, max);
}
const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|co\.il|net|org|io|ly|me)\b)/i;
function checkFields(rating, name, text) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return ['bad_rating', 'נא לבחור דירוג בין 1 ל-5 כוכבים'];
  if (name.length < 2) return ['bad_name', 'נא לכתוב שם לתצוגה (2-30 תווים)'];
  if (text.length < 5) return ['bad_text', 'נא לכתוב כמה מילים על המוצר (לפחות 5 תווים)'];
  if (LINK.test(text) || LINK.test(name)) return ['no_links', 'אי אפשר לכלול קישורים בביקורת'];
  return null;
}

// a paid order of this email that contains the product (refunded / cancelled orders don't count)
const boughtSql = `select o.id, o.customer_name from orders o join order_items i on i.order_id = o.id
  where lower(o.email) = $1 and i.product_id = $2 and o.status = 'paid' order by o.created_at desc limit 1`;

// who is writing: the customer cookie, or the email link's token for exactly this product
function writer(req, b, pid) {
  const t = b.token ? readToken(b.token) : null;
  if (t && t.k === 'rv' && t.p === pid && t.e) return String(t.e).toLowerCase();
  return customerEmail(req);
}

const pub = (r, admin) => ({
  id: r.id, rating: r.rating, name: r.display_name, text: r.body, date: r.created_at, edited: !!r.updated_at, verified: true,
  ...(admin ? { hidden: r.hidden } : {}),
});

async function list(req, res, b) {
  const pid = clean(b.product_id, 80);
  if (!pid) return err(res, 'bad_product', 'חסר מוצר');
  const [cust, admin] = [writer(req, b, pid), await adminEmail(req).catch(() => null)];
  const rows = await q(`select id, rating, display_name, body, created_at, updated_at, hidden from product_reviews
    where product_id = $1 ${admin ? '' : 'and not hidden'} order by created_at desc limit 200`, [pid]);
  const shown = rows.filter((r) => !r.hidden);
  const avg = shown.length ? Math.round((shown.reduce((s, r) => s + r.rating, 0) / shown.length) * 10) / 10 : 0;
  const me = { signed_in: !!cust, can_review: false, admin: !!admin };
  if (cust) {
    const [o, mine] = await Promise.all([one(boughtSql, [cust, pid]), one('select rating, display_name, body, hidden from product_reviews where product_id = $1 and email = $2', [pid, cust])]);
    me.can_review = !!o;
    if (o) me.name_hint = clean(String(o.customer_name || '').split(/\s+/)[0], 30);
    if (mine) me.mine = { rating: mine.rating, name: mine.display_name, text: mine.body, hidden: mine.hidden };
  }
  return json(res, { reviews: rows.map((r) => pub(r, admin)), avg, count: shown.length, me });
}

async function summary(req, res) {
  const rows = await q(`select product_id, round(avg(rating)::numeric, 1) avg, count(*)::int n from product_reviews where not hidden group by product_id`);
  const out = {};
  rows.forEach((r) => { out[r.product_id] = [Number(r.avg), r.n]; });
  return json(res, out);
}

async function submit(req, res, b) {
  const pid = clean(b.product_id, 80);
  if (!pid) return err(res, 'bad_product', 'חסר מוצר');
  const email = writer(req, b, pid);
  if (!email) return err(res, 'not_signed_in', 'צריך להתחבר לחשבון כדי לכתוב ביקורת', 401);
  const rating = Number(b.rating), name = clean(b.name, 30), text = clean(b.text, 1000, true);
  const bad = checkFields(rating, name, text);
  if (bad) return err(res, bad[0], bad[1]);
  const o = await one(boughtSql, [email, pid]);
  if (!o) return err(res, 'not_buyer', 'רק לקוחות שרכשו את המוצר יכולים לכתוב ביקורת', 403);
  const prev = await one('select updated_at, created_at from product_reviews where product_id = $1 and email = $2', [pid, email]);
  if (prev && Date.now() - new Date(prev.updated_at || prev.created_at).getTime() < 20000) return err(res, 'too_fast', 'רגע… נסו שוב בעוד כמה שניות', 429);
  // one review per customer per product: sending again edits it (a hidden review stays hidden)
  const row = await one(`insert into product_reviews (product_id, email, order_id, display_name, rating, body) values ($1, $2, $3, $4, $5, $6)
    on conflict (product_id, email) do update set display_name = excluded.display_name, rating = excluded.rating, body = excluded.body, updated_at = now(), admin_edited_by = null
    returning id, rating, display_name, body, created_at, updated_at, hidden, (xmax <> 0) as edited`, [pid, email, o.id, name, rating, text]);
  return json(res, { ok: true, edited: row.edited, review: pub(row) });
}

/* ---------------- admin ---------------- */
const log = (admin, detail) => q(`insert into admin_log (admin_email, kind, detail) values ($1, 'change', $2::jsonb)`, [admin, JSON.stringify(detail)]).catch((e) => console.error(e));

async function moderate(req, res, b, admin) {
  const id = Number(b.id), hidden = b.hidden !== false;
  if (!Number.isInteger(id) || id < 1) return err(res, 'bad_id', 'bad id');
  const row = await one(`update product_reviews set hidden = $2, hidden_by = case when $2 then $3 else null end, hidden_at = case when $2 then now() else null end
    where id = $1 returning id, product_id, hidden`, [id, hidden, admin]);
  if (!row) return err(res, 'not_found', 'הביקורת לא נמצאה', 404);
  await log(admin, { what: hidden ? 'review_hidden' : 'review_shown', review: id, product: row.product_id });
  return json(res, { ok: true, id: row.id, hidden: row.hidden });
}

async function adminList(req, res) {
  const rows = await q(`select r.id, r.product_id, p.title product_title, r.email, o.number order_number, r.display_name, r.rating, r.body, r.hidden,
      r.hidden_by, r.admin_edited_by, r.created_at, r.updated_at
    from product_reviews r left join products p on p.id = r.product_id left join orders o on o.id = r.order_id
    order by r.created_at desc limit 2000`);
  const inv = await one(`select count(*)::int sent, (count(*) filter (where sent_at > now() - interval '30 days'))::int sent30 from review_invites where ok`);
  return json(res, { reviews: rows, invites: inv });
}

async function adminUpdate(req, res, b, admin) {
  const id = Number(b.id);
  if (!Number.isInteger(id) || id < 1) return err(res, 'bad_id', 'bad id');
  const cur = await one('select rating, display_name, body, hidden from product_reviews where id = $1', [id]);
  if (!cur) return err(res, 'not_found', 'הביקורת לא נמצאה', 404);
  const rating = b.rating != null ? Number(b.rating) : cur.rating;
  const name = b.name != null ? clean(b.name, 30) : cur.display_name;
  const text = b.text != null ? clean(b.text, 1000, true) : cur.body;
  const hidden = b.hidden != null ? !!b.hidden : cur.hidden;
  const bad = checkFields(rating, name, text);
  if (bad) return err(res, bad[0], bad[1]);
  const changedText = rating !== cur.rating || name !== cur.display_name || text !== cur.body;
  const row = await one(`update product_reviews set rating = $2, display_name = $3, body = $4,
      admin_edited_by = case when $6 then $5 else admin_edited_by end,
      hidden = $7, hidden_by = case when $7 then coalesce(hidden_by, $5) else null end, hidden_at = case when $7 then coalesce(hidden_at, now()) else null end
    where id = $1 returning id, product_id, rating, display_name, body, hidden, admin_edited_by`, [id, rating, name, text, admin, changedText, hidden]);
  await log(admin, { what: 'review_edited', review: id, product: row.product_id, before: { rating: cur.rating, name: cur.display_name, text: cur.body, hidden: cur.hidden }, after: { rating, name, text, hidden } });
  return json(res, { ok: true, review: row });
}

async function adminDelete(req, res, b, admin) {
  const id = Number(b.id);
  if (!Number.isInteger(id) || id < 1) return err(res, 'bad_id', 'bad id');
  const row = await one('delete from product_reviews where id = $1 returning id, product_id, email, rating, display_name, body', [id]);
  if (!row) return err(res, 'not_found', 'הביקורת לא נמצאה', 404);
  await log(admin, { what: 'review_deleted', review: id, product: row.product_id, copy: { email: row.email, rating: row.rating, name: row.display_name, text: row.body } });
  return json(res, { ok: true });
}

/* ---------------- "rate your purchase" emails ---------------- */
// site_settings 'review_invites': { enabled, days (after payment), page, enabled_at, coupon_pct, coupon_days (valid from the day the email is sent), google_url }
// off until an admin turns it on; only orders paid after enabled_at.
// The coupon is a thank-you for the order and goes to every customer emailed, whether or not they write a review:
// Google does not allow rewards for reviews, so it must never be conditional on one.
const INV_DEFAULT = { enabled: false, days: 10, page: 'product', coupon_pct: 20, coupon_days: 30,
  google_url: 'https://search.google.com/local/writereview?placeid=ChIJMaKqRho1HRURsdIcS0Nb1oI' };   // Google Maps listing "פרוטאין סטוק"
async function invCfg() {
  const r = await one(`select value from site_settings where key = 'review_invites'`);
  return { ...INV_DEFAULT, ...(r?.value || {}) };
}

const heDate = (d) => new Date(d).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric' });

export function inviteEmail({ site, name, products, stopUrl, coupon, googleUrl }) {
  const first = clean(String(name || '').split(/\s+/)[0], 30);
  const hi = first ? `היי ${first},` : 'היי,';
  const subject = coupon ? `תודה על ההזמנה! ${coupon.pct}% הנחה להזמנה הבאה שלך 🎁` : 'איך היה? נשמח לדירוג שלך על מה שהזמנת ⭐';
  const lines = products.map((p) => `• ${p.title}\n  לדירוג: ${p.url}`).join('\n');
  const couponText = coupon ? `\n\nמתנה קטנה כתודה על ההזמנה: ${coupon.pct}% הנחה להזמנה הבאה שלך באתר.\nקוד הקופון: ${coupon.code}\nבתוקף עד ${heDate(coupon.until)}, לשימוש אחד.` : '';
  const googleText = googleUrl ? `\n\nונשמח מאוד גם לביקורת עלינו בגוגל, זה עוזר לעסק קטן כמו שלנו:\n${googleUrl}` : '';
  const text = `${hi}\n\nתודה שקנית בפרוטאין סטוק! מקווים שההזמנה הגיעה בשלום ושנהנית ממנה. נשמח לשמוע מה דעתך!${couponText}\n\nדירוג קצר (1-5 כוכבים ומשפט או שניים) עוזר ללקוחות אחרים לבחור, ועוזר לנו להביא עוד ממה שאתם אוהבים.\n\n${lines}\n\nזה לוקח פחות מדקה ולא צריך סיסמה: הקישור מזהה אותך כרוכש/ת של המוצר.\nהביקורת תופיע באתר עם השם שתבחר/י והתווית "רוכש מאומת".${googleText}\n\nתודה,\nצוות פרוטאין סטוק\n${site}\n\nלא רוצה לקבל בקשות דירוג? ${stopUrl}`;
  const couponHtml = coupon ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 16px"><tr><td style="background:#fff0f7;border:2px dashed #ff2d87;border-radius:14px;padding:16px;text-align:center">
      <p style="font-size:15px;color:#102031;margin:0 0 6px;font-weight:700">🎁 מתנה קטנה כתודה על ההזמנה: ${coupon.pct}% הנחה להזמנה הבאה</p>
      <p style="font-size:24px;letter-spacing:2px;color:#ff2d87;font-weight:800;margin:0 0 6px;direction:ltr">${escH(coupon.code)}</p>
      <p style="font-size:13px;color:#43576a;margin:0">בתוקף עד ${heDate(coupon.until)}, לשימוש אחד. מזינים את הקוד בקופה.</p>
    </td></tr></table>` : '';
  const googleHtml = googleUrl ? `<p style="font-size:15px;color:#102031;line-height:1.6;margin:18px 0 8px">ונשמח מאוד גם לביקורת עלינו בגוגל, זה עוזר לעסק קטן כמו שלנו:</p>
    <a href="${escH(googleUrl)}" style="display:inline-block;background:#fff;color:#102031;border:2px solid #102031;text-decoration:none;font-weight:700;border-radius:99px;padding:9px 18px;font-size:14px">לכתיבת ביקורת בגוגל</a>` : '';
  const cards = products.map((p) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e6ecf1">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="76" valign="middle">${p.img ? `<img src="${escH(p.img)}" alt="" width="64" height="64" style="display:block;border-radius:10px;object-fit:cover;background:#f2f6f9">` : ''}</td>
        <td valign="middle" style="font-size:15px;color:#102031;padding:0 10px">${escH(p.title)}</td>
        <td width="150" valign="middle" align="left"><a href="${escH(p.url)}" style="display:inline-block;white-space:nowrap;background:#ff2d87;color:#fff;text-decoration:none;font-weight:700;border-radius:99px;padding:10px 16px;font-size:14px">⭐ לדירוג המוצר</a></td>
      </tr></table></td></tr>`).join('');
  const html = `<div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;background:#f4f7fa;padding:24px 12px">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px" cellpadding="0" cellspacing="0"><tr><td style="text-align:right;padding:24px">
    <img src="${site}/img/email-logo.png" alt="פרוטאין סטוק" width="180" height="51" style="display:block;width:180px;height:51px;border:0;margin:0 0 18px">
    <p style="font-size:17px;color:#102031;margin:0 0 10px;font-weight:700">${escH(hi)}</p>
    <p style="font-size:15px;color:#102031;line-height:1.6;margin:0 0 8px">תודה שקנית בפרוטאין סטוק! מקווים שההזמנה הגיעה בשלום ושנהנית ממנה. נשמח לשמוע מה דעתך!</p>
    ${couponHtml}
    <p style="font-size:15px;color:#43576a;line-height:1.6;margin:0 0 14px">דירוג קצר (1 עד 5 כוכבים ומשפט או שניים) עוזר ללקוחות אחרים לבחור, ועוזר לנו להביא עוד ממה שאתם אוהבים.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${cards}</table>
    <p style="font-size:13px;color:#43576a;line-height:1.6;margin:16px 0 0">זה לוקח פחות מדקה ולא צריך סיסמה: הקישור מזהה אותך כרוכש/ת של המוצר. הביקורת תופיע באתר עם השם שתבחר/י והתווית "רוכש מאומת".</p>
    ${googleHtml}
    <p style="font-size:15px;color:#102031;margin:18px 0 0">תודה,<br>צוות פרוטאין סטוק</p>
  </td></tr></table>
  <p style="text-align:center;font-size:12px;color:#8a9aab;margin:14px 0 0">קיבלת את המייל כי הזמנת באתר <a href="${site}" style="color:#8a9aab">proteinstock.co.il</a> ·
    <a href="${escH(stopUrl)}" style="color:#8a9aab">לא לשלוח לי יותר בקשות דירוג</a></p></div>`;
  return { subject, text, html };
}

const imgUrl = (site, p) => { const u = p.image || (p.images || [])[0] || ''; return !u ? '' : /^https?:\/\//.test(u) ? u : `${site}/${u.replace(/^\//, '')}`; };
const productUrl = (site, page, pid, token) => `${site}/product?id=${encodeURIComponent(pid)}&rv=${encodeURIComponent(token)}#reviews`;

// the products of one order that this customer has not reviewed yet (and that are still on the site), at most 4
const inviteItems = (orderId, email) => q(`select distinct on (p.id) p.id, p.title, p.image, p.images from order_items i join products p on p.id = i.product_id
    where i.order_id = $1 and not p.hidden and not exists (select 1 from product_reviews r where r.product_id = p.id and r.email = $2)
    order by p.id limit 4`, [orderId, email]);
function buildInvite(site, cfg, email, name, items, coupon) {
  const products = items.map((p) => ({ title: p.title, img: imgUrl(site, p), url: productUrl(site, cfg.page, p.id, signToken({ k: 'rv', e: email, p: p.id }, 45)) }));
  const stopUrl = `${site}/api/reviews?stop=${encodeURIComponent(signToken({ k: 'stop', e: email }, 400))}`;
  const googleUrl = /^https:\/\/[^\s"'<>]+$/.test(cfg.google_url || '') ? cfg.google_url : '';
  return inviteEmail({ site, name, products, stopUrl, coupon, googleUrl });
}
// customers' replies to the thank-you email go to the shop's main inbox
const REPLY_TO = 'info@proteinstock.co.il';
const couponPct = (cfg) => Math.max(0, Math.min(40, Math.round(Number(cfg.coupon_pct) || 0)));
const couponDays = (cfg) => Math.max(7, Math.min(365, Math.round(Number(cfg.coupon_days) || 30)));
// valid `coupon_days` days from the day the email goes out
const couponUntil = (cfg) => new Date(Date.now() + couponDays(cfg) * 864e5);
// a personal single-use code, e.g. TODA-7KQ3MX (no 0/O/1/I so it is easy to type)
async function makeCoupon(cfg, email, paidAt) {
  const pct = couponPct(cfg);
  if (!pct) return null;
  const until = couponUntil(cfg);
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 5; i++) {
    const code = 'TODA-' + Array.from(crypto.randomBytes(6), (b) => abc[b % abc.length]).join('');
    const r = await one(`insert into coupons (code, type, value, applies_to, max_uses, starts_at, ends_at, active, description)
      values ($1, 'percentage', $2, 'all', 1, now(), $3, true, $4) on conflict (code) do nothing returning code`,
      [code, pct, until.toISOString(), `תודה על ההזמנה (מייל דירוג) - ${email}`]);
    if (r) return { code, pct, until };
  }
  throw new Error('coupon code collision');
}
const dropCoupon = (c) => c && q('delete from coupons where code = $1 and uses_count = 0', [c.code]).catch((e) => console.error(e));

// Delivery signal from the shipping system (PATCH /api/v1/orders/<number> {"delivered_at"}). Stored for reference only:
// the email now goes `days` days after payment (Isgav's API does not report every delivery).
export async function markDelivered(orderId, at) {
  await ensure();
  const t = Date.parse(at);
  const when = Number.isFinite(t) && t <= Date.now() + 864e5 && t > Date.now() - 90 * 864e5 ? new Date(t).toISOString() : new Date().toISOString();
  await q('insert into review_delivered (order_id, seen_at) values ($1, $2) on conflict (order_id) do nothing', [orderId, when]);
  return when;
}
export async function runInvites(site, { limit = 40 } = {}) {
  const cfg = await invCfg();
  if (!cfg.enabled) return { enabled: false, sent: 0 };
  const since = cfg.enabled_at || new Date().toISOString();
  // paid (not refunded / cancelled) orders, `days` days after payment, each once, not later than 14 days past due
  const due = await q(`select o.id, lower(o.email) email, o.customer_name, o.paid_at from orders o
    where o.status = 'paid' and coalesce(o.fulfillment, '') <> 'cancelled' and o.email ~ '@' and o.paid_at >= $2::timestamptz
      and o.paid_at <= now() - make_interval(days => $1) and o.paid_at > now() - make_interval(days => $1 + 14)
      and not exists (select 1 from review_invites v where v.order_id = o.id)
    order by o.paid_at limit $3`, [Math.max(1, Math.min(30, Number(cfg.days) || 10)), since, limit]);
  // one email per customer per run, with the products of all their due orders
  const byEmail = new Map();
  for (const o of due) { if (!byEmail.has(o.email)) byEmail.set(o.email, []); byEmail.get(o.email).push(o); }
  let sent = 0, skipped = 0, failed = 0;
  for (const [email, orders] of byEmail) {
    const mark = (ok, note, products = []) => Promise.all(orders.map((o) => q(`insert into review_invites (order_id, email, products, ok, note) values ($1, $2, $3, $4, $5) on conflict do nothing`, [o.id, email, products, ok, note])));
    if (await one('select 1 from review_optouts where email = $1', [email])) { await mark(false, 'opted_out'); skipped++; continue; }
    if (await one(`select 1 from review_invites where email = $1 and ok and sent_at > now() - interval '14 days'`, [email])) { await mark(false, 'recently_invited'); skipped++; continue; }
    const seen = new Set(), items = [];
    for (const o of orders) for (const p of await inviteItems(o.id, email)) if (!seen.has(p.id) && items.length < 4) { seen.add(p.id); items.push(p); }
    if (!items.length) { await mark(false, 'nothing_to_review'); skipped++; continue; }
    // a failed send is not recorded (and its coupon is removed), so the next daily run tries again inside the 14-day window
    let coupon = null;
    try {
      coupon = await makeCoupon(cfg, email, orders[orders.length - 1].paid_at);
      const m = buildInvite(site, cfg, email, orders[orders.length - 1].customer_name, items, coupon);
      await sendEmail({ to: email, ...m, replyTo: REPLY_TO });
      await mark(true, coupon ? 'coupon ' + coupon.code : null, items.map((p) => p.id)); sent++;
    } catch (e) { console.error('review invite', e); await dropCoupon(coupon); failed++; }
  }
  return { enabled: true, due: due.length, sent, skipped, failed };
}

async function invitesGet(req, res) {
  const cfg = await invCfg();
  const last = await q(`select v.sent_at, v.email, o.number, v.ok, v.note, v.products from review_invites v left join orders o on o.id = v.order_id order by v.sent_at desc limit 30`);
  return json(res, { settings: cfg, last });
}
async function invitesSet(req, res, b, admin) {
  const cur = await invCfg();
  const g = String(b.google_url ?? cur.google_url ?? '').trim();
  if (g && !/^https:\/\/[^\s"'<>]+$/.test(g)) return err(res, 'bad_google_url', 'קישור הביקורת בגוגל צריך להתחיל ב-https://');
  const next = { ...cur, enabled: !!b.enabled, days: Math.max(1, Math.min(30, Math.round(Number(b.days) || cur.days))), page: 'product',
    coupon_pct: couponPct({ coupon_pct: b.coupon_pct ?? cur.coupon_pct }), coupon_days: couponDays({ coupon_days: b.coupon_days ?? cur.coupon_days }), google_url: g.slice(0, 500) };
  if (next.enabled && !cur.enabled) next.enabled_at = new Date().toISOString();   // never email orders paid before the switch was turned on
  await q(`insert into site_settings (key, value) values ('review_invites', $1::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(next)]);
  await log(admin, { what: 'review_invites_settings', before: cur, after: next });
  return json(res, { ok: true, settings: next });
}
// a sample built from the latest paid order (its links work only for that buyer) - shown in the admin screen, or sent to the admin
async function sampleInvite(site) {
  const cfg = await invCfg();
  const o = await one(`select o.id, lower(o.email) email, o.customer_name, o.paid_at from orders o where o.status = 'paid' and o.email ~ '@' order by o.paid_at desc nulls last limit 1`);
  let items = o ? await q(`select distinct on (p.id) p.id, p.title, p.image, p.images from order_items i join products p on p.id = i.product_id where i.order_id = $1 order by p.id limit 4`, [o.id]) : [];
  if (!items.length) items = await q(`select id, title, image, images from products where not hidden order by updated_at desc limit 2`);
  // the sample shows a made-up code; real codes are created only when a real email goes out
  const pct = couponPct(cfg);
  const coupon = pct ? { code: 'TODA-XXXXXX', pct, until: couponUntil(cfg) } : null;
  return buildInvite(site, cfg, o?.email || 'sample@example.com', o?.customer_name || 'דנה', items, coupon);
}
const invitesPreview = async (req, res) => json(res, await sampleInvite(SITE(req)));
async function invitesTest(req, res, b, admin) {
  const m = await sampleInvite(SITE(req));
  await sendEmail({ to: admin, subject: '[בדיקה] ' + m.subject, text: m.text, html: m.html, replyTo: REPLY_TO });
  return json(res, { ok: true, to: admin });
}
const invitesRun = async (req, res) => json(res, await runInvites(SITE(req)));

/* ---------------- entry ---------------- */
const PUBLIC = { list, summary, submit };
const ADMIN = { moderate, admin_list: adminList, admin_update: adminUpdate, admin_delete: adminDelete,
  invites_get: invitesGet, invites_set: invitesSet, invites_preview: invitesPreview, invites_test: invitesTest, invites_run: invitesRun };

const page = (res, title, msg) => {
  res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escH(title)}</title>
<body style="font-family:Arial,sans-serif;text-align:center;padding:60px 16px;color:#102031"><h1 style="font-size:22px">${escH(title)}</h1><p>${escH(msg)}</p><p><a href="/" style="color:#086bbf">לאתר פרוטאין סטוק</a></p></body></html>`);
};

export async function reviews(req, res) {
  await ensure();
  if (req.method === 'GET') {
    const sp = new URL(req.url, 'http://x').searchParams;
    if (sp.get('stop')) {
      const t = readToken(sp.get('stop'));
      if (!t || t.k !== 'stop' || !t.e) return page(res, 'הקישור לא תקין', 'אפשר לכתוב לנו ונסיר אותך ידנית.');
      await q('insert into review_optouts (email) values ($1) on conflict do nothing', [String(t.e).toLowerCase()]);
      return page(res, 'הוסרת מרשימת בקשות הדירוג', 'לא נשלח לך יותר מיילים שמבקשים לדרג מוצרים.');
    }
    if (sp.get('cron') === 'invites') {
      // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set; without it a run is harmless (each order once, only when turned on)
      const want = process.env.CRON_SECRET, got = String(req.headers.authorization || '');
      if (want && (got.length !== want.length + 7 || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from('Bearer ' + want)))) return json(res, { error: 'unauthorized' }, 401);
      return json(res, await runInvites(SITE(req)));
    }
    return json(res, { error: 'not_found' }, 404);
  }
  const b = await readJson(req, 20000);
  if (PUBLIC[b.action]) return PUBLIC[b.action](req, res, b);
  if (ADMIN[b.action]) {
    const admin = await adminEmail(req);
    if (!admin) return err(res, 'unauthorized', 'רק מנהלים', 401);
    return ADMIN[b.action](req, res, b, admin);
  }
  return err(res, 'bad_action', 'bad action');
}
