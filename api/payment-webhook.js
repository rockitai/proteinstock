// PayPlus callback: verifies the signature, then marks the order paid (idempotent) or failed.
import { q, one, tx } from './_lib/db.js';
import { json, rawBody, handler } from './_lib/http.js';
import { getProvider } from './_lib/payplus.js';
import { flushWebhooks } from './_lib/order-webhook.js';
import { syncCartRecovery } from './_lib/cart-recovery.js';
import { notifyPaidOrder } from './_lib/push.js';
import { sendPaidOrder as sendMetaPurchase } from './_lib/meta-capi.js';

export const config = { api: { bodyParser: false } };

export default handler(['POST'], async (req, res) => {
  const name = new URL(req.url, 'http://x').searchParams.get('provider');
  const provider = getProvider(name);
  if (!provider) return json(res, { error: 'no_provider_connected' }, 501);

  const raw = await rawBody(req, 100000);
  const settings = (await one(`select value from site_settings where key = 'payment'`))?.value ?? {};

  let ev;
  try {
    ev = await provider.parseWebhook(req.headers, raw, settings); // throws if the signature is invalid
  } catch (e) {
    console.error('webhook rejected', e);
    return json(res, { error: 'invalid_signature' }, 401);
  }
  if (!ev) return json(res, { ok: true, ignored: true });

  if (ev.status === 'paid') {
    await reviveFailedOrder(ev.orderNumber);   // a first card attempt failed, then the customer paid on the same page
    const r = await one('select mark_order_paid($1,$2,$3,$4,$5,$6::jsonb) r',
      [ev.orderNumber, name, ev.eventId, ev.ref ?? null, ev.amount, JSON.stringify(ev.raw ?? null)]);
    if (r.r === 'amount_mismatch' || r.r === 'order_not_found') { console.error('payment problem', r.r, ev.orderNumber); return json(res, { result: r.r }, 422); }
    if (r.r === 'paid') await flushWebhooks().catch((e) => console.error(e));   // send the paid order to the stock system
    if (r.r === 'paid') await notifyPaidOrder(ev.orderNumber).catch((e) => console.error('push', e));   // "new paid order" on the admins' phones
    if (r.r === 'paid') await sendMetaPurchase(ev.orderNumber).catch((e) => console.error('meta capi', e));   // the purchase to Meta from the server (counted also without cookie consent)
    if (r.r === 'paid') await syncCartRecovery().catch((e) => console.error('cart recovery', e));   // the customer's abandoned cart is now recovered
    return json(res, { result: r.r });
  }

  await q(`update orders set status = 'failed', payment_provider = $1, payment_ref = $2 where number = $3 and status = 'pending'`, [name, ev.ref ?? null, ev.orderNumber]);
  return json(res, { result: 'failed_recorded' });
});

// PayPlus can report a declined attempt and then, from the same payment page, a successful one. The decline already
// marked the order 'failed' (and its stock went back), so mark_order_paid would answer 'not_payable' and the paid order
// would vanish. Move it back to 'pending' and take its stock again, so the payment below is recorded normally.
async function reviveFailedOrder(number) {
  await tx(async (sql) => {
    const [o] = await sql(`update orders set status = 'pending' where number = $1 and status = 'failed' returning id`, [number]);
    if (!o) return;
    await sql(`update products p set quantity = greatest(p.quantity - oi.qty, 0), out_of_stock = (p.quantity - oi.qty) <= 0
                 from order_items oi where oi.order_id = $1 and oi.product_id = p.id and p.quantity is not null`, [o.id]);
    console.warn('paid after a failed attempt: order back to pending', number);
  });
}
