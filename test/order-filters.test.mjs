// npm test — orders screen: every filter value reaches the database as its own numbered parameter, alone and together with the others.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
let seen = [];
const q = async (sql, p = []) => { seen.push([sql, p]); return []; };
const one = async (sql, p = []) => { seen.push([sql, p]); return { n: 0 }; };
mock.module('../api/_lib/db.js', { namedExports: { q, one, isLive: async () => true, tx: async () => {} } });
mock.module('../api/_lib/auth.js', { namedExports: { adminEmail: async () => 'boss@example.com', sha256: (s) => s } });
mock.module('../api/_lib/http.js', { namedExports: { handler: (m, f) => f, readJson: async (r) => r.body, json: (res, o, c = 200) => ({ c, o }), clientIp: () => '' } });
mock.module('../api/_lib/push.js', { namedExports: {} });
const run = (await import('../api/reports.js')).default;
const ask = async (b) => {
  seen = []; const r = await run({ body: { action: 'orders', ...b } }, {});
  assert.equal(r.c, 200); assert.equal(seen.length, 2);   // the list and its totals
  for (const [sql, p] of seen) {
    const used = new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => +m[1]));
    assert.deepEqual([...used].sort((a, z) => a - z), p.map((_, i) => i + 1), JSON.stringify(b));   // PostgreSQL refuses a parameter that is sent and not used
    for (const col of ['fulfillment', 'delivery']) {
      const want = b[col], m = sql.match(new RegExp(`o\\.${col} = (\\S+)`));
      if (!want || want === 'none') assert.equal(m, null); else assert.equal(p[Number(m[1].replace('$', '')) - 1], want);
      if (want) assert.match(sql, want === 'none' ? /o\.fulfillment is null/ : /\$\d/);
    }
  }
};
const FUL = ['', 'pending', 'processing', 'ready', 'shipped', 'completed', 'cancelled', 'none'], DEL = ['', 'shipping', 'pickup'];
const REST = [{}, { from: '2026-12-01', to: '2026-12-31', status: 'paid', q: 'דנה 0501234567', coupon: 'back', customer: '050-1234567', sort: 'total', dir: 'asc' }];
for (const f of FUL) test(`shipping status "${f || 'all'}" with every delivery choice, alone and with all the other filters`, async () => {
  for (const d of DEL) for (const r of REST) await ask({ ...r, fulfillment: f, delivery: d });
});
