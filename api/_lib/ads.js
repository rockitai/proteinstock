// Advertising data (admin → "פרסום"): daily numbers per campaign from Meta, Google Ads and TikTok, next to the shop's own orders and visits.
//   adsReport(b), adsSettings(b, email), adsSync(b)   admin only, called from api/reports.js
//   adNames(b)         names of campaigns and ads by their numbers, for the source label on orders (admin only, api/reports.js)
//   ingest(req, res)   POST /api/ads-ingest (rewrite → /api/ops?fn=ads-ingest): { network, from, to, rows } from the Google Ads script
//                      (x-ads-key header) or from a signed-in admin. The rows sent replace what was stored for those days.
//                      { network, from, to, kind, detail } = Google's numbers per keyword ('kw'), search ('term') or Shopping product ('prod'),
//                      kept in ad_detail and replaced the same way, one kind at a time.
// Meta is read directly from its Marketing API once the owner saves a read-only (ads_read) token in the tab.
// Settings are kept in the integrations table, key 'ads'. The Meta token and the ingest key are never sent back to the browser
// (the ingest key is stored only as a hash and shown once, when it is created).
import crypto from 'node:crypto';
import { q, one, tx } from './db.js';
import { json, readJson } from './http.js';
import { adminEmail, sha256 } from './auth.js';
import { channel, ensureTable as ensureEvents } from './stats.js';
import { checkToken as checkCapiToken } from './meta-capi.js';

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
    create index if not exists ad_stats_day on ad_stats (day);
    create table if not exists ad_detail (
      network text not null, kind text not null, campaign_id text not null, key text not null, day date not null, label text not null,
      spend numeric(12,2) not null default 0, impressions int not null default 0, clicks int not null default 0,
      conversions numeric(12,2) not null default 0, conv_value numeric(12,2) not null default 0, primary key (network, kind, campaign_id, key, day));
    create index if not exists ad_detail_day on ad_detail (day);
    create table if not exists ad_names (network text not null, id text not null, name text not null, updated_at timestamptz not null default now(), primary key (network, id));`).catch((e) => { ready = null; throw e; });
  return ready;
}
const KINDS = ['kw', 'term', 'prod'];

/* ---------- settings ---------- */
const getCfg = async () => (await one(`select value from integrations where key = 'ads'`))?.value ?? {};
// merges into the stored value inside the statement, so two saves at the same time do not undo each other
const setCfg = (patch) => q(`insert into integrations (key, value) values ('ads', $1::jsonb)
  on conflict (key) do update set value = integrations.value || $1::jsonb`, [JSON.stringify(patch)]);
const publicCfg = (c) => ({ margin: c.margin ?? null, meta: !!c.meta_token, meta_error: c.meta_error || null, capi: !!c.capi_token, google_key: !!c.ingest_hash, sync: c.sync || {} });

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

// Google's numbers per keyword / search / product. Same rule as saveRows: the days sent replace what was stored, an empty list deletes nothing.
export async function saveDetail(network, from, to, kind, rows) {
  if (!NETS.includes(network)) bad('bad_network');
  if (!KINDS.includes(kind)) bad('bad_kind');
  if (!isDay(from) || !isDay(to) || to < from) bad('bad_range');
  if (!Array.isArray(rows) || !rows.length) bad('no_rows');
  if (rows.length > 30000) bad('too_many_rows');
  const m = new Map();
  for (const r of rows) {
    const id = String(r?.campaign_id ?? '').trim().slice(0, 60), key = String(r?.key ?? '').trim().toLowerCase().slice(0, 200), label = String(r?.label ?? '').trim().slice(0, 200);
    if (!isDay(r?.day) || r.day < from || r.day > to || !id || !key) bad('bad_row');
    const k = id + '|' + key + '|' + r.day, v = m.get(k) || { campaign_id: id, key, day: r.day, label: label || key, spend: 0, impressions: 0, clicks: 0, conversions: 0, conv_value: 0 };
    v.spend += num(r.spend); v.impressions += Math.round(num(r.impressions)); v.clicks += Math.round(num(r.clicks)); v.conversions += num(r.conversions); v.conv_value += num(r.conv_value);
    m.set(k, v);
  }
  await ensureTable();
  await tx(async (sql) => {
    await sql('delete from ad_detail where network = $1 and kind = $2 and day between $3::date and $4::date', [network, kind, from, to]);
    await sql(`insert into ad_detail (network, kind, campaign_id, key, day, label, spend, impressions, clicks, conversions, conv_value)
      select $1, $2, campaign_id, key, day, label, spend, impressions, clicks, conversions, conv_value
      from jsonb_to_recordset($3::jsonb) as x(campaign_id text, key text, day date, label text, spend numeric, impressions int, clicks int, conversions numeric, conv_value numeric)`,
      [network, kind, JSON.stringify([...m.values()])]);
  });
  return m.size;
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
  try { return json(res, { ok: true, saved: b.kind ? await saveDetail(b.network, b.from, b.to, b.kind, b.detail) : await saveRows(b.network, b.from, b.to, b.rows) }); }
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

/* ---------- names by number ----------
   Meta and Google links carry the campaign's and the ad's numbers, and orders keep them as they came. Campaign names are already in ad_stats.
   Other Meta numbers (ads) are read from Meta with the saved ads_read token and kept in ad_names for a week. Google does not name its ads.
   { meta: [ids], google: [ids], tiktok: [ids] } → { names: { 'meta|123': 'name' } }; a number without a name is simply missing from the answer. */
const AD_ID = /^\d{6,25}$/;
const noName = new Map();   // per instance: numbers Meta did not name, not asked again for 10 minutes
async function metaName(token, id) {
  const r = await fetch(`${META_API}/${id}?fields=name,account_id`, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(6000) });
  const j = await r.json().catch(() => ({}));
  return r.ok && String(j.account_id) === META_ACCOUNT && typeof j.name === 'string' ? j.name.trim().slice(0, 200) : '';
}
export async function adNames(b) {
  const want = [...new Set(NETS.flatMap((n) => (Array.isArray(b[n]) ? b[n] : []).map(String).filter((id) => AD_ID.test(id)).map((id) => n + '|' + id)))].slice(0, 100);
  const names = {};
  if (!want.length) return { names };
  await ensureTable();
  const [kept, camps] = await Promise.all([
    q(`select network || '|' || id k, name, updated_at > now() - interval '7 days' fresh from ad_names where network || '|' || id = any($1::text[])`, [want]),
    q(`select distinct on (network, campaign_id) network || '|' || campaign_id k, campaign as name from ad_stats
       where network || '|' || campaign_id = any($1::text[]) and campaign <> campaign_id order by network, campaign_id, day desc`, [want]),
  ]);
  const fresh = new Set();
  for (const r of kept) { names[r.k] = r.name; if (r.fresh) fresh.add(r.k); }
  for (const r of camps) { names[r.k] = r.name; fresh.add(r.k); }
  const ask = want.filter((k) => k.startsWith('meta|') && !fresh.has(k) && !(noName.get(k) > Date.now() - 6e5)).map((k) => k.slice(5));
  const token = ask.length ? (await getCfg()).meta_token : null;
  if (token) for (let i = 0; i < ask.length; i += 20) {
    await Promise.all(ask.slice(i, i + 20).map(async (id) => {
      const name = await metaName(token, id).catch(() => '');
      if (!name) { noName.set('meta|' + id, Date.now()); return; }
      names['meta|' + id] = name;
      await q(`insert into ad_names (network, id, name) values ('meta', $1, $2) on conflict (network, id) do update set name = excluded.name, updated_at = now()`, [id, name])
        .catch((e) => console.error('ad_names', e.message));
    }));
  }
  return { names };
}

export async function adsSettings(b, email) {
  const log = (detail) => q(`insert into admin_log (admin_email, kind, detail) values ($1, 'change', $2::jsonb)`, [email, JSON.stringify({ ads: detail })]);
  let key;
  if (b.margin !== undefined) {
    const m = b.margin === null || b.margin === '' ? null : Number(b.margin);
    if (m !== null && !(m > 0 && m < 100)) bad('bad_margin');
    await setCfg({ margin: m }); await log({ margin: m });
  }
  if (b.tag) {   // a link's utm_campaign word → the campaign it belongs to
    const net = String(b.tag.net || ''), tag = norm(b.tag.tag).slice(0, 80), id = String(b.tag.id || '').slice(0, 60);
    if (!NETS.includes(net) || !tag || !id) bad('bad_tag');
    await ensureTable();
    if (!(await one('select 1 ok from ad_stats where network = $1 and campaign_id = $2 limit 1', [net, id]))) bad('bad_tag');
    await q(`insert into integrations (key, value) values ('ads', jsonb_build_object('tags', jsonb_build_object($1::text, $2::text)))
      on conflict (key) do update set value = jsonb_set(integrations.value, '{tags}', coalesce(integrations.value->'tags', '{}'::jsonb) || jsonb_build_object($1::text, $2::text))`, [net + '|' + tag, id]);
    await log({ tag: net + '|' + tag, campaign: id });
  }
  if (typeof b.meta_token === 'string' && b.meta_token.trim()) {
    const t = b.meta_token.trim();
    if (t.length < 40 || t.length > 1000 || /\s/.test(t)) bad('bad_token');
    try { await metaRows(t, add(today(), -1), today()); } catch (e) { bad(e.meta ? e.message : 'meta_failed'); }   // checked before it is stored
    await setCfg({ meta_token: t, meta_synced: null, meta_error: null }); await log({ meta_token: 'saved' });
  }
  if (typeof b.capi_token === 'string' && b.capi_token.trim()) {   // Meta Conversions API (api/_lib/meta-capi.js)
    const t = b.capi_token.trim();
    if (t.length < 40 || t.length > 1000 || /\s/.test(t)) bad('bad_token');
    try { await checkCapiToken(t); } catch (e) { bad(e.message === 'capi_token' ? 'capi_token' : 'capi_permission'); }
    await setCfg({ capi_token: t }); await log({ capi_token: 'saved' });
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

/* ---------- which campaign ----------
   A link carries the campaign's id (Google: gad_campaignid, Meta: added by itself to links without tags) or a fixed utm_campaign word.
   The words in use are listed here; new ones can be matched to a campaign in the tab (kept in the 'ads' settings as tags). */
const TAGS = {
  'meta|deal_pairs_sales': '52555611829630', 'meta|mms30_video': '52552472448830', 'meta|samurai_warrior_boost': '52550159159430', 'meta|mars_cookie_boost': '52550159351030',
  'tiktok|deal_pairs_sales': '1884767780461618', 'tiktok|tiktok25_video': '1883774247433313', 'tiktok|mms30_video': '1883557240035409', 'tiktok|mars_cookie_spark': '1882498278007890',
};
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
export function campaignFinder(camps, tags) {
  const ids = new Set(camps.map((c) => c.network + '|' + c.campaign_id)), all = { ...TAGS, ...tags };
  return (net, id, tag) => {
    for (const x of [id, tag]) if (x && ids.has(net + '|' + x)) return String(x);
    const t = norm(tag); if (!t) return null;
    if (all[net + '|' + t]) return all[net + '|' + t];
    const hit = camps.filter((c) => c.network === net && (norm(c.campaign) === t || (t.length >= 40 && norm(c.campaign).startsWith(t))));   // {{campaign.name}}, cut at 50 characters in older records
    return hit.length === 1 ? hit[0].campaign_id : null;
  };
}
const splitUc = (uc) => { const [c, ...a] = String(uc || '').split(' / '); return [c || null, a.join(' / ') || null]; };

export async function adsReport(b) {
  if (!isDay(b.from) || !isDay(b.to) || b.to < b.from) bad('bad_range');
  await Promise.all([ensureTable(), ensureEvents()]);
  const first = (await one('select min(day)::text d from ad_stats'))?.d || b.from;
  const from = b.from < first && first <= b.to ? first : b.from, to = b.to;   // "all time" starts at the first day with ads
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  if (days > 800) bad('range_too_long');
  const prevTo = add(from, -1), prevFrom = add(from, -days);
  const [stats, camps, ords, ses, cfg, detail, prods] = await Promise.all([
    q(`select day::text, network, campaign_id, campaign, spend, impressions, clicks, reach, landing, conversions, conv_value from ad_stats
       where day between $1::date and $2::date order by day`, [prevFrom, to]),
    q(`select distinct on (network, campaign_id) network, campaign_id, campaign from ad_stats order by network, campaign_id, day desc`),
    // Purchases are the shop's own orders that were really paid (confirmed by the payment company), never what a network reports.
    // Orders from before ad_src was saved: the last ad among this visitor's visits in the 30 days before the purchase.
    q(`with o as (select o.id, o.number, o.created_at, (o.created_at at time zone '${TZ}')::date::text as day, o.total, to_jsonb(o)->>'ref_src' ref, to_jsonb(o)->'ad_src' ad
           from orders o where o.status = 'paid' and ${RANGE('o.created_at')}),
         b as (select distinct on (ord) ord, vid, sid, ts from site_events where t = 'buy' and ord in (select number from o) order by ord, ts),
         p as (select vid, sid, ts, ch, paid, uc from site_events where t = 'pv' and ch is not null and vid in (select vid from b)),
         a as (select distinct on (b.ord) b.ord, p.ch, p.uc from b join p on p.vid = b.vid and p.paid and p.ch in ('meta','google','tiktok') and p.ts <= b.ts and p.ts > b.ts - interval '30 days' order by b.ord, p.ts desc),
         f as (select distinct on (b.ord) b.ord, p.ch, p.paid from b join p on p.sid = b.sid order by b.ord, p.ts)
       select o.id, o.number, o.day, o.total, o.ref, o.ad, a.ch ach, a.uc auc, f.ch from o left join a on a.ord = o.number left join f on f.ord = o.number order by o.created_at desc`, [prevFrom, to]),
    q(`with s as (select sid,
           (array_agg(ch order by ts) filter (where t = 'pv' and ch is not null))[1] ch, (array_agg(paid order by ts) filter (where t = 'pv' and ch is not null))[1] paid,
           (array_agg(uc order by ts) filter (where t = 'pv' and ch is not null))[1] uc,
           bool_or(t = 'vi') vi, bool_or(t = 'atc') atc, bool_or(t = 'co') co, bool_or(t = 'buy') buy
         from site_events where ${RANGE('ts')} and t in ('pv','vi','atc','co','buy') group by sid)
       select ch, uc, count(*)::int visits, count(*) filter (where vi)::int vi, count(*) filter (where atc)::int atc, count(*) filter (where co)::int co, count(*) filter (where buy)::int buy
       from s where paid and ch in ('meta','tiktok','google') group by ch, uc`, [from, to]),
    getCfg(),
    q(`select network, kind, campaign_id, key, max(label) label, sum(spend)::float8 spend, sum(impressions)::int impressions, sum(clicks)::int clicks,
         sum(conversions)::float8 conversions, sum(conv_value)::float8 conv_value
       from ad_detail where day between $1::date and $2::date group by network, kind, campaign_id, key`, [from, to]),
    q(`select id, title, to_jsonb(p)->>'zappy_id' z from products p`).catch(() => []),
  ]);
  const find = campaignFinder(camps, cfg.tags);
  const orders = ords.map((o) => {
    const out = { id: o.id, number: o.number, day: o.day, n: 1, rev: Number(o.total) || 0, net: 'unknown', paid: false };
    const src = o.ref ? refNet(o.ref) : null, p = String(o.ref || '').split(' · ')[0].split(' / ');
    const ad = o.ad ? [o.ad.n, o.ad.id, o.ad.c, o.ad.a] : src?.[1] && NETS.includes(src[0]) ? [src[0], null, p[2] || null, p[3] || null] : o.ach ? [o.ach, null, ...splitUc(o.auc)] : null;
    if (ad) {
      const [net, id, tag, name] = ad, last = src ? src[0] : o.ch;
      const x = o.ad || {};   // Google: keyword, match type, ad group, device, network, Shopping product (only on orders that kept ad_src)
      return { ...out, net, paid: true, cid: find(net, id, tag), tag: tag || id || null, ad: name || null, via: last && last !== net ? last : null,   // via: the customer came back from somewhere else before buying
        kw: x.k || null, mt: x.m || null, ag: x.g || null, dev: x.d || null, gn: x.w || null, prod: x.p || null };
    }
    const ch = src ? src[0] : o.ch;
    return { ...out, net: NETS.includes(ch) ? ch : ch ? 'other' : 'unknown' };
  });
  const vm = new Map();   // ad visits per campaign; cid null = the link did not say which campaign
  for (const v of ses) {
    const [tag] = splitUc(v.uc), cid = find(v.ch, null, tag), k = v.ch + '|' + (cid || '?' + (tag || ''));
    const g = vm.get(k) || { ch: v.ch, cid, tag: cid ? null : tag, visits: 0, vi: 0, atc: 0, co: 0, buy: 0 };
    for (const f of ['visits', 'vi', 'atc', 'co', 'buy']) g[f] += v[f];
    vm.set(k, g);
  }
  // names of the Shopping products that appear (Google reports the feed's id: the old store's id, else the shop's own)
  const want = new Set([...orders.map((o) => o.prod), ...detail.filter((d) => d.kind === 'prod').map((d) => d.key)].filter(Boolean).map((v) => String(v).toLowerCase()));
  const products = {};
  for (const p of prods) for (const k of [p.z, p.id]) if (k && want.has(String(k).toLowerCase())) products[String(k).toLowerCase()] = p.title;
  return { from, to, prev: { from: prevFrom, to: prevTo }, first, stats, camps, orders, visits: [...vm.values()], detail, products, cfg: publicCfg(cfg) };
}
