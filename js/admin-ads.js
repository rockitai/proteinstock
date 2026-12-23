/* Admin → "פרסום": advertising numbers from Meta, Google Ads and TikTok next to the shop's own orders and visits.
   Reads /api/reports actions "ads", "ads_sync", "ads_settings" (api/_lib/ads.js). Uses the admin globals: esc, setBar, pane, toast, the back office
   helpers from js/admin-bo.js (boApi, boRange*, boMoney, boFmtDay, boLoading, boError, boHash, boCsv) and stNum / stPctS / stTable from js/admin-stats.js. */
const AD = { net: 'all', camp: '', metric: 'spend', sort: 'spend', dir: -1, tab: 'overview', data: null, key: '', synced: false };
const AD_ICO = {
  ads: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.2v3.6h2.6L13 15.5v-11L5.6 8.2z"/><path d="M6.5 12l.9 4h2l-.8-3.2M15.6 7.6a3.4 3.4 0 0 1 0 4.8"/></svg>',
};
/* one fixed color per network (checked for color blindness); the name is always written next to it */
const AD_NET = { meta: ['פייסבוק / אינסטגרם', '#257de0'], google: ['גוגל', '#f47230'], tiktok: ['טיקטוק', '#00b894'] };
const AD_KEYS = Object.keys(AD_NET);
/* the shop knows where an order came from only since this day: orders from ads are compared only with what was spent since then */
const AD_SRC = { google: 'גוגל', meta: 'פייסבוק / אינסטגרם', tiktok: 'טיקטוק', email: 'הניוזלטר', whatsapp: 'וואטסאפ', ai: 'צ׳אט AI', search: 'מנוע חיפוש', referral: 'אתר אחר', other: 'קישור אחר' };
const AD_SINCE = '2026-12-10', adSince = l => l.filter(x => x.day >= AD_SINCE);
const adDot = n => `<span class="st-dot" style="background:${AD_NET[n][1]}"></span>`;
const adShort = n => ({ meta: 'מטא', google: 'גוגל', tiktok: 'טיקטוק' })[n];
const adDiv = (a, b) => (b > 0 ? a / b : null);
const adM = v => (v == null ? '—' : boMoney(v));
const adX = v => (v == null ? '—' : v.toLocaleString('he-IL', { maximumFractionDigits: 2 }));
const adPct = v => (v == null ? '—' : (v * 100).toLocaleString('he-IL', { maximumFractionDigits: 2 }) + '%');
const adZero = () => ({ spend: 0, impressions: 0, clicks: 0, reach: 0, landing: 0, conversions: 0, conv_value: 0 });
const adSum = rows => rows.reduce((t, r) => { for (const k in t) t[k] += Number(r[k]) || 0; return t; }, adZero());
const adOrd = list => list.reduce((t, o) => { t.n += o.n; t.rev += Number(o.rev) || 0; return t; }, { n: 0, rev: 0 });
const AD_METRIC = {
  spend: ['הוצאה', r => r.spend, boMoney], impressions: ['חשיפות', r => r.impressions, stNum], clicks: ['קליקים', r => r.clicks, stNum],
  buys: ['רכישות', null, stNum],   // paid orders of the shop, by the ad's network
};

/* ---------- entry ---------- */
const ads = () => { boCur = { view: 'ads' }; boHash('ads'); adView(); };
async function adView() {
  setBar('ads', 'פרסום', `<button class="btn" id="ad-csv">${ICO.dl}ייצוא ל-Excel</button>`);
  document.getElementById('panel').classList.add('gray'); document.getElementById('pane').classList.add('wide');
  const tabs = [['overview', 'סקירה'], ['campaigns', 'קמפיינים'], ['google', 'גוגל: מילים ומוצרים'], ['days', 'לפי יום'], ['setup', 'חיבורים והגדרות']];
  pane().innerHTML = `<div class="bo-top">${boRangeHtml('ad-r')}
      <div class="tb st-tabs ad-nets" role="group" aria-label="רשת">${[['all', 'כל הרשתות'], ...AD_KEYS.map(k => [k, AD_NET[k][0]])].map(([k, v]) => `<button data-net="${k}" aria-pressed="${AD.net === k}">${k === 'all' ? '' : adDot(k) + ' '}${v}</button>`).join('')}</div>
      <select id="ad-camp" aria-label="קמפיין"><option value="">כל הקמפיינים</option></select></div>
    <div class="tb st-tabs ad-tabs" role="tablist">${tabs.map(([k, v]) => `<button role="tab" data-adt="${k}" aria-selected="${AD.tab === k}">${v}</button>`).join('')}</div>
    <div id="ad-body">${boLoading()}</div>`;
  boBindRange('ad-r', adView);
  document.querySelectorAll('[data-net]').forEach(b => b.onclick = () => { AD.net = b.dataset.net; AD.camp = ''; document.querySelectorAll('[data-net]').forEach(x => x.setAttribute('aria-pressed', x === b)); adDraw(); });
  document.querySelectorAll('[data-adt]').forEach(b => b.onclick = () => adTab(b.dataset.adt));
  document.getElementById('ad-camp').onchange = e => { AD.camp = e.target.value; adDraw(); };
  document.getElementById('ad-csv').onclick = adCsv;
  if (!(await adLoad())) return;
  adDraw();
  if (!AD.synced && AD.data.cfg.meta) {   // Meta is read again when the tab is opened (at most once every 3 hours)
    AD.synced = true;
    const { data } = await boApi('ads_sync', {});
    if (data && data.synced) { AD.key = ''; if (await adLoad()) adDraw(); }
  }
}
function adTab(t) { AD.tab = t; document.querySelectorAll('[data-adt]').forEach(x => x.setAttribute('aria-selected', x.dataset.adt === t)); adDraw(); }
async function adLoad() {
  const { from, to } = boRange(), key = from + to;
  if (AD.key === key && AD.data) return true;
  const { data, error } = await boApi('ads', { from, to });
  const body = document.getElementById('ad-body'); if (!body) return false;
  const now = boRange(); if (now.from + now.to !== key) return false;   // the range was changed while this one was loading
  if (error) { body.innerHTML = boError(error === 'range_too_long' ? 'הטווח ארוך מדי. בחרו עד שנתיים.' : error); return false; }
  [...data.stats, ...data.camps].forEach(r => { r.campaign = r.campaign.replace(/https:\/\/proteinstock\.co\.il\/?/, '/').replace(/ \/$/, ' דף הבית'); });   // promoted pages: the path is enough
  AD.data = data; AD.key = key;
  return true;
}

