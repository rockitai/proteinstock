// The store's own visit statistics (admin → "נתוני כניסות").
//   collect(req, res)  POST /api/s  (rewrite → /api/ops?fn=s), sent by js/stats.js on storefront pages. Public, no cookies.
//   traffic(b), heatmap(b)  admin reports, called from api/reports.js.
// Stored: anonymous random visitor/visit ids, page path, traffic source (referrer host, utm_*, which ad click id was present),
// device type / OS / in-app browser from the user agent, city + region from Vercel's geo headers (the IP itself is never stored),
// clicks (x share of page width, y px, element label), scroll depth, active seconds and store events. Rows older than 90 days are deleted.
import { q, one } from './db.js';
import { json, readJson, clientIp } from './http.js';

const TZ = 'Asia/Jerusalem';
const KEEP_DAYS = 90;
const ID = /^[a-z0-9]{8,32}$/i;
const TYPES = new Set(['pv', 'ck', 'lv', 'vi', 'atc', 'co', 'buy', 'q', 'ct', 'ld']);
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|meta-externalagent|bytespider|preview|headless|lighthouse|pingdom|uptime|monitor|python|curl|wget|httpclient|axios|node-fetch|go-http|java\/|vercel|scan|check/i;

let ready;
export function ensureTable() {
  ready = ready || q(`create table if not exists site_events (
      id bigserial primary key, ts timestamptz not null default now(),
      vid text not null, sid text not null, pv text, t text not null, path text not null,
      ch text, paid boolean, ref text, us text, um text, uc text, vn int,
      dev text, os text, app text, city text, reg text, ctry text,
      x real, y int, vw int, el text, dead boolean, rage boolean,
      depth smallint, secs int, pid text, val numeric, sq text, ord text);
    create index if not exists site_events_ts on site_events (ts);
    create index if not exists site_events_sid on site_events (sid);
    create index if not exists site_events_path_t on site_events (path, t, ts);`).catch((e) => { ready = null; throw e; });
  return ready;
}

/* ---------- where the visit came from ---------- */
export function channel(ref, us, um, click, app) {
  const s = String(us || '').toLowerCase(), m = String(um || '').toLowerCase(), r = String(ref || '').toLowerCase();
  const paidM = /cpc|ppc|paid|^ads?$|cpm|display|shopping|sponsored|boost/.test(m);
  if (click === 'tt' || /tiktok/.test(s) || /(^|\.)tiktok\.com$/.test(r) || app === 'tiktok') return ['tiktok', click === 'tt' || paidM];
  if (/^(fb|ig|facebook|instagram|meta|an)$|facebook|instagram/.test(s) || /(^|\.)(facebook|instagram|fb|messenger)\.(com|me)$/.test(r) || app === 'facebook' || app === 'instagram' || click === 'fb') return ['meta', paidM];
  if (click === 'g' || /google|youtube_ads/.test(s) || /(^|\.)google\.[a-z.]+$|googleadservices|googlesyndication/.test(r)) return ['google', click === 'g' || paidM];
  if (/whatsapp|^wa$/.test(s) || /whatsapp|(^|\.)wa\.me$/.test(r)) return ['whatsapp', false];
  if (/mail|newsletter|activetrail/.test(s) || /mail|newsletter/.test(m) || /mail\.|activetrail|outlook\.|gmail/.test(r)) return ['email', false];
  if (/chatgpt|openai|perplexity|gemini|copilot|claude/.test(s) || /chatgpt\.com|openai\.com|perplexity\.ai|gemini\.google|copilot\.microsoft|claude\.ai/.test(r)) return ['ai', false];
  if (/youtube/.test(s) || /youtube\.com|youtu\.be/.test(r)) return ['youtube', paidM];
  if (/bing\.|yahoo\.|duckduckgo\.|yandex\.|ecosia\.|baidu\./.test(r)) return ['search', false];
  if (s) return ['other', paidM];
  if (r) return ['referral', false];
  return ['direct', false];
}
function device(ua, w) {
  const dev = /iPad|Tablet|Android(?!.*Mobile)/i.test(ua) ? 'tablet' : /Mobi|iPhone|iPod|Android/i.test(ua) ? 'mobile' : w && w < 760 ? 'mobile' : 'desktop';
  const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Android/i.test(ua) ? 'Android' : /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /CrOS|Linux/i.test(ua) ? 'Linux' : 'אחר';
  const app = /musical_ly|BytedanceWebview|TikTok|trill_/i.test(ua) ? 'tiktok' : /Instagram/i.test(ua) ? 'instagram' : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? 'facebook' : null;
  return { dev, os, app };
}
const hdr = (req, k) => { const v = req.headers[k]; if (!v) return null; try { return decodeURIComponent(String(v)).slice(0, 60); } catch { return String(v).slice(0, 60); } };
const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null; };

