/* Deal bundles and pairs in an order: the ONE place that writes and reads which packs the customer chose.
   Used by checkout.html (write), js/admin-bo.js (order page, print, CSV) and api/_lib/order-webhook.js (stock system),
   as a plain script in the browser and as a side-effect import on the server: both get globalThis.PSPacks.

   The choices travel in the order notes, one entry per cart line:
     הרכב מארז — <name> [<product id>] ×<q>: <choice> · <choice> | ...
     מזהי מארז — <name> [<product id>] ×<q>: id,id | ...
   The product id was added on 27.12.2026. Before that an entry carried only the first 40 letters of the product name, which are
   the same for every pair deal ("זוג מארזים במחיר משתלם – ..."), so an order with two pair products showed all pairs under both.
   Entries without an id are matched by name, then by what each deal offers (pools), then by quantities. An entry that still
   fits more than one product is never guessed: it is returned in `unassigned`. */
(function (root) {
  const PACKS = 'הרכב מארז — ', IDS = 'מזהי מארז — ';
  const oneLine = s => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').replace(/ \| /g, ' / ').trim();

  /* lines: [{ id, name, q, v, ids }] → the text put before the customer's own words */
  function write(lines) {
    const l = (lines || []).filter(i => i.v), d = l.filter(i => Array.isArray(i.ids) && i.ids.length);
    const head = i => `${oneLine(i.name).slice(0, 40)} [${i.id}] ×${i.q}: `;
    return l.length ? PACKS + l.map(i => head(i) + oneLine(i.v)).join(' | ') + '\n' + (d.length ? IDS + d.map(i => head(i) + i.ids.join(',')).join(' | ') + '\n' : '') : '';
  }

  function entries(notes, label) {
    const m = String(notes || '').match(new RegExp(label + '([^\\n]+)'));
    return m ? m[1].split(' | ').map(s => s.match(/^(.*?)(?: \[([\w-]+)\])? ×(\d+): ([\s\S]*)$/)).filter(Boolean)
      .map(k => ({ name: k[1].trim(), id: k[2] || '', q: Number(k[3]) || 1, val: k[4].trim() })).filter(e => (e.name || e.id) && e.val) : [];
  }
  const parts = val => val.split(' · ').map(x => x.trim()).filter(Boolean);
  /* "מארז 2: X" → "מארז:X", "קריאטין: X" → "קריאטין:X" */
  const labelKey = part => { const j = part.indexOf(': '), slot = part.slice(0, j); return (/^מארז \d/.test(slot) ? 'מארז' : slot) + ':' + part.slice(j + 2); };

  const isPair = i => /^(?:מבצע )?זוג מארזים/.test(String(i.title || ''));
  /* how many packs one unit of this product holds; 0 = a regular product */
  function perUnit(i) {
    if (isPair(i)) return 2;
    const m = String(i.title || '').match(/(\d+) מוצרים במארז אחד/);
    return m ? Number(m[1]) : 0;
  }

  /* the only way to hand the entries out so that every product gets exactly the quantity ordered; null when there is none or more than one */
  function byQuantity(list, cands, items, taken) {
    const left = new Map(items.map(i => [i, Number(i.qty) - (taken.get(i) || 0)]));
    let found = null, many = false, steps = 0;
    const involved = [...new Set(cands.flat())];
    (function go(k, acc) {
      if (many || ++steps > 20000) { many = true; return; }
      if (k === list.length) {
        if (involved.some(i => left.get(i) !== 0)) return;
        if (found) many = true; else found = acc.slice();
        return;
      }
      for (const i of cands[k]) {
        if (left.get(i) < list[k].q) continue;
        left.set(i, left.get(i) - list[k].q); acc.push(i);
        go(k + 1, acc);
        acc.pop(); left.set(i, left.get(i) + list[k].q);
      }
    })(0, []);
    return many ? null : found;
  }

  /* items: the order lines ({ product_id, title, qty }). pools (optional): { <deal id>: { ids: Set, labels: Set } }, what each deal offers.
     Returns groups(item) → [{ q, val, ids }], text(item), unassigned, ambiguous (loading pools may help), notes (the customer's own words). */
  function read(notes, items, pools) {
    items = items || [];
    const packs = entries(notes, PACKS), idl = entries(notes, IDS), used = new Set();
    packs.forEach(p => {
      const same = e => e.id === p.id && e.name === p.name && e.q === p.q;
      // ids belong to an entry only when every look-alike entry has its ids line (same order in both lines)
      const k = packs.filter(same).length === idl.filter(same).length ? idl.findIndex((e, n) => !used.has(n) && same(e)) : -1;
      p.ids = [];
      if (k >= 0) { used.add(k); const a = idl[k].val.split(',').map(x => x.trim()).filter(Boolean); if (a.length === parts(p.val).length) p.ids = a; }
    });
    const got = new Map(items.map(i => [i, []])), taken = new Map(), give = (p, i) => { got.get(i).push(p); taken.set(i, (taken.get(i) || 0) + p.q); };
    const fits = (p, i) => {
      const pool = pools && pools[i.product_id]; if (!pool) return false;
      return p.ids.length ? p.ids.every(x => pool.ids.has(x)) : parts(p.val).every(x => pool.labels.has(labelKey(x)));
    };
    const unassigned = [], open = [], openC = [];
    let ambiguous = false;
    packs.forEach(p => {
      let c = items.filter(i => p.id ? String(i.product_id) === p.id : String(i.title || '').startsWith(p.name));
      if (c.length > 1) { ambiguous = true; const f = c.filter(i => fits(p, i)); if (f.length) c = f; }
      if (c.length === 1) give(p, c[0]); else if (!c.length) unassigned.push(p); else { open.push(p); openC.push(c); }
    });
    if (open.length) {
      const sol = byQuantity(open, openC, items, taken);
      open.forEach((p, k) => { if (sol) give(p, sol[k]); else unassigned.push(p); });
    }
    const order = new Map(packs.map((p, k) => [p, k]));
    got.forEach(l => l.sort((a, b) => order.get(a) - order.get(b)));
    const groups = i => got.get(i) || [];
    const word = val => (val.includes('מארז 2') ? 'זוג' : 'מארז');
    const text = i => { const g = groups(i); return g.length > 1 ? g.map((x, k) => `${word(x.val)} ${k + 1}${x.q > 1 ? ' ×' + x.q : ''}: ${x.val}`).join(' || ') : g.length ? g[0].val : ''; };
    /* the choices listed for a deal don't add up to what was ordered: whoever packs must check */
    const mismatch = i => {
      const n = perUnit(i), g = groups(i); if (!n && !g.length) return false;
      return g.reduce((s, x) => s + x.q, 0) !== Number(i.qty) || (n > 0 && g.some(x => parts(x.val).length !== n));
    };
    const own = String(notes || '').replace(new RegExp(PACKS + '[^\\n]+\\n?'), '').replace(new RegExp(IDS + '[^\\n]+\\n?'), '').trim();
    return { groups, text, mismatch, unassigned, ambiguous, notes: own };
  }

  /* what has to be put in the box: packs that come from deals, and regular products */
  function toPrepare(items) {
    let deal = 0, regular = 0;
    (items || []).forEach(i => { const n = perUnit(i), q = Number(i.qty) || 0; if (n) deal += n * q; else regular += q; });
    return { deal, regular, total: deal + regular };
  }

  root.PSPacks = { write, read, parts, labelKey, perUnit, isPair, toPrepare };
})(globalThis);