/* ---------- numbers for the current filter ---------- */
function adCalc() {
  const D = AD.data, inNet = n => AD.net === 'all' || n === AD.net;
  const rows = D.stats.filter(r => inNet(r.network) && (!AD.camp || r.network + '|' + r.campaign_id === AD.camp));
  const cur = rows.filter(r => r.day >= D.from), prev = rows.filter(r => r.day < D.from);
  const ordCur = D.orders.filter(o => o.day >= D.from), ordPrev = D.orders.filter(o => o.day < D.from);
  const isAd = o => o.paid && AD_KEYS.includes(o.net) && inNet(o.net) && (!AD.camp || o.net + '|' + o.cid === AD.camp), fromAds = l => adOrd(adSince(l).filter(isAd));
  const camps = new Map();
  for (const r of cur) { const k = r.network + '|' + r.campaign_id; let c = camps.get(k); if (!c) camps.set(k, c = { k, network: r.network, last: '', since: 0, buys: 0, rev: 0, visits: 0, ...adZero() }); if (r.day >= AD_SINCE) c.since += Number(r.spend) || 0; c.campaign = r.campaign; for (const f in adZero()) c[f] += Number(r[f]) || 0; if (Number(r.spend) > 0) c.last = r.day; }
  const buys = adSince(ordCur).filter(isAd);
  buys.forEach(o => { const c = camps.get(o.net + '|' + o.cid); if (c) { c.buys++; c.rev += o.rev; } });
  D.visits.forEach(v => { const c = camps.get(v.ch + '|' + v.cid); if (c) c.visits += v.visits; });
  return { D, cur, prev, buys, T: adSum(cur), P: adSum(prev), hasPrev: prev.length > 0, site: adOrd(ordCur), sitePrev: adOrd(ordPrev), ad: fromAds(ordCur), adPrev: fromAds(ordPrev), adSpend: adSum(adSince(cur)).spend, adPart: D.from < AD_SINCE, adHasPrev: D.prev.from >= AD_SINCE && prev.length > 0, ordCur,
    unknown: adOrd(adSince(ordCur).filter(o => o.net === 'unknown')), camps: [...camps.values()] };
}
function adDraw() {
  const body = document.getElementById('ad-body'); if (!body || !AD.data) return;
  const all = new Map(); AD.data.stats.filter(r => r.day >= AD.data.from && (AD.net === 'all' || r.network === AD.net)).forEach(r => { const k = r.network + '|' + r.campaign_id, c = all.get(k) || { n: r.campaign, s: 0, net: r.network }; c.s += Number(r.spend); all.set(k, c); });
  if (AD.camp && !all.has(AD.camp)) AD.camp = '';
  const sel = document.getElementById('ad-camp');
  sel.innerHTML = '<option value="">כל הקמפיינים</option>' + [...all].sort((a, b) => b[1].s - a[1].s).map(([k, c]) => `<option value="${esc(k)}"${k === AD.camp ? ' selected' : ''}>${esc(adShort(c.net) + ' · ' + c.n)}</option>`).join('');
  if (AD.tab === 'setup') return adSetup(body);
  const C = adCalc();
  if (AD.tab === 'google') { body.innerHTML = adGoogle(C) + adNote(C); body.querySelectorAll('[data-ord]').forEach(b => b.onclick = () => boOrder(b.dataset.ord, { view: 'ads' })); return; }
  if (!C.cur.length) { body.innerHTML = `<section class="sp-card"><p class="sp-empty">אין נתוני פרסום בתקופה ובסינון שנבחרו.</p></section>` + adNote(C); return; }
  body.innerHTML = (AD.tab === 'overview' ? adOverview(C) : AD.tab === 'campaigns' ? adCampaigns(C) : adDays(C)) + adNote(C);
  if (AD.tab === 'overview') {
    adChart(C);
    body.querySelectorAll('[data-am]').forEach(b => b.onclick = () => { AD.metric = b.dataset.am; body.querySelectorAll('[data-am]').forEach(x => x.setAttribute('aria-selected', x === b)); adChart(C); });
  }
  body.querySelectorAll('[data-ord]').forEach(b => b.onclick = () => boOrder(b.dataset.ord, { view: 'ads' }));
  body.querySelectorAll('[data-asort]').forEach(b => b.onclick = () => { const k = b.dataset.asort; AD.dir = AD.sort === k ? -AD.dir : -1; AD.sort = k; adDraw(); });
  body.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { AD.camp = b.dataset.pick; adTab('overview'); });
}
function adNote(C) {
  const s = C.D.cfg.sync || {};
  return `<p class="who st-note">עודכן לאחרונה: ${AD_KEYS.map(n => `${adShort(n)} ${s[n] ? esc(boWhen(s[n])) : 'עוד לא'}`).join(' · ')}. ההוצאות מוצגות כמו בחשבונות הפרסום ועשויות להיות לפני מע״מ. רכישה היא הזמנה ששולמה באתר, והיא נספרת לקמפיין של המודעה האחרונה שהלקוח לחץ עליה ב-30 הימים שלפני ההזמנה. סכומי ההזמנות כוללים מע״מ ומשלוח.</p>`;
}

