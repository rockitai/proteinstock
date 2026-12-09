/* Admin: product reviews (list, search, edit, hide / show, delete) and the "rate your purchase" email (on/off, days, preview,
   test send to yourself). Everything goes through /api/reviews with the admin session; every change is written to the admin log.
   Uses the admin globals: esc, toast, setBar, pane, ICO. */
const RV_ICO = {
  reviews: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z"/></svg>',
};
const RV = { rows: [], tab: 'all', q: '', inv: null };
const rvStars = n => '<span class="rv-a-st" aria-label="' + n + ' מתוך 5">' + '★'.repeat(n) + '<i>' + '★'.repeat(5 - n) + '</i></span>';
const rvDate = d => d ? new Date(d).toLocaleDateString('he-IL') : '';
async function rvApi(body) {
  const r = await fetch('/api/reviews', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && (j.error.message || j.error)) || 'שגיאה');
  return j;
}
function rvCss() {
  if (document.getElementById('rv-a-css')) return;
  const s = document.createElement('style'); s.id = 'rv-a-css';
  s.textContent = `.rv-a-st{color:#f5a400;letter-spacing:1px;white-space:nowrap}.rv-a-st i{font-style:normal;color:var(--line)}
  .rv-a{display:grid;gap:10px}.rv-a-row{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;display:grid;gap:6px}
  .rv-a-row.hid{opacity:.62;border-style:dashed}.rv-a-top{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
  .rv-a-top b{font-weight:700}.rv-a-p{color:var(--mute);font-size:.88rem;overflow-wrap:anywhere}.rv-a-t{white-space:pre-wrap;overflow-wrap:anywhere}
  .rv-a-act{display:flex;gap:8px;flex-wrap:wrap}.rv-a-act .btn{padding:6px 12px;font-size:.88rem}.btn.dan{color:var(--bad)}
  .rv-a-ed{display:grid;gap:8px}.rv-a-ed textarea{width:100%;min-height:90px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--bg);font:inherit}
  .rv-a-pick button{border:0;background:none;font-size:1.6rem;cursor:pointer;color:var(--line);padding:0 2px}.rv-a-pick button.on{color:#f5a400}
  .rv-a-inv{display:grid;gap:12px;max-width:760px}.rv-a-inv iframe{width:100%;height:560px;border:1px solid var(--line);border-radius:12px;background:#fff}
  .rv-a-log{width:100%;border-collapse:collapse;font-size:.88rem}.rv-a-log td,.rv-a-log th{padding:6px 8px;border-bottom:1px solid var(--line);text-align:start}`;
  document.head.appendChild(s);
}

