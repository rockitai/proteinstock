/* Product reviews (7.12.2026): stars 1-5, short text, display name, "רוכש מאומת".
   Data and every rule live on the server (/api/reviews -> api/_lib/reviews.js): only a signed-in customer with a paid order
   containing the product can write, one review per customer per product (sending again edits it), admins can hide a review.
   Customers sign in right here with a code by email (/api/auth, scope "customer" - the same account as /account).
   The product page calls PSReviews.mount(p) after it draws; the summary under the title and the section below are filled from here. */
(function(){
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const NOTE = 'רק לקוחות שרכשו את המוצר יכולים לכתוב ביקורת';
const LABELS = ['', 'גרוע', 'לא משהו', 'בסדר', 'טוב מאוד', 'מעולה'];
const cache = {};   // product id -> answer of action:list
let cur = null, loginStep = 0, loginEmail = '', busy = false;
/* the link in the "rate your purchase" email: ?rv=<signed token> (this buyer + this product, review rights only). Kept for this
   visit only (sessionStorage) and taken out of the address bar so it isn't shared or bookmarked. */
const RV = (() => { let t = ''; try{ const u = new URL(location.href); t = u.searchParams.get('rv') || '';
  if(t){ sessionStorage.setItem('ps_rv', t); u.searchParams.delete('rv'); history.replaceState(null, '', u.pathname + u.search + u.hash); } else t = sessionStorage.getItem('ps_rv') || ''; }catch(e){}
  return t; })();
const withToken = b => RV ? { ...b, token: RV } : b;

async function api(body, url = '/api/reviews'){
  const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if(!r.ok){ const e = new Error((j.error && j.error.message) || 'משהו השתבש, נסו שוב'); e.code = j.error && j.error.code; e.status = r.status; throw e; }
  return j;
}
const reviewsWord = n => n === 1 ? 'ביקורת אחת' : `${n} ביקורות`;
const fmt = v => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
function stars(v, cls = ''){
  return `<span class="rv-stars ${cls}" style="--v:${Math.max(0, Math.min(5, v))}" role="img" aria-label="${fmt(v)} מתוך 5 כוכבים"><span class="rv-s-bg" aria-hidden="true">★★★★★</span><span class="rv-s-fg" aria-hidden="true">★★★★★</span></span>`;
}
const dateHe = d => { try{ return new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' }); }catch(e){ return ''; } };

function summaryHtml(d){
  if(!d || !d.count) return `<a class="rv-sum empty" href="#reviews">${stars(0)}<span>עדיין אין ביקורות</span></a>`;
  return `<a class="rv-sum" href="#reviews">${stars(d.avg)}<b>${fmt(d.avg)}</b><span>(${reviewsWord(d.count)})</span></a>`;
}

function barsHtml(d){
  const by = [0, 0, 0, 0, 0, 0]; d.reviews.forEach(r => { if(!r.hidden) by[r.rating]++; });
  return `<div class="rv-bars">${[5, 4, 3, 2, 1].map(s => `<div class="rv-bar"><span>${s} ★</span><i><em style="width:${d.count ? Math.round(by[s] / d.count * 100) : 0}%"></em></i><span>${by[s]}</span></div>`).join('')}</div>`;
}

function itemHtml(r, admin){
  return `<li class="rv-item${r.hidden ? ' is-hidden' : ''}"><div class="rv-top">${stars(r.rating, 'sm')}<b class="rv-name">${esc(r.name)}</b><span class="rv-ver" title="הביקורת נכתבה על ידי לקוח שרכש את המוצר באתר">✓ רוכש מאומת</span><time datetime="${esc(r.date)}">${esc(dateHe(r.date))}</time>${r.hidden ? '<span class="rv-hid">מוסתרת</span>' : ''}</div>
    <p class="rv-text">${esc(r.text).replace(/\n/g, '<br>')}</p>${admin ? `<button type="button" class="rv-mod" data-rv-mod="${r.id}" data-hide="${r.hidden ? 0 : 1}">${r.hidden ? 'הצגה באתר' : 'הסתרה מהאתר'}</button>` : ''}</li>`;
}

function formHtml(me){
  const m = me.mine || {}, r = m.rating || 0;
  return `<form class="rv-form" id="rv-form" novalidate><h3>${me.mine ? 'הביקורת שלך' : 'כתבו ביקורת'}</h3>
    ${me.mine ? `<p class="rv-hint">${m.hidden ? 'הביקורת שלך הוסתרה על ידי הצוות. ' : ''}אפשר לעדכן אותה כאן — לכל מוצר נשמרת ביקורת אחת שלך.</p>` : ''}
    <fieldset class="rv-pick"><legend>הדירוג שלך</legend><div class="rv-pick-row">${[5, 4, 3, 2, 1].map(s => `<input type="radio" name="rv-r" id="rv-r${s}" value="${s}"${s === r ? ' checked' : ''}><label for="rv-r${s}" title="${LABELS[s]}"><span class="sr">${s === 1 ? 'כוכב אחד' : s + ' כוכבים'} — ${LABELS[s]}</span>★</label>`).join('')}</div><span class="rv-pick-l" id="rv-pick-l">${r ? LABELS[r] : 'בחרו מספר כוכבים'}</span></fieldset>
    <label class="rv-f">שם לתצוגה<input id="rv-name" maxlength="30" autocomplete="given-name" value="${esc(m.name || me.name_hint || '')}" placeholder="לדוגמה: דנה"></label>
    <label class="rv-f">הביקורת שלך<textarea id="rv-text" maxlength="1000" rows="4" placeholder="מה דעתכם על הטעם, המרקם, ההרגשה?">${esc(m.text || '')}</textarea><small id="rv-cnt">${(m.text || '').length}/1000</small></label>
    <p class="rv-hint">הביקורת תופיע עם השם שבחרתם והתווית "רוכש מאומת". בלי קישורים ובלי פרטים אישיים, בבקשה.</p>
    <button class="btn btn-primary" type="submit" id="rv-send">${me.mine ? 'עדכון הביקורת' : 'פרסום הביקורת'}</button><div class="rv-msg" id="rv-msg" role="status" aria-live="polite"></div></form>`;
}

function gateHtml(me){
  if(me.signed_in) return `<div class="rv-gate"><p>${NOTE}.</p><p class="rv-hint">לא מצאנו הזמנה ששולמה עם המוצר הזה בחשבון שלך. קניתם עם כתובת מייל אחרת? <button type="button" class="rv-link" data-rv-logout>התחברו עם המייל של ההזמנה</button></p></div>`;
  if(loginStep === 0) return `<div class="rv-gate"><p>${NOTE}.</p><button type="button" class="btn btn-dark rv-login-open" data-rv-login>קניתם את המוצר? התחברו כדי לכתוב ביקורת</button></div>`;
  return `<div class="rv-gate"><p>${NOTE}.</p><form class="rv-login" id="rv-login" novalidate>
    ${loginStep === 1 ? `<label class="rv-f">האימייל שאיתו הזמנתם<input id="rv-email" type="email" inputmode="email" autocomplete="email" dir="ltr" maxlength="200" value="${esc(loginEmail)}"></label><button class="btn btn-primary" type="submit">שלחו לי קוד</button>`
      : `<label class="rv-f">הקוד שנשלח אל <span dir="ltr">${esc(loginEmail)}</span><input id="rv-code" inputmode="numeric" autocomplete="one-time-code" dir="ltr" maxlength="6" placeholder="••••••"></label><button class="btn btn-primary" type="submit">כניסה</button><button type="button" class="rv-link" data-rv-back>שינוי אימייל</button>`}
    <div class="rv-msg" id="rv-lmsg" role="status" aria-live="polite"></div></form></div>`;
}

function render(){
  if(!cur) return;
  const d = cache[cur.id], sum = document.getElementById('rv-sum'), sec = document.getElementById('reviews');
  if(sum) sum.innerHTML = d ? summaryHtml(d) : '';
  if(!sec) return;
  if(!d){ sec.innerHTML = `<div class="wrap"><div class="sec-head"><h2>ביקורות</h2></div><p class="rv-hint">טוען ביקורות…</p></div>`; return; }
  const me = d.me || {};
  const list = d.reviews.length ? `<ul class="rv-list">${d.reviews.map(r => itemHtml(r, me.admin)).join('')}</ul>` : `<p class="rv-empty">עדיין אין ביקורות על המוצר הזה.${me.can_review ? ' היו הראשונים לכתוב!' : ''}</p>`;
  sec.innerHTML = `<div class="wrap"><div class="sec-head"><h2>ביקורות של רוכשים</h2></div>
    <div class="rv-grid"><aside class="rv-side"><div class="rv-avg">${d.count ? `<b>${fmt(d.avg)}</b>${stars(d.avg)}<span>${reviewsWord(d.count)}</span>` : `${stars(0)}<span>עדיין אין ביקורות</span>`}</div>
    ${d.count ? barsHtml(d) : ''}${me.can_review ? formHtml(me) : gateHtml(me)}</aside>
    <div class="rv-main">${list}</div></div></div>`;
  bind();
}

async function load(id, force){
  if(cache[id] && !force) return render();
  try{ cache[id] = await api(withToken({ action: 'list', product_id: id })); }
  catch(e){ cache[id] = { reviews: [], avg: 0, count: 0, me: {}, failed: true }; }
  if(cur && cur.id === id){ render(); jump(); }
}
// the page has <base href="/">, so a plain href="#reviews" would open the home page: scroll in place instead
document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a.rv-sum'); if(!a) return; e.preventDefault();
  const el = document.getElementById('reviews'); if(el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  try{ history.replaceState(history.state, '', location.pathname + location.search + '#reviews'); }catch(x){} });
let jumped = false;   // arriving at ...#reviews (e.g. from the email): the section is filled after the page loads, so scroll once it is there
function jump(){ if(jumped || location.hash !== '#reviews') return; jumped = true; const el = document.getElementById('rv-form') || document.getElementById('reviews'); if(el) setTimeout(() => el.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80); }

function bind(){
  const f = document.getElementById('rv-form');
  if(f){
    const lab = document.getElementById('rv-pick-l'), txt = document.getElementById('rv-text'), cnt = document.getElementById('rv-cnt');
    f.addEventListener('change', e => { if(e.target.name === 'rv-r') lab.textContent = LABELS[+e.target.value]; });
    txt.addEventListener('input', () => { cnt.textContent = txt.value.length + '/1000'; });
    f.onsubmit = async e => {
      e.preventDefault(); if(busy) return;
      const msg = document.getElementById('rv-msg'), btn = document.getElementById('rv-send');
      const r = +((f.querySelector('input[name="rv-r"]:checked') || {}).value || 0), name = document.getElementById('rv-name').value.trim(), text = txt.value.trim();
      if(!r){ msg.textContent = 'נא לבחור דירוג בין 1 ל-5 כוכבים'; return; }
      if(name.length < 2){ msg.textContent = 'נא לכתוב שם לתצוגה'; return; }
      if(text.length < 5){ msg.textContent = 'נא לכתוב כמה מילים על המוצר'; return; }
      busy = true; btn.disabled = true; msg.textContent = 'שולחים…';
      try{
        const out = await api(withToken({ action: 'submit', product_id: cur.id, rating: r, name, text }));
        await load(cur.id, true);
        const m2 = document.getElementById('rv-msg'); if(m2) m2.textContent = out.edited ? '✓ הביקורת עודכנה' : '✓ תודה! הביקורת פורסמה';
        if(window.PSRatings) PSRatings.refresh();
      }catch(x){ msg.textContent = x.message; btn.disabled = false; }
      busy = false;
    };
  }
  const lf = document.getElementById('rv-login');
  if(lf) lf.onsubmit = async e => {
    e.preventDefault(); if(busy) return;
    const msg = document.getElementById('rv-lmsg');
    busy = true;
    try{
      if(loginStep === 1){
        loginEmail = document.getElementById('rv-email').value.trim().toLowerCase();
        if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginEmail)){ msg.textContent = 'כתובת אימייל לא תקינה'; busy = false; return; }
        msg.textContent = 'שולחים קוד…';
        await api({ action: 'send', scope: 'customer', email: loginEmail }, '/api/auth');
        loginStep = 2; render(); const c = document.getElementById('rv-code'); if(c) c.focus();
      } else {
        const token = document.getElementById('rv-code').value.replace(/\D/g, '');
        if(token.length !== 6){ msg.textContent = 'הקוד הוא 6 ספרות'; busy = false; return; }
        msg.textContent = 'בודקים…';
        await api({ action: 'verify', scope: 'customer', email: loginEmail, token }, '/api/auth');
        loginStep = 0; await load(cur.id, true);
      }
    }catch(x){
      msg.textContent = x.status === 429 ? 'כבר נשלח קוד. אפשר לבקש קוד חדש בעוד דקה.' : x.code === 'otp_expired' ? 'הקוד שגוי או שפג תוקפו' : x.message;
    }
    busy = false;
  };
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-rv-login],[data-rv-back],[data-rv-logout],[data-rv-mod]');
  if(!t || !cur) return;
  if(t.hasAttribute('data-rv-login') || t.hasAttribute('data-rv-back')){ loginStep = 1; render(); const i = document.getElementById('rv-email'); if(i) i.focus(); return; }
  if(t.hasAttribute('data-rv-logout')){ try{ await api({ action: 'logout', scope: 'customer' }, '/api/auth'); }catch(x){} loginStep = 1; await load(cur.id, true); return; }
  if(t.hasAttribute('data-rv-mod')){
    t.disabled = true;
    try{ await api({ action: 'moderate', id: +t.dataset.rvMod, hidden: t.dataset.hide === '1' }); await load(cur.id, true); if(window.PSRatings) PSRatings.refresh(); }
    catch(x){ t.disabled = false; alert(x.message); }
  }
});

window.PSReviews = {
  mount(p){
    if(!p) return;
    if(cur && cur.id === p.id && cache[p.id]){   // the page redrew itself (live data): only the summary under the title was replaced
      const sum = document.getElementById('rv-sum'); if(sum) sum.innerHTML = summaryHtml(cache[p.id]); return;
    }
    if(!cur || cur.id !== p.id){ cur = p; loginStep = 0; }
    render(); load(p.id);
  },
  reload(){ if(cur) load(cur.id, true); },
};
})();
