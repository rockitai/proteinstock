// Transactional email (login codes). Resend (RESEND_API_KEY); MAIL_FROM = "Name <email>".
const DEFAULT_FROM = 'פרוטאין סטוק <admin@proteinstock.co.il>';
export const mailProvider = () => (process.env.RESEND_API_KEY ? 'resend' : null);
export function parseFrom(s = process.env.MAIL_FROM || DEFAULT_FROM) {
  const m = String(s).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].replace(/^"|"$/g, ''), email: m[2].trim() } : { name: '', email: String(s).trim() };
}

export async function sendEmail({ to, subject, text, html, replyTo }) {
  if (!mailProvider()) { const e = new Error('mail_not_configured'); e.code = 'mail_not_configured'; throw e; }
  const from = parseFrom();
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: from.name ? `${from.name} <${from.email}>` : from.email, to: [to], subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!r.ok) { const t = await r.text().catch(() => ''); const e = new Error('mail_failed: ' + t.slice(0, 200)); e.code = 'mail_failed'; throw e; }
}

// For /api/health?check=mail: is the key accepted? Sends nothing. A sending-only key may not list domains, and Resend
// answers that with "restricted_api_key", which still proves the key is valid.
export async function checkMail() {
  const p = mailProvider();
  if (!p) return { ok: false, provider: p, error: 'not_configured' };
  const r = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } });
  const name = r.ok ? '' : (await r.json().catch(() => null))?.name;
  if (!r.ok && name !== 'restricted_api_key') return { ok: false, provider: p, error: 'key_rejected', status: r.status };
  return { ok: true, provider: p, from: parseFrom().email.toLowerCase() };
}
