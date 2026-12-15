/* Admin → "נתוני כניסות": the store's own visit statistics (js/stats.js → /api/s → table site_events, kept 90 days).
   Reads /api/reports actions "traffic" and "heatmap". Uses the admin globals: esc, setBar, pane, sb, toast and the back office
   helpers from js/admin-bo.js (boApi, boRange*, boMoney, boImg, boFmtDay, boLoading, boError, boHash). */
const ST = { tab: 'overview', metric: 'visits', hm: { path: '', dev: 'mobile' }, names: null };
const ST_ICO = {
  stats: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 10s2.8-5.5 7.5-5.5 7.5 5.5 7.5 5.5-2.8 5.5-7.5 5.5S2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.3"/></svg>',
};
const ST_CH = {
  tiktok: ['טיקטוק', '#ff0050'], meta: ['פייסבוק / אינסטגרם', '#1877f2'], google: ['גוגל', '#ea4335'], whatsapp: ['וואטסאפ', '#25d366'],
  email: ['ניוזלטר / מייל', '#f59e0b'], ai: ['ChatGPT ו-AI', '#10a37f'], youtube: ['יוטיוב', '#c4302b'], search: ['מנועי חיפוש אחרים', '#6366f1'],
  referral: ['קישור מאתר אחר', '#64748b'], other: ['קמפיין אחר', '#a855f7'], direct: ['ישיר / לא ידוע', '#94a3b8'],
};
const ST_PAGES = { '/': 'דף הבית', '/index': 'דף הבית', '/products': 'כל המוצרים', '/cart': 'עגלת קניות', '/checkout': 'דף תשלום', '/order-success': 'הזמנה הושלמה',
  '/account': 'החשבון שלי', '/contact': 'צור קשר', '/articles': 'מאמרים', '/newsletter': 'ניוזלטר', '/business-wholesale': 'לעסקים', '/event-bar': 'בר חלבון לאירועים', '/global-brands': 'מותגים',
  '/why-protein-stock': 'למה פרוטאין סטוק', '/privacy': 'מדיניות פרטיות', '/terms': 'תקנון', '/shipping-policy': 'משלוחים', '/return-policy': 'החזרות', '/product/*': 'כל דפי המוצר' };
const ST_DEV = { mobile: 'נייד', desktop: 'מחשב', tablet: 'טאבלט' };
const ST_APP = { tiktok: 'דפדפן בתוך טיקטוק', instagram: 'דפדפן בתוך אינסטגרם', facebook: 'דפדפן בתוך פייסבוק', none: 'דפדפן רגיל' };
const ST_DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

