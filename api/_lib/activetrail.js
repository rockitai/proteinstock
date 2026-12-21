// ActiveTrail (the store's newsletter / SMS system): adds a customer who agreed to marketing at checkout to the newsletter group.
// Needs two Vercel environment variables, set by the owner:
//   ACTIVETRAIL_API_KEY  – a token from ActiveTrail → Settings → API apps (sent as-is in the Authorization header)
//   ACTIVETRAIL_GROUP_ID – the id of the group checkout sign-ups go to (Contacts → Groups → the group's address)
// Without them nothing is sent; the consent is still kept on the order (orders.marketing_consent).
// ActiveTrail does not duplicate a contact that is already on the list.
const API = 'https://webapi.mymarketing.co.il/api';

export const atReady = () => !!(process.env.ACTIVETRAIL_API_KEY && process.env.ACTIVETRAIL_GROUP_ID);

// 050-1234567 / +972 50… → 972501234567 (ActiveTrail's mobile format)
const intl = (p) => { const d = String(p || '').replace(/\D/g, ''); if (/^0[5-9]\d{8}$/.test(d)) return '972' + d.slice(1); if (/^972\d{9}$/.test(d)) return d; return ''; };

export async function subscribeCheckout({ name, email, phone }) {
  if (!atReady()) return { skipped: 'not_configured' };
  const parts = String(name || '').trim().split(/\s+/);
  const body = { first_name: parts[0] || '', last_name: parts.slice(1).join(' '), status: 'Subscribed', sms_status: 'Subscribed' };   // the customer has just given explicit consent for email and SMS
  if (email) body.email = email;
  const sms = intl(phone); if (sms) body.sms = sms;
  if (!body.email && !body.sms) return { skipped: 'no_contact' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(`${API}/groups/${encodeURIComponent(process.env.ACTIVETRAIL_GROUP_ID)}/members`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: process.env.ACTIVETRAIL_API_KEY },
      body: JSON.stringify(body),
    });
    const txt = await r.text();
    if (!r.ok) return { error: r.status + ' ' + txt.slice(0, 200) };
    return { ok: true };
  } finally { clearTimeout(t); }
}
