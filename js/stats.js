/* Protein Stock — the store's own visit statistics (admin → "נתוני כניסות"). No cookies and no personal data:
   an anonymous random visitor id in localStorage, the page path (never the query string), where the visit came from
   (referrer host, utm_source/medium/campaign/content, and only WHICH ad click id was present, never its value), clicks for the
   heatmap (position + the button/link text, never what was typed), scroll depth, time on page, and the store events
   (product view, add to cart, checkout, purchase, search, WhatsApp/phone click). Sent to /api/s, kept 90 days.
   Loaded by js/app.js on storefront pages; never on /admin, inside the admin's preview frame, or on a device where an admin signed in. */
(function () {
  if (window.PSStats || /\/admin/.test(location.pathname) || navigator.webdriver) return;
  try { if (window.self !== window.top) return; } catch (e) { return; }
  try { if (localStorage.getItem('ps_hm') === '1') return; } catch (e) { /* ignore */ }   // the owner's own devices (signed in to /admin) are not counted
  const EP = '/api/s', now = () => Date.now();
  const rid = () => { try { return crypto.randomUUID().replace(/-/g, '').slice(0, 20); } catch (e) { return (Math.random().toString(36).slice(2) + now().toString(36)).slice(0, 20); } };
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* private mode */ } return null; };
  const qs = new URLSearchParams(location.search);
  const cut = (v, n) => (v ? String(v).trim().slice(0, n) : undefined);

  /* visitor + visit (a visit ends after 30 minutes without activity, or when the visitor arrives again from a campaign/ad) */
  let vid = ls('ps_vid'); if (!vid || !/^[a-z0-9]{8,32}$/i.test(vid)) { vid = rid(); ls('ps_vid', vid); }
  const click = qs.get('ttclid') ? 'tt' : (qs.get('gclid') || qs.get('gbraid') || qs.get('wbraid')) ? 'g' : qs.get('fbclid') ? 'fb' : undefined;
  let ref; try { const r = document.referrer && new URL(document.referrer); if (r && r.hostname !== location.hostname) ref = r.hostname.replace(/^www\./, ''); } catch (e) { /* ignore */ }
  const sig = (qs.get('utm_source') || click) ? [qs.get('utm_source'), qs.get('utm_campaign'), click].join('|') : '';
  let ss = null; try { ss = JSON.parse(ls('ps_ss') || 'null'); } catch (e) { /* ignore */ }
  const fresh = !ss || !ss.id || now() - (ss.t || 0) > 30 * 60000 || (sig && sig !== ss.c);
  if (fresh) ss = { id: rid(), t: now(), n: (Number(ls('ps_vn')) || 0) + 1, c: sig };
  if (fresh) ls('ps_vn', String(ss.n));
  const touch = () => { ss.t = now(); ls('ps_ss', JSON.stringify(ss)); };
  touch();

  /* last real source of this visitor (ad, campaign, or another site; not "direct"), kept 30 days, sent with the order
     by checkout so the admin shows which ad / campaign each order came from */
  if (fresh && (qs.get('utm_source') || click || ref)) {
    const src = [qs.get('utm_source'), qs.get('utm_medium'), qs.get('utm_campaign'), qs.get('utm_content')].map(v => (v || '').trim().slice(0, 50));
    const label = src[0] ? src.filter(Boolean).join(' / ') : [click && ({ fb: 'facebook-click', g: 'google-ads-click', tt: 'tiktok-click' })[click], ref].filter(Boolean).join(' / ');
    if (label) ls('ps_src', JSON.stringify({ l: label.slice(0, 180), t: now() }));
  }

  const path = (location.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/').slice(0, 200);
  const pid = window.PS_PID || (/^\/product$/.test(path) ? qs.get('id') : '') || ((path.match(/\/product\/[^/]*-([a-z0-9]{6})$/) || [])[1]) || undefined;
  const pv = rid();
  const base = () => ({ v: vid, s: ss.id, pv, p: path });
  const send = (events, beacon) => {
    if (!events.length) return;
    const body = JSON.stringify({ ...base(), e: events });
    try {
      if (beacon && navigator.sendBeacon && navigator.sendBeacon(EP, new Blob([body], { type: 'text/plain' }))) return;
      fetch(EP, { method: 'POST', body, keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    } catch (e) { /* ignore */ }
  };

  /* the page view (with the visit's source; the server keeps only the first page view's source per visit) */
  send([{ t: 'pv', r: fresh ? ref : undefined, us: cut(qs.get('utm_source'), 60), um: cut(qs.get('utm_medium'), 60), uc: cut([qs.get('utm_campaign'), qs.get('utm_content')].filter(Boolean).join(' / '), 80),   // utm_content (which ad) rides along with the campaign
    c: click, w: innerWidth, n: ss.n, pid: cut(pid, 40) }]);

  /* clicks for the heatmap: x as a share of the page width, y in pixels from the top, and the clicked element's label */
  const Q = []; let nClicks = 0, last = [];
  const label = el => {
    if (!el) return '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return '[שדה] ' + (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || el.type || '').slice(0, 30);
    const t = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || (el.querySelector && el.querySelector('img[alt]') ? el.querySelector('img[alt]').alt : '') || '').replace(/\s+/g, ' ').trim();
    return t.replace(/[\w.+-]+@[\w-]+\.[\w.]+|\d[\d -]{6,}\d/g, '…').slice(0, 50);   // never an email or a phone number, even if it is on the page
  };
  document.addEventListener('click', e => {
    if (nClicks >= 60 || !e.isTrusted) return;
    const de = document.documentElement, W = Math.max(de.scrollWidth, 1);
    const x = e.pageX, y = e.pageY;
    const it = e.target.closest && e.target.closest('a,button,[role=button],input,textarea,select,summary,label,[onclick],[data-id]');
    const tm = now(); last = last.filter(c => tm - c.t < 1200 && Math.abs(c.x - x) < 40 && Math.abs(c.y - y) < 40); last.push({ t: tm, x, y });
    nClicks++;
    Q.push({ t: 'ck', x: Math.round((x / W) * 1000) / 1000, y: Math.round(y), w: innerWidth, el: label(it) || undefined, k: it ? undefined : 1, rg: last.length >= 3 ? 1 : undefined });
    touch();
  }, true);

  /* scroll depth (deepest point reached, % of the page) and active time on the page */
  let depth = 0, active = 0, since = document.hidden ? 0 : now();
  const measure = () => { const de = document.documentElement, H = Math.max(de.scrollHeight, 1); depth = Math.max(depth, Math.min(100, Math.round(((scrollY + innerHeight) / H) * 100))); };
  addEventListener('scroll', () => { measure(); }, { passive: true });
  setTimeout(measure, 1000);
  let sentDepth = 0;
  const flush = () => {
    measure();
    if (since) { active += now() - since; since = 0; }
    const secs = Math.round(active / 1000); active -= secs * 1000;   // only the time since the last report, so the server can add them up
    const ev = Q.splice(0);
    if (secs > 0 || depth > sentDepth) { ev.push({ t: 'lv', d: depth, sec: Math.min(secs, 3600) }); sentDepth = depth; }
    send(ev, true);
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else { since = now(); touch(); } });
  addEventListener('pagehide', flush);
  setInterval(() => { if (Q.length >= 20) { const ev = Q.splice(0); send(ev, true); } }, 15000);

  /* store events from js/track.js (product view, add to cart, checkout, purchase, search, contact clicks, sign-ups) */
  const ev = (t, o) => { touch(); o = o || {}; send([{ t, pid: cut(o.pid, 40), val: Number(o.val) || undefined, q: cut(o.q, 80), ord: cut(o.ord, 30), el: cut(o.kind, 30) }]); };
  window.PSStats = { ev };
  (window.__psq || []).splice(0).forEach(a => ev(a[0], a[1]));
})();