async function reviews() {
  rvCss();
  setBar('reviews', 'ביקורות ודירוגים', '<button class="btn" id="rv-inv-b">מייל בקשת דירוג</button>');
  document.getElementById('rv-inv-b').onclick = () => rvInvites();
  pane().innerHTML = '<p class="empty">טוען ביקורות…</p>';
  try { const d = await rvApi({ action: 'admin_list' }); RV.rows = d.reviews || []; RV.inv = d.invites; }
  catch (e) { pane().innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
  rvList();
}

function rvList() {
  const all = RV.rows, vis = all.filter(r => !r.hidden), hid = all.filter(r => r.hidden);
  const avg = vis.length ? (vis.reduce((s, r) => s + r.rating, 0) / vis.length).toFixed(1) : '—';
  const qq = RV.q.toLowerCase();
  const rows = (RV.tab === 'hidden' ? hid : RV.tab === 'low' ? all.filter(r => r.rating <= 2) : all)
    .filter(r => !qq || [r.product_title, r.product_id, r.display_name, r.email, r.body, r.order_number].some(x => String(x || '').toLowerCase().includes(qq)));
  pane().innerHTML = `<div class="kv" style="margin-bottom:12px"><div><span>ביקורות באתר</span> <b>${vis.length}</b></div><div><span>מוסתרות</span> <b>${hid.length}</b></div><div><span>דירוג ממוצע</span> <b>${avg}</b></div>${RV.inv ? `<div><span>מיילים לבקשת דירוג (30 יום)</span> <b>${RV.inv.sent30 || 0}</b></div>` : ''}</div>
    <div class="chips" role="group" aria-label="סינון">${[['all', 'הכל'], ['low', '1-2 כוכבים'], ['hidden', 'מוסתרות']].map(([k, v]) => `<button type="button" class="chip" data-rt="${k}" aria-pressed="${RV.tab === k}">${v}</button>`).join('')}</div>
    <div class="tools"><input type="search" id="rv-q" placeholder="חיפוש לפי מוצר, שם, אימייל, טקסט או מספר הזמנה" value="${esc(RV.q)}"></div>
    <div class="rv-a">${rows.length ? rows.map(rvRow).join('') : '<p class="empty">אין ביקורות להצגה</p>'}</div>`;
  pane().querySelectorAll('[data-rt]').forEach(b => b.onclick = () => { RV.tab = b.dataset.rt; rvList(); });
  const qi = document.getElementById('rv-q'); qi.oninput = () => { RV.q = qi.value; clearTimeout(rvList.t); rvList.t = setTimeout(() => { rvList(); const n = document.getElementById('rv-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  pane().querySelectorAll('[data-rv]').forEach(b => b.onclick = () => rvAction(b.dataset.rv, +b.dataset.id));
}

function rvRow(r) {
  return `<div class="rv-a-row${r.hidden ? ' hid' : ''}" id="rv-a-${r.id}"><div class="rv-a-top">${rvStars(r.rating)}<b>${esc(r.display_name)}</b><span class="badge paid">רוכש מאומת</span>${r.hidden ? '<span class="badge cancelled">מוסתרת</span>' : ''}${r.admin_edited_by ? '<span class="badge">נערכה ע"י הצוות</span>' : ''}<span class="who">${esc(rvDate(r.created_at))}</span></div>
    <div class="rv-a-p">${esc(r.product_title || r.product_id)} · ${esc(r.email)}${r.order_number ? ` · הזמנה ${esc(r.order_number)}` : ''}</div>
    <div class="rv-a-t">${esc(r.body)}</div>
    <div class="rv-a-act"><button class="btn" data-rv="edit" data-id="${r.id}">עריכה</button><button class="btn" data-rv="${r.hidden ? 'show' : 'hide'}" data-id="${r.id}">${r.hidden ? 'הצגה באתר' : 'הסתרה מהאתר'}</button><a class="btn" href="/product?id=${encodeURIComponent(r.product_id)}#reviews" target="_blank" rel="noopener">לעמוד המוצר</a><button class="btn dan" data-rv="del" data-id="${r.id}">מחיקה</button></div></div>`;
}

async function rvAction(what, id) {
  const r = RV.rows.find(x => x.id === id); if (!r) return;
  if (what === 'edit') return rvEdit(r);
  if (what === 'del') {
    if (!confirm(`למחוק לצמיתות את הביקורת של ${r.display_name} (${r.rating} כוכבים)?\nאי אפשר לשחזר. (העתק נשמר ביומן הפעולות.) אם רק רוצים שלא תופיע באתר — עדיף "הסתרה".`)) return;
    try { await rvApi({ action: 'admin_delete', id }); RV.rows = RV.rows.filter(x => x.id !== id); toast('הביקורת נמחקה'); rvList(); } catch (e) { toast(e.message); }
    return;
  }
  try { await rvApi({ action: 'admin_update', id, hidden: what === 'hide' }); r.hidden = what === 'hide'; toast(r.hidden ? 'הביקורת הוסתרה מהאתר' : 'הביקורת מוצגת באתר'); rvList(); } catch (e) { toast(e.message); }
}

function rvEdit(r) {
  const box = document.getElementById('rv-a-' + r.id); let rating = r.rating;
  box.innerHTML = `<div class="rv-a-ed"><div class="rv-a-p">${esc(r.product_title || r.product_id)} · ${esc(r.email)}</div>
    <div class="rv-a-pick" role="group" aria-label="דירוג">${[1, 2, 3, 4, 5].map(s => `<button type="button" data-s="${s}" aria-label="${s} כוכבים" class="${s <= rating ? 'on' : ''}">★</button>`).join('')}</div>
    <div class="field"><label>שם לתצוגה</label><input type="text" id="rv-e-n" maxlength="30" value="${esc(r.display_name)}"></div>
    <div class="field"><label>טקסט הביקורת</label><textarea id="rv-e-t" maxlength="1000">${esc(r.body)}</textarea></div>
    <p class="who" style="margin:0">שינוי של דירוג או טקסט יסומן "נערכה ע"י הצוות" ביומן. רצוי לתקן רק שגיאות או פרטים אישיים, ולא לשנות את דעת הלקוח.</p>
    <div class="rv-a-act"><button class="btn pri" id="rv-e-s">שמירה</button><button class="btn" id="rv-e-c">ביטול</button></div><div id="rv-e-m"></div></div>`;
  const pick = box.querySelector('.rv-a-pick');
  pick.onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; rating = +b.dataset.s; pick.querySelectorAll('button').forEach(x => x.classList.toggle('on', +x.dataset.s <= rating)); };
  document.getElementById('rv-e-c').onclick = () => rvList();
  document.getElementById('rv-e-s').onclick = async () => {
    try {
      const out = await rvApi({ action: 'admin_update', id: r.id, rating, name: document.getElementById('rv-e-n').value, text: document.getElementById('rv-e-t').value });
      Object.assign(r, { rating: out.review.rating, display_name: out.review.display_name, body: out.review.body, admin_edited_by: out.review.admin_edited_by });
      toast('הביקורת נשמרה'); rvList();
    } catch (e) { document.getElementById('rv-e-m').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
  };
}

const RV_NOTE = { opted_out: 'ביקש/ה לא לקבל', recently_invited: 'קיבל/ה בקשה ב-14 הימים האחרונים', nothing_to_review: 'כבר דירג/ה הכל' };
async function rvInvites() {
  setBar('reviews', 'מייל בקשת דירוג', '<button class="btn" id="rv-back">חזרה לביקורות</button>');
  document.getElementById('rv-back').onclick = () => reviews();
  pane().innerHTML = '<p class="empty">טוען…</p>';
  let d; try { d = await rvApi({ action: 'invites_get' }); } catch (e) { pane().innerHTML = `<div class="msg err">${esc(e.message)}</div>`; return; }
  const s = d.settings;
  pane().innerHTML = `<div class="rv-a-inv"><div class="card">
      <p style="margin:0 0 10px">מייל אוטומטי ללקוח כמה ימים אחרי שההזמנה שולמה (הזמנות שבוטלו או זוכו לא מקבלות אותו). במייל: קוד קופון אישי לשימוש אחד להזמנה הבאה (לכל מי שמקבל את המייל), כפתור "לדירוג המוצר" לכל מוצר בהזמנה (הקישור מכניס ישר לטופס הביקורת, בלי סיסמה), וקישור לביקורת בגוגל אם הוזן. לכל הזמנה נשלח מייל אחד לכל היותר. לא נשלח ללקוח שכבר קיבל מייל כזה ב-14 הימים האחרונים, שביקש להפסיק, או שכבר דירג את כל המוצרים.</p>
      <p class="who" style="margin:0 0 10px">הקופון הוא תודה על ההזמנה ולא תלוי בכתיבת ביקורת: גוגל אוסרת לתת הטבה תמורת ביקורת, וביקורות כאלה עלולות להימחק.</p>
      <label class="o" style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" id="rv-i-en"${s.enabled ? ' checked' : ''}> שליחה אוטומטית פעילה (רק להזמנות ששולמו מרגע ההפעלה)</label>
      <div class="grid2"><div class="field"><label for="rv-i-d">כמה ימים אחרי התשלום</label><input type="number" id="rv-i-d" min="1" max="30" value="${Number(s.days) || 10}" dir="ltr"></div></div>
      <div class="grid2"><div class="field"><label for="rv-i-cp">אחוז הנחה בקופון (0 = בלי קופון, עד 40)</label><input type="number" id="rv-i-cp" min="0" max="40" value="${Number(s.coupon_pct ?? 20)}" dir="ltr"></div>
      <div class="field"><label for="rv-i-cd">הקופון בתוקף (ימים מיום קבלת המייל)</label><input type="number" id="rv-i-cd" min="7" max="365" value="${Number(s.coupon_days) || 30}" dir="ltr"></div></div>
      <div class="field"><label for="rv-i-g">קישור לכתיבת ביקורת בגוגל (ריק = בלי)</label><input type="url" id="rv-i-g" value="${esc(s.google_url || '')}" placeholder="https://g.page/r/.../review" dir="ltr"></div>
      ${s.enabled_at ? `<p class="who">הופעל: ${esc(new Date(s.enabled_at).toLocaleString('he-IL'))}. השליחה רצה פעם ביום בבוקר.</p>` : '<p class="who">כבוי. השליחה רצה פעם ביום בבוקר, אחרי שמפעילים.</p>'}
      <div class="rv-a-act" style="margin-top:8px"><button class="btn pri" id="rv-i-s">שמירה</button><button class="btn" id="rv-i-t">שליחת מייל לדוגמה אליי</button></div><div id="rv-i-m"></div></div>
    <div><h2 style="font-size:1.05rem;margin:0 0 8px">תצוגה מקדימה</h2><p class="who" id="rv-i-subj"></p><iframe id="rv-i-f" title="תצוגה מקדימה של המייל" sandbox></iframe></div>
    <div><h2 style="font-size:1.05rem;margin:0 0 8px">נשלחו לאחרונה</h2>${d.last.length ? `<table class="rv-a-log"><thead><tr><th>תאריך</th><th>הזמנה</th><th>אימייל</th><th>מצב</th></tr></thead><tbody>${d.last.map(v => `<tr><td>${esc(new Date(v.sent_at).toLocaleDateString('he-IL'))}</td><td>${esc(v.number || '')}</td><td dir="ltr">${esc(v.email)}</td><td>${v.ok ? `נשלח (${v.products.length} מוצרים)` : esc(RV_NOTE[v.note] || ('לא נשלח: ' + (v.note || '')))}</td></tr>`).join('')}</tbody></table>` : '<p class="who">עדיין לא נשלחו מיילים.</p>'}</div></div>`;
  const msg = (t, ok) => { document.getElementById('rv-i-m').innerHTML = `<div class="msg ${ok ? 'ok' : 'err'}">${esc(t)}</div>`; };
  const prev = async () => { try { const p = await rvApi({ action: 'invites_preview' }); document.getElementById('rv-i-subj').textContent = 'נושא: ' + p.subject; document.getElementById('rv-i-f').srcdoc = p.html; } catch (e) { document.getElementById('rv-i-subj').textContent = e.message; } };
  prev();
  document.getElementById('rv-i-s').onclick = async () => {
    const en = document.getElementById('rv-i-en').checked;
    if (en && !s.enabled && !confirm('להפעיל שליחה אוטומטית של מיילים ללקוחות? המיילים יישלחו רק להזמנות שישולמו מעכשיו.')) return;
    try { const o = await rvApi({ action: 'invites_set', enabled: en, days: +document.getElementById('rv-i-d').value, 
      coupon_pct: +document.getElementById('rv-i-cp').value, coupon_days: +document.getElementById('rv-i-cd').value, google_url: document.getElementById('rv-i-g').value.trim() }); Object.assign(s, o.settings); msg('נשמר', true); prev(); } catch (e) { msg(e.message); }
  };
  document.getElementById('rv-i-t').onclick = async () => { try { const o = await rvApi({ action: 'invites_test' }); msg('נשלח מייל לדוגמה אל ' + o.to, true); } catch (e) { msg(e.message); } };
}
