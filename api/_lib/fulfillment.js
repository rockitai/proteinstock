// Shipping ("fulfillment") statuses of an order, in the order they happen:
//   pending    ממתינה לטיפול  - paid, nothing done yet
//   processing משלוח להכנה    - the courier shipment (Isgav) was opened automatically; the order still has to be packed
//   ready      מוכן           - packed, waiting for the courier (marked by hand)
//   shipped    עבר לישגב      - handed to the courier (marked by hand)
//   completed  הושלמה         - delivered / done (marked by hand)
//   cancelled  בוטלה
import { q } from './db.js';

export const FULFILL = ['pending', 'processing', 'ready', 'shipped', 'completed', 'cancelled'];

// 'ready' was added on 14.12.2026: the database check constraint is widened once, the first time it is needed
let done;
export const ensureFulfill = () => done || (done = q(`do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_fulfillment_check' and pg_get_constraintdef(oid) like '%ready%') then
    alter table orders drop constraint if exists orders_fulfillment_check;
    alter table orders add constraint orders_fulfillment_check check (fulfillment is null or fulfillment = any (array['pending','processing','ready','shipped','completed','cancelled']));
  end if; end $$`).catch((e) => { done = null; throw e; }));

// A tracking number from the courier system means the shipment was OPENED, not that the parcel left:
// an order that was not yet packed becomes "משלוח להכנה"; a status the admin already set by hand is kept.
export const OPENED_SQL = `case when coalesce(fulfillment, 'pending') in ('pending', 'processing') then 'processing' else fulfillment end`;