const stChName = k => { const [c, paid] = String(k).split(':'); return (ST_CH[c] || [c])[0] + (paid ? ' · ממומן' : ''); };
const stChColor = k => (ST_CH[String(k).split(':')[0]] || [, '#94a3b8'])[1];
const stPct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const stPctS = (a, b) => (b ? stPct(a, b).toLocaleString('he-IL') + '%' : '—');
const stNum = n => (Number(n) || 0).toLocaleString('he-IL');
const stDur = s => { s = Math.round(Number(s) || 0); if (s < 60) return s + ' שנ׳'; const m = Math.floor(s / 60); return m < 60 ? `${m}:${String(s % 60).padStart(2, '0')} דק׳` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שע׳`; };
async function stNames() {   // product id → title, for product page paths (/product/<slug>-<id>)
  if (ST.names) return ST.names;
  ST.names = {};
  try { const { data } = await sb.from('products').select('id,title'); (data || []).forEach(p => { ST.names[p.id] = p.title; }); } catch (e) { /* names are optional */ }
  return ST.names;
}
const stPage = p => {
  if (ST_PAGES[p]) return ST_PAGES[p];
  const m = String(p).match(/^\/product\/[^/]*-([a-z0-9]{6})$/i);
  if (m && ST.names && ST.names[m[1]]) return ST.names[m[1]];
  if (/^\/product\//.test(p)) return 'מוצר: ' + decodeURIComponent(p.slice(9)).replace(/-[a-z0-9]{6}$/i, '').replace(/-/g, ' ').slice(0, 50);
  return p;
};
const stPageCell = p => `<div class="bo-name">${esc(stPage(p))}</div><div class="mute st-path" dir="ltr">${esc(p)}</div>`;
const stMeter = (v, max, color) => `<div class="bo-meter"><i style="width:${max ? Math.max(1.5, (v / max) * 100) : 0}%${color ? ';background:' + color : ''}"></i></div>`;
const stTable = (head, rows, empty) => rows.length
  ? `<div class="sp-tw"><table class="sp-table bo-t"><thead><tr>${head.map(h => `<th${h.startsWith('#') ? ' class="num"' : h.startsWith('~') ? ' class="num hm"' : ''}>${esc(h.replace(/^[#~]/, ''))}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<p class="sp-empty">${esc(empty || 'אין נתונים בתקופה הזו.')}</p>`;

/* ---------- entry ---------- */
const stats = () => { boCur = { view: 'stats' }; boHash(''); stView(); };
async function stView() {
  setBar('stats', 'נתוני כניסות', `<button class="btn" id="st-csv">${ICO.dl}ייצוא ל-Excel</button>`);
  document.getElementById('panel').classList.add('gray');
  const R = pane();
  const tabs = [['overview', 'סקירה'], ['sources', 'מקורות תנועה'], ['pages', 'עמודים ומסלולים'], ['heat', 'מפת חום']];
  R.innerHTML = `<div class="bo-top">${boRangeHtml('st-r')}<div class="tb st-tabs" role="tablist">${tabs.map(([k, v]) => `<button role="tab" data-st="${k}" aria-selected="${ST.tab === k}">${v}</button>`).join('')}</div></div><div id="st-body">${boLoading()}</div>`;
  boBindRange('st-r', stView);
  R.querySelectorAll('[data-st]').forEach(b => b.onclick = () => { ST.tab = b.dataset.st; R.querySelectorAll('[data-st]').forEach(x => x.setAttribute('aria-selected', x === b)); stDraw(); });
  await stNames();
  if (ST.tab === 'heat') return stDraw();
  return stDraw();
}
let stData = null, stKey = '';
async function stDraw() {
  const body = document.getElementById('st-body'); if (!body) return;
  const { from, to } = boRange();
  document.getElementById('st-csv').onclick = () => stCsv(from, to);
  if (ST.tab === 'heat') return stHeat(body, from, to);
  if (stKey !== from + to || !stData) {
    body.innerHTML = boLoading();
    const { data, error } = await boApi('traffic', { from, to });
    if (error) { body.innerHTML = boError(error); return; }
    stData = data; stKey = from + to;
  }
  if (!document.getElementById('st-body')) return;
  const D = stData;
  const note = `<p class="who st-note">${D.first ? `המדידה פועלת מ-${esc(boDate(D.first))}. ` : 'המדידה עוד לא קיבלה ביקורים. '}נספרים כל המבקרים, בלי עוגיות ובלי פרטים אישיים. הנתונים נשמרים 90 יום${D.bytes ? ` (${(D.bytes / 1048576).toLocaleString('he-IL', { maximumFractionDigits: 1 })} MB במסד הנתונים)` : ''}.${D.truncated ? ' בטווח ארוך מוצגים 50,000 הביקורים האחרונים.' : ''}</p>`;
  if (ST.tab === 'overview') body.innerHTML = stOverview(D) + note;
  else if (ST.tab === 'sources') body.innerHTML = stSources(D) + note;
  else body.innerHTML = stPagesView(D) + note;
  if (ST.tab === 'overview') {
    stChart(D.daily);
    body.querySelectorAll('[data-sm]').forEach(b => b.onclick = () => { ST.metric = b.dataset.sm; body.querySelectorAll('[data-sm]').forEach(x => x.setAttribute('aria-selected', x === b)); stChart(D.daily); });
  }
  body.querySelectorAll('[data-heat]').forEach(a => a.onclick = e => { e.preventDefault(); ST.hm.path = a.dataset.heat; ST.tab = 'heat'; document.querySelectorAll('[data-st]').forEach(x => x.setAttribute('aria-selected', x.dataset.st === 'heat')); stDraw(); });
}

/* ---------- overview ---------- */
function stInsights(D) {
  const out = [], K = D.kpi, ch = D.channels.filter(c => c.visits >= 10);
  if (ch.length) {
    const top = ch[0]; out.push(`הכי הרבה ביקורים הגיעו מ<b>${esc(stChName(top.key))}</b>: ${stPctS(top.visits, K.visits)} מכל הביקורים.`);
    const best = ch.filter(c => c.buy).sort((a, b) => b.buy / b.visits - a.buy / a.visits)[0];
    if (best) out.push(`הכי הרבה קונים, באחוזים, הגיעו מ<b>${esc(stChName(best.key))}</b>: ${stPctS(best.buy, best.visits)} מהביקורים משם הסתיימו ברכישה.`);
  }
  const tt = D.apps.find(a => a.key === 'tiktok');
  if (tt && tt.visits >= 5) out.push(`${stNum(tt.visits)} ביקורים נפתחו בדפדפן שבתוך אפליקציית טיקטוק. ${tt.buy ? `${stNum(tt.buy)} מהם הסתיימו ברכישה.` : 'אף אחד מהם עוד לא הסתיים ברכישה. כדאי לבדוק איך דף הנחיתה נראה שם.'}`);
  const F = D.funnel;
  if (F.atc >= 5 && F.co) out.push(`${stPctS(F.atc - F.co, F.atc)} ממי שהוסיפו לעגלה לא הגיעו לדף התשלום.`);
  const land = D.landing.filter(l => l.visits >= 15).sort((a, b) => b.bounce / b.visits - a.bounce / a.visits)[0];
  if (land) out.push(`בדף הנחיתה <b>${esc(stPage(land.key))}</b> ${stPctS(land.bounce, land.visits)} מהמבקרים עזבו בלי לעבור לעמוד נוסף.`);
  const hrs = D.hours.flatMap((r, d) => r.map((n, h) => ({ d, h, n }))).sort((a, b) => b.n - a.n)[0];
  if (hrs && hrs.n >= 3) out.push(`השעה העמוסה ביותר: יום ${ST_DAYS[hrs.d]} בין ${hrs.h}:00 ל-${hrs.h + 1}:00. כדאי לפרסם סרטון קצת לפני השעה הזו.`);
  return out.length ? `<section class="sp-card sp-pad st-ins"><h2>💡 מה רואים בנתונים</h2><ul>${out.map(t => `<li>${t}</li>`).join('')}</ul></section>` : '';
}
function stOverview(D) {
  const K = D.kpi, F = D.funnel;
  const tile = (l, v, s) => `<div class="bo-tile"><span class="bo-tl">${l}</span><span class="bo-tv">${v}</span><span class="bo-ts">${s || ''}</span></div>`;
  const liveN = D.live.reduce((s, x) => s + x.n, 0);
  const maxCh = Math.max(1, ...D.channels.map(c => c.visits));
  const steps = [['ביקורים', F.visits], ['צפו במוצר', F.vi], ['הוסיפו לעגלה', F.atc], ['התחילו תשלום', F.co], ['רכשו', F.buy]];
  const maxP = Math.max(1, ...D.products.map(p => p.views));
  const grp = (rows, name, title) => `<h3 class="st-h3">${title}</h3>` + rows.map(r => `<div class="st-row"><span>${esc(name(r.key))}</span><b>${stPctS(r.visits, K.visits)}</b><span class="mute">${stNum(r.visits)} ביקורים · ${r.buy} רכישות</span></div>`).join('');
  const hMax = Math.max(1, ...D.hours.flat());
  return `${liveN ? `<div class="st-live"><i></i><b>${liveN}</b> מבקרים באתר עכשיו<span class="mute">${D.live.slice(0, 3).map(x => esc(stPage(x.path))).join(' · ')}</span></div>` : ''}
    <div class="bo-tiles st-tiles">
      ${tile('ביקורים', stNum(K.visits), `${stNum(K.newv)} ביקורים ראשונים · ${stNum(K.returning)} חוזרים`)}
      ${tile('מבקרים שונים', stNum(K.visitors), 'לפי דפדפן')}
      ${tile('צפיות בעמודים', stNum(K.pageviews), K.visits ? `${(K.pageviews / K.visits).toLocaleString('he-IL', { maximumFractionDigits: 1 })} עמודים לביקור` : '')}
      ${tile('עזבו מיד', stPctS(K.bounce, K.visits), 'ראו עמוד אחד ויצאו')}
      ${tile('זמן ממוצע בביקור', stDur(K.visits ? K.secs / K.visits : 0), 'זמן פעיל בעמוד')}
      ${tile('לחיצות וואטסאפ / טלפון', stNum(K.contacts), '')}
    </div>
    ${stInsights(D)}
    <section class="sp-card sp-pad bo-chart-card"><div class="bo-chart-h"><h2>ביקורים לאורך זמן</h2><div class="tb" role="tablist"><button role="tab" data-sm="visits" aria-selected="${ST.metric === 'visits'}">ביקורים</button><button role="tab" data-sm="visitors" aria-selected="${ST.metric === 'visitors'}">מבקרים</button><button role="tab" data-sm="pvs" aria-selected="${ST.metric === 'pvs'}">צפיות בעמודים</button></div></div>
      <div class="bo-chart" id="st-chart"></div></section>
    <div class="bo-grid2">
      <section class="sp-card sp-pad"><div class="bo-ch"><h2>מאיפה הגיעו</h2></div>
        ${D.channels.length ? D.channels.map(c => `<div class="st-ch"><span class="st-dot" style="background:${stChColor(c.key)}"></span><span class="st-chn">${esc(stChName(c.key))}</span><b>${stNum(c.visits)}</b><span class="mute">${stPctS(c.visits, K.visits)}</span>${stMeter(c.visits, maxCh, stChColor(c.key))}<span class="st-conv" title="ביקורים שהסתיימו ברכישה">${c.buy ? `${c.buy} רכישות · ${stPctS(c.buy, c.visits)}` : 'אין רכישות'}</span></div>`).join('') : '<p class="sp-empty">אין עדיין ביקורים בתקופה הזו.</p>'}</section>
      <section class="sp-card sp-pad"><div class="bo-ch"><h2>משפך קנייה</h2><span class="mute">ביקורים שהגיעו לכל שלב</span></div>
        <div class="st-funnel">${steps.map(([l, n], i) => `<div class="st-fs"><div class="st-fl"><span>${l}</span><b>${stNum(n)}</b>${i ? `<span class="mute">${stPctS(n, steps[i - 1][1])} מהשלב הקודם</span>` : ''}</div><div class="st-fb"><i style="width:${F.visits ? Math.max(1.5, (n / F.visits) * 100) : 0}%"></i></div></div>`).join('')}</div>
        <p class="who">הרכישות נספרות כשהלקוח מגיע לדף "ההזמנה הושלמה". ההכנסות המדויקות נמצאות בלוח הבקרה.</p></section>
    </div>
    <div class="bo-grid2">
      <section class="sp-card sp-pad"><div class="bo-ch"><h2>מכשירים ודפדפנים</h2></div>
        ${grp(D.devices, k => ST_DEV[k] || k, 'סוג מכשיר')}${grp(D.apps, k => ST_APP[k] || k, 'איפה נפתח האתר')}${grp(D.os.slice(0, 4), k => k, 'מערכת הפעלה')}
        <h3 class="st-h3">מבקרים חדשים וחוזרים</h3><div class="st-row"><span>ביקור ראשון באתר</span><b>${stPctS(K.newv, K.visits)}</b><span class="mute">${stNum(K.newv)}</span></div><div class="st-row"><span>חזרו שוב</span><b>${stPctS(K.returning, K.visits)}</b><span class="mute">${stNum(K.returning)}</span></div></section>
      <section class="sp-card"><div class="bo-ch"><h2>ערים</h2><span class="mute">לפי מיקום משוער של החיבור</span></div>
        ${stTable(['עיר', '#ביקורים', '#רכישות'], D.cities.map(c => `<tr><td>${esc(c.key)}${stMeter(c.visits, D.cities[0].visits)}</td><td class="num">${stNum(c.visits)}</td><td class="num">${c.buy || '—'}</td></tr>`))}</section>
    </div>
    <section class="sp-card sp-pad"><div class="bo-ch"><h2>מתי מבקרים באתר</h2><span class="mute">שעון ישראל · ככל שהריבוע כהה יותר, היו יותר ביקורים</span></div>
      <div class="st-hours" dir="ltr"><span></span>${Array.from({ length: 24 }, (_, h) => `<span class="st-hh">${h % 3 ? '' : h}</span>`).join('')}
        ${D.hours.map((r, d) => `<span class="st-hd">${ST_DAYS[d]}</span>${r.map((n, h) => `<span class="st-hc" style="--a:${n ? 0.12 + (n / hMax) * 0.88 : 0}" title="יום ${ST_DAYS[d]} ${h}:00 · ${n} ביקורים"></span>`).join('')}`).join('')}</div></section>
    <div class="bo-grid2">
      <section class="sp-card"><div class="bo-ch"><h2>מוצרים: נצפו מול נקנו</h2><span class="mute">ביקורים שצפו / הוסיפו לעגלה · הזמנות ששולמו</span></div>
        ${stTable(['מוצר', '#צפו', '#לעגלה', '#נקנו'], D.products.map(p => `<tr><td><div class="bo-line bo-topp">${boImg(p.image)}<div><div class="bo-name">${esc(p.title || p.pid)}</div>${stMeter(p.views, maxP)}</div></div></td><td class="num">${stNum(p.views)}</td><td class="num">${stNum(p.carts)}</td><td class="num"><b>${p.orders || '—'}</b>${p.views && p.orders ? `<div class="mute">${stPctS(p.orders, p.views)}</div>` : ''}</td></tr>`))}</section>
      <section class="sp-card"><div class="bo-ch"><h2>חיפושים באתר</h2><span class="mute">מה חיפשו בתיבת החיפוש</span></div>
        ${stTable(['חיפוש', '#פעמים'], D.searches.map(s => `<tr><td>${esc(s.q)}</td><td class="num">${s.n}</td></tr>`), 'לא היו חיפושים בתקופה הזו.')}
        <div class="sp-pad"><h2>פניות והרשמות</h2>${D.contacts.length ? D.contacts.map(c => `<div class="st-row"><span>${esc({ whatsapp: 'לחיצה על וואטסאפ', phone: 'לחיצה על טלפון', email: 'לחיצה על מייל', form: 'טופס צור קשר', newsletter: 'הרשמה לניוזלטר', wholesale: 'טופס לעסקים' }[c.kind] || c.kind)}</span><b>${c.n}</b></div>`).join('') : '<p class="sp-empty">אין עדיין.</p>'}</div></section>
    </div>`;
}
function stChart(daily) {
  const host = document.getElementById('st-chart'); if (!host) return;
  const m = ST.metric, pts = daily.map(d => ({ d: d.day, v: d[m] || 0, ...d }));
  const W = Math.max(280, host.clientWidth || 600), H = 200, padT = 10, padB = 24, padS = 40, plotW = W - padS - 8, plotH = H - padT - padB;
  const top = Math.max(4, Math.ceil(Math.max(0, ...pts.map(p => p.v)) / 4) * 4), slot = plotW / Math.max(1, pts.length), bw = Math.max(2, Math.min(22, slot - 3));
  const y = v => padT + plotH - (v / top) * plotH, every = Math.ceil(pts.length / Math.max(2, Math.floor(plotW / 60)));
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="ביקורים לפי יום">
    ${[0, .25, .5, .75, 1].map(f => `<line x1="${padS}" x2="${W - 8}" y1="${y(top * f)}" y2="${y(top * f)}" class="${f ? 'bo-grid' : 'bo-base'}"/><text x="${padS - 6}" y="${y(top * f) + 4}" text-anchor="end" class="bo-ax">${Math.round(top * f)}</text>`).join('')}
    ${pts.map((p, i) => p.v ? `<rect class="bo-bar" x="${padS + i * slot + (slot - bw) / 2}" y="${y(p.v)}" width="${bw}" height="${padT + plotH - y(p.v)}" rx="${Math.min(3, bw / 2)}"/>` : '').join('')}
    ${pts.map((p, i) => i % every === 0 ? `<text x="${padS + i * slot + slot / 2}" y="${H - 6}" text-anchor="middle" class="bo-ax">${esc(boFmtDay(p.d).replace(/\.\d\d$/, ''))}</text>` : '').join('')}
    ${pts.map((p, i) => `<rect x="${padS + i * slot}" y="${padT}" width="${slot}" height="${plotH}" fill="transparent" data-i="${i}"/>`).join('')}</svg><div class="bo-tip" hidden></div>`;
  const tip = host.querySelector('.bo-tip');
  host.querySelectorAll('rect[data-i]').forEach(r => { const show = () => { const p = pts[+r.dataset.i]; tip.innerHTML = `<b>${esc(boFmtDay(p.d))}</b><div><span>ביקורים</span>${p.visits}</div><div><span>מבקרים</span>${p.visitors}</div><div><span>צפיות</span>${p.pvs}</div>`; tip.hidden = false; tip.style.left = Math.min(Math.max(+r.getAttribute('x') - 70, 0), W - 160) + 'px'; }; r.onmouseenter = show; r.ontouchstart = show; });
  host.querySelector('svg').onmouseleave = () => { tip.hidden = true; };
}

/* ---------- sources ---------- */
function stSources(D) {
  const K = D.kpi;
  const row = (name, c, extra) => `<tr><td>${name}</td><td class="num">${stNum(c.visits)}<div class="mute">${stPctS(c.visits, K.visits)}</div></td><td class="num hm">${stPctS(c.bounce, c.visits)}</td><td class="num hm">${c.visits ? (c.pvs / c.visits).toLocaleString('he-IL', { maximumFractionDigits: 1 }) : '—'}</td><td class="num hm">${stDur(c.visits ? c.secs / c.visits : 0)}</td><td class="num">${c.atc || '—'}</td><td class="num"><b>${c.buy || '—'}</b>${c.buy ? `<div class="mute">${stPctS(c.buy, c.visits)}</div>` : ''}</td><td class="num">${c.rev ? boMoney(c.rev) : '—'}</td>${extra || ''}</tr>`;
  const head = ['מקור', '#ביקורים', '~עזבו מיד', '~עמודים לביקור', '~זמן ממוצע', '#הוסיפו לעגלה', '#רכישות', '#הכנסה'];
  return `<section class="sp-card"><div class="bo-ch"><h2>ערוצים</h2><span class="mute">לפי העמוד הראשון בכל ביקור</span></div>
      ${stTable(head, D.channels.map(c => row(`<span class="st-dot" style="background:${stChColor(c.key)}"></span> ${esc(stChName(c.key))}`, c)))}</section>
    <section class="sp-card"><div class="bo-ch"><h2>קמפיינים (UTM)</h2><span class="mute">utm_source / utm_medium / utm_campaign בקישור</span></div>
      ${stTable(head, D.utm.map(c => row(`<span dir="ltr">${esc(c.key)}</span>`, c)), 'אין עדיין ביקורים מקישורים עם תגי UTM. כדאי להוסיף לקישורים במודעות ובביו, למשל ?utm_source=tiktok&utm_campaign=bio')}</section>
    <div class="bo-grid2">
      <section class="sp-card"><div class="bo-ch"><h2>אתרים מפנים</h2><span class="mute">מאיזה אתר לחצו על קישור</span></div>
        ${stTable(['אתר', '#ביקורים', '#רכישות'], D.refs.map(c => `<tr><td dir="ltr" class="st-l">${esc(c.key)}</td><td class="num">${stNum(c.visits)}</td><td class="num">${c.buy || '—'}</td></tr>`))}</section>
      <section class="sp-card"><div class="bo-ch"><h2>קופונים לפי מקור</h2><span class="mute">הזמנות ששולמו</span></div>
        ${stTable(['קוד', 'מקור', '#שימושים', '#הכנסה'], D.coupons.map(c => `<tr><td><span class="bo-code" dir="ltr">${esc(c.code)}</span></td><td>${esc(stChName(c.ch))}</td><td class="num">${c.n}</td><td class="num">${boMoney(c.revenue)}</td></tr>`), 'אין הזמנות עם קופון שנמדדו בתקופה הזו.')}</section>
    </div>
    <p class="who">"ממומן" = הגיעו ממודעה: קישור עם מזהה מודעה של טיקטוק או גוגל, או utm_medium כמו cpc / paid. כשאין מידע על המקור, למשל קישור שנשלח בוואטסאפ ונפתח מהאפליקציה, הביקור נספר כ"ישיר". ביקור שנפתח בדפדפן שבתוך טיקטוק נספר כטיקטוק גם בלי קישור מסומן.</p>`;
}

/* ---------- pages & paths ---------- */
function stPagesView(D) {
  const exits = Object.fromEntries(D.exits.map(e => [e.key, e.visits]));
  const heat = p => `<a href="#" data-heat="${esc(/^\/product\//.test(p) ? p : p)}" class="st-hl" title="מפת חום לעמוד הזה">🔥</a>`;
  return `<section class="sp-card"><div class="bo-ch"><h2>עמודים</h2><span class="mute">כמה צפו, כמה זמן נשארו, עד איפה גללו</span></div>
      ${stTable(['עמוד', '#צפיות', '~זמן ממוצע', '#גלילה ממוצעת', '~יצאו מהאתר מכאן', ''], D.pages.map(p => `<tr><td>${stPageCell(p.path)}</td><td class="num">${stNum(p.views)}</td><td class="num hm">${stDur(p.secs)}</td><td class="num">${p.depth != null ? p.depth + '%' : '—'}</td><td class="num hm">${stPctS(exits[p.path] || 0, p.views)}</td><td>${heat(p.path)}</td></tr>`))}</section>
    <div class="bo-grid2">
      <section class="sp-card"><div class="bo-ch"><h2>דפי נחיתה</h2><span class="mute">העמוד הראשון בביקור</span></div>
        ${stTable(['עמוד', '#ביקורים', '#עזבו מיד', '#רכישות'], D.landing.map(c => `<tr><td>${stPageCell(c.key)}</td><td class="num">${stNum(c.visits)}</td><td class="num">${stPctS(c.bounce, c.visits)}</td><td class="num">${c.buy || '—'}</td></tr>`))}</section>
      <section class="sp-card"><div class="bo-ch"><h2>דפי יציאה</h2><span class="mute">העמוד האחרון לפני שעזבו</span></div>
        ${stTable(['עמוד', '#ביקורים שהסתיימו כאן'], D.exits.map(c => `<tr><td>${stPageCell(c.key)}</td><td class="num">${stNum(c.visits)}</td></tr>`))}</section>
    </div>
    <section class="sp-card"><div class="bo-ch"><h2>מסלולים נפוצים באתר</h2><span class="mute">סדר העמודים בביקור (עד 4 צעדים, ביקורים של 2 עמודים ומעלה)</span></div>
      ${stTable(['מסלול', '#ביקורים'], D.flows.map(f => `<tr><td class="st-flow">${f.path.split(' › ').map(p => `<span>${esc(stPage(p))}</span>`).join('<i>←</i>')}</td><td class="num">${stNum(f.visits)}</td></tr>`), 'אין עדיין מספיק ביקורים עם יותר מעמוד אחד.')}</section>
    <section class="sp-card sp-pad"><h2>כמה עמודים ראו בביקור</h2>${Object.entries(D.depth).map(([k, n]) => `<div class="st-row"><span>${k === '1' ? 'עמוד אחד' : k + ' עמודים'}</span><b>${stPctS(n, D.kpi.visits)}</b><span class="mute">${stNum(n)} ביקורים</span></div>`).join('')}</section>`;
}

/* ---------- heatmap ---------- */
async function stHeat(body, from, to) {
  const H = ST.hm;
  body.innerHTML = boLoading('טוען מפת חום…');
  const { data, error } = await boApi('heatmap', { from, to, path: H.path || '/', dev: H.dev });
  if (error) { body.innerHTML = boError(error); return; }
  if (!document.getElementById('st-body') || ST.tab !== 'heat') return;
  const pages = data.pages.slice();
  const cur = H.path || '/';
  const opts = stHeatPages(pages, cur);
  const D = data.depth, views = D.views || 0, W = H.dev === 'desktop' ? 1280 : 390;
  const maxE = Math.max(1, ...data.elements.map(e => e.n));
  body.innerHTML = `<div class="st-hmbar"><select id="st-hp" aria-label="עמוד">${opts.map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(([p, n, name]) => `<option value="${esc(p)}"${p === cur ? ' selected' : ''}>${esc(name || stPage(p))}${n ? ` · ${n} לחיצות` : ''}</option>`).join('')}</optgroup>`).join('')}</select>
      <div class="tb" role="tablist"><button role="tab" data-dev="mobile" aria-selected="${H.dev !== 'desktop'}">📱 נייד</button><button role="tab" data-dev="desktop" aria-selected="${H.dev === 'desktop'}">🖥️ מחשב</button></div>
      <span class="mute">${stNum(data.clicks.length)} לחיצות · ${stNum(views)} צפיות</span></div>
    <div class="st-hmgrid"><section class="sp-card st-hmcard"><div class="st-hmwrap" id="st-hw">${data.sample ? `<iframe id="st-hf" src="${esc(data.sample)}" title="תצוגת העמוד" loading="eager" style="width:${W}px" tabindex="-1"></iframe><canvas id="st-hc"></canvas>` : '<p class="sp-empty">אין עדיין לחיצות על דפי מוצר.</p>'}</div></section>
      <div><section class="sp-card sp-pad"><h2>עד איפה גללו</h2>${views ? [['25%', D.d25], ['50%', D.d50], ['75%', D.d75], ['סוף העמוד', D.d100]].map(([l, n]) => `<div class="st-row"><span>${l}</span><b>${stPctS(n, views)}</b>${stMeter(n, views)}</div>`).join('') : '<p class="sp-empty">אין עדיין נתוני גלילה.</p>'}
          <p class="who">הקווים המקווקווים על העמוד מראים לאן הגיעו רבע, חצי ושלושה רבעים מהמבקרים.</p></section>
        <section class="sp-card"><div class="bo-ch"><h2>על מה לחצו</h2></div>${stTable(['אלמנט', '#לחיצות'], data.elements.map(e => `<tr><td>${e.el ? esc(e.el) : '<span class="mute">אזור שלא לחיץ</span>'}${e.rage ? ` <span class="st-rage" title="לחיצות חוזרות מהירות באותו מקום: סימן לתסכול">😤 ${e.rage}</span>` : ''}${stMeter(e.n, maxE)}</td><td class="num">${e.n}</td></tr>`), 'אין לחיצות בעמוד הזה בתקופה הזו.')}
          <p class="who sp-pad">"אזור שלא לחיץ" = לחצו על משהו שאינו כפתור או קישור. אם יש הרבה כאלה על תמונה או טקסט, כנראה שהמבקרים מצפים שזה ייפתח. 😤 = לחיצות חוזרות מהירות.</p></section></div></div>`;
  document.getElementById('st-hp').onchange = e => { H.path = e.target.value; stDraw(); };
  body.querySelectorAll('[data-dev]').forEach(b => b.onclick = () => { H.dev = b.dataset.dev; stDraw(); });
  const f = document.getElementById('st-hf'); if (!f) return;
  const wrap = document.getElementById('st-hw'), cv = document.getElementById('st-hc');
  const layout = () => {
    let doc; try { doc = f.contentDocument; } catch (e) { return; }
    if (!doc || !doc.documentElement) return;
    const PH = Math.min(30000, Math.max(600, doc.documentElement.scrollHeight));
    const k = Math.min(1, (wrap.clientWidth || W) / W);
    f.style.height = PH + 'px'; f.style.transform = `scale(${k})`; cv.style.transform = `scale(${k})`;
    wrap.style.height = Math.ceil(PH * k) + 'px';
    stHeatDraw(cv, data.clicks, W, PH, views ? D : null);
  };
  f.onload = () => { layout(); setTimeout(layout, 1500); setTimeout(layout, 4000); };
}
// every page of the store for the page picker: pages with clicks first, then main pages, categories and all products
function stHeatPages(pages, cur) {
  const n = Object.fromEntries(pages.map(p => [p.path, p.n])), seen = new Set();
  const take = list => list.filter(([p]) => !seen.has(p) && seen.add(p));
  const groups = [];
  const clicked = take(pages.map(p => [p.path, p.n]));
  if (!clicked.some(o => o[0] === cur) && !Object.keys(ST_PAGES).includes(cur)) clicked.unshift([cur, n[cur] || 0]), seen.add(cur);
  if (clicked.length) groups.push(['עמודים עם לחיצות', clicked]);
  groups.push(['עמודים ראשיים', take(Object.keys(ST_PAGES).filter(p => p !== '/index').map(p => [p, n[p] || 0]))]);
  const cats = [...(typeof CATS !== 'undefined' ? CATS : []), ...(typeof VCATS !== 'undefined' ? VCATS : [])];
  if (cats.length) groups.push(['קטגוריות', take(cats.map(c => ['/category/' + c.id, n['/category/' + c.id] || 0, 'קטגוריה: ' + c.name]))]);
  if (typeof SLUGS !== 'undefined') groups.push(['מוצרים', take(Object.entries(SLUGS).filter(([id]) => !(ST.names && Object.keys(ST.names).length) || ST.names[id])   // only products that still exist
    .map(([id, slug]) => ['/product/' + slug, n['/product/' + slug] || 0, (ST.names && ST.names[id]) || slug.replace(/-/g, ' ').slice(0, 60)]).sort((a, b) => String(a[2]).localeCompare(String(b[2]), 'he')))]);
  return groups.filter(g => g[1].length);
}
function stHeatDraw(cv, clicks, W, PH, D) {
  const f = Math.min(1, Math.sqrt(4e6 / (W * PH)));   // keep the canvas small on long desktop pages
  const cw = Math.round(W * f), ch = Math.round(PH * f);
  cv.width = cw; cv.height = ch; cv.style.width = W + 'px'; cv.style.height = PH + 'px';
  const g = cv.getContext('2d'); g.clearRect(0, 0, cw, ch);
  const r = Math.max(8, 22 * f), a = Math.max(0.05, Math.min(0.35, 30 / Math.max(1, clicks.length)));
  for (const [x, y] of clicks) {
    const px = x * cw, py = y * f; if (py > ch) continue;
    const grd = g.createRadialGradient(px, py, 0, px, py, r); grd.addColorStop(0, `rgba(0,0,0,${a})`); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(px - r, py - r, r * 2, r * 2);
  }
  // colour by density: blue → green → yellow → red
  const img = g.getImageData(0, 0, cw, ch), p = img.data;
  let max = 1; for (let i = 3; i < p.length; i += 4) if (p[i] > max) max = p[i];
  for (let i = 0; i < p.length; i += 4) {
    const v = p[i + 3] / max; if (!p[i + 3]) continue;
    const c = v < .25 ? [0, v * 4 * 255, 255] : v < .5 ? [0, 255, (1 - (v - .25) * 4) * 255] : v < .75 ? [(v - .5) * 4 * 255, 255, 0] : [255, (1 - (v - .75) * 4) * 255, 0];
    p[i] = c[0]; p[i + 1] = c[1]; p[i + 2] = c[2]; p[i + 3] = Math.min(220, 60 + v * 200);
  }
  g.putImageData(img, 0, 0);
  if (D && D.views) {   // scroll reach lines
    g.font = `bold ${Math.max(10, 14 * f)}px system-ui`; g.textAlign = 'right';
    [[.25, D.d25], [.5, D.d50], [.75, D.d75]].forEach(([at, n]) => {
      const yy = at * ch; g.setLineDash([8 * f, 6 * f]); g.strokeStyle = 'rgba(15,27,51,.75)'; g.lineWidth = Math.max(1, 2 * f);
      g.beginPath(); g.moveTo(0, yy); g.lineTo(cw, yy); g.stroke(); g.setLineDash([]);
      const t = `${Math.round((n / D.views) * 100)}% הגיעו עד כאן`; const tw = g.measureText(t).width + 12 * f;
      g.fillStyle = 'rgba(15,27,51,.85)'; g.fillRect(cw - tw - 6 * f, yy - 20 * f, tw, 18 * f); g.fillStyle = '#fff'; g.fillText(t, cw - 12 * f, yy - 6 * f);
    });
  }
}

/* ---------- Excel ---------- */
async function stCsv(from, to) {
  if (!stData || stKey !== from + to) { const { data, error } = await boApi('traffic', { from, to }); if (error) return toast(error); stData = data; stKey = from + to; }
  const D = stData, rows = [];
  rows.push(['ביקורים לפי יום']); rows.push(['יום', 'ביקורים', 'מבקרים', 'צפיות']); D.daily.forEach(d => rows.push([d.day, d.visits, d.visitors, d.pvs])); rows.push([]);
  rows.push(['ערוצים']); rows.push(['מקור', 'ביקורים', 'עזבו מיד', 'הוסיפו לעגלה', 'רכישות', 'הכנסה']); D.channels.forEach(c => rows.push([stChName(c.key), c.visits, c.bounce, c.atc, c.buy, c.rev])); rows.push([]);
  rows.push(['קמפיינים']); D.utm.forEach(c => rows.push([c.key, c.visits, c.bounce, c.atc, c.buy, c.rev])); rows.push([]);
  rows.push(['עמודים']); rows.push(['עמוד', 'כתובת', 'צפיות', 'זמן ממוצע (שניות)', 'גלילה ממוצעת %']); D.pages.forEach(p => rows.push([stPage(p.path), p.path, p.views, p.secs, p.depth])); rows.push([]);
  rows.push(['דפי נחיתה']); D.landing.forEach(c => rows.push([stPage(c.key), c.key, c.visits, c.bounce, c.buy])); rows.push([]);
  rows.push(['מוצרים']); rows.push(['מוצר', 'צפו', 'לעגלה', 'הזמנות']); D.products.forEach(p => rows.push([p.title || p.pid, p.views, p.carts, p.orders])); rows.push([]);
  rows.push(['ערים']); D.cities.forEach(c => rows.push([c.key, c.visits, c.buy])); rows.push([]);
  rows.push(['חיפושים']); D.searches.forEach(s => rows.push([s.q, s.n]));
  boCsv(`visits-${from}_${to}.csv`, ['נתוני כניסות', `${from} – ${to}`], rows);
}
