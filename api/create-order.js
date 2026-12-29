// Checkout: validates the cart, prices it from the database (coupon included), reserves stock, stores the order
// and (when enabled in the admin) creates a PayPlus payment page. Same rules as the old Supabase function.
// { action: 'quote' } only prices the cart (for showing a coupon's discount at checkout) and stores nothing.
import crypto from 'node:crypto';
import { tx, one, q } from './_lib/db.js';
import { json, readJson, handler, clientIp, origin } from './_lib/http.js';
import { sha256 } from './_lib/auth.js';
import { getProvider, webhookUrl, paymentKeysPresent } from './_lib/payplus.js';
import { priceCoupon, normCode } from './_lib/coupons.js';
import { couponTry, couponOk } from './_lib/coupon-guard.js';
import { subscribeCheckout } from './_lib/activetrail.js';
import { capiFromCheckout, ensureCapiCol } from './_lib/meta-capi.js';

// Where the customer came from (ad / campaign / site), sent by checkout from js/stats.js's last-touch record.
// The column is newer than the table (20.12.2026): added once, the first time an order is stored.
let refCol;
const ensureRefCol = () => refCol || (refCol = q('alter table orders add column if not exists ref_src text').catch((e) => { refCol = null; throw e; }));
// The last ad the customer clicked in the 30 days before ordering (js/stats.js): { n: network, id, c: utm_campaign, a: ad, t: time }. Ties a paid order to its campaign.
let adCol;
const ensureAdCol = () => adCol || (adCol = q('alter table orders add column if not exists ad_src jsonb').catch((e) => { adCol = null; throw e; }));
const cleanAd = (a) => {
  if (!a || typeof a !== 'object' || !['meta', 'google', 'tiktok'].includes(a.n)) return null;
  const t = Number(a.t);
  if (!(t > Date.now() - 31 * 864e5 && t < Date.now() + 864e5)) return null;
  const tok = (v, re) => (typeof v === 'string' && re.test(v) ? v : undefined);
  const ID = /^\d{6,25}$/;
  // Google: keyword, ad group, match type, device, network and Shopping product of the click (js/stats.js)
  return { n: a.n, id: tok(a.id, ID), c: clean(a.c, 80) || undefined, a: clean(a.a, 80) || undefined, k: clean(a.k, 80) || undefined, g: tok(a.g, ID),
    m: tok(a.m, /^[ebp]$/), d: tok(a.d, /^[mct]$/), w: tok(a.w, /^[a-z]{1,4}$/), p: tok(a.p, /^[\w.-]{1,50}$/), t: new Date(t).toISOString() };
};
// Marketing consent ticked at checkout (21.12.2026): kept on the order (when it was given) and the customer goes to the ActiveTrail newsletter group.
let mktCol;
const ensureMktCol = () => mktCol || (mktCol = q('alter table orders add column if not exists marketing_consent timestamptz').catch((e) => { mktCol = null; throw e; }));

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const cents = (n) => Math.round(Number(n) * 100);
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newNumber = () => 'PS' + Array.from(crypto.randomBytes(6), (x) => ALPHABET[x % ALPHABET.length]).join('');

// A limited coupon counts unpaid orders from the last 2 hours as "taken". When the only ones holding it belong to
// this same customer (same phone or email: they started paying, came back and are trying again), they don't block
// that customer. Returns the coupon (same shape as coupon_check) or null when it is really used up.
async function ownHold(code, phone, email, sql = q) {
  const ph = String(phone || '').replace(/\D/g, '').slice(-9), em = String(email || '').trim().toLowerCase();
  if (ph.length < 9 && !em) return null;
  const [r] = await sql(
    `select c.code, c.type, c.value, c.applies_to, to_jsonb(c.category_ids) category_ids, to_jsonb(c.product_ids) product_ids,
            c.min_order_amount, c.max_uses, c.uses_count,
            (select count(*)::int from orders o where o.coupon_code = c.code and o.status = 'pending'
               and o.created_at > now() - interval '2 hours'
               and not ((length($2::text) = 9 and right(regexp_replace(coalesce(o.phone, ''), '[^0-9]', '', 'g'), 9) = $2::text)
                        or ($3::text <> '' and lower(trim(coalesce(o.email, ''))) = $3::text))) held
       from coupons c where c.code = $1`, [code, ph, em]);
  if (!r || r.max_uses == null || r.uses_count + r.held >= r.max_uses) return null;
  const { max_uses, uses_count, held, ...coupon } = r;
  return coupon;
}