/* ---------- overview ---------- */
function adDelta(cur, prev, has, lessIsBetter) {
  if (!has || cur == null || !prev) return '';
  const p = Math.round((cur / prev - 1) * 100); if (!p) return '<span class="bo-d">ללא שינוי</span>';
  const cls = lessIsBetter == null ? '' : (p > 0) === !lessIsBetter ? ' up' : ' down';
  return `<span class="bo-d${cls}" title="לעומת התקופה הקודמת באותו אורך"><bdi>${p > 0 ? '▲' : '▼'} ${Math.abs(p).toLocaleString('he-IL')}%</bdi></span>`;
}
function adOverview(C) {
  const { T, P, hasPrev: h, site, sitePrev } = C, one = !!AD.camp;
  const tile = (l, v, d, s) => `<div class="bo-tile"><span class="bo-tl">${l}</span><span class="bo-tv">${v}</span><span class="bo-ts">${d || ''}${s ? `<span>${s}</span>` : ''}</span></div>`;
  const cpc = adDiv(T.spend, T.clicks), ctr = adDiv(T.clicks, T.impressions), cpm = adDiv(T.spend * 1000, T.impressions), cpa = adDiv(C.adSpend, C.ad.n);
  const m = C.D.cfg.margin, all = AD.net === 'all' && !one;
  const since = C.adPart ? ' · נמדד מ-10.12.2026' : '';
  const profit = m && all ? site.rev * m / 100 - T.spend : null;
  return `<div class="bo-tiles bo-tiles4">
      ${tile('הוצאה על פרסום', boMoney(T.spend), adDelta(T.spend, P.spend, h), '')}
      ${tile('חשיפות', stNum(T.impressions), adDelta(T.impressions, P.impressions, h, false), `${adM(cpm)} לאלף חשיפות`)}
      ${tile('קליקים', stNum(T.clicks), adDelta(T.clicks, P.clicks, h, false), `${adPct(ctr)} מהחשיפות`)}
      ${tile('עלות לקליק', adM(cpc), adDelta(cpc, adDiv(P.spend, P.clicks), h, true), '')}
      ${tile('רכישות מהפרסום', stNum(C.ad.n), adDelta(C.ad.n, C.adPrev.n, C.adHasPrev, false), 'הזמנות ששולמו באתר' + since)}
      ${tile('עלות לרכישה', adM(cpa), adDelta(cpa, adDiv(P.spend, C.adPrev.n), C.adHasPrev, true), C.ad.n ? '' : 'אין רכישות בתקופה הזו')}
      ${tile('הכנסות מהפרסום', boMoney(C.ad.rev), adDelta(C.ad.rev, C.adPrev.rev, C.adHasPrev, false), `${adX(adDiv(C.ad.rev, C.adSpend))} ₪ על כל ₪ פרסום`)}
      ${all ? tile('כל הכנסות האתר', boMoney(site.rev), adDelta(site.rev, sitePrev.rev, h, false), `${stNum(site.n)} הזמנות · הפרסום הוא ${adPct(adDiv(T.spend, site.rev))} מההכנסות`) : ''}
      ${profit != null ? tile(profit < 0 ? 'הפסד אחרי פרסום' : 'רווח אחרי פרסום', `<bdi dir="ltr">${profit < 0 ? '-' : ''}${boMoney(Math.abs(profit))}</bdi>`, '', `לפי ${adX(m)}% רווח שהגדרתם, על כל מכירות האתר`) : ''}
    </div>
    ${adInsights(C)}
    <section class="sp-card sp-pad bo-chart-card"><div class="bo-chart-h"><h2>לאורך זמן</h2><div class="tb" role="tablist">${[...Object.entries(AD_METRIC).map(([k, v]) => [k, v[0]]), ...(all ? [['vs', 'הוצאה מול הכנסות']] : [])].map(([k, v]) => `<button role="tab" data-am="${k}" aria-selected="${AD.metric === k}">${v}</button>`).join('')}</div></div>
      <div class="ad-leg" id="ad-leg"></div><div class="bo-chart" id="ad-chart"></div></section>
    ${one ? '' : adNetTable(C)}<div class="bo-grid2">${adBuys(C)}${adFunnel(C)}</div>`;
}
function adInsights(C) {
  const out = [], { T, D } = C, m = D.cfg.margin, today = boDay(new Date());
  const act = C.camps.filter(c => c.last >= boAdd(D.to < today ? D.to : today, -1));
  const best = C.camps.filter(c => c.buys).sort((a, b) => b.rev / (b.since || 1) - a.rev / (a.since || 1))[0];
  if (best) out.push(`הקמפיין שמחזיר הכי הרבה: <b>${esc(best.campaign)}</b> (${adShort(best.network)}). ${best.buys === 1 ? 'רכישה אחת' : best.buys + ' רכישות'} ב-${boMoney(best.rev)}, על ${boMoney(best.since)} פרסום.`);
  const waste = act.filter(c => c.since >= 100 && !c.buys).sort((a, b) => b.since - a.since);
  if (waste.length) out.push(`⚠️ ${waste.length === 1 ? 'קמפיין פעיל אחד הוציא' : waste.length + ' קמפיינים פעילים הוציאו יחד'} ${boMoney(waste.reduce((s, c) => s + c.since, 0))} בלי רכישה אחת באתר. הגדול שבהם: <b>${esc(waste[0].campaign)}</b> (${boMoney(waste[0].since)}).`);
  const lose = act.filter(c => c.buys && m && c.rev * m / 100 < c.since);
  if (lose.length) out.push(`${lose.length === 1 ? 'קמפיין פעיל אחד מביא' : lose.length + ' קמפיינים פעילים מביאים'} רכישות, אבל עולה יותר מהרווח עליהן: <b>${esc(lose[0].campaign)}</b>.`);
  const nets = AD_KEYS.map(n => ({ n, ...adSum(C.cur.filter(r => r.network === n)) })).filter(x => x.clicks >= 50).sort((a, b) => a.spend / a.clicks - b.spend / b.clicks);
  if (nets.length > 1) { const a = nets[0], b = nets[nets.length - 1]; out.push(`הקליק הזול ביותר הוא ב<b>${adShort(a.n)}</b> (${boMoney(a.spend / a.clicks)}) והיקר ביותר ב<b>${adShort(b.n)}</b> (${boMoney(b.spend / b.clicks)}). קליק זול לא תמיד מביא מכירה.`); }
  const lost = C.camps.filter(c => c.network !== 'google' && c.clicks >= 100 && c.landing && c.landing / c.clicks < .6).sort((a, b) => b.spend - a.spend)[0];
  if (lost) out.push(`בקמפיין <b>${esc(lost.campaign)}</b> רק ${stPctS(lost.landing, lost.clicks)} מהקליקים הגיעו לדף באתר. כדאי לבדוק את הקישור ואת מהירות הטעינה.`);
  if (m && AD.net === 'all' && !AD.camp && T.spend) { const need = 100 / m, got = C.site.rev / T.spend; out.push(`כדי לא להפסיד צריך ${adX(need)} ₪ מכירות על כל ₪ פרסום. בתקופה הזו כל מכירות האתר הן <b>${adX(got)} ₪</b> על כל ₪ פרסום.`); }
  if (!AD.camp && C.unknown.n) out.push(`${C.unknown.n === 1 ? 'בהזמנה אחת' : 'ב-' + stNum(C.unknown.n) + ' הזמנות'} (${boMoney(C.unknown.rev)}) לא ידוע מאיפה הלקוח הגיע. המדידה פועלת מ-10.12.2026.`);
  const noCamp = C.buys.filter(o => !o.cid);
  if (noCamp.length) out.push(`${noCamp.length === 1 ? 'רכישה אחת הגיעה' : noCamp.length + ' רכישות הגיעו'} ממודעה שהקישור שלה לא אמר מאיזה קמפיין (${[...new Set(noCamp.map(o => adShort(o.net)))].join(', ')}).`);
  const sync = D.cfg.sync || {}, old = AD_KEYS.filter(n => (AD.net === 'all' || AD.net === n) && sync[n] && Date.now() - Date.parse(sync[n]) > 2 * 864e5);
  if (old.length) out.push(`הנתונים של ${old.map(adShort).join(' ושל ')} לא עודכנו יותר מיומיים.`);
  if (D.cfg.meta_error) out.push('העדכון האחרון ממטא נכשל. אפשר לבדוק בלשונית "חיבורים והגדרות".');
  return out.length ? `<section class="sp-card sp-pad st-ins"><h2>💡 מה רואים בנתונים</h2><ul>${out.map(t => `<li>${t}</li>`).join('')}</ul></section>` : '';
}
function adNetTable(C) {
  const line = (name, T, o, sp) => `<tr><td>${name}</td><td class="num"><b>${boMoney(T.spend)}</b></td><td class="num">${stNum(T.impressions)}</td><td class="num">${stNum(T.clicks)}</td><td class="num">${adPct(adDiv(T.clicks, T.impressions))}</td><td class="num">${adM(adDiv(T.spend, T.clicks))}</td><td class="num"><b>${stNum(o.n)}</b></td><td class="num">${adM(adDiv(sp, o.n))}</td><td class="num">${boMoney(o.rev)}</td><td class="num">${adX(adDiv(o.rev, sp))}</td><td class="num mute">${adX(T.conversions)}</td></tr>`;
  const rows = AD_KEYS.filter(n => C.cur.some(r => r.network === n)).map(n => line(`<span class="ad-nn">${adDot(n)} ${AD_NET[n][0]}</span>`, adSum(C.cur.filter(r => r.network === n)), adOrd(adSince(C.ordCur).filter(o => o.paid && o.net === n)), adSum(adSince(C.cur).filter(r => r.network === n)).spend));
  if (rows.length > 1) rows.push(line('<b>סה״כ</b>', C.T, C.ad, C.adSpend));
  return `<section class="sp-card"><div class="bo-ch"><h2>השוואה בין הרשתות</h2><span class="mute">רכישות: הזמנות ששולמו באתר, מ-10.12.2026</span></div>${stTable(['רשת', '#הוצאה', '#חשיפות', '#קליקים', '#אחוז קליקים', '#עלות לקליק', '#רכישות', '#עלות לרכישה', '#הכנסה', '#הכנסה על כל ₪', '#דיווח הרשת'], rows)}</section>`;
}
function adFunnel(C) {
  const v = C.D.visits.filter(x => (AD.net === 'all' || x.ch === AD.net) && (!AD.camp || x.ch + '|' + x.cid === AD.camp)), t = v.reduce((s, x) => { ['visits', 'vi', 'atc', 'co', 'buy'].forEach(k => s[k] += x[k]); return s; }, { visits: 0, vi: 0, atc: 0, co: 0, buy: 0 });
  const steps = [['ביקורים באתר', t.visits], ['צפו במוצר', t.vi], ['הוסיפו לעגלה', t.atc], ['התחילו תשלום', t.co], ['רכשו', t.buy]];
  return `<section class="sp-card sp-pad"><div class="bo-ch"><h2>מה קורה אחרי הקליק</h2><span class="mute">ביקורים ממודעות, מ-10.12.2026</span></div>
    ${t.visits ? `<div class="st-funnel">${steps.map(([l, n], i) => `<div class="st-fs"><div class="st-fl"><span>${l}</span><b>${stNum(n)}</b>${i ? `<span class="mute">${stPctS(n, steps[i - 1][1])} מהשלב הקודם</span>` : ''}</div><div class="st-fb"><i style="width:${Math.max(n ? 1.5 : 0, n / t.visits * 100)}%"></i></div></div>`).join('')}</div>` : '<p class="sp-empty">אין ביקורים מדודים ממודעות בתקופה הזו.</p>'}
    <p class="who">"רכשו" כאן הוא רכישה באותו ביקור. מי שחזר וקנה מאוחר יותר נספר ברכישות.</p></section>`;
}
function adBuys(C) {
  const name = o => { const c = C.D.camps.find(c => c.network === o.net && c.campaign_id === o.cid); return c ? c.campaign : o.tag ? 'קמפיין לא מזוהה: ' + o.tag : 'קמפיין לא ידוע'; };
  return `<section class="sp-card"><div class="bo-ch"><h2>הרכישות שהגיעו מהפרסום</h2><span class="mute">לחיצה פותחת את ההזמנה</span></div>
    ${stTable(['הזמנה', 'קמפיין', '#סכום'], C.buys.slice(0, 100).map(o => `<tr><td><button class="ad-pick" data-ord="${esc(o.id)}">${esc(o.number)}</button><div class="mute">${esc(boFmtDay(o.day))}</div></td><td><div class="bo-name">${esc(name(o))}</div><div class="mute">${adDot(o.net)} ${adShort(o.net)}${o.ad && !/^[\d/ ]+$/.test(o.ad) ? ' · מודעה: <bdi>' + esc(adAdName(o.ad)) + '</bdi>' : ''}${adClick(o, C.D)}${o.via ? ' · חזר לקנות דרך ' + esc(AD_SRC[o.via] || 'כניסה ישירה') : ''}</div></td><td class="num"><b>${boMoney(o.rev)}</b></td></tr>`), 'אין רכישות שהגיעו מהפרסום בתקופה הזו.')}</section>`;
}
/* what Google's tracking suffix told about the click: keyword (and its match type) or Shopping product, device */
const AD_MT = { e: 'מדויקת', p: 'ביטוי', b: 'רחבה' }, AD_DEV = { m: 'נייד', c: 'מחשב', t: 'טאבלט' };
const AD_GN = { g: 'חיפוש בגוגל', s: 'שותפי חיפוש', d: 'רשת המדיה', ytv: 'יוטיוב', vp: 'שותפי וידאו', x: 'כמה רשתות יחד' };
const adProd = (id, D) => (D.products || {})[String(id).toLowerCase()] || id;
const adClick = (o, D) => (o.kw ? ' · מילת מפתח: <bdi>' + esc(o.kw) + '</bdi>' + (AD_MT[o.mt] ? ` (${AD_MT[o.mt]})` : '') : '') + (o.prod ? ' · מוצר: <bdi>' + esc(adProd(o.prod, D)) + '</bdi>' : '') + (AD_DEV[o.dev] ? ' · ' + AD_DEV[o.dev] : '');

