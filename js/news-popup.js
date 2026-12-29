/* Newsletter popup (back 29.12.2026 at the owner's request; it was removed 7.12.2026).
   Our own window around the 25% sign-up form (/nl-form-25, ActiveTrail form 7604, whose automation sends WELCOME25).
   The old ActiveTrail popup (form 7547) is not used: it still promises 30% and sends WELCOME30.
   Shown once per visit, to every visitor this browser does not know as subscribed. "Subscribed" (localStorage ps_nl_sub) means:
   - the form was sent from this browser (the form page sets it; ActiveTrail's own 60-day cookie covers sign-ups made before this file), or
   - an order was placed here with the marketing box ticked or with a WELCOME code (checkout.html), or
   - the visitor arrived from a link in one of our newsletters (utm_source=activetrail / newsletter).
   A sign-up made on another device or browser cannot be recognised. */
(function () {
  try { if (window.self !== window.top) return; } catch (e) { return; }   // not inside the admin's live preview
  const SUB = 'ps_nl_sub', SEEN = 'ps_nl_seen';
  const ls = (s, k, v) => { try { return v === undefined ? s().getItem(k) : (s().setItem(k, v), v); } catch (e) { return null; } };
  const local = () => localStorage, session = () => sessionStorage;
  const src = (new URLSearchParams(window.__psLand || location.search).get('utm_source') || '').toLowerCase();
  if (/(^|;\s*)__atpopsub_/.test(document.cookie) || /activetrail|newsletter/.test(src)) ls(local, SUB, '1');
  const known = () => ls(local, SUB) || ls(session, SEEN);
  if (known()) return;
  const path = location.pathname;
  if (/^\/order-success/.test(path)) { ls(session, SEEN, '1'); return; }   // just ordered: leave them alone for the rest of this visit
  if (/^\/(admin|checkout|cart|account|newsletter|nl-form|privacy|terms|accessibility|transaction-cancellation|404)/.test(path)) return;

  const CSS = `
  .nlp{position:fixed;inset:0;width:min(500px,calc(100vw - 24px));max-width:none;height:fit-content;max-height:calc(100dvh - 24px);margin:auto;padding:0;border:3px solid #16121f;border-radius:22px;background:#d1006a;color:#fff;box-shadow:8px 8px 0 #16121f;overflow:auto;overscroll-behavior:contain;font-family:'Heebo',Arial,sans-serif;text-align:center}
  .nlp:focus{outline:0}
  .nlp-ok{padding:34px 24px 26px;font-size:1.05rem;line-height:1.5}
  .nlp-ok b{display:block;margin-bottom:8px;font-family:'Rubik','Heebo',Arial,sans-serif;font-weight:900;font-size:1.7rem}
  .nlp[open]{animation:nlpIn .3s ease}
  .nlp::backdrop{background:rgba(22,18,31,.66)}
  .nlp-h{position:relative;background:#ffe21a;color:#16121f;padding:20px 54px 16px;border-bottom:3px solid #16121f}
  .nlp-h h2{margin:0;font-family:'Rubik','Heebo',Arial,sans-serif;font-weight:900;font-style:italic;font-size:clamp(1.3rem,.7rem + 3.2vw,2.1rem);line-height:1.1;color:#16121f}
  .nlp-h h2 b{display:block;white-space:nowrap;font-size:1.75em;line-height:1;color:#d1006a}
  .nlp-h p{margin:8px 0 0;font-weight:700;font-size:1rem;line-height:1.35;text-wrap:balance}
  .nlp-x{position:absolute;top:10px;inset-inline-end:10px;width:44px;height:44px;border:3px solid #16121f;border-radius:50%;background:#fff;color:#16121f;font-size:1.15rem;font-weight:900;line-height:1;cursor:pointer}
  .nlp iframe{display:block;width:100%;height:400px;border:0;background:#d1006a}
  .nlp-f{padding:0 16px 14px;font-size:.88rem}
  .nlp-s{margin:0 0 6px;font-size:.92rem;font-weight:500;line-height:1.35;color:#fff}
  .nlp-f button{min-height:44px;padding:0 16px;border:0;background:none;color:#fff;font:inherit;font-size:1rem;font-weight:700;text-decoration:underline;cursor:pointer}
  .nlp-f a{color:#fff;text-decoration:underline}
  .nlp :focus-visible{outline:3px solid #1565ff;outline-offset:2px}
  @keyframes nlpIn{from{opacity:0;transform:translateY(24px)}}
  @media(prefers-reduced-motion:reduce){.nlp[open]{animation:none}}`;

  function show() {
    if (known() || document.querySelector('.nlp')) return;
    if (document.hidden) return void document.addEventListener('visibilitychange', show, { once: true });
    if (document.querySelector('dialog[open],[aria-modal=true]')) return void setTimeout(show, 3000);   // never on top of another window
    const d = document.createElement('dialog');
    if (!d.showModal) return;
    ls(session, SEEN, '1');
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    d.className = 'nlp'; d.dir = 'rtl'; d.tabIndex = -1; d.autofocus = true; d.setAttribute('aria-labelledby', 'nlp-t');
    d.innerHTML = `<div class="nlp-h"><button type="button" class="nlp-x" aria-label="סגירת החלון">✕</button>
        <h2 id="nlp-t"><b>25% הנחה</b>על כל האתר*</h2><p>נרשמים לניוזלטר וקוד הקופון נשלח אליכם במייל וב-SMS</p></div>
      <iframe src="/nl-form-25?popup=1" title="טופס הרשמה לניוזלטר"></iframe>
      <div class="nlp-f"><p class="nlp-s">*לא כולל מארזים וזוגות במחיר משתלם</p><button type="button" class="nlp-no">לא תודה, להמשיך לאתר</button><div><a href="/privacy#marketing">מדיניות הפרטיות</a></div></div>`;
    const fr = d.querySelector('iframe');
    const onMsg = e => {
      if (e.origin !== location.origin || e.source !== fr.contentWindow || !e.data) return;
      if (e.data.psnl === 'h' && e.data.h > 0) fr.style.height = Math.ceil(e.data.h) + 'px';
      if (e.data.psnl === 'sub') {
        const m = document.createElement('div'); m.className = 'nlp-ok'; m.setAttribute('role', 'status');
        fr.replaceWith(m);
        m.innerHTML = '<b>תודה שנרשמתם! 🎁</b>קוד הקופון נשלח אליכם במייל וב-SMS.<br>לא רואים את המייל? כדאי לבדוק גם בתיקיות "קידומי מכירות" ו"ספאם".';
        d.querySelector('.nlp-no').textContent = 'סגירה והמשך לאתר';
      }
    };
    window.addEventListener('message', onMsg);
    const over = document.documentElement.style.overflow;
    d.addEventListener('close', () => { document.documentElement.style.overflow = over; window.removeEventListener('message', onMsg); d.remove(); });
    d.addEventListener('click', e => { if (e.target === d || e.target.closest('.nlp-x,.nlp-no')) d.close(); });
    document.body.appendChild(d);
    document.documentElement.style.overflow = 'hidden';
    d.showModal();
  }
  const start = () => setTimeout(show, 1500);
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
})();