// The newsletter's code has no limit of its own and everyone gets the same one, so it is good for one PAID order per customer (same phone or email).
const ONCE_PER_CUSTOMER = ['WELCOME25', 'BACK'];
async function usedBefore(code, phone, email) {
  const ph = String(phone || '').replace(/\D/g, '').slice(-9), em = String(email || '').trim().toLowerCase();
  if (!ONCE_PER_CUSTOMER.includes(code) || (ph.length < 9 && !em)) return false;
  return !!(await one(
    `select 1 x from orders o where o.coupon_code = $1 and o.status = 'paid'
        and ((length($2::text) = 9 and right(regexp_replace(coalesce(o.phone, ''), '[^0-9]', '', 'g'), 9) = $2::text)
             or ($3::text <> '' and lower(trim(coalesce(o.email, ''))) = $3::text)) limit 1`, [code, ph, em]));
}

export default handler(['POST'], async (req, res) => {
  const body = await readJson(req, 20000);
  const quote = body.action === 'quote';

  // Card payments are on but the PayPlus keys aren't on this server yet: answer 503 so checkout.html uses the
  // Supabase checkout function (which has the keys) instead of taking an order the customer couldn't pay.
  if (!quote) {
    const pay = (await one(`select value from site_settings where key = 'payment'`))?.value ?? {};
    const k = paymentKeysPresent();
    if (pay.enabled && pay.provider === 'payplus' && !(k.api_key && k.secret_key)) return json(res, { error: 'payment_not_configured' }, 503);
  }

  const name = clean(body.name, 80);
  const phone = clean(body.phone, 20);
  const email = clean(body.email, 120);
  const pickup = body.delivery === 'pickup';
  const address = pickup ? 'איסוף עצמי' : clean(body.address, 220);
  const notes = clean(body.notes, 6000);   // room for the choices of many bundles (js/order-packs.js); the customer's own words are up to 300
  const refSrc = clean(body.ref_src, 200) || null;
  const adSrc = cleanAd(body.ad_src);
  const marketing = body.marketing === true;
  const capi = quote ? null : capiFromCheckout(body.meta, clientIp(req), req.headers['user-agent']);   // for the Meta Conversions API (api/_lib/meta-capi.js)
  // חשבונית על שם חברה (לא חובה): שם + ח.פ/ע.מ של 9 ספרות — עובר ל-PayPlus
  const invVat = typeof body.invoice_vat_id === 'string' && /^\d{9}$/.test(body.invoice_vat_id) ? body.invoice_vat_id : null;
  const invCompany = invVat ? clean(body.invoice_company, 80) : null;
  if (!quote) {
    if (name.length < 2) return json(res, { error: 'invalid_name' }, 400);
    if (!/^[0-9+\-\s()]{7,20}$/.test(phone)) return json(res, { error: 'invalid_phone' }, 400);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, { error: 'invalid_email' }, 400);
    if (!pickup && address.length < 6) return json(res, { error: 'invalid_address' }, 400);
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 40) return json(res, { error: 'invalid_items' }, 400);

  const qtyById = new Map();
  for (const it of body.items) {
    const id = clean(it?.id, 20);
    const n = Number(it?.qty);
    if (!id || !Number.isInteger(n) || n < 1 || n > 50) return json(res, { error: 'invalid_items' }, 400);
    qtyById.set(id, Math.min(50, (qtyById.get(id) ?? 0) + n));
  }

  // basic abuse limit (per IP hash)
  const ipHash = sha256(clientIp(req));
  if (!quote) {
    const rl = await one(`select count(*)::int n from orders where ip_hash = $1 and created_at > now() - interval '10 minutes'`, [ipHash]);
    if (rl.n >= 8) return json(res, { error: 'rate_limited' }, 429);
  }

  // price everything from the database, never from the client
  const ids = [...qtyById.keys()];
  const prods = await q('select id, title, category, price, out_of_stock, hidden, status from products where id = any($1)', [ids]);
  const byId = new Map(prods.map((p) => [p.id, p]));
  const unavailable = ids.filter((id) => { const p = byId.get(id); return !p || p.hidden || p.status !== 'active' || p.out_of_stock; });
  if (unavailable.length) return json(res, { error: 'unavailable', ids: unavailable }, 409);

  let subtotalC = 0;
  const lines = ids.map((id) => {
    const p = byId.get(id), n = qtyById.get(id), lineC = cents(p.price) * n;
    subtotalC += lineC;
    return { product_id: id, title: p.title, category: p.category, cents: lineC, unit_price: Number(p.price), qty: n, line_total: lineC / 100 };
  });

  // coupon (validated and priced on the server only)
  const code = normCode(body.coupon);
  let discountC = 0, perLine = new Map(), couponCode = null;
  if (code) {
    if (!(await couponTry(ipHash, code))) return json(res, { error: 'coupon_try_later' }, 429);
    let c = (await one('select coupon_check($1) r', [code])).r;
    if (c.error === 'coupon_used_up') c = (await ownHold(code, phone, email)) || c;
    if (c.error) return json(res, { error: c.error }, 400);
    await couponOk(ipHash, code);
    // a price check may ask about up to 15 different customers in 10 minutes from one address (so it can't be used to look people up); the order itself is always checked
    if ((!quote || await couponTry(sha256('once|' + ipHash), sha256(phone + '|' + email))) && await usedBefore(c.code, phone, email)) return json(res, { error: 'coupon_once' }, 400);
    // deal bundles (category deal-bundles, owner's rule 16.12.2026) never take a coupon: price the coupon on the other lines only
    const couponLines = lines.filter((l) => l.category !== 'deal-bundles');
    if (!couponLines.length) return json(res, { error: 'coupon_not_on_bundles' }, 400);
    const pr = priceCoupon(c, couponLines, couponLines.reduce((s, l) => s + l.cents, 0));
    if (pr.error) return json(res, { error: pr.error, min: pr.min ?? undefined }, 400);
    discountC = pr.discountC; perLine = pr.perLine; couponCode = c.code;
  }
  const afterC = subtotalC - discountC;

  const sset = (await one(`select value from site_settings where key = 'shipping'`))?.value ?? {};
  const freeOver = Number(sset.free_over ?? 0), freeOverList = Number(sset.free_over_list ?? 0), fee = Number(sset.fee ?? 0);
  if (pickup && sset.pickup === false) return json(res, { error: 'pickup_unavailable' }, 400);
  // free shipping: the total after the discount reaches free_over, and (when set) the cart before the discount reaches free_over_list
  // free-shipping bundles (owner 24.12.2026; same list as FREE_SHIP_IDS in js/app.js): an order with one ships free
  const FREE_SHIP_IDS = ['bndwar', 'bndsmm', 'bndapp', 'bndpwd', 'bndpwc', 'bpmon', 'bpmus'];
  const free = lines.some((l) => FREE_SHIP_IDS.includes(l.product_id)) || freeOver > 0 && afterC >= cents(freeOver) && !(freeOverList > 0 && subtotalC < cents(freeOverList));
  const shippingC = pickup ? 0 : (free ? 0 : cents(fee));
  const totalC = afterC + shippingC;

  if (quote) {
    return json(res, { subtotal: subtotalC / 100, discount: discountC / 100, shipping: shippingC / 100, total: totalC / 100, coupon: couponCode });
  }

  // stock reservation + order + items in one transaction: all or nothing
  if (refSrc) await ensureRefCol().catch((e) => console.error('ref_src column', e.message));
  if (adSrc) await ensureAdCol().catch((e) => console.error('ad_src column', e.message));
  if (marketing) await ensureMktCol().catch((e) => console.error('marketing_consent column', e.message));
  const capiOk = await ensureCapiCol().then(() => true, (e) => { console.error('meta_capi column', e.message); return false; });
  let order;
  try {
    order = await tx(async (sql) => {
      // a coupon with a limited number of uses: orders with the same code wait here for each other, and the code is checked again,
      // so two orders sent at the same moment can't both take its last use
      if (couponCode && (await sql('select max_uses from coupons where code = $1', [couponCode]))[0]?.max_uses != null) {
        await sql(`select pg_advisory_xact_lock(hashtextextended('coupon|' || $1, 0))`, [couponCode]);
        const [{ r: again }] = await sql('select coupon_check($1) r', [couponCode]);
        if (again.error && !(again.error === 'coupon_used_up' && await ownHold(couponCode, phone, email, sql))) {
          const e = new Error(again.error); e.coupon = again.error; throw e;
        }
      }
      const [{ r }] = await sql('select reserve_stock($1::jsonb) r', [JSON.stringify(ids.map((id) => ({ id, qty: qtyById.get(id) })))]);
      if (r?.failed?.length) { const e = new Error('unavailable'); e.unavailable = r.failed; throw e; }
      let o = null;
      for (let i = 0; i < 4 && !o; i++) {
        try {
          await sql('savepoint ins');
          [o] = await sql(
            `insert into orders (number, customer_name, phone, email, address, notes, delivery, subtotal, discount, coupon_code, shipping, total, ip_hash)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id, number, total, currency, status`,
            [newNumber(), name, phone, email || null, address || null, notes || null, pickup ? 'pickup' : 'shipping', subtotalC / 100, discountC / 100, couponCode, shippingC / 100, totalC / 100, ipHash]);
        } catch (e) {
          if (e.code !== '23505') throw e; // only retry on an order-number collision
          await sql('rollback to savepoint ins');
        }
      }
      if (!o) throw new Error('order_number_collision');
      if (marketing && mktCol) { await sql('savepoint mk'); try { await sql('update orders set marketing_consent = now() where id = $1', [o.id]); } catch (e) { await sql('rollback to savepoint mk'); } }
      if (refSrc && refCol) { await sql('savepoint rs'); try { await sql('update orders set ref_src = $1 where id = $2', [refSrc, o.id]); } catch (e) { await sql('rollback to savepoint rs'); } }
      if (adSrc && adCol) { await sql('savepoint ad'); try { await sql('update orders set ad_src = $1::jsonb where id = $2', [JSON.stringify(adSrc), o.id]); } catch (e) { await sql('rollback to savepoint ad'); } }
      if (capi && capiOk) { await sql('savepoint mc'); try { await sql('update orders set meta_capi = $1::jsonb where id = $2', [JSON.stringify(capi), o.id]); } catch (e) { await sql('rollback to savepoint mc'); } }
      for (const l of lines) {
        await sql('insert into order_items (order_id, product_id, title, unit_price, qty, line_total) values ($1,$2,$3,$4,$5,$6)',
          [o.id, l.product_id, l.title, l.unit_price, l.qty, l.line_total]);
      }
      // the database marks the customer's abandoned cart recovered on insert; it is recovered only once this order is paid
      await sql('update abandoned_checkouts set recovered_order = null, recovered_at = null where recovered_order = $1', [o.number]);
      return o;
    });
  } catch (e) {
    if (e.coupon) return json(res, { error: e.coupon }, 400);
    if (e.unavailable) return json(res, { error: 'unavailable', ids: e.unavailable }, 409);
    throw e;
  }

  // newsletter: never holds up or fails the order
  if (marketing) { try { const r = await subscribeCheckout({ name, email, phone }); if (r.error) console.error('activetrail', order.number, r.error); } catch (e) { console.error('activetrail', order.number, e.message); } }

  // payment (optional; used only when enabled in the admin)
  let paymentUrl = null;
  const settings = (await one(`select value from site_settings where key = 'payment'`))?.value ?? {};
  const providerName = settings.enabled ? settings.provider ?? null : null;
  const provider = getProvider(providerName);
  if (provider) {
    try {
      const base = process.env.SITE_URL || origin(req);
      const r = await provider.createPayment(
        { number: order.number, total: Number(order.total), currency: order.currency, customer_name: name, phone, email: email || null,
          invoice_company: invCompany || null, vat_id: invVat || null,
          items: lines.map((l) => ({ title: l.title, qty: l.qty, unit_price: l.unit_price, line_total: (l.cents - (perLine.get(l.product_id) ?? 0)) / 100 })) },
        { returnUrl: req.headers.origin || base, webhookUrl: webhookUrl(base), settings },
      );
      paymentUrl = r.url;
      await q('update orders set payment_provider = $1, payment_ref = $2 where id = $3', [providerName, r.ref ?? null, order.id]);
    } catch (e) {
      console.error('createPayment failed', e);
    }
  }

  return json(res, {
    order_number: order.number, total: Number(order.total), shipping: shippingC / 100, discount: discountC / 100, coupon: couponCode, currency: order.currency,
    status: order.status, delivery: pickup ? 'pickup' : 'shipping', payment_url: paymentUrl,
  });
});
