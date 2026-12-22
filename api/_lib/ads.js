// Advertising data (admin → "פרסום"): daily numbers per campaign from Meta, Google Ads and TikTok, next to the shop's own orders and visits.
//   adsReport(b), adsSettings(b, email), adsSync(b)   admin only, called from api/reports.js
//   ingest(req, res)   POST /api/ads-ingest (rewrite → /api/ops?fn=ads-ingest): { network, from, to, rows } from the Google Ads script
//                      (x-ads-key header) or from a signed-in admin. The rows sent replace what was stored for those days.
// Meta is read directly from its Marketing API once the owner saves a read-only (ads_read) token in the tab.
// Settings are kept in the integrations table, key 'ads'. The Meta token and the ingest key are never sent back to the browser
// (the ingest key is stored only as a hash and shown once, when it is created).
import crypto from 'node:crypto';
import { q, one, tx } from './db.js';
import { json, readJson } from './http.js';
import { adminEmail, sha256 } from './auth.js';
import { channel, ensureTable as ensureEvents } from './stats.js';

const TZ = 'Asia/Jerusalem';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NETS = ['meta', 'google', 'tiktok'];
const META_API = 'https://graph.facebook.com/v24.0';
const META_ACCOUNT = '2528872180951011';
const META_FIRST = '2026-10-01';
const bad = (m) => { const e = new Error(m); e.bad = true; throw e; };
const isDay = (d) => typeof d === 'string' && DAY.test(d) && !isNaN(Date.parse(d));
const add = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

let ready;
function ensureTable() {
  ready = ready || q(`create table if not exists ad_stats (
      network text not null, campaign_id text not null, day date not null, campaign text not null,
      spend numeric(12,2) not null default 0, impressions int not null default 0, clicks int not null default 0, reach int not null default 0,
      landing int not null default 0, conversions numeric(12,2) not null default 0, conv_value numeric(12,2) not null default 0,
      updated_at timestamptz not null default now(), primary key (network, campaign_id, day));
    create index if not exists ad_stats_day on ad_stats (day);`).catch((e) => { ready = null; throw e; });
  return ready;
}

/* ---------- settings ---------- */
const getCfg = async () => (await one(`select value from integrations where key = 'ads'`))?.value ?? {};
// merges into the stored value inside the statement, so two saves at the same time do not undo each other
const setCfg = (patch) => q(`insert into integrations (key, value) values ('ads', $1::jsonb)
  on conflict (key) do update set value = integrations.value || $1::jsonb`, [JSON.stringify(patch)]);
const publicCfg = (c) => ({ margin: c.margin ?? null, meta: !!c.meta_token, meta_error: c.meta_error || null, google_key: !!c.ingest_hash, sync: c.sync || {} });

/* ---------- saving rows ---------- */
const num = (v, max = 1e9) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0; };
export async function saveRows(network, from, to, rows) {
  if (!NETS.includes(network)) bad('bad_network');
  if (!isDay(from) || !isDay(to) || to < from) bad('bad_range');
  if (!Array.isArray(rows) || !rows.length) bad('no_rows');   // an empty answer never deletes what is stored
  if (rows.length > 20000) bad('too_many_rows');
  const m = new Map();
  for (const r of rows) {
    const id = String(r?.campaign_id ?? '').trim().slice(0, 60), name = String(r?.campaign ?? '').trim().slice(0, 200);
    if (!isDay(r?.day) || r.day < from || r.day > to || !(id || name)) bad('bad_row');
    const v = { campaign_id: id || 'n:' + name.slice(0, 58), day: r.day, campaign: name || id, spend: num(r.spend), impressions: Math.round(num(r.impressions)),
      clicks: Math.round(num(r.clicks)), reach: Math.round(num(r.reach)), landing: Math.round(num(r.landing)), conversions: num(r.conversions), conv_value: num(r.conv_value) };
    m.set(v.campaign_id + '|' + v.day, v);
  }
  const list = [...m.values()];
  await ensureTable();
  await tx(async (sql) => {
    await sql('delete from ad_stats where network = $1 and day between $2::date and $3::date', [network, from, to]);
    await sql(`insert into ad_stats (network, campaign_id, day, campaign, spend, impressions, clicks, reach, landing, conversions, conv_value)
      select $1, campaign_id, day, campaign, spend, impressions, clicks, reach, landing, conversions, conv_value
      from jsonb_to_recordset($2::jsonb) as x(campaign_id text, day date, campaign text, spend numeric, impressions int, clicks int, reach int, landing int, conversions numeric, conv_value numeric)`,
      [network, JSON.stringify(list)]);
    await sql(`insert into integrations (key, value) values ('ads', jsonb_build_object('sync', jsonb_build_object($1::text, now())))
      on conflict (key) do update set value = jsonb_set(integrations.value, '{sync}', coalesce(integrations.value->'sync', '{}'::jsonb) || jsonb_build_object($1::text, now()))`, [network]);
  });
  return list.length;
}