/* ---------- Google: keywords, searches and Shopping products, next to the shop's own purchases ---------- */
function adGoogle(C) {
  if (AD.net !== 'all' && AD.net !== 'google') return `<section class="sp-card"><p class="sp-empty">הלשונית הזו מציגה את גוגל בלבד. בחרו "כל הרשתות" או "גוגל".</p></section>`;
  const D = C.D, camp = AD.camp.startsWith('google|') ? AD.camp.slice(7) : '';
  const det = (D.detail || []).filter(d => d.network === 'google' && (!camp || d.campaign_id === camp));
  const buys = C.buys.filter(o => o.net === 'google'), known = buys.filter(o => o.kw || o.prod || o.dev);
  const has = k => det.some(d => d.kind === k);
  const group = (rows, key, label) => { const m = new Map(); rows.forEach(r => { const k = key(r); if (!k) return; const g = m.get(k) || { k, label: label(r), spend: 0, impressions: 0, clicks: 0, conversions: 0, buys: 0, rev: 0, list: [] }; for (const f of ['spend', 'impressions', 'clicks', 'conversions']) g[f] += Number(r[f]) || 0; m.set(k, g); }); return m; };
  const addBuys = (m, key, label) => known.forEach(o => { const k = key(o); if (!k) return; const g = m.get(k) || { k, label: label(o), spend: 0, impressions: 0, clicks: 0, conversions: 0, buys: 0, rev: 0, list: [] }; g.buys++; g.rev += o.rev; g.list.push(o); m.set(k, g); });
  const sorted = m => [...m.values()].sort((a, b) => b.spend - a.spend || b.buys - a.buys || b.rev - a.rev);
  const ords = g => g.list.slice(0, 4).map(o => `<button class="ad-pick" data-ord="${esc(o.id)}">${esc(o.number)}</button>`).join(' ');
  const row = (g, name, cost) => `<tr><td><div class="bo-name"><bdi>${esc(name)}</bdi></div>${g.list.length ? `<div class="mute">${ords(g)}</div>` : ''}</td>${cost ? (g.spend || g.clicks ? `<td class="num"><b>${adM(g.spend)}</b></td><td class="num">${stNum(g.clicks)}</td><td class="num">${adM(adDiv(g.spend, g.clicks))}</td>` : '<td class="num">—</td><td class="num">—</td><td class="num">—</td>') : ''}<td class="num"><b>${g.buys || '—'}</b></td><td class="num">${g.rev ? boMoney(g.rev) : '—'}</td>${cost ? `<td class="num">${g.buys && g.spend > 0 ? adM(g.spend / g.buys) : !g.buys && g.spend > 0 ? '<span class="neg">אין רכישה</span>' : '—'}</td>` : ''}</tr>`;
  const head = cost => cost ? ['#הוצאה', '#קליקים', '#עלות לקליק', '#רכישות באתר', '#הכנסה', '#עלות לרכישה'] : ['#רכישות באתר', '#הכנסה'];
  const table = (title, sub, first, m, name, cost, empty) => `<section class="sp-card"><div class="bo-ch"><h2>${title}</h2><span class="mute">${sub}</span></div>
      ${stTable([first, ...head(cost)], sorted(m).slice(0, 60).map(g => row(g, name(g), cost)), empty)}</section>`;

  const kwKey = r => (r.kw || (r.kind === 'kw' ? r.key.split('|')[0] : '') || '').toLowerCase().trim();
  const kw = group(det.filter(d => d.kind === 'kw'), kwKey, r => r.label);
  addBuys(kw, kwKey, o => o.kw);
  const pk = r => String(r.prod || (r.kind === 'prod' ? r.key : '') || '').toLowerCase();
  const pr = group(det.filter(d => d.kind === 'prod'), pk, r => r.label);
  addBuys(pr, pk, o => adProd(o.prod, D));
  const terms = [...group(det.filter(d => d.kind === 'term'), r => r.key, r => r.label).values()].sort((a, b) => b.spend - a.spend);
  const waste = terms.filter(t => t.spend >= 15 && !t.conversions).slice(0, 10);
  const dev = new Map(), gn = new Map();
  known.forEach(o => { if (o.dev) dev.set(o.dev, (dev.get(o.dev) || 0) + 1); if (o.gn) gn.set(o.gn, (gn.get(o.gn) || 0) + 1); });

  const noCost = !det.length;
  return `${noCost ? `<section class="sp-card sp-pad"><p class="who">${D.cfg.google_key ? 'הסקריפט של גוגל עוד לא שלח נתונים על מילות מפתח ומוצרים.' : 'עלות לכל מילת מפתח, חיפוש ומוצר מגיעה מהסקריפט של גוגל (בלשונית "חיבורים והגדרות"). עד שיחובר מוצגות כאן רק הרכישות.'} כל רכישה מגוגל נשמרת עם מילת המפתח או המוצר שהביאו אותה, מ-22.12.2026.</p></section>` : ''}
    ${table('מילות מפתח', 'קמפיין החיפוש · הרכישות לפי המילה שהביאה את הלקוח', 'מילת מפתח', kw, g => g.label, !noCost, 'אין עדיין נתונים על מילות מפתח בתקופה הזו.')}
    ${table('מוצרים בשופינג', 'איזה מוצר במודעה הביא את הלקוח', 'מוצר', pr, g => adProd(g.k, D) === g.k ? g.label || g.k : adProd(g.k, D), !noCost, 'אין עדיין נתונים על מוצרים בתקופה הזו.')}
    ${has('term') ? `<section class="sp-card"><div class="bo-ch"><h2>מה אנשים חיפשו בפועל</h2><span class="mute">לפי גוגל · ${stNum(terms.length)} חיפושים</span></div>
      ${waste.length ? `<p class="who sp-pad">⚠️ ${waste.length === 1 ? 'חיפוש אחד עלה' : waste.length + ' חיפושים עלו'} ${boMoney(waste.reduce((t, x) => t + x.spend, 0))} בלי המרה לפי גוגל. אם הם לא קשורים למה שאתם מוכרים, כדאי להוסיף אותם כמילים שליליות: ${waste.slice(0, 5).map(t => '<bdi>' + esc(t.label) + '</bdi>').join(', ')}.</p>` : ''}
      ${stTable(['חיפוש', '#הוצאה', '#קליקים', '#עלות לקליק', '#המרות לפי גוגל'], terms.slice(0, 50).map(t => `<tr><td><bdi>${esc(t.label)}</bdi></td><td class="num"><b>${adM(t.spend)}</b></td><td class="num">${stNum(t.clicks)}</td><td class="num">${adM(adDiv(t.spend, t.clicks))}</td><td class="num">${adX(t.conversions) === '0' ? '—' : adX(t.conversions)}</td></tr>`))}
      <p class="who sp-pad">גוגל לא מעבירה לאתר את החיפוש עצמו, רק את מילת המפתח שהופעלה. לכן רכישות באתר מוצגות לפי מילת מפתח, והחיפושים לפי הדיווח של גוגל.</p></section>` : ''}
    <section class="sp-card"><div class="bo-ch"><h2>מאיפה קנו</h2><span class="mute">רכישות מגוגל שנשמרו עם פרטי הקליק</span></div>
      ${known.length ? stTable(['', '#רכישות'], [...[...dev].map(([k, n]) => `<tr><td>${AD_DEV[k]}</td><td class="num"><b>${n}</b></td></tr>`), ...[...gn].map(([k, n]) => `<tr><td>${esc(AD_GN[k] || k)}</td><td class="num"><b>${n}</b></td></tr>`)]) : `<p class="sp-empty">עוד אין רכישות מגוגל עם פרטי הקליק${buys.length ? ` (${buys.length} רכישות מגוגל בתקופה הזו הגיעו לפני 22.12.2026)` : ''}.</p>`}</section>`;
}
const adAdName = a => { const m = a.match(/^(color|white)_(.+)$/); return m ? BO_AD_KIND[m[1]] + ' – ' + (BO_AD_NAME[m[2]] || m[2]) : a; };

