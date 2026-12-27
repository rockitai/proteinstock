// npm test — orders with several kinds of deals: every choice is written with its product and shown / sent only under that product.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../js/order-packs.js';
const P = globalThis.PSPacks;
const src = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

// the real deals of the store, from js/app.js
const app = src('js/app.js'), a = app.indexOf('window.DEAL_BUNDLES = '), b = app.indexOf('window.BUNDLE_CAT');
const ctx = { window: {} }; vm.runInNewContext(app.slice(a, b), ctx);
const DEALS = ctx.window.DEAL_BUNDLES;
const deal = id => DEALS.find(d => d.id === id);
const item = (id, qty) => ({ product_id: id, title: deal(id).title, qty, unit_price: deal(id).price, line_total: deal(id).price * qty });
const nameOf = id => deal(id).title.split('|')[0].trim();           // same as product.name in the shop
const line = (id, q, v, ids) => ({ id, name: nameOf(id), q, v, ids });
const old = lines => 'הרכב מארז — ' + lines.map(l => `${l.name.slice(0, 40)} ×${l.q}: ${l.v}`).join(' | ') + '\n'
  + (lines[0].ids ? 'מזהי מארז — ' + lines.map(l => `${l.name.slice(0, 40)} ×${l.q}: ${l.ids.join(',')}`).join(' | ') + '\n' : '');   // checkout until 27.12.2026
const plain = x => JSON.parse(JSON.stringify(x));
const vals = (r, i) => r.groups(i).map(g => g.val);

const MARS = 'מארז 1: Mars קרמל · מארז 2: Mars קרמל', MIX = "מארז 1: M&M's בוטנים · מארז 2: Snickers לבן", DINKY = 'מארז 1: Dinky שוקולד · מארז 2: Dinky וניל';
const three = [line('bpwsm', 1, MARS, ['m1', 'm1']), line('bpmoo', 1, DINKY, ['d1', 'd2']), line('bpwsm', 1, MIX, ['mm', 'sn'])];
const items = [item('bpwsm', 2), item('bpmoo', 1)];
const pools = { bpwsm: { ids: new Set(['m1', 'mm', 'sn']), labels: new Set(['מארז:Mars קרמל', "מארז:M&M's בוטנים", 'מארז:Snickers לבן']) }, bpmoo: { ids: new Set(['d1', 'd2']), labels: new Set(['מארז:Dinky שוקולד', 'מארז:Dinky וניל']) } };

test('the cause: the pair deals share the first 40 letters of their names', () => {
  const pairs = DEALS.filter(d => d.pair);
  assert.ok(new Set(pairs.map(d => nameOf(d.id).slice(0, 40))).size < pairs.length);
});

test('new order, two pair products: each gets only its own pairs', () => {
  const r = P.read(P.write(three) + 'להתקשר לפני', items);
  assert.deepEqual(vals(r, items[0]), [MARS, MIX]);
  assert.deepEqual(vals(r, items[1]), [DINKY]);
  assert.deepEqual(plain(r.groups(items[1])[0].ids), ['d1', 'd2']);
  assert.equal(r.unassigned.length, 0); assert.equal(r.notes, 'להתקשר לפני');
  assert.ok(!r.mismatch(items[0]) && !r.mismatch(items[1]));
  assert.deepEqual(P.toPrepare(items), { deal: 6, regular: 0, total: 6 });
});

test('every deal of the store together in one order, each with its own choices', () => {
  const its = DEALS.map((d, k) => item(d.id, 1 + (k % 2)));
  const lines = its.map(i => { const n = P.perUnit(i); assert.ok(n >= 2, i.product_id); return line(i.product_id, i.qty, Array.from({ length: n }, (_, k) => `מארז ${k + 1}: ${i.product_id}-${k}`).join(' · '), Array.from({ length: n }, (_, k) => i.product_id + k)); });
  const text = P.write(lines), r = P.read(text, its);
  its.forEach(i => { assert.equal(r.groups(i).length, 1); assert.ok(r.groups(i)[0].val.includes(i.product_id + '-0')); assert.ok(!r.mismatch(i)); });
  assert.ok(text.length < 5600);   // the server keeps 6000 characters
});

test('older order with ids: matched by what each deal offers', () => {
  assert.ok(P.read(old(three), items).ambiguous);
  const r = P.read(old(three), items, pools);
  assert.deepEqual(vals(r, items[0]), [MARS, MIX]); assert.deepEqual(vals(r, items[1]), [DINKY]);
});

