// Abandoned carts: "recovered" only when the customer actually paid.
// The database trigger (ps_recover_checkout) marks a cart recovered as soon as ANY order is inserted from the same phone
// or email — also an order that is never paid (the customer reached the payment page and left). This puts it right:
//  1. a cart whose order is still unpaid (pending / failed) is open again;
//  2. an open cart from the last 14 days whose customer has a paid order is recovered by that order.
// Orders the store cancelled keep their carts closed. Safe to run any time; it only touches abandoned_checkouts.
import { q } from './db.js';

export async function syncCartRecovery() {
  await q(`update abandoned_checkouts a set recovered_order = null, recovered_at = null
             from orders o where o.number = a.recovered_order and o.status in ('pending', 'failed')`);
  await q(`update abandoned_checkouts a set recovered_order = o.number, recovered_at = coalesce(o.paid_at, now())
             from orders o
            where a.recovered_at is null and o.status = 'paid'
              and a.updated_at > now() - interval '14 days' and o.created_at > a.updated_at - interval '1 day'
              and ((a.phone is not null and ps_phone_key(a.phone) = ps_phone_key(o.phone))
                or (a.email is not null and o.email is not null and a.email = lower(o.email)))`);
}