/* ---------- chart: stacked columns by network, or spend next to revenue (both in ₪, one axis) ---------- */
function adBuckets(C) {
  const D = C.D, days = []; for (let d = D.from; d <= D.to; d = boAdd(d, 1)) days.push(d);
  const step = days.length > 62 ? 7 : 1, out = [];
  for (let i = 0; i < days.length; i += step) out.push({ from: days[i], to: days[Math.min(days.length, i + step) - 1], rows: [], buys: [], rev: 0, n: 0 });
  const at = d => out[Math.floor(Math.round((Date.parse(d) - Date.parse(D.from)) / 864e5) / step)];
  C.cur.forEach(r => at(r.day).rows.push(r)); C.ordCur.forEach(o => { const b = at(o.day); if (b) { b.rev += Number(o.rev); b.n += o.n; } });
  C.buys.forEach(o => { const b = at(o.day); if (b) b.buys.push(o); });
  return { list: out, week: step === 7 };
}
function adNice(v) { if (v <= 4) return 4; const p = 10 ** Math.floor(Math.log10(v)), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 8 ? 8 : 10) * p; }
function adChart(C) {
  const host = document.getElementById('ad-chart'); if (!host) return;
  if (AD.metric === 'vs' && (AD.net !== 'all' || AD.camp)) AD.metric = 'spend';
  const vs = AD.metric === 'vs', { list, week } = adBuckets(C), nets = AD_KEYS.filter(n => C.cur.some(r => r.network === n)), M = AD_METRIC[AD.metric];
  const series = vs ? [['הוצאה על פרסום', '#257de0'], ['הכנסות האתר', '#f47230']] : nets.map(n => AD_NET[n]);
  const fmt = vs ? boMoney : M[2];
  const pts = list.map(b => ({ b, v: vs ? [b.rows.reduce((s, r) => s + Number(r.spend), 0), b.rev] : AD.metric === 'buys' ? nets.map(n => b.buys.filter(o => o.net === n).length) : nets.map(n => b.rows.filter(r => r.network === n).reduce((s, r) => s + (Number(M[1](r)) || 0), 0)) }));
  document.getElementById('ad-leg').innerHTML = (series.length > 1 ? series.map(s => `<span><span class="st-dot" style="background:${s[1]}"></span> ${s[0]}</span>`).join('') : '') + (week ? '<span class="mute">כל עמודה היא שבוע</span>' : '');
  const tot = p => p.v.reduce((s, x) => s + x, 0);
  const W = Math.max(280, host.clientWidth || 600), H = 230, padT = 10, padB = 24, padS = 54, pw = W - padS - 8, ph = H - padT - padB;
  const top = adNice(Math.max(...pts.map(p => vs ? Math.max(...p.v) : tot(p)))), slot = pw / pts.length, y = v => padT + ph - v / top * ph, every = Math.ceil(pts.length / Math.max(2, Math.floor(pw / 56)));
  const col = (x, w, v0, v1, c, cap) => { const a = y(v0), h = Math.max(1, a - y(v1) - (v0 ? 2 : 0)), t = a - (v0 ? 2 : 0) - h, r = cap ? Math.min(4, w / 2, h) : 0; return `<path fill="${c}" d="M${x} ${t + h}V${t + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${t + h}z"/>`; };
  const bars = pts.map((p, i) => {
    const x0 = padS + i * slot;
    if (vs) { const w = Math.max(1.5, Math.min(12, (slot - 5) / 2)); return p.v.map((v, k) => v > 0 ? col(x0 + slot / 2 + (k ? 1 : -w - 1), w, 0, v, series[k][1], true) : '').join(''); }
    const w = Math.max(2, Math.min(24, slot - 3)), last = p.v.reduce((l, v, k) => v > 0 ? k : l, -1); let s = 0;
    return p.v.map((v, k) => { if (!(v > 0)) return ''; const g = col(x0 + (slot - w) / 2, w, s, s + v, series[k][1], k === last); s += v; return g; }).join('');
  }).join('');
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(vs ? 'הוצאה מול הכנסות' : M[0])} לפי ${week ? 'שבוע' : 'יום'}">
    ${[0, .25, .5, .75, 1].map(f => `<line x1="${padS}" x2="${W - 8}" y1="${y(top * f)}" y2="${y(top * f)}" class="${f ? 'bo-grid' : 'bo-base'}"/><text x="${padS - 6}" y="${y(top * f) + 4}" text-anchor="end" class="bo-ax">${(top * f).toLocaleString('he-IL', { notation: top >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 })}</text>`).join('')}${bars}
    ${pts.map((p, i) => i % every ? '' : `<text x="${padS + i * slot + slot / 2}" y="${H - 6}" text-anchor="middle" class="bo-ax">${esc(boFmtDay(p.b.from).replace(/\.\d\d$/, ''))}</text>`).join('')}
    ${pts.map((p, i) => `<rect x="${padS + i * slot}" y="${padT}" width="${slot}" height="${ph}" fill="transparent" data-i="${i}"/>`).join('')}</svg><div class="bo-tip" hidden></div>`;
  const tip = host.querySelector('.bo-tip');
  host.querySelectorAll('rect[data-i]').forEach(r => {
    const show = () => { const p = pts[+r.dataset.i]; tip.innerHTML = `<b>${esc(boFmtDay(p.b.from) + (week ? ' – ' + boFmtDay(p.b.to) : ''))}</b>${series.map((s, k) => `<div><span><i class="st-dot" style="background:${s[1]}"></i> ${s[0]}</span>${fmt(p.v[k])}</div>`).join('')}${!vs && series.length > 1 ? `<div><span>סה״כ</span>${fmt(tot(p))}</div>` : ''}${vs ? `<div><span>הזמנות באתר</span>${p.b.n}</div>` : ''}`; tip.hidden = false; tip.style.left = Math.min(Math.max(+r.getAttribute('x') - 80, 0), W - 200) + 'px'; };
    r.onmouseenter = show; r.ontouchstart = show;
  });
  host.querySelector('svg').onmouseleave = () => { tip.hidden = true; };
}

/* ---------- campaigns ---------- */
const AD_COLS = [['campaign', 'קמפיין'], ['spend', 'הוצאה'], ['impressions', 'חשיפות'], ['clicks', 'קליקים'], ['ctr', 'אחוז קליקים'], ['cpc', 'עלות לקליק'], ['visits', 'ביקורים באתר'], ['buys', 'רכישות'], ['cpa', 'עלות לרכישה'], ['rev', 'הכנסה'], ['roas', 'הכנסה על כל ₪'], ['conversions', 'דיווח הרשת']];
function adCampRows(C) {
  const rows = C.camps.map(c => ({ ...c, ctr: adDiv(c.clicks, c.impressions), cpc: adDiv(c.spend, c.clicks), cpa: adDiv(c.since, c.buys), roas: c.since ? c.rev / c.since : null, old: !c.since }));
  const k = AD.sort, val = r => r[k];   // campaigns without a value always go last
  return rows.sort((a, b) => k === 'campaign' ? AD.dir * a.campaign.localeCompare(b.campaign, 'he') : val(a) == null ? 1 : val(b) == null ? -1 : AD.dir * (val(a) - val(b)));
}
function adCampaigns(C) {
  const rows = adCampRows(C), today = boDay(new Date()), max = Math.max(...rows.map(r => r.spend), 1);
  return `<section class="sp-card"><div class="bo-ch"><h2>${stNum(rows.length)} קמפיינים</h2><span class="mute">לחיצה על שם קמפיין פותחת אותו בסקירה. רכישות והכנסה: הזמנות ששולמו באתר, מ-10.12.2026</span></div>
    <div class="sp-tw"><table class="sp-table bo-t ad-camps"><thead><tr>${AD_COLS.map(([k, v], i) => `<th${i ? ' class="num"' : ''} aria-sort="${AD.sort === k ? (AD.dir < 0 ? 'descending' : 'ascending') : 'none'}"><button class="bo-sort" data-asort="${k}">${v}${AD.sort === k ? (AD.dir < 0 ? ' ▼' : ' ▲') : ''}</button></th>`).join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr><td><button class="ad-pick bo-name" data-pick="${esc(r.k)}">${esc(r.campaign)}</button><div class="mute">${adDot(r.network)} ${adShort(r.network)}${r.last >= boAdd(today, -1) ? ' · <span class="badge paid">פעיל</span>' : r.last ? ` · הוצאה אחרונה ${esc(boFmtDay(r.last))}` : ''}${r.since >= 100 && !r.buys ? ' · <span class="badge pending">בלי רכישות</span>' : ''}</div>${stMeter(r.spend, max, AD_NET[r.network][1])}</td>
      <td class="num"><b>${boMoney(r.spend)}</b></td><td class="num">${stNum(r.impressions)}</td><td class="num">${stNum(r.clicks)}</td><td class="num">${adPct(r.ctr)}</td><td class="num">${adM(r.cpc)}</td><td class="num">${r.visits ? stNum(r.visits) : '—'}</td><td class="num"><b>${r.old && !r.buys ? 'לא נמדד' : stNum(r.buys)}</b></td><td class="num">${adM(r.cpa)}</td><td class="num">${r.rev ? boMoney(r.rev) : '—'}</td><td class="num">${adX(r.roas)}</td><td class="num mute">${adX(r.conversions)}</td></tr>`).join('')}</tbody></table></div></section>`;
}