/* ---------- POST /api/s ---------- */
const hits = new Map();   // per-instance flood guard: at most 240 requests a minute from one address
export async function collect(req, res) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOT.test(ua)) return json(res, { ok: true });
  const ip = clientIp(req), minute = Math.floor(Date.now() / 60000), h = hits.get(ip);
  if (h && h.m === minute) { if (++h.n > 240) return json(res, { ok: false }, 429); } else hits.set(ip, { m: minute, n: 1 });
  if (hits.size > 5000) hits.clear();
  const b = await readJson(req, 20000);
  if (!ID.test(b.v || '') || !ID.test(b.s || '') || !ID.test(b.pv || '') || !Array.isArray(b.e)) return json(res, { error: 'bad' }, 400);
  const path = String(b.p || '/').split(/[?#]/)[0].slice(0, 200);
  if (!path.startsWith('/') || /^\/(admin|api)\b/.test(path)) return json(res, { error: 'bad' }, 400);
  const rows = [];
  for (const e of b.e.slice(0, 80)) {
    if (!e || !TYPES.has(e.t)) continue;
    const r = { vid: b.v, sid: b.s, pv: b.pv, t: e.t, path };
    if (e.t === 'pv') {
      const d = device(ua, num(e.w, 0, 10000));
      const ref = str(e.r, 100), click = ['tt', 'g', 'fb'].includes(e.c) ? e.c : null;
      const [ch, paid] = channel(ref, e.us, e.um, click, d.app);
      Object.assign(r, d, { ch, paid, ref, us: str(e.us, 60), um: str(e.um, 60), uc: str(e.uc, 80), vn: num(e.n, 1, 100000), vw: num(e.w, 0, 10000),
        city: hdr(req, 'x-vercel-ip-city'), reg: hdr(req, 'x-vercel-ip-country-region'), ctry: hdr(req, 'x-vercel-ip-country'), pid: str(e.pid, 40) });
    } else if (e.t === 'ck') {
      Object.assign(r, { x: num(e.x, 0, 1), y: num(e.y, 0, 100000), vw: num(e.w, 0, 10000), el: str(e.el, 50), dead: e.k ? true : null, rage: e.rg ? true : null });
      if (r.x == null || r.y == null) continue;
    } else if (e.t === 'lv') {
      Object.assign(r, { depth: num(e.d, 0, 100), secs: num(e.sec, 0, 3600) });
    } else {
      Object.assign(r, { pid: str(e.pid, 40), val: num(e.val, 0, 1e6), sq: str(e.q, 80), ord: str(e.ord, 30), el: str(e.el, 30) });
    }
    rows.push(r);
  }
  if (!rows.length) return json(res, { ok: true });
  await ensureTable();
  await q(`insert into site_events (vid,sid,pv,t,path,ch,paid,ref,us,um,uc,vn,dev,os,app,city,reg,ctry,x,y,vw,el,dead,rage,depth,secs,pid,val,sq,ord)
    select vid,sid,pv,t,path,ch,paid,ref,us,um,uc,vn,dev,os,app,city,reg,ctry,x,y,vw,el,dead,rage,depth,secs,pid,val,sq,ord
    from jsonb_to_recordset($1::jsonb) as x(vid text,sid text,pv text,t text,path text,ch text,paid boolean,ref text,us text,um text,uc text,vn int,
      dev text,os text,app text,city text,reg text,ctry text,x real,y int,vw int,el text,dead boolean,rage boolean,depth smallint,secs int,pid text,val numeric,sq text,ord text)`,
    [JSON.stringify(rows)]);
  if (Math.random() < 0.005) q(`delete from site_events where ts < now() - interval '${KEEP_DAYS} days'`).catch(() => {});
  return json(res, { ok: true });
}

/* ---------- admin reports ---------- */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = (m) => { const e = new Error(m); e.bad = true; throw e; };
const range = (b) => {
  if (!DAY.test(b.from || '') || !DAY.test(b.to || '')) bad('bad_range');
  return [b.from, b.to];
};
const IN_RANGE = `ts >= ($1::date)::timestamp at time zone '${TZ}' and ts < ($2::date + 1)::timestamp at time zone '${TZ}'`;

// one row per visit, then everything else is counted from these rows in JS
async function visits(from, to) {
  return q(`select sid, min(vid) vid, min(ts) start,
      extract(dow from min(ts) at time zone '${TZ}')::int as dow, extract(hour from min(ts) at time zone '${TZ}')::int as hr,
      to_char(min(ts) at time zone '${TZ}', 'YYYY-MM-DD') as day,
      count(*) filter (where t = 'pv')::int pvs,
      (array_agg(path order by ts) filter (where t = 'pv'))[1:6] paths,
      (array_agg(path order by ts desc) filter (where t = 'pv'))[1] exitp,
      (array_agg(ch order by ts) filter (where t = 'pv' and ch is not null))[1] ch,
      (array_agg(paid order by ts) filter (where t = 'pv' and ch is not null))[1] paid,
      (array_agg(ref order by ts) filter (where t = 'pv' and ref is not null))[1] ref,
      (array_agg(concat_ws(' / ', us, um, uc) order by ts) filter (where t = 'pv' and us is not null))[1] utm,
      (array_agg(dev order by ts) filter (where t = 'pv'))[1] dev,
      (array_agg(os order by ts) filter (where t = 'pv'))[1] os,
      (array_agg(app order by ts) filter (where t = 'pv' and app is not null))[1] app,
      (array_agg(city order by ts) filter (where t = 'pv' and city is not null))[1] city,
      min(vn) filter (where t = 'pv') vn,
      coalesce(sum(secs) filter (where t = 'lv'), 0)::int secs,
      bool_or(t = 'vi') vi, bool_or(t = 'atc') atc, bool_or(t = 'co') co, bool_or(t = 'buy') buy,
      coalesce(sum(val) filter (where t = 'buy'), 0) rev,
      count(*) filter (where t = 'ct')::int ct
    from site_events where ${IN_RANGE} group by sid
    having count(*) filter (where t = 'pv') > 0
    order by min(ts) desc limit 50000`, [from, to]);
}

export async function traffic(b) {
  await ensureTable();
  const [from, to] = range(b);
  const [V, pages, prods, searches, contacts, coupons, live, meta] = await Promise.all([
    visits(from, to),
    q(`with v as (select pv, path, max(depth) depth, coalesce(sum(secs), 0) secs from site_events where ${IN_RANGE} and t in ('pv','lv') group by pv, path having bool_or(t = 'pv'))
       select path, count(*)::int views, round(avg(depth))::int depth, round(avg(secs))::int secs from v group by path order by views desc limit 60`, [from, to]),
    q(`with e as (select pid, t, sid from site_events where ${IN_RANGE} and pid is not null and t in ('vi','atc')),
         sold as (select i.product_id pid, sum(i.qty)::int qty, count(distinct o.id)::int orders, sum(i.line_total) revenue
           from order_items i join orders o on o.id = i.order_id
           where o.status = 'paid' and o.created_at >= ($1::date)::timestamp at time zone '${TZ}' and o.created_at < ($2::date + 1)::timestamp at time zone '${TZ}'
           group by i.product_id),
         seen as (select pid, count(distinct sid) filter (where t = 'vi')::int views, count(distinct sid) filter (where t = 'atc')::int carts from e group by pid)
       select coalesce(seen.pid, sold.pid::text) pid, coalesce(views, 0) views, coalesce(carts, 0) carts, coalesce(sold.qty, 0) qty, coalesce(sold.orders, 0) orders,
         coalesce(sold.revenue, 0) revenue, p.title, p.image
       from seen full join sold on sold.pid::text = seen.pid left join products p on p.id::text = coalesce(seen.pid, sold.pid::text)
       order by coalesce(views, 0) + coalesce(sold.orders, 0) * 5 desc limit 40`, [from, to]).catch((e) => { console.error('stats products', e.message); return []; }),
    q(`select lower(sq) q, count(*)::int n from site_events where ${IN_RANGE} and t = 'q' and sq is not null group by 1 order by n desc limit 30`, [from, to]),
    q(`select coalesce(el, '') kind, t, count(*)::int n from site_events where ${IN_RANGE} and t in ('ct','ld') group by 1, 2 order by n desc`, [from, to]),
    q(`with b as (select distinct on (e.ord) e.ord, e.sid from site_events e where ${IN_RANGE} and e.t = 'buy' and e.ord is not null),
         c as (select distinct on (sid) sid, ch from site_events where sid in (select sid from b) and t = 'pv' and ch is not null order by sid, ts)
       select o.coupon_code code, coalesce(c.ch, 'direct') ch, count(*)::int n, sum(o.total) revenue
       from b join orders o on o.number = b.ord left join c on c.sid = b.sid
       where o.status = 'paid' and o.coupon_code is not null group by 1, 2 order by n desc limit 40`, [from, to]).catch(() => []),
    q(`select path, count(distinct sid)::int n from site_events where ts > now() - interval '5 minutes' and t in ('pv','ck','lv') group by path order by n desc limit 10`),
    one(`select min(ts) first, pg_total_relation_size('site_events') bytes, (select count(*) from site_events)::int rows from site_events`),
  ]);
  return { ...summarize(V, from, to), pages, products: prods, searches, contacts, coupons, live, first: meta?.first || null, bytes: Number(meta?.bytes || 0), rows: meta?.rows || 0, truncated: V.length >= 50000 };
}

// visits → the numbers the admin page shows (small answer, whatever the traffic)
function summarize(V, from, to) {
  const group = (keyOf, top) => {
    const m = new Map();
    for (const v of V) {
      const k = keyOf(v); if (k == null || k === '') continue;
      let g = m.get(k); if (!g) m.set(k, g = { key: k, visits: 0, vids: new Set(), bounce: 0, pvs: 0, secs: 0, vi: 0, atc: 0, co: 0, buy: 0, rev: 0 });
      g.visits++; g.vids.add(v.vid); g.pvs += v.pvs; g.secs += v.secs; if (v.pvs <= 1) g.bounce++;
      if (v.vi) g.vi++; if (v.atc) g.atc++; if (v.co) g.co++; if (v.buy) g.buy++; g.rev += Number(v.rev) || 0;
    }
    return [...m.values()].map(({ vids, ...g }) => ({ ...g, visitors: vids.size, rev: Math.round(g.rev * 100) / 100 })).sort((x, y) => y.visits - x.visits).slice(0, top || 30);
  };
  const vids = new Set(V.map((v) => v.vid));
  const daily = new Map();
  for (let d = from; d <= to; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) { daily.set(d, { day: d, visits: 0, vids: new Set(), pvs: 0 }); if (daily.size > 800) break; }
  const hours = Array.from({ length: 7 }, () => Array(24).fill(0));
  const flows = new Map(), depthB = { 1: 0, 2: 0, '3-5': 0, '6+': 0 };
  for (const v of V) {
    const d = daily.get(v.day); if (d) { d.visits++; d.vids.add(v.vid); d.pvs += v.pvs; }
    hours[v.dow][v.hr]++;
    depthB[v.pvs <= 1 ? 1 : v.pvs === 2 ? 2 : v.pvs <= 5 ? '3-5' : '6+']++;
    const steps = (v.paths || []).filter((p, i, a) => p && p !== a[i - 1]).slice(0, 4);
    if (steps.length >= 2) { const k = steps.join(' › '); flows.set(k, (flows.get(k) || 0) + 1); }
  }
  const n = V.length, pvs = V.reduce((s, v) => s + v.pvs, 0);
  return {
    kpi: { visits: n, visitors: vids.size, pageviews: pvs, bounce: V.filter((v) => v.pvs <= 1).length, secs: V.reduce((s, v) => s + v.secs, 0),
      newv: V.filter((v) => v.vn === 1).length, returning: V.filter((v) => v.vn > 1).length, contacts: V.reduce((s, v) => s + v.ct, 0) },
    funnel: { visits: n, vi: V.filter((v) => v.vi).length, atc: V.filter((v) => v.atc).length, co: V.filter((v) => v.co).length, buy: V.filter((v) => v.buy).length },
    daily: [...daily.values()].map(({ vids: s, ...d }) => ({ ...d, visitors: s.size })),
    channels: group((v) => (v.ch || 'direct') + (v.paid ? ':paid' : ''), 20),
    utm: group((v) => v.utm, 30),
    refs: group((v) => v.ref, 30),
    landing: group((v) => (v.paths || [])[0], 30),
    exits: group((v) => v.exitp, 30),
    devices: group((v) => v.dev, 5), os: group((v) => v.os, 8), apps: group((v) => v.app || 'none', 5), cities: group((v) => v.city, 25),
    hours, depth: depthB,
    flows: [...flows].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([path, visits]) => ({ path, visits })),
  };
}

