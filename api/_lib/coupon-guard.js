// Stops guessing of coupon codes: one address may try up to MAX different wrong codes in 10 minutes. A code that turns out valid is
// not counted, and trying the same wrong code again counts once. If the table is unavailable the coupon is checked as usual.
import { q, one } from './db.js';

const MAX = 15;
let ready;
const ensure = () => ready || (ready = q(`create table if not exists coupon_tries (
  ip_hash text not null, code text not null, at timestamptz not null default now(), primary key (ip_hash, code))`).catch((e) => { ready = null; throw e; }));

// true = go on and check the code; false = too many wrong codes. The try is stored before the check, so parallel requests are counted too.
export async function couponTry(ipHash, code) {
  try {
    await ensure();
    const c = String(code).slice(0, 60);
    await q('insert into coupon_tries (ip_hash, code) values ($1, $2) on conflict (ip_hash, code) do update set at = now()', [ipHash, c]);
    if (Math.random() < 0.02) await q(`delete from coupon_tries where at < now() - interval '1 day'`);
    return (await one(`select count(*)::int n from coupon_tries where ip_hash = $1 and at > now() - interval '10 minutes'`, [ipHash])).n <= MAX;
  } catch (e) { console.error('coupon_tries', e.message); return true; }
}
export const couponOk = (ipHash, code) => q('delete from coupon_tries where ip_hash = $1 and code = $2', [ipHash, String(code).slice(0, 60)])
  .catch((e) => console.error('coupon_tries', e.message));