/* ---------- by day (the chart as a table) and by weekday ---------- */
function adDayRows(C) {
  const m = new Map(), get = d => { let x = m.get(d); if (!x) m.set(d, x = { day: d, ...adZero(), n: 0, rev: 0, adn: 0 }); return x; };
  C.cur.forEach(r => { const x = get(r.day); for (const k in adZero()) x[k] += Number(r[k]) || 0; });
  C.ordCur.forEach(o => { const x = get(o.day); x.n += o.n; x.rev += Number(o.rev); });
  C.buys.forEach(o => { get(o.day).adn++; });
  return [...m.values()].sort((a, b) => b.day.localeCompare(a.day));
}
function adDays(C) {
  const rows = adDayRows(C), wd = ST_DAYS.map((n, i) => { const l = rows.filter(r => new Date(r.day + 'T12:00:00Z').getUTCDay() === i), s = adSum(l); return { n, c: l.length, ...s, orders: l.reduce((t, r) => t + r.n, 0) }; });
  return `<section class="sp-card"><div class="bo-ch"><h2>ממוצע לפי יום בשבוע</h2><span class="mute">באיזה יום כדאי להגדיל תקציב</span></div>
      ${stTable(['יום', '#הוצאה ליום', '#קליקים ליום', '#עלות לקליק', '#הזמנות באתר ליום'], wd.filter(w => w.c).map(w => `<tr><td>${w.n}</td><td class="num">${boMoney(w.spend / w.c)}</td><td class="num">${stNum(Math.round(w.clicks / w.c))}</td><td class="num">${adM(adDiv(w.spend, w.clicks))}</td><td class="num">${adX(w.orders / w.c)}</td></tr>`))}</section>
    <section class="sp-card"><div class="bo-ch"><h2>יום אחרי יום</h2><span class="mute">הזמנות והכנסות: כל האתר</span></div>
      ${stTable(['יום', '#הוצאה', '#חשיפות', '#קליקים', '#עלות לקליק', '#רכישות מהפרסום', '#כל ההזמנות באתר', '#הכנסות האתר'], rows.map(r => `<tr><td>${esc(boFmtDay(r.day))} <span class="mute">${ST_DAYS[new Date(r.day + 'T12:00:00Z').getUTCDay()]}</span></td><td class="num"><b>${boMoney(r.spend)}</b></td><td class="num">${stNum(r.impressions)}</td><td class="num">${stNum(r.clicks)}</td><td class="num">${adM(adDiv(r.spend, r.clicks))}</td><td class="num"><b>${r.adn || '—'}</b></td><td class="num">${r.n || '—'}</td><td class="num">${r.rev ? boMoney(r.rev) : '—'}</td></tr>`))}</section>`;
}

