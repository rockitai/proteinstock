/* Admin alerts: red counts next to "הזמנות" (new paid orders) and "לידים" (new leads) since this admin last opened each list,
   and push notifications to this phone/computer (Settings → התראות לטלפון). Server side: /api/reports actions badges/seen/push_*. */
(function () {
  const api = async (action, p) => {
    try {
      const r = await fetch('/api/reports', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...p }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'שגיאה');
      return j.data;
    } catch (e) { throw e instanceof Error ? e : new Error('אין חיבור לשרת'); }
  };
  const swOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'אנדרואיד' : /Mac/.test(u) ? 'מק' : /Windows/.test(u) ? 'מחשב Windows' : 'מכשיר'; };
  const b64 = s => { const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map(c => c.charCodeAt(0))); };

  let counts = { orders: 0, leads: 0 }, timer = 0, busy = false;
  const paint = () => {
    ['orders', 'leads'].forEach(k => {
      const btn = document.querySelector(`.sh-nav [data-t="${k}"]`); if (!btn) return;
      let el = btn.querySelector('.nv-badge');
      const n = counts[k] || 0;
      if (!n) { if (el) el.remove(); return; }
      if (!el) { el = document.createElement('span'); el.className = 'nv-badge'; btn.appendChild(el); }
      el.textContent = n > 99 ? '99+' : n;
      el.setAttribute('aria-label', `${n} חדשים`);
    });
    const total = (counts.orders || 0) + (counts.leads || 0);
    document.body.classList.toggle('has-alerts', total > 0);
    try { if (navigator.setAppBadge) total ? navigator.setAppBadge(total) : navigator.clearAppBadge(); } catch (e) { /* ignore */ }
  };
  const refresh = async () => {
    if (busy || !document.getElementById('nav')) return; busy = true;
    try { counts = await api('badges'); paint(); } catch (e) { /* keep the last counts */ } finally { busy = false; }
  };
  const seen = async what => {
    if (!counts[what]) { api('seen', { what }).catch(() => {}); return; }
    counts[what] = 0; paint();
    try { counts = await api('seen', { what }); paint(); } catch (e) { /* ignore */ }
  };
  const goTo = url => {
    const u = new URL(url, location.origin);
    const m = u.hash.match(/^#order=(.+)$/);
    if (m && typeof boOrder === 'function') { document.querySelectorAll('.sh-nav [data-t]').forEach(b => b.setAttribute('aria-selected', b.dataset.t === 'orders')); seen('orders'); boOrder(decodeURIComponent(m[1]), { view: 'orders' }); return; }
    const t = u.hash === '#leads' ? 'leads' : 'orders';
    const btn = document.querySelector(`.sh-nav [data-t="${t}"]`); if (btn) btn.click();
  };

  const ALERTS = {
    start() {
      document.querySelectorAll('.sh-nav [data-t="orders"], .sh-nav [data-t="leads"]').forEach(b => b.addEventListener('click', () => seen(b.dataset.t)));
      if (/^#order=/.test(location.hash)) seen('orders');
      refresh();
      clearInterval(timer); timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
      if (swOk()) {
        navigator.serviceWorker.addEventListener('message', e => { const d = e.data || {}; if (d.psAlert === 'refresh') refresh(); if (d.psAlert === 'open') { refresh(); goTo(d.url); } });
        if (Notification.permission === 'granted') navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin' }).catch(() => {});
      }
    },
    seen,
    refresh,
    /* settings card: turn push notifications on/off on this device */
    async settingsCard(host) {
      const sec = document.createElement('div'); sec.className = 'card al-set'; sec.style.marginTop = '16px';
      host.appendChild(sec);
      const head = `<h2 style="font-size:1.05rem;margin-bottom:6px">התראות לטלפון</h2>
        <p class="who" style="margin:0 0 10px">התראה על כל הזמנה חדשה ששולמה ועל כל ליד חדש, גם כשהניהול סגור.</p>`;
      const draw = async () => {
        if (!swOk()) {
          sec.innerHTML = head + (isIOS() && !standalone()
            ? '<p class="who">באייפון התראות עובדות רק מהאפליקציה במסך הבית: בספארי לוחצים על כפתור השיתוף ← "הוספה למסך הבית", נכנסים לניהול מהאייקון, ומפעילים כאן.</p>'
            : '<p class="who">הדפדפן הזה לא תומך בהתראות. נסו מכרום, או באייפון מהאפליקציה במסך הבית.</p>');
          return;
        }
        const reg = await navigator.serviceWorker.getRegistration('/admin');
        const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
        const on = !!sub && Notification.permission === 'granted';
        let list = [];
        try { list = await api('push_devices'); } catch (e) { /* ignore */ }
        sec.innerHTML = head + `
          ${Notification.permission === 'denied' ? '<p class="who" style="color:#b42318">ההתראות חסומות במכשיר הזה. פותחים את הגדרות הטלפון ← התראות ← פרוטאין סטוק ומאפשרים, ואז חוזרים לכאן.</p>' : ''}
          <p style="margin:0 0 10px"><b>${on ? '✓ פעיל במכשיר הזה' : 'כבוי במכשיר הזה'}</b></p>
          ${list.length ? `<ul class="pk-list">${list.map(d => `<li><b>${esc(d.device || 'מכשיר')}</b><span>נוסף ${new Date(d.created_at).toLocaleDateString('he-IL')}${d.last_ok_at ? ' · התראה אחרונה ' + new Date(d.last_ok_at).toLocaleDateString('he-IL') : ''}${sub && d.endpoint === sub.endpoint ? ' · המכשיר הזה' : ''}</span></li>`).join('')}</ul>` : ''}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            ${on ? '<button class="btn" id="al-test">שליחת התראת בדיקה</button><button class="btn" id="al-off">כיבוי במכשיר הזה</button>' : '<button class="btn pri" id="al-on">הפעלת התראות במכשיר הזה</button>'}
          </div>`;
        const onB = sec.querySelector('#al-on'), offB = sec.querySelector('#al-off'), testB = sec.querySelector('#al-test');
        if (onB) onB.onclick = async () => {
          onB.disabled = true;
          try {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') throw new Error('לא אושרו התראות במכשיר הזה');
            const r = await navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin' });
            await navigator.serviceWorker.ready;
            const { key } = await api('push_key');
            let s = await r.pushManager.getSubscription();
            if (!s) s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
            await api('push_sub', { sub: s.toJSON(), device: deviceName() });
            toast('ההתראות הופעלו');
            await api('push_test').catch(() => {});
          } catch (e) { toast(e.message || 'לא הצלחנו להפעיל התראות'); }
          draw();
        };
        if (offB) offB.onclick = async () => {
          offB.disabled = true;
          try { await api('push_unsub', { endpoint: sub.endpoint }); await sub.unsubscribe(); toast('ההתראות כובו במכשיר הזה'); } catch (e) { toast(e.message); }
          draw();
        };
        if (testB) testB.onclick = async () => {
          testB.disabled = true;
          try { const r = await api('push_test'); toast(r.sent ? 'נשלחה התראת בדיקה' : 'לא נשלחה התראה, נסו לכבות ולהפעיל מחדש'); } catch (e) { toast(e.message); }
          testB.disabled = false;
        };
      };
      sec.innerHTML = head + '<p class="who">טוען…</p>';
      draw().catch(() => { sec.innerHTML = head + '<p class="who">לא ניתן לטעון כרגע.</p>'; });
    },
  };
  window.ALERTS = ALERTS;
})();
