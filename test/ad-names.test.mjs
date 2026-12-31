// npm test — names of campaigns and ads by their numbers: from the shop's own table first, then from Meta, and a missing name never fails.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
const st = { camps: [], kept: [], token: 'T', saved: [], sql: [] };
const q = async (sql, p = []) => {
  st.sql.push(sql);
  if (/^insert into ad_names/.test(sql)) { st.saved.push(p); return []; }
  if (/from ad_names/.test(sql)) return st.kept.filter((r) => p[0].includes(r.k));
  if (/from ad_stats/.test(sql)) return st.camps.filter((r) => p[0].includes(r.k));
  return [];
};
mock.module('../api/_lib/db.js', { namedExports: { q, isLive: async () => true, one: async () => ({ value: { meta_token: st.token } }), tx: async () => { throw new Error('no writes'); } } });
let calls = [], graph = {};
globalThis.fetch = async (url) => { const id = String(url).match(/v[\d.]+\/(\d+)\?/)[1]; calls.push(id); const j = graph[id]; if (j === 'down') throw new TypeError('network'); return { ok: !!j && !j.error, json: async () => j || { error: { code: 100 } } }; };
const { adNames } = await import('../api/_lib/ads.js');
const ACC = '2528872180951011';
const reset = (o) => { Object.assign(st, { camps: [], kept: [], token: 'T', saved: [], sql: [] }, o); calls = []; };

test('campaign from ad_stats, ad from Meta (then kept), Google ad stays without a name', async () => {
  reset({ camps: [{ k: 'meta|52558347379030', name: 'קמפיין א' }, { k: 'google|24429745835', name: 'חיפוש' }] });
  graph = { 52558429286030: { name: 'מודעה א', account_id: ACC } };
  const { names } = await adNames({ meta: ['52558347379030', '52558429286030'], google: ['24429745835', '830560687181'] });
  assert.deepEqual(names, { 'meta|52558347379030': 'קמפיין א', 'google|24429745835': 'חיפוש', 'meta|52558429286030': 'מודעה א' });
  assert.deepEqual(calls, ['52558429286030']);
  assert.deepEqual(st.saved, [['52558429286030', 'מודעה א']]);
});
test('no Meta token: nothing is asked and nothing fails', async () => {
  reset({ token: undefined });
  assert.deepEqual(await adNames({ meta: ['52558429286031'] }), { names: {} });
  assert.equal(calls.length, 0);
});
test('Meta down, unknown number, or another account: no name, and not asked again right away', async () => {
  reset(); graph = { 1000001: 'down', 1000003: { name: 'זר', account_id: '1' } };
  assert.deepEqual(await adNames({ meta: ['1000001', '1000002', '1000003'] }), { names: {} });
  assert.equal(calls.length, 3); assert.equal(st.saved.length, 0);
  await adNames({ meta: ['1000001'] }); assert.equal(calls.length, 3);
});
test('a kept name is used as is; an old one is read again and stays if Meta does not answer', async () => {
  reset({ kept: [{ k: 'meta|2000001', name: 'טרי', fresh: true }, { k: 'meta|2000002', name: 'ישן', fresh: false }] }); graph = {};
  assert.deepEqual((await adNames({ meta: ['2000001', '2000002'] })).names, { 'meta|2000001': 'טרי', 'meta|2000002': 'ישן' });
  assert.deepEqual(calls, ['2000002']);
});
test('only numbers are looked up', async () => {
  reset();
  assert.deepEqual(await adNames({ meta: ['deal_pairs', "1' or 1=1", '../me', '12'], google: 'x', tiktok: null }), { names: {} });
  assert.equal(st.sql.length, 0); assert.equal(calls.length, 0);
});