/* ---------- connections and settings ---------- */
const AD_ERR = { bad_margin: 'הזינו אחוז בין 1 ל-99.', bad_token: 'זה לא נראה כמו טוקן של מטא. העתיקו אותו שוב במלואו.', meta_token: 'מטא לא מקבלת את הטוקן. ייתכן שפג תוקפו.', meta_permission: 'לטוקן אין הרשאה לקרוא את חשבון הפרסום (ads_read).', meta_failed: 'מטא לא ענתה כמו שצריך. נסו שוב בעוד כמה דקות.', capi_token: 'מטא לא מקבלת את הטוקן. צרו טוקן חדש במנהל האירועים.', capi_permission: 'הטוקן לא שייך לפיקסל של האתר (1120769657458456). צרו אותו מתוך הפיקסל הזה במנהל האירועים.' };
const adScript = key => `// פרוטאין סטוק: שולח לפאנל הניהול את נתוני הקמפיינים. קורא בלבד, לא משנה כלום בחשבון.
var KEY = '${key}';
function main() {
  var tz = AdsApp.currentAccount().getTimeZone(), now = new Date();
  var day = function (n) { return Utilities.formatDate(new Date(now.getTime() - n * 864e5), tz, 'yyyy-MM-dd'); };
  var from = day(60), to = day(0), rows = [];
  var it = AdsApp.search("SELECT segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE metrics.impressions > 0 AND segments.date BETWEEN '" + from + "' AND '" + to + "'");
  while (it.hasNext()) {
    var r = it.next(), m = r.metrics;
    rows.push({ day: r.segments.date, campaign_id: String(r.campaign.id), campaign: r.campaign.name, spend: Number(m.costMicros || 0) / 1e6, impressions: Number(m.impressions || 0), clicks: Number(m.clicks || 0), conversions: Number(m.conversions || 0), conv_value: Number(m.conversionsValue || 0) });
  }
  var send = function (body) {
    body.network = 'google'; body.to = body.to || to;
    var res = UrlFetchApp.fetch('https://proteinstock.co.il/api/ads-ingest', { method: 'post', contentType: 'application/json', headers: { 'x-ads-key': KEY }, payload: JSON.stringify(body), muteHttpExceptions: true });
    Logger.log(res.getResponseCode() + ' ' + res.getContentText());
  };
  if (rows.length) send({ from: from, rows: rows });
  var from30 = day(30), M = { EXACT: 'e', PHRASE: 'p', BROAD: 'b' };
  var detail = function (kind, query, key, label) {
    var out = {}, list = [], it = AdsApp.search(query + " WHERE metrics.impressions > 0 AND segments.date BETWEEN '" + from30 + "' AND '" + to + "'");
    while (it.hasNext()) {
      var r = it.next(), m = r.metrics, k = key(r); if (!k) continue;
      var id = r.segments.date + '|' + r.campaign.id + '|' + k, o = out[id];
      if (!o) { o = out[id] = { day: r.segments.date, campaign_id: String(r.campaign.id), key: k, label: label(r), spend: 0, impressions: 0, clicks: 0, conversions: 0, conv_value: 0 }; list.push(o); }
      o.spend += Number(m.costMicros || 0) / 1e6; o.impressions += Number(m.impressions || 0); o.clicks += Number(m.clicks || 0); o.conversions += Number(m.conversions || 0); o.conv_value += Number(m.conversionsValue || 0);
    }
    // big lists go in parts of whole days (the server replaces each part's days)
    var byDay = {}; list.forEach(function (o) { (byDay[o.day] = byDay[o.day] || []).push(o); });
    var days = Object.keys(byDay).sort(), start = from30, buf = [];
    for (var i = 0; i < days.length; i++) {
      buf = buf.concat(byDay[days[i]]);
      if (buf.length >= 1500 || i === days.length - 1) {
        send({ from: start, to: i === days.length - 1 ? to : days[i], kind: kind, detail: buf });
        start = new Date(Date.parse(days[i] + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); buf = [];
      }
    }
  };
  var MET = ', metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value';
  detail('kw', 'SELECT segments.date, campaign.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type' + MET + ' FROM keyword_view',
    function (r) { var k = r.adGroupCriterion.keyword; return k.text.toLowerCase() + '|' + (M[k.matchType] || ''); }, function (r) { return r.adGroupCriterion.keyword.text; });
  detail('term', 'SELECT segments.date, campaign.id, search_term_view.search_term' + MET + ' FROM search_term_view',
    function (r) { return r.searchTermView.searchTerm; }, function (r) { return r.searchTermView.searchTerm; });
  detail('prod', 'SELECT segments.date, campaign.id, segments.product_item_id, segments.product_title' + MET + ' FROM shopping_performance_view',
    function (r) { return r.segments.productItemId; }, function (r) { return r.segments.productTitle || r.segments.productItemId; });
}`;
function adSetup(body) {
  const c = AD.data.cfg, s = c.sync || {};
  const st = (on, t) => `<span class="badge ${on ? 'paid' : 'pending'}">${t}</span>`;
  const V = AD.data.visits, health = AD_KEYS.map(n => { const l = V.filter(v => v.ch === n), all = l.reduce((t, v) => t + v.visits, 0), ok = l.reduce((t, v) => t + (v.cid ? v.visits : 0), 0); return { n, all, ok }; });
  const lost = V.filter(v => !v.cid && v.tag).sort((a, b) => b.visits - a.visits).slice(0, 15);
  body.innerHTML = `<section class="sp-card"><div class="bo-ch"><h2>זיהוי הקמפיין של כל לקוח</h2><span class="mute">ביקורים ממודעות בתקופה שנבחרה</span></div>
      ${stTable(['רשת', '#ביקורים ממודעות', '#זוהה הקמפיין'], health.map(h => `<tr><td><span class="ad-nn">${adDot(h.n)} ${AD_NET[h.n][0]}</span></td><td class="num">${stNum(h.all)}</td><td class="num">${h.all ? st(h.ok / h.all > .9, stPctS(h.ok, h.all)) : '—'}</td></tr>`))}
      ${lost.length ? `<div class="sp-pad"><p class="who">קישורים שלא ידוע לאיזה קמפיין הם שייכים. בחירת הקמפיין משייכת גם ביקורים ורכישות מהעבר.</p>${lost.map((v, i) => `<div class="ad-form"><span><bdi>${esc(v.tag)}</bdi> <span class="mute">${adShort(v.ch)} · ${stNum(v.visits)} ביקורים</span></span><select data-tag="${i}" aria-label="קמפיין"><option value="">בחירת קמפיין…</option>${AD.data.camps.filter(c => c.network === v.ch).map(c => `<option value="${esc(c.campaign_id)}">${esc(c.campaign)}</option>`).join('')}</select></div>`).join('')}</div>` : ''}
      <p class="who sp-pad">בגוגל הקמפיין מזוהה בביקורים שהתחילו אחרי העדכון של 22.12.2026. לקוח שלחץ על מודעה במכשיר אחד וקנה במכשיר אחר לא ניתן לזיהוי.</p></section>
    <section class="sp-card sp-pad"><h2>אחוז הרווח שלכם</h2><p class="who">כמה נשאר מכל 100 ₪ מכירה באתר אחרי עלות המוצר, מע״מ ומשלוח, לפני פרסום. לפי זה מחושבים הרווח אחרי פרסום ונקודת האיזון.</p>
      <form id="ad-mf" class="ad-form"><input type="number" id="ad-margin" min="1" max="99" step="0.1" value="${c.margin ?? ''}" aria-label="אחוז רווח"><span>%</span><button class="btn pri">שמירה</button></form></section>
    <section class="sp-card sp-pad"><h2>${adDot('meta')} פייסבוק / אינסטגרם ${c.meta ? st(!c.meta_error, c.meta_error ? 'העדכון נכשל' : 'מחובר') : st(false, 'לא מחובר')}</h2>
      <p class="who">${c.meta_error ? esc(AD_ERR[c.meta_error] || AD_ERR.meta_failed) + ' ' : ''}${c.meta ? 'הנתונים נקראים ממטא בכל פתיחה של הלשונית, לכל היותר פעם בשלוש שעות.' : 'כדי שהנתונים יתעדכנו לבד צריך טוקן לקריאה בלבד (ads_read) ממנהל העסק של מטא: הגדרות העסק ← משתמשי מערכת ← יצירת טוקן. הטוקן נשמר בשרת ולא מוצג שוב.'}</p>
      <form id="ad-tf" class="ad-form"><input type="password" id="ad-token" autocomplete="off" placeholder="${c.meta ? 'טוקן חדש, רק אם רוצים להחליף' : 'הדבקת הטוקן'}" aria-label="טוקן של מטא" dir="ltr"><button class="btn pri">שמירה ובדיקה</button>${c.meta ? '<button type="button" class="btn" id="ad-sync">עדכון עכשיו</button>' : ''}</form></section>
    <section class="sp-card sp-pad"><h2>${adDot('meta')} מטא – דיווח רכישות מהשרת (Conversions API) ${c.capi ? st(true, 'מחובר') : st(false, 'לא מחובר')}</h2>
      <p class="who">${c.capi ? 'כל הזמנה ששולמה נשלחת למטא מהשרת, גם כשהלקוח לא אישר עוגיות שיווקיות. ללקוח שלא אישר נשלחים רק הסכום, המוצרים, כתובת ה-IP, הדפדפן ומזהה הקליק על המודעה, בלי מייל, טלפון או שם.' : 'כדי שמטא תספור גם רכישות של לקוחות שלא אישרו עוגיות: מנהל האירועים ← הפיקסל של האתר ← הגדרות ← Conversions API ← "יצירת אסימון גישה". מדביקים כאן את האסימון. הוא נשמר בשרת ולא מוצג שוב.'}</p>
      <form id="ad-cf" class="ad-form"><input type="password" id="ad-capi" autocomplete="off" placeholder="${c.capi ? 'אסימון חדש, רק אם רוצים להחליף' : 'הדבקת האסימון'}" aria-label="אסימון Conversions API" dir="ltr"><button class="btn pri">שמירה ובדיקה</button></form></section>
    <section class="sp-card sp-pad"><h2>${adDot('google')} גוגל ${c.google_key ? st(s.google && Date.now() - Date.parse(s.google) < 2 * 864e5, s.google ? 'עודכן ' + esc(boWhen(s.google)) : 'ממתין לנתונים') : st(false, 'לא מחובר')}</h2>
      <p class="who">בגוגל מדביקים סקריפט קצר בחשבון המודעות (כלים ← פעולות בכמות גדולה ← סקריפטים) ומתזמנים אותו לכל שעה. הסקריפט רק קורא נתונים.${c.google_key ? ' יצירת סקריפט חדש מבטלת את הקודם.' : ''}</p>
      <button class="btn${c.google_key ? '' : ' pri'}" id="ad-gkey">${c.google_key ? 'יצירת סקריפט חדש' : 'יצירת הסקריפט'}</button><div id="ad-gout"></div></section>
    <section class="sp-card sp-pad"><h2>${adDot('tiktok')} טיקטוק ${st(s.tiktok && Date.now() - Date.parse(s.tiktok) < 2 * 864e5, s.tiktok ? 'עודכן ' + esc(boWhen(s.tiktok)) : 'אין נתונים')}</h2>
      <p class="who">לטיקטוק אין כרגע חיבור אוטומטי מהאתר. הנתונים נטענים על ידי Claude דרך החיבור לחשבון הפרסום.</p></section>`;
  const save = async (p, btn, ok) => { btn.disabled = true; const { data, error } = await boApi('ads_settings', p); btn.disabled = false; if (error) { toast(AD_ERR[error] || error); return null; } AD.data.cfg = data; if (ok) toast(ok); return data; };
  body.querySelectorAll('[data-tag]').forEach(x => x.onchange = async () => { const v = lost[+x.dataset.tag]; if (!x.value) return; if (await save({ tag: { net: v.ch, tag: v.tag, id: x.value } }, x, 'שויך ✓')) { AD.key = ''; if (await adLoad()) adDraw(); } });
  body.querySelector('#ad-mf').onsubmit = async e => { e.preventDefault(); if (await save({ margin: body.querySelector('#ad-margin').value }, e.target.querySelector('button'), 'נשמר ✓')) adSetup(body); };
  const pull = async btn => { btn.disabled = true; const { data, error } = await boApi('ads_sync', { force: true }); btn.disabled = false; if (error || !data.synced) toast(AD_ERR[data && data.meta_error] || error || AD_ERR.meta_failed); else toast('נתוני מטא עודכנו ✓'); AD.key = ''; if (await adLoad()) adDraw(); };
  body.querySelector('#ad-tf').onsubmit = async e => { e.preventDefault(); const t = body.querySelector('#ad-token').value.trim(), b = e.target.querySelector('button'); if (!t) return; if (await save({ meta_token: t }, b, 'הטוקן תקין ונשמר. טוען את ההיסטוריה…')) await pull(b); };
  body.querySelector('#ad-cf').onsubmit = async e => { e.preventDefault(); const t = body.querySelector('#ad-capi').value.trim(); if (!t) return; if (await save({ capi_token: t }, e.target.querySelector('button'), 'האסימון תקין ונשמר ✓')) adSetup(body); };
  if (c.meta) body.querySelector('#ad-sync').onclick = e => pull(e.target);
  body.querySelector('#ad-gkey').onclick = async e => {
    const d = await save({ new_key: true }, e.target); if (!d) return;
    const text = adScript(d.key); delete AD.data.cfg.key;
    body.querySelector('#ad-gout').innerHTML = `<p class="who">העתיקו עכשיו. המפתח שבסקריפט לא יוצג שוב.</p><textarea class="ad-code" dir="ltr" readonly rows="8">${esc(text)}</textarea><button class="btn" id="ad-copy">העתקה</button>`;
    body.querySelector('#ad-copy').onclick = () => navigator.clipboard.writeText(text).then(() => toast('הועתק ✓'), () => body.querySelector('.ad-code').select());
  };
}