test('older order without ids: matched by the names of the choices', () => {
  const r = P.read(old(three.map(l => ({ ...l, ids: undefined }))), items, pools);
  assert.deepEqual(vals(r, items[0]), [MARS, MIX]); assert.deepEqual(vals(r, items[1]), [DINKY]);
});

test('older order that cannot be told apart is never guessed', () => {
  const r = P.read(old(three), items);   // no pools: any of the 3 pairs could be the Dinky line
  assert.equal(r.unassigned.length, 3);
  items.forEach(i => { assert.equal(r.groups(i).length, 0); assert.ok(r.mismatch(i)); });
});

test('older order where only one split fits the quantities', () => {
  const its = [item('bpwsm', 2), item('bpmoo', 1)], l = [line('bpwsm', 2, MARS), line('bpmoo', 1, DINKY)];
  const r = P.read(old(l), its);
  assert.deepEqual(vals(r, its[0]), [MARS]); assert.deepEqual(vals(r, its[1]), [DINKY]);
});

test('one pair product, and a regular order', () => {
  const one = [item('bpwsm', 2)], r = P.read(old([three[0], three[2]]), one);
  assert.deepEqual(vals(r, one[0]), [MARS, MIX]); assert.equal(r.unassigned.length, 0);
  const reg = [{ product_id: 'x1', title: 'מארז 12 חטיפים', qty: 3 }], g = P.read('קומה 2', reg);
  assert.equal(g.groups(reg[0]).length, 0); assert.ok(!g.mismatch(reg[0])); assert.equal(g.notes, 'קומה 2');
  assert.deepEqual(P.toPrepare(reg), { deal: 0, regular: 3, total: 3 });
});

test('orders from before 24.12.2026, when the names began with "מבצע"', () => {
  const o = { product_id: 'bpwsm', title: 'מבצע זוג מארזים – 2 מארזי חטיפי חלבון ועוגיות חלבון לבחירה | Warrior', qty: 2 };
  assert.deepEqual(P.toPrepare([o]), { deal: 4, regular: 0, total: 4 });
  const r = P.read(`הרכב מארז — מבצע זוג מארזים – 2 מארזי חטיפי חלבון וע ×2: ${MARS}\n`, [o]);
  assert.deepEqual(vals(r, o), [MARS]); assert.ok(!r.mismatch(o));
});

test('choices that do not add up to the quantity are flagged', () => {
  const one = [item('bpwsm', 3)];
  assert.ok(P.read(P.write([three[0]]), one).mismatch(one[0]));
});

test('order page: each product shows its own pairs, the total and the price', async () => {
  const c = { console, MutationObserver: class { observe() {} }, document: { addEventListener() {}, documentElement: {}, body: {}, querySelectorAll: () => [], getElementById: () => null }, window: { addEventListener() {} }, Intl, Date, setInterval, clearInterval, encodeURIComponent, PSPacks: P, esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;') };
  vm.createContext(c);
  vm.runInContext(src('js/admin-bo.js') + '\n;globalThis.T = { boPacks, boPackBox, boPrepare, boLinePrice };', c);
  const pk = await c.T.boPacks({ notes: P.write(three), order_items: items });
  const first = c.T.boPackBox(items[0], pk), second = c.T.boPackBox(items[1], pk);
  assert.ok(first.includes('Mars') && first.includes('Snickers') && !first.includes('Dinky'));
  assert.ok(second.includes('Dinky') && !second.includes('Mars') && !second.includes('Snickers'));
  assert.equal((first + second).match(/class="bo-pk"/g).length, 6);
  assert.match(c.T.boPrepare(items), /6 מארזים/);
  assert.equal(c.T.boLinePrice(items[0]).replace(/<[^>]+>/g, ''), '2 זוגות × ₪240 = ₪480');
});

test('stock system: each line is sent with its own choices only', async () => {
  const row = { id: 1, number: 'PSTEST', notes: P.write(three), delivery: 'shipping', total: 620, shipping: 0 };
  mock.module('../api/_lib/db.js', { namedExports: { one: async () => row, q: async () => items.map(i => ({ ...i, sku: i.product_id.toUpperCase() })) } });
  const { orderPayload } = await import('../api/_lib/order-webhook.js');
  let p = await orderPayload({ id: 1 });
  assert.equal(p.items[0].options, `זוג 1: ${MARS} || זוג 2: ${MIX}`);
  assert.equal(p.items[1].options, DINKY); assert.equal(p.notes, undefined);
  row.notes = old(three);   // cannot be told apart on the server: sent without choices, for a manual check
  p = await orderPayload({ id: 1 });
  assert.ok(p.items.every(i => !('options' in i)));
});
