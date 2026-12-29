/* Checkout only (29.12.2026, owner's idea): a customer who hesitates and has no coupon is offered to join the newsletter and get the 25% in
   this very order. The sign-up is the site's own ActiveTrail form (/nl-form-25, form 7604); right after it WELCOME25 is applied here.
   Shown once per browser, and only when the customer
     - is about to leave: the mouse goes out through the top (computer) / the back button (phone), or
     - came back after at least 5 seconds in another app or tab, or
     - did nothing for 60 seconds;
   and never in the first 10 seconds, while the order is being sent, with a coupon in the order, to a browser known as subscribed
   (js/news-popup.js), or when the server says the code would not lower the total (only bundles in the cart, already used by this customer). */
(function () {
  const CODE = 'WELCOME25', SEEN = 'ps_ck_offer', SUB = 'ps_nl_sub', IDLE = 60000, MIN = 10000, AWAY = 5000, t0 = Date.now();
  const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const put = k => { try { localStorage.setItem(k, '1'); } catch (e) { /* ignore */ } };
  let off = !!get(SEEN), checking = false;
  const can = () => !off && !checking && built && !busy && !coupon && !savedCoupon() && !get(SUB) && !/(^|;\s*)__atpopsub_/.test(document.cookie)
    && Cart.items.some(i => { const p = byId(i.id); return p && !p.out && !p.bundle; }) && !document.querySelector('dialog[open],[aria-modal=true]');

  const CSS = `
  .cko{position:fixed;inset:0;width:min(500px,calc(100vw - 24px));max-width:none;height:fit-content;max-height:calc(100dvh - 24px);margin:auto;padding:0;border:3px solid #16121f;border-radius:22px;background:#d1006a;color:#fff;box-shadow:8px 8px 0 #16121f;overflow:auto;overscroll-behavior:contain;font-family:'Heebo',Arial,sans-serif;text-align:center}
  .cko:focus{outline:0}
  .cko::backdrop{background:rgba(22,18,31,.66)}
  .cko-h{position:relative;background:#ffe21a;color:#16121f;padding:18px 54px 14px;border-bottom:3px solid #16121f}
  .cko-h h2{margin:0;font-family:'Rubik','Heebo',Arial,sans-serif;font-weight:900;font-size:1.35rem;line-height:1.15;color:#16121f}
  .cko-h h2 b{display:block;font-size:1.6em;color:#d1006a}
  .cko-h p{margin:8px 0 0;font-weight:700;font-size:1rem;line-height:1.4}
  .cko-x{position:absolute;top:10px;inset-inline-end:10px;width:44px;height:44px;border:3px solid #16121f;border-radius:50%;background:#fff;color:#16121f;font-size:1.15rem;font-weight:900;line-height:1;cursor:pointer}
  .cko iframe{display:block;width:100%;height:400px;border:0;background:#d1006a}
  .cko-ok{padding:30px 24px 22px;font-size:1.05rem;line-height:1.5}
  .cko-ok b{display:block;margin-bottom:8px;font-size:1.5rem;line-height:1.25}
  .cko-f{padding:0 16px 14px;font-size:.9rem;line-height:1.4}
  .cko-f p{margin:0 0 6px}
  .cko-f button{min-height:44px;padding:0 16px;border:0;background:none;color:#fff;font:inherit;font-size:1rem;font-weight:700;text-decoration:underline;cursor:pointer}
  .cko-f a{color:#fff;text-decoration:underline}
  .cko :focus-visible{outline:3px solid #1565ff;outline-offset:2px}`;

  /* resolves true when the window was opened */
  async function offer() {
    if (!can() || Date.now() - t0 < MIN) return false;
    checking = true;
    const now = totals().total, q = await quote(CODE);   // today's prices, this cart, this customer: shown only when the total really goes down
    checking = false;
    if (q.error && q.error !== 'network' && q.error !== 'server') off = true;   // the code is not for this customer or cart: don't ask again on this page
    if (q.error || !(q.total < now) || !can() || document.hidden) return false;
    show(now, q.total);
    return true;
  }

  function show(now, then) {
    const d = document.createElement('dialog');
    if (!d.showModal) return;
    off = true; put(SEEN);
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    d.className = 'cko'; d.dir = 'rtl'; d.tabIndex = -1; d.autofocus = true; d.setAttribute('aria-labelledby', 'cko-t');
    d.innerHTML = `<div class="cko-h"><button type="button" class="cko-x" aria-label="סגירת החלון">✕</button>
        <h2 id="cko-t"><b>25% הנחה*</b>כבר בהזמנה הזאת</h2><p>נרשמים לניוזלטר וההנחה נכנסת לבד.<br>הסכום לתשלום יורד מ-${money(now)} ל-${money(then)}</p></div>
      <iframe src="/nl-form-25?popup=1" title="טופס הרשמה לניוזלטר"></iframe>
      <div class="cko-f"><p>*פעם אחת ללקוח. לא חל על מארזים וזוגות במחיר משתלם.</p><button type="button" class="cko-no">לא תודה, להמשיך להזמנה</button><div><a href="/privacy#marketing" target="_blank" rel="noopener">מדיניות הפרטיות</a></div></div>`;
    const fr = d.querySelector('iframe');
    // what the customer already typed at the checkout is waiting in the form (same site; ActiveTrail unlocks its fields when it is ready)
    const nm = val('name').split(/\s+/), fill = { Email: val('email'), FirstName: nm[0] || '', LastName: nm.slice(1).join(' '), SMS: val('phone') };
    let tries = 0;
    const pre = setInterval(() => {
      let f = []; try { f = [...fr.contentDocument.querySelectorAll('input.signup-field')]; } catch (e) { /* not ready */ }
      if (++tries > 60) clearInterval(pre);
      if (!f.length || f.some(x => x.readOnly)) return;
      clearInterval(pre);
      f.forEach(x => { const v = fill[x.dataset.fieldSource]; if (v && !x.value) { x.value = v; ['input', 'change'].forEach(n => x.dispatchEvent(new Event(n, { bubbles: true }))); } });
    }, 250);
    const onMsg = async e => {
      if (e.origin !== location.origin || e.source !== fr.contentWindow || !e.data) return;
      if (e.data.psnl === 'h' && e.data.h > 0) fr.style.height = Math.ceil(e.data.h) + 'px';
      if (e.data.psnl !== 'sub') return;
      window.removeEventListener('message', onMsg);
      const m = document.createElement('div'); m.className = 'cko-ok'; m.setAttribute('role', 'status'); m.innerHTML = '<b>תודה שנרשמתם!</b>מכניסים את ההנחה להזמנה…';
      fr.replaceWith(m); put(SUB);
      await applyCoupon(CODE);
      const on = coupon && coupon.code === CODE;
      m.innerHTML = on ? `<b>ההנחה כבר בהזמנה 🎁</b>הסכום לתשלום עכשיו: ${money(totals().total)}` : '<b>תודה שנרשמתם!</b>קוד הקופון נשלח אליכם במייל וב-SMS. אפשר להקליד אותו בקופה, ליד סיכום ההזמנה.';
      d.querySelector('.cko-no').textContent = 'להמשיך להזמנה';
    };
    window.addEventListener('message', onMsg);
    const over = document.documentElement.style.overflow;
    d.addEventListener('close', () => { clearInterval(pre); document.documentElement.style.overflow = over; window.removeEventListener('message', onMsg); d.remove(); st.remove(); });
    d.addEventListener('click', e => { if (e.target === d || e.target.closest('.cko-x,.cko-no')) d.close(); });
    document.body.appendChild(d);
    document.documentElement.style.overflow = 'hidden';
    d.showModal();
  }

  let idle, hid = 0, pushed = false;
  const wake = () => { clearTimeout(idle); if (!off) idle = setTimeout(offer, IDLE); };
  ['pointerdown', 'pointermove', 'keydown', 'input', 'scroll', 'touchstart'].forEach(n => addEventListener(n, wake, { passive: true, capture: true }));
  wake();
  document.addEventListener('visibilitychange', () => { if (document.hidden) hid = Date.now(); else if (hid && Date.now() - hid >= AWAY) setTimeout(offer, 600); });
  document.documentElement.addEventListener('mouseleave', e => { if (e.clientY <= 0) offer(); });
  // phones: the first "back" shows the offer instead of leaving, and only when there is one; the next "back" leaves
  if (matchMedia('(pointer: coarse)').matches) {
    const arm = () => { if (pushed || !can()) return; pushed = true; history.pushState({ psOffer: 1 }, ''); };
    addEventListener('click', arm, true);
    addEventListener('popstate', () => { if (!pushed) return; pushed = false; const was = off; offer().then(ok => { if (!ok) { off = off || was; history.back(); } }); });
  }
})();