/* ---------- Excel ---------- */
function adCsv() {
  if (!AD.data) return;
  const C = adCalc(), r2 = v => v == null ? '' : Math.round(v * 100) / 100, rows = [];
  rows.push(['קמפיינים']); rows.push(['רשת', ...AD_COLS.map(c => c[1])]);
  adCampRows(C).forEach(r => rows.push([adShort(r.network), r.campaign, r2(r.spend), r.impressions, r.clicks, r.ctr == null ? '' : r2(r.ctr * 100) + '%', r2(r.cpc), r.visits, r.old && !r.buys ? '' : r.buys, r2(r.cpa), r2(r.rev), r2(r.roas), r2(r.conversions)])); rows.push([]);
  rows.push(['לפי יום, רשת וקמפיין']); rows.push(['יום', 'רשת', 'קמפיין', 'הוצאה', 'חשיפות', 'קליקים', 'הגיעו לדף', 'המרות לפי הרשת', 'ערך המרות לפי הרשת']);
  C.cur.forEach(r => rows.push([r.day, adShort(r.network), r.campaign, r2(r.spend), r.impressions, r.clicks, r.landing, r2(r.conversions), r2(r.conv_value)])); rows.push([]);
  rows.push(['רכישות מהפרסום']); rows.push(['הזמנה', 'יום', 'רשת', 'קמפיין', 'מודעה', 'מילת מפתח', 'התאמה', 'מוצר בשופינג', 'מכשיר', 'סכום']);
  C.buys.forEach(o => { const c = C.D.camps.find(c => c.network === o.net && c.campaign_id === o.cid); rows.push([o.number, o.day, adShort(o.net), c ? c.campaign : o.tag || '', o.ad || '', o.kw || '', AD_MT[o.mt] || '', o.prod ? adProd(o.prod, C.D) : '', AD_DEV[o.dev] || '', r2(o.rev)]); }); rows.push([]);
  const gd = (C.D.detail || []).filter(d => d.network === 'google');
  if (gd.length) {
    rows.push(['גוגל: מילות מפתח, חיפושים ומוצרים']); rows.push(['סוג', 'קמפיין', 'שם', 'הוצאה', 'חשיפות', 'קליקים', 'המרות לפי גוגל']);
    const K = { kw: 'מילת מפתח', term: 'חיפוש', prod: 'מוצר' }, cn = id => (C.D.camps.find(c => c.network === 'google' && c.campaign_id === id) || {}).campaign || id;
    gd.forEach(d => rows.push([K[d.kind], cn(d.campaign_id), d.kind === 'prod' ? adProd(d.key, C.D) : d.label, r2(d.spend), d.impressions, d.clicks, r2(d.conversions)])); rows.push([]);
  }
  rows.push(['האתר לפי יום']); rows.push(['יום', 'הזמנות', 'הזמנות ממודעה', 'הכנסות']); adDayRows(C).forEach(r => rows.push([r.day, r.n, r.adn, r2(r.rev)]));
  boCsv(`ads-${C.D.from}_${C.D.to}.csv`, ['נתוני פרסום', `${C.D.from} – ${C.D.to}`], rows);
}