export async function ingest(req, res) {
  const key = String(req.headers['x-ads-key'] || '').trim();
  let ok = false;
  if (key) {
    const h = Buffer.from(sha256(key)), s = Buffer.from(String((await getCfg()).ingest_hash || ''));
    ok = h.length === s.length && crypto.timingSafeEqual(h, s);
  } else ok = !!(await adminEmail(req));
  if (!ok) return json(res, { error: 'unauthorized' }, 401);
  const b = await readJson(req, 4000000);
  try { return json(res, { ok: true, saved: await saveRows(b.network, b.from, b.to, b.rows) }); }
  catch (e) { if (e.bad) return json(res, { error: e.message }, 400); throw e; }
}

/* ---------- Meta Marketing API ---------- */
// "purchase" arrives under several names for the same sale: take the first one present, never the sum
const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const pick = (list, names) => { for (const n of names) { const x = (list || []).find((a) => a.action_type === n); if (x) return Number(x.value) || 0; } return 0; };
async function metaRows(token, from, to) {
  const qs = new URLSearchParams({ level: 'campaign', time_increment: '1', limit: '500', time_range: JSON.stringify({ since: from, until: to }),
    fields: 'campaign_id,campaign_name,spend,impressions,reach,inline_link_clicks,actions,action_values' });
  const out = []; let after = '';
  for (let page = 0; page < 40; page++) {
    const r = await fetch(`${META_API}/act_${META_ACCOUNT}/insights?${qs}${after ? '&after=' + encodeURIComponent(after) : ''}`, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) { const e = new Error(j.error?.code === 190 ? 'meta_token' : [10, 200].includes(j.error?.code) ? 'meta_permission' : 'meta_failed'); e.meta = true; throw e; }
    for (const d of j.data || []) out.push({ campaign_id: d.campaign_id, campaign: d.campaign_name, day: d.date_start, spend: d.spend, impressions: d.impressions, reach: d.reach,
      clicks: d.inline_link_clicks, landing: pick(d.actions, ['landing_page_view']), conversions: pick(d.actions, PURCHASE), conv_value: pick(d.action_values, PURCHASE) });
    after = j.paging?.next ? j.paging?.cursors?.after : '';
    if (!after) return out;
  }
  throw Object.assign(new Error('meta_failed'), { meta: true });   // more pages than expected: do not store half a period
}
// refreshes Meta: the whole history the first time, then the last 30 days (Meta keeps adding late conversions)
export async function adsSync(b = {}) {
  const c = await getCfg();
  if (!c.meta_token) return { ...publicCfg(c), synced: false };
  const last = c.meta_synced ? Date.parse(c.meta_synced) : 0;
  if (!b.force && Date.now() - last < 3 * 36e5) return { ...publicCfg(c), synced: false };
  const to = today();
  try {
    for (let from = last ? add(to, -30) : META_FIRST; from <= to; from = add(from, 31)) {
      const end = add(from, 30) < to ? add(from, 30) : to;
      const rows = await metaRows(c.meta_token, from, end);
      if (rows.length) await saveRows('meta', from, end, rows);
    }
    await setCfg({ meta_synced: new Date().toISOString(), meta_error: null });
  } catch (e) {
    if (!e.meta && e.name !== 'TimeoutError' && e.name !== 'TypeError') throw e;
    await setCfg({ meta_error: e.meta ? e.message : 'meta_failed' });
  }
  const n = await getCfg();
  return { ...publicCfg(n), synced: !n.meta_error };
}

export async function adsSettings(b, email) {
  const log = (detail) => q(`insert into admin_log (admin_email, kind, detail) values ($1, 'change', $2::jsonb)`, [email, JSON.stringify({ ads: detail })]);
  let key;
  if (b.margin !== undefined) {
    const m = b.margin === null || b.margin === '' ? null : Number(b.margin);
    if (m !== null && !(m > 0 && m < 100)) bad('bad_margin');
    await setCfg({ margin: m }); await log({ margin: m });
  }
  if (typeof b.meta_token === 'string' && b.meta_token.trim()) {
    const t = b.meta_token.trim();
    if (t.length < 40 || t.length > 1000 || /\s/.test(t)) bad('bad_token');
    try { await metaRows(t, add(today(), -1), today()); } catch (e) { bad(e.meta ? e.message : 'meta_failed'); }   // checked before it is stored
    await setCfg({ meta_token: t, meta_synced: null, meta_error: null }); await log({ meta_token: 'saved' });
  }
  if (b.new_key) { key = 'psads_' + crypto.randomBytes(24).toString('hex'); await setCfg({ ingest_hash: sha256(key) }); await log({ ingest_key: 'created' }); }
  return { ...publicCfg(await getCfg()), ...(key ? { key } : {}) };
}

