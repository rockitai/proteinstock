// "Complete your order" link of the WhatsApp bot: checkout?wa=<ref> (29.12.2026). Opens the customer's own cart on any device.
//   d-<first 8 characters of the checkout draft's key>   a cart that was never ordered (abandoned_checkouts)
//   o-<order number>                                     an order that was not paid
// Returns products, quantities and bundle choices only. Never a name, phone, email, address, note or total: anyone may hold or guess a link.
import { q, one } from './db.js';
import { json, readJson, clientIp } from './http.js';
import { sha256 } from './auth.js';
import { couponTry, couponOk } from './coupon-guard.js';
import '../../js/order-packs.js';

const okId = (x) => typeof x === 'string' && /^[\w-]{1,40}$/.test(x);
const line = (i) => {
  if (!i || !okId(i.id)) return null;
  const o = { id: i.id, q: Math.max(1, Math.min(50, Math.floor(Number(i.q)) || 1)) };
  if (typeof i.v === 'string' && i.v.trim()) {
    o.v = i.v.trim().slice(0, 300);
    if (Array.isArray(i.ids) && i.ids.length && i.ids.length < 10 && i.ids.every(okId)) o.ids = i.ids;
  }
  return o;
};

async function fromDraft(k) {
  const rows = await q(`select items, updated_at, phone, email from abandoned_checkouts where left(client_key, 8) = $1 and updated_at > now() - interval '30 days' limit 2`, [k]);
  if (rows.length !== 1) return null;   // two carts share the beginning of the key: never guess whose it is
  const r = rows[0];
  const paid = await one(
    `select 1 x from orders o where o.status = 'paid' and o.created_at > $1::timestamptz - interval '15 minutes'
        and (($2::text is not null and ps_phone_key($2::text) = ps_phone_key(o.phone)) or ($3::text is not null and lower(o.email) = $3::text)) limit 1`, [r.updated_at, r.phone, r.email]);
  return paid ? { state: 'paid' } : { state: 'ok', items: (Array.isArray(r.items) ? r.items : []).slice(0, 40).map(line).filter(Boolean) };
}

async function fromOrder(number) {
  const o = await one(`select id, status, notes from orders where number = $1 and created_at > now() - interval '30 days'`, [number]);
  if (!o) return null;
  if (o.status === 'paid') return { state: 'paid' };
  if (o.status !== 'pending' && o.status !== 'failed') return null;   // cancelled or refunded by the store
  const items = await q('select product_id, title, qty from order_items where order_id = $1', [o.id]);
  const packs = globalThis.PSPacks.read(o.notes, items), out = [];
  for (const i of items) {
    let left = Number(i.qty) || 1;
    for (const g of packs.groups(i)) { const n = Math.min(left, g.q); if (n > 0) { out.push(line({ id: i.product_id, q: n, v: g.val, ids: g.ids })); left -= n; } }
    if (left > 0) out.push(line({ id: i.product_id, q: left }));
  }
  return { state: 'ok', items: out.filter(Boolean) };
}

export async function cartLink(req, res) {
  const ref = String((await readJson(req, 500)).ref || '');
  const d = ref.match(/^d-([A-Za-z0-9]{8})$/), o = ref.match(/^o-(PS[A-Z0-9]{6})$/);
  if (!d && !o) return json(res, { error: 'not_found' }, 404);
  const who = sha256('cart-link|' + clientIp(req));   // at most 15 different links that lead nowhere, per address, in 10 minutes
  if (!(await couponTry(who, ref))) return json(res, { error: 'try_later' }, 429);
  const r = d ? await fromDraft(d[1]) : await fromOrder(o[1]);
  if (!r || (r.state === 'ok' && !r.items.length)) return json(res, { error: 'not_found' }, 404);
  await couponOk(who, ref);
  return json(res, r);
}
