// npm test — the price per 100 g / 100 ml line: quantities read from the titles, rounding, deals, and when no line is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = app.indexOf(from), b = app.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return app.slice(a, b); };
const ctx = { SITE: { currency: '₪' }, PRODUCTS: [], pool: [] };
vm.createContext(ctx);
vm.runInContext('const byId=id=>PRODUCTS.find(p=>p.id===id); const bundleSlots=()=>[{items:pool}]; const esc=x=>x;\n'
  + cut('const UPRICE_HOLD', 'function card(p){') + ';this.sizeOf=sizeOf;this.text=unitPriceText;', ctx);
const P = (title, price, old = 0, more = {}) => ({ id: 'x', title, price, old, sale: old > price, ...more });
const total = t => { const s = ctx.sizeOf({ title: t }); return s && s.total; };

test('quantities', () => {
  for (const [t, n] of [['א | 57 גרם | 20 גרם חלבון | 12 יחידות במארז', 684], ['א | 20 גרם חלבון | 12 יחידות במארז', null], ['א | 0 גרם | 12 יחידות', null],
    ['מארז 12 יח פחיות X | 500 מ"ל', 6000], ['א | 500 מ״ל | 8 בקבוקים', 4000], ['א | 2 ק"ג | 25 גרם חלבון למנה', 2000], ['א | 1.5 ק״ג', 1500], ['א | 1,5 ליטר', 1500], ['א | 1,500 גרם', 1500],
    ['א | 62.5 גר׳ | מארז 12 חטיפים', 750], ['גומי | 400 גרם | 3 גרם קריאטין למנה | 80 יחידות / 20 מנות', 400], ['א | 23 גרם חלבון לכל 100 גרם', null], ['כמוסות | 158 מ"ג מגנזיום', null], ['', null]]) assert.equal(total(t), n, t);
});
test('the line', () => {
  const bar = 'א | 57 גרם | 12 יחידות במארז';
  assert.equal(ctx.text(P(bar, 170)), '₪24.85 ל-100 גרם');
  assert.equal(ctx.text(P(bar, 170), { page: true }), '₪24.85 ל-100 גרם · 684 גרם במארז');
  assert.equal(ctx.text(P(bar, 160)), '₪23.39 ל-100 גרם');          // follows the price
  assert.equal(ctx.text(P('א | 51 גרם בחטיף | 12 יחידות', 168, 179)), '₪27.45 ל-100 גרם · במחיר הרגיל: ₪29.25');
  assert.equal(ctx.text(P('א | 60 גרם | מארז 12 יחידות', 190.8, 216)), '₪26.50 ל-100 גרם · במחיר הרגיל: ₪30.00');
  assert.equal(ctx.text(P('מארז 12 יח פחיות | 500 מ"ל', 179)), '₪2.98 ל-100 מ"ל · ₪29.83 לליטר');
  assert.equal(ctx.text(P('א | 2 ק"ג', 299)), '₪149.50 לק"ג');
  assert.equal(ctx.text(P(bar, 170, 0, { id: '0zpa50' })), '');
  assert.equal(ctx.text(P(bar, 319, 0, { bundle: true })), '');
  assert.equal(ctx.text(P('בלי כמות', 170)), '');
});
test('pair deals: range of what is in stock, exact after picking', () => {
  const it = (id, g, out = false) => ({ id, title: `א | ${g} גרם | 12 יחידות`, out });
  ctx.PRODUCTS.push(it('a', 50), it('b', 75), it('c', 100, true), { id: 'n', title: 'א | 12 יחידות', out: false }); ctx.pool.push(...ctx.PRODUCTS);
  const pair = P('זוג', 240, 0, { id: 'bpwsm', bundle: true, pair: true });
  assert.equal(ctx.text(pair), '₪13.33–₪20.00 ל-100 גרם · ₪133.33–₪200.00 לק"ג');
  assert.equal(ctx.text(pair, { page: true, picks: ['a', 'b'] }), '₪16.00 ל-100 גרם · ₪160.00 לק"ג · 1.5 ק"ג בזוג');
  assert.equal(ctx.text(pair, { picks: ['a', 'n'] }), '');
});
test('weights that are not in the title', () => {
  const s = (id, g) => assert.equal(ctx.sizeOf({ id, title: 'א | 20 גרם חלבון | 12 יחידות במארז' }).total, g * 12);
  s('0k7r7a', 57); for (const id of ['vdx2p0', 'yakth3', 'dwu0pp', '2n052s']) s(id, 64);
});
test('allergens added 28.12.2026, and none of the earlier ones removed', () => {
  const c = {}; vm.runInNewContext(fs.readFileSync(new URL('../js/info.js', import.meta.url), 'utf8') + ';this.f=infoOf;', c);
  const has = (id, k, ...w) => { for (const x of w) assert.ok(c.f(id)[k].includes(x), id + ' ' + k + ' ' + x); };
  has('airpzb', 'contains', 'בוטנים', 'חלב', 'סויה', 'שעורה', 'גלוטן'); has('airpzb', 'may', 'אגוזים', 'ביצים', 'בוטנים');
  has('w7pq7z', 'contains', 'שיבולת שועל', 'חיטה', 'גלוטן', 'חלב', 'סויה'); has('n01acm', 'contains', 'חלב', 'שעורה', 'גלוטן');
  has('x06j8d', 'contains', 'שעורה', 'חיטה', 'גלוטן', 'סויה', 'חלב'); has('x06j8d', 'may', 'בוטנים', 'אגוזים');
  for (const id of ['z5kewh', 'g5cl2p', 'onpwcm']) { has(id, 'contains', 'חלב', 'סויה'); has(id, 'may', 'בוטנים', 'תורמוס', 'ביצים', 'אגוזים', 'שומשום', 'חיטה'); }
  has('zgivhu', 'may', 'בוטנים', 'חרדל', 'סויה', 'אגוזים'); has('b6d4wx', 'may', 'אגוזים', 'חרדל', 'סויה', 'שומשום');
});
