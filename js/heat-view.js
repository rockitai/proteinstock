/* Heatmap on the store's own pages, for the store owner only. Loaded by js/app.js only on a device where an admin signed in
   to /admin (localStorage ps_hm=1, set by admin.html). Visitors never load it. The data comes from /api/reports (admin cookie
   required), so even with the flag set, nobody else can see the clicks. */
(function () {
  if (window.PSHeat) return; window.PSHeat = 1;
  try { if (window.self !== window.top) return; } catch (e) { return; }
  if (!document.body) { document.addEventListener('DOMContentLoaded', () => { window.PSHeat = 0; init(); }); return; }
  init();
  function init() {
  if (window.PSHeat === 2) return; window.PSHeat = 2;
  const TZ = 'Asia/Jerusalem';
  const day = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const path = (location.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/');
  const isProduct = /^\/product(\/|$)/.test(path);
  const S = { on: false, dev: innerWidth < 768 ? 'mobile' : 'desktop', days: 30, all: false, data: null };
  const css = document.createElement('style');
  css.textContent = `#ps-hm-b{position:fixed;left:14px;bottom:86px;z-index:2147483000;border:0;border-radius:22px;padding:9px 14px;font:600 14px system-ui,sans-serif;background:#0f1b33;color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.25);cursor:pointer}
#ps-hm-p{position:fixed;left:14px;bottom:134px;z-index:2147483000;width:260px;max-width:calc(100vw - 28px);background:#fff;color:#1a1a1a;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.25);padding:12px 14px;font:14px system-ui,sans-serif;direction:rtl}
#ps-hm-p b{font-weight:700}#ps-hm-p .r{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}#ps-hm-p button{border:1px solid #d0d5dd;background:#fff;border-radius:8px;padding:4px 9px;font:inherit;font-size:13px;cursor:pointer}
#ps-hm-p button[aria-pressed=true]{background:#0f1b33;color:#fff;border-color:#0f1b33}#ps-hm-p .m{color:#5a6782;font-size:12.5px;line-height:1.5}#ps-hm-p ol{margin:6px 0 0;padding-inline-start:18px;font-size:13px}
#ps-hm-c{position:absolute;top:0;left:0;pointer-events:none;z-index:2147482000}`;
  document.head.appendChild(css);
  const btn = document.createElement('button'); btn.id = 'ps-hm-b'; btn.type = 'button'; btn.textContent = '🔥 מפת חום';
  btn.title = 'מוצג רק לך (מנהל האתר)';
  document.body.appendChild(btn);
  let panel = null, cv = null;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function load() {
    const to = day(new Date()), from = day(new Date(Date.now() - (S.days - 1) * 864e5));
    let r, j = {};
    try { r = await fetch('/api/reports', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'heatmap', from, to, path: S.all ? '/product/*' : path, dev: S.dev }) }); j = await r.json(); } catch (e) { return { error: 'אין חיבור לשרת' }; }
    if (r.status === 401) return { error: 'צריך להיות מחובר לניהול במכשיר הזה כדי לראות את המפה.', login: true };
    if (!r.ok || j.error) return { error: 'שגיאה בטעינת הנתונים' };
    return { data: j.data };
  }
  function draw() {
    const D = S.data; if (!D) return;
    const de = document.documentElement, W = Math.max(de.scrollWidth, innerWidth), PH = Math.min(30000, Math.max(de.scrollHeight, innerHeight));
    if (!cv) { cv = document.createElement('canvas'); cv.id = 'ps-hm-c'; document.body.appendChild(cv); }
    const f = Math.min(1, Math.sqrt(4e6 / (W * PH))), cw = Math.round(W * f), ch = Math.round(PH * f);
    cv.width = cw; cv.height = ch; cv.style.width = W + 'px'; cv.style.height = PH + 'px';
    const g = cv.getContext('2d'); g.clearRect(0, 0, cw, ch);
    const clicks = D.clicks, rad = Math.max(8, 22 * f), a = Math.max(0.05, Math.min(0.35, 30 / Math.max(1, clicks.length)));
    for (const [x, y] of clicks) {
      const px = x * cw, py = y * f; if (py > ch) continue;
      const grd = g.createRadialGradient(px, py, 0, px, py, rad); grd.addColorStop(0, `rgba(0,0,0,${a})`); grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.fillRect(px - rad, py - rad, rad * 2, rad * 2);
    }
    if (clicks.length) {
      const img = g.getImageData(0, 0, cw, ch), p = img.data; let max = 1;
      for (let i = 3; i < p.length; i += 4) if (p[i] > max) max = p[i];
      for (let i = 0; i < p.length; i += 4) {
        if (!p[i + 3]) continue; const v = p[i + 3] / max;
        const c = v < .25 ? [0, v * 1020, 255] : v < .5 ? [0, 255, (1 - (v - .25) * 4) * 255] : v < .75 ? [(v - .5) * 1020, 255, 0] : [255, (1 - (v - .75) * 4) * 255, 0];
        p[i] = c[0]; p[i + 1] = c[1]; p[i + 2] = c[2]; p[i + 3] = Math.min(220, 60 + v * 200);
      }
      g.putImageData(img, 0, 0);
    }
    const dp = D.depth || {};
    if (dp.views) {
      g.font = `bold ${Math.max(11, 14 * f)}px system-ui`; g.textAlign = 'right';
      [[.25, dp.d25], [.5, dp.d50], [.75, dp.d75]].forEach(([at, n]) => {
        const yy = at * ch; g.setLineDash([8 * f, 6 * f]); g.strokeStyle = 'rgba(15,27,51,.8)'; g.lineWidth = Math.max(1, 2 * f);
        g.beginPath(); g.moveTo(0, yy); g.lineTo(cw, yy); g.stroke(); g.setLineDash([]);
        const t = `${Math.round((n / dp.views) * 100)}% הגיעו עד כאן`, tw = g.measureText(t).width + 12 * f;
        g.fillStyle = 'rgba(15,27,51,.88)'; g.fillRect(cw - tw - 6 * f, yy - 20 * f, tw, 18 * f); g.fillStyle = '#fff'; g.fillText(t, cw - 12 * f, yy - 6 * f);
      });
    }
  }
  function render(msg) {
    if (!panel) { panel = document.createElement('div'); panel.id = 'ps-hm-p'; document.body.appendChild(panel); }
    const D = S.data, dp = (D && D.depth) || {};
    const mis = S.dev === 'mobile' ? innerWidth >= 768 : innerWidth < 768;
    panel.innerHTML = `<b>🔥 מפת חום · ${S.all ? 'כל דפי המוצר' : 'העמוד הזה'}</b>
      <div class="r"><button data-d="mobile" aria-pressed="${S.dev === 'mobile'}">📱 נייד</button><button data-d="desktop" aria-pressed="${S.dev === 'desktop'}">🖥️ מחשב</button></div>
      <div class="r">${[7, 30, 90].map(n => `<button data-n="${n}" aria-pressed="${S.days === n}">${n} ימים</button>`).join('')}</div>
      ${isProduct ? `<div class="r"><button data-all="1" aria-pressed="${S.all}">כל דפי המוצר יחד</button></div>` : ''}
      ${msg ? `<p class="m">${esc(msg)}</p>` : D ? `<p class="m">${D.clicks.length} לחיצות · ${dp.views || 0} צפיות${dp.views ? ` · ${Math.round(((dp.d50 || 0) / dp.views) * 100)}% גללו עד חצי העמוד` : ''}</p>
        ${mis ? `<p class="m">⚠️ אתה מסתכל ${innerWidth < 768 ? 'מנייד' : 'ממחשב'} על לחיצות מ${S.dev === 'mobile' ? 'נייד' : 'מחשב'}, אז המיקומים עלולים לזוז.</p>` : ''}
        ${D.elements.length ? `<p class="m">לחצו הכי הרבה על:</p><ol>${D.elements.slice(0, 5).map(e => `<li>${e.el ? esc(e.el) : 'אזור שלא לחיץ'} (${e.n})${e.rage ? ' 😤' : ''}</li>`).join('')}</ol>` : '<p class="m">אין עדיין לחיצות בעמוד הזה בתקופה הזו.</p>'}` : '<p class="m">טוען…</p>'}
      <p class="m" style="margin-top:8px">מוצג רק לך. <a href="#" data-x="1">להסתיר את הכפתור במכשיר הזה</a></p>`;
    panel.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { S.dev = b.dataset.d; refresh(); });
    panel.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { S.days = +b.dataset.n; refresh(); });
    panel.querySelectorAll('[data-all]').forEach(b => b.onclick = () => { S.all = !S.all; refresh(); });
    panel.querySelector('[data-x]').onclick = e => { e.preventDefault(); try { localStorage.removeItem('ps_hm'); } catch (er) { /* ignore */ } off(); btn.remove(); };
  }
  async function refresh() {
    S.data = null; render(); if (cv) cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
    const { data, error } = await load();
    if (!S.on) return;
    if (error) { render(error); return; }
    S.data = data; render(); draw(); setTimeout(draw, 1500);
  }
  function off() { S.on = false; if (panel) { panel.remove(); panel = null; } if (cv) { cv.remove(); cv = null; } btn.textContent = '🔥 מפת חום'; }
  btn.onclick = () => { if (S.on) return off(); S.on = true; btn.textContent = '✕ סגירת המפה'; refresh(); };
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (S.on) draw(); }, 300); });
  }
})();