// clicks on one page (or on all product pages: path '/product/*'), for the heatmap overlay
export async function heatmap(b) {
  await ensureTable();
  const [from, to] = range(b);
  const mobile = b.dev !== 'desktop';
  const all = b.path === '/product/*';
  const path = all ? '/product/%' : String(b.path || '/').slice(0, 200);
  const P = [from, to, path];
  const W = mobile ? 'vw < 768' : 'vw >= 768';
  const pathSql = all ? 'path like $3' : 'path = $3';
  const [pagesList, clicks, els, depth, sample] = await Promise.all([
    q(`select path, count(*)::int n from site_events where ${IN_RANGE} and t = 'ck' group by path order by n desc limit 40`, [from, to]),
    q(`select round(x::numeric, 3)::float x, y from site_events where ${IN_RANGE} and t = 'ck' and ${pathSql} and ${W} order by ts desc limit 8000`, P),
    q(`select coalesce(el, '') el, count(*)::int n, count(*) filter (where rage)::int rage, count(*) filter (where dead)::int dead
       from site_events where ${IN_RANGE} and t = 'ck' and ${pathSql} and ${W} group by 1 order by n desc limit 25`, P),
    q(`with v as (select pv, max(depth) d from site_events where ${IN_RANGE} and ${pathSql} and t in ('pv','lv') group by pv having bool_or(t = 'pv'))
       select count(*)::int views, count(*) filter (where d >= 25)::int d25, count(*) filter (where d >= 50)::int d50, count(*) filter (where d >= 75)::int d75, count(*) filter (where d >= 95)::int d100 from v`, P),
    all ? one(`select path from site_events where ${IN_RANGE} and t = 'ck' and path like '/product/%' group by path order by count(*) desc limit 1`, [from, to]) : null,
  ]);
  return { pages: pagesList, clicks: clicks.map((c) => [c.x, c.y]), elements: els, depth: depth[0] || {}, sample: all ? (sample?.path || null) : path };
}
