// npm test — a signed link from an email can never be used as a login, and existing logins and links keep working.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
process.env.SESSION_SECRET = 'test-secret-only-for-this-file-000000';
mock.module('../api/_lib/db.js', { namedExports: { one: async (sql, [e]) => (e === 'boss@example.com' ? { email: e } : null) } });
const A = await import('../api/_lib/auth.js');
const EM = 'boss@example.com';
const cookieOf = (set) => { let c; set({ setHeader: (k, v) => { c = v.split(';')[0]; } }, EM); return c.slice(c.indexOf('=') + 1); };
const req = (name, v) => ({ headers: { cookie: `x=1; ${name}=${v}` } });
const old = (p) => { const v = Buffer.from(JSON.stringify(p)).toString('base64url'); return v + '.' + crypto.createHmac('sha256', process.env.SESSION_SECRET).update(v).digest('base64url'); };

test('email links are not logins', async () => {
  for (const k of ['rv', 'stop']) {
    const t = A.signToken({ k, e: EM, p: 'x' }, 45);
    assert.equal(await A.adminEmail(req('ps_admin', t)), null);
    assert.equal(A.customerEmail(req('ps_cust', t)), null);
    assert.equal(A.readToken(t).k, k);
  }
});
test('logins work, only in their own cookie, and are not links', async () => {
  const adm = cookieOf(A.setSession), cust = cookieOf(A.setCustomer);
  assert.equal(await A.adminEmail(req('ps_admin', adm)), EM);
  assert.equal(A.customerEmail(req('ps_cust', cust)), EM);
  assert.equal(await A.adminEmail(req('ps_admin', cust)), null);
  assert.equal(A.customerEmail(req('ps_cust', adm)), null);
  assert.equal(A.readToken(adm), null); assert.equal(A.readToken(cust), null);
});
test('logins and links from before the change still work; tampering and expiry do not', async () => {
  const x = Date.now() + 1e6, c = old({ e: EM, x });
  assert.equal(await A.adminEmail(req('ps_admin', c)), EM);
  assert.equal(A.customerEmail(req('ps_cust', c)), EM);
  assert.equal(A.readToken(old({ k: 'rv', e: EM, p: 'p1', x })).p, 'p1');
  assert.equal(await A.adminEmail(req('ps_admin', old({ e: EM, x: 1 }))), null);
  assert.equal(await A.adminEmail(req('ps_admin', c.slice(0, -2) + 'AA')), null);
});
