// Meta Conversions API: every paid order is sent to Meta from the server, so a purchase is counted even when the
// customer did not allow marketing cookies (then the browser pixel holds its events and Meta never sees the sale).
// Owner's choice (23.12.2026), privacy:
//   - customer allowed marketing cookies: amount + products + IP, browser, ad click id (fbc), _fbp cookie, and hashed
//     (SHA-256) email, phone, first/last name, country;
//   - customer did not: only amount + products + IP, browser and the ad click id (fbc). No email, phone or name.
// The event_id is 'purchase.<order number>', the same as the browser pixel's, so Meta counts a purchase once.
// The token (Events Manager → the pixel → Settings → Conversions API → Generate access token) is saved by the owner in
// admin → "פרסום" → "חיבורים והגדרות" and kept in integrations (key 'ads', field capi_token). It is never sent back to the browser.
// The order keeps what checkout collected in orders.meta_capi { mc, fbc, fbp, ip, ua, url } and the send result in
// orders.meta_capi.sent / .err. Sending never holds up or fails a payment.
import crypto from 'node:crypto';
import { q, one } from './db.js';

export const PIXEL = '1120769657458456';
const API = 'https://graph.facebook.com/v24.0';

let col;
export const ensureCapiCol = () => col || (col = q('alter table orders add column if not exists meta_capi jsonb').catch((e) => { col = null; throw e; }));

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// checkout's { mc, fbc, fbp, url } + the request's IP and browser → what is kept on the order
export function capiFromCheckout(m, ip, ua) {
  const o = m && typeof m === 'object' ? m : {};
  const fbc = /^fb\.1\.\d{10,14}\.[\w-]{10,500}$/.test(o.fbc || '') ? o.fbc : undefined;
  const mc = o.mc === true;
  const fbp = mc && /^fb\.1\.\d{10,14}\.\d{5,25}$/.test(o.fbp || '') ? o.fbp : undefined;   // the _fbp cookie exists only after consent
  const url = /^https:\/\/(www\.)?proteinstock\.co\.il\//.test(o.url || '') ? str(o.url, 300) : undefined;
  const out = { mc, fbc, fbp, url, ip: ip && ip !== 'unknown' ? str(ip, 60) : undefined, ua: str(ua, 400) || undefined };
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return out;
}

const hash = (v) => (v ? crypto.createHash('sha256').update(v).digest('hex') : undefined);
const normPhone = (p) => {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '972' + d.slice(1);
  return d.length >= 9 ? d : '';
};
const normName = (s) => String(s || '').trim().toLowerCase().replace(/[\s.'"-]+/g, ' ').trim();

export async function getCapiToken() {
  try { return (await one(`select value->>'capi_token' t from integrations where key = 'ads'`))?.t || ''; } catch (e) { return ''; }
}

// the event Meta gets for one paid order (exported for the check below and for tests)
export function buildEvent(o, items) {
  const m = o.meta_capi || {};
  const user = { client_ip_address: m.ip, client_user_agent: m.ua, fbc: m.fbc };
  if (m.mc) {
    const [fn, ...ln] = normName(o.customer_name).split(' ');
    Object.assign(user, { fbp: m.fbp, em: hash(String(o.email || '').trim().toLowerCase()), ph: hash(normPhone(o.phone)),
      fn: hash(fn), ln: hash(ln.join(' ')), country: hash('il'), external_id: hash(o.number) });
  }
  Object.keys(user).forEach((k) => !user[k] && delete user[k]);
  const t = Math.floor(Date.parse(o.paid_at || o.created_at) / 1000) || Math.floor(Date.now() / 1000);
  return {
    event_name: 'Purchase', event_time: Math.min(t, Math.floor(Date.now() / 1000)), event_id: 'purchase.' + o.number,
    action_source: 'website', event_source_url: m.url || 'https://proteinstock.co.il/order-success.html', user_data: user,
    custom_data: { currency: o.currency || 'ILS', value: Number(o.total) || 0, order_id: o.number, content_type: 'product',
      content_ids: items.map((l) => l.product_id), contents: items.map((l) => ({ id: l.product_id, quantity: l.qty, item_price: Number(l.unit_price) })),
      num_items: items.reduce((s, l) => s + l.qty, 0) },
  };
}

async function post(token, events, testCode) {
  const r = await fetch(`${API}/${PIXEL}/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ data: events, ...(testCode ? { test_event_code: testCode } : {}) }), signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error(j.error?.code === 190 ? 'capi_token' : [10, 200, 100].includes(j.error?.code) ? 'capi_permission' : 'capi_failed'); e.meta = j.error?.message; throw e; }
  return j;
}

// a token is checked before it is stored: it must be able to read this pixel
// a Conversions API token (Events Manager > pixel > Settings > Conversions API) may only send events and is
// refused when it reads the pixel itself, so the check sends one test event: it shows only under Test Events in
// Events Manager (test_event_code) and is not counted as a site event (owner 24.12.2026: a real token was rejected)
export async function checkToken(token) {
  const body = { test_event_code: 'PSCHECK', data: [{ event_name: 'PageView', event_time: Math.floor(Date.now() / 1000), action_source: 'website',
    event_source_url: 'https://proteinstock.co.il/', user_data: { client_user_agent: 'ProteinStock admin token check', fbc: 'fb.1.' + Date.now() + '.tokencheck' } }] };
  const r = await fetch(`${API}/${PIXEL}/events`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !(j.events_received >= 1)) {
    console.error('capi token check', r.status, j.error?.code, j.error?.error_subcode, j.error?.message);
    throw new Error(j.error?.code === 190 ? 'capi_token' : 'capi_permission');
  }
}

// called after an order is marked paid (api/payment-webhook.js); sends once per order
export async function sendPaidOrder(number) {
  const token = await getCapiToken();
  if (!token) return { skipped: 'no_token' };
  await ensureCapiCol();
  const o = await one(`select id, number, status, customer_name, phone, email, total, currency, created_at, paid_at, meta_capi from orders where number = $1`, [number]);
  if (!o || o.status !== 'paid') return { skipped: 'not_paid' };
  if (o.meta_capi?.sent) return { skipped: 'already_sent' };
  const items = await q('select product_id, unit_price, qty from order_items where order_id = $1', [o.id]);
  const patch = {};
  try {
    const j = await post(token, [buildEvent(o, items)]);
    patch.sent = new Date().toISOString(); patch.fbtrace = j.fbtrace_id || undefined;
  } catch (e) {
    patch.err = e.message; patch.err_at = new Date().toISOString();
  }
  await q(`update orders set meta_capi = coalesce(meta_capi, '{}'::jsonb) || $2::jsonb where id = $1`, [o.id, JSON.stringify(patch)]);
  return patch;
}
