// ActiveTrail (the store's newsletter / SMS system): adds a customer who agreed to marketing at checkout to the newsletter group.
// The API token and group id are set by the owner in the admin (Settings → ActiveTrail) and kept in the integrations table
// (key 'activetrail'); the environment variables ACTIVETRAIL_API_KEY / ACTIVETRAIL_GROUP_ID, if present, take precedence.
// Without them nothing is sent; the consent is still kept on the order (orders.marketing_consent).
// ActiveTrail does not duplicate a contact that is already on the list.
import { one, q } from './db.js';
const API = 'https://webapi.mymarketing.co.il/api';

export async function atConfig() {
  let v = {};
  try { v = (await one(`select value from integrations where key = 'activetrail'`))?.value ?? {}; } catch (e) { /* table missing: env only */ }
  return { key: process.env.ACTIVETRAIL_API_KEY || v.key || '', group: String(process.env.ACTIVETRAIL_GROUP_ID || v.group_id || ''), fromEnv: !!process.env.ACTIVETRAIL_API_KEY };
}
export async function atSave({ key, group_id }) {
  const cur = (await one(`select value from integrations where key = 'activetrail'`))?.value ?? {};
  const next = { ...cur, ...(key ? { key } : {}), ...(group_id ? { group_id: String(group_id) } : {}), updated_at: new Date().toISOString() };
  await q(`insert into integrations (key, value) values ('activetrail', $1::jsonb) on conflict (key) do update set value = $1::jsonb`, [JSON.stringify(next)]);
}
const call = async (c, path, opts = {}) => {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(API + path, { ...opts, signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: c.key } });
    return { ok: r.ok, status: r.status, text: await r.text() };
  } finally { clearTimeout(t); }
};
// checks the token and the group without adding anyone: reads the group's details
export async function atTest() {
  const c = await atConfig();
  if (!c.key || !c.group) return { ok: false, error: 'not_configured' };
  const r = await call(c, `/groups/${encodeURIComponent(c.group)}`);
  if (r.status === 401 || r.status === 403) return { ok: false, error: 'bad_key' };
  if (!r.ok) return { ok: false, error: 'bad_group', status: r.status };
  let name = ''; try { name = JSON.parse(r.text).name || ''; } catch (e) { /* ignore */ }
  return { ok: true, group_name: name };
}

// 050-1234567 / +972 50… → 972501234567 (ActiveTrail's mobile format)
const intl = (p) => { const d = String(p || '').replace(/\D/g, ''); if (/^0[5-9]\d{8}$/.test(d)) return '972' + d.slice(1); if (/^972\d{9}$/.test(d)) return d; return ''; };

export async function subscribeCheckout({ name, email, phone }) {
  const c = await atConfig();
  if (!c.key || !c.group) return { skipped: 'not_configured' };
  const parts = String(name || '').trim().split(/\s+/);
  const body = { first_name: parts[0] || '', last_name: parts.slice(1).join(' '), status: 'Subscribed', sms_status: 'Subscribed' };   // the customer has just given explicit consent for email and SMS
  if (email) body.email = email;
  const sms = intl(phone); if (sms) body.sms = sms;
  if (!body.email && !body.sms) return { skipped: 'no_contact' };
  const r = await call(c, `/groups/${encodeURIComponent(c.group)}/members`, { method: 'POST', body: JSON.stringify(body) });
  return r.ok ? { ok: true } : { error: r.status + ' ' + r.text.slice(0, 200) };
}