/* ---------- report ---------- */
// orders.ref_src ("facebook / paid_social / campaign / ad · 20.12.2026", "google-ads-click", "instagram.com") → [network, came from an ad]
export function refNet(label) {
  const p = String(label || '').split(' · ')[0].split(' / ').map((s) => s.trim());
  const m = /^(facebook|google-ads|tiktok)-click$/.exec(p[0]);
  if (m) return channel(p[1], '', '', { facebook: 'fb', 'google-ads': 'g', tiktok: 'tt' }[m[1]]);
  if (p.length === 1 && /\.[a-z]{2,}$/i.test(p[0])) return channel(p[0], '', '');
  return channel('', p[0], p[1]);
}
const RANGE = (c) => `${c} >= ($1::date)::timestamp at time zone '${TZ}' and ${c} < ($2::date + 1)::timestamp at time zone '${TZ}'`;

export async function adsReport(b) {
  if (!isDay(b.from) || !isDay(b.to) || b.to < b.from) bad('bad_range');
  await Promise.all([ensureTable(), ensureEvents()]);
  const first = (await one('select min(day)::text d from ad_stats'))?.d || b.from;
  const from = b.from < first && first <= b.to ? first : b.from, to = b.to;   // "all time" starts at the first day with ads
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  if (days > 800) bad('range_too_long');
  const prevTo = add(from, -1), prevFrom = add(from, -days);
  const [stats, ords, visits, cfg] = await Promise.all([
    q(`select day::text, network, campaign_id, campaign, spend, impressions, clicks, reach, landing, conversions, conv_value from ad_stats
       where day between $1::date and $2::date order by day`, [prevFrom, to]),
    // orders before ref_src existed fall back to the visit that ended in the purchase
    q(`with o as (select o.number, (o.created_at at time zone '${TZ}')::date::text as day, o.total, to_jsonb(o)->>'ref_src' ref from orders o where o.status = 'paid' and ${RANGE('o.created_at')}),
         b as (select distinct on (e.ord) e.ord, e.sid from site_events e where e.t = 'buy' and e.ord in (select number from o where ref is null) order by e.ord, e.ts),
         c as (select distinct on (sid) sid, ch, paid from site_events where t = 'pv' and ch is not null and sid in (select sid from b) order by sid, ts)
       select o.day, o.total, o.ref, c.ch, c.paid from o left join b on b.ord = o.number left join c on c.sid = b.sid`, [prevFrom, to]),
    q(`with s as (select sid, to_char(min(ts) at time zone '${TZ}', 'YYYY-MM-DD') as day,
           (array_agg(ch order by ts) filter (where t = 'pv' and ch is not null))[1] ch, (array_agg(paid order by ts) filter (where t = 'pv' and ch is not null))[1] paid,
           bool_or(t = 'vi') vi, bool_or(t = 'atc') atc, bool_or(t = 'co') co, bool_or(t = 'buy') buy
         from site_events where ${RANGE('ts')} and t in ('pv','vi','atc','co','buy') group by sid)
       select ch, count(*)::int visits, count(*) filter (where vi)::int vi, count(*) filter (where atc)::int atc, count(*) filter (where co)::int co, count(*) filter (where buy)::int buy
       from s where ch in ('meta','tiktok') or (ch = 'google' and paid) group by ch`, [from, to]),
    getCfg(),
  ]);
  const orders = new Map(), refs = new Map();
  for (const o of ords) {
    const [ch, paid] = o.ref ? refNet(o.ref) : o.ch ? [o.ch, !!o.paid] : ['unknown', false];
    const net = NETS.includes(ch) ? ch : ch === 'unknown' ? 'unknown' : 'other';
    const k = [o.day, net, paid ? 1 : 0].join('|'), g = orders.get(k) || { day: o.day, net, paid: !!paid, n: 0, rev: 0 };
    g.n++; g.rev += Number(o.total) || 0; orders.set(k, g);
    if (o.day >= from && o.ref && NETS.includes(net)) {
      const label = o.ref.split(' · ')[0], r = refs.get(label) || { label, net, paid: !!paid, n: 0, rev: 0 };
      r.n++; r.rev += Number(o.total) || 0; refs.set(label, r);
    }
  }
  const r2 = (g) => ({ ...g, rev: Math.round(g.rev * 100) / 100 });
  return { from, to, prev: { from: prevFrom, to: prevTo }, first, stats, orders: [...orders.values()].map(r2), refs: [...refs.values()].map(r2).sort((x, y) => y.rev - x.rev).slice(0, 40), visits, cfg: publicCfg(cfg) };
}
