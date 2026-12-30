// Product catalog feed for Meta Commerce Manager / Google Merchant Center, at the old store's address:
// https://proteinstock.co.il/product-feed.xml (rewritten here in vercel.json). RSS 2.0 with the g: namespace.
// Item ids and titles are the old store's (Zappy) where known, so Merchant Center / Meta / TikTok keep each product's history.
// Reads the public product list (same data the storefront shows) and the product page addresses from js/data.js.
import { HD } from './_lib/hd-images.js';
import { FEED_IMG } from './_lib/feed-images.js';
import { q, isLive } from './_lib/db.js';
import { gzipSync } from 'node:zlib';
const SITE = 'https://proteinstock.co.il';
const SB = { url: 'https://yplzliqpohqehypllxdq.supabase.co', key: 'sb_publishable_Gcr_7r00CovbMZj-tJin8g_Jp8B1JcB' };

const x = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const text = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const abs = (p) => (!p ? '' : /^https?:\/\//.test(p) ? p : SITE + '/' + String(p).replace(/^\/+/, ''));
// 1600px copies of the product photos (img/p/hd, made for Google's high-resolution image check); photos without one go as they are
const hd = (u) => { const n = String(u || '').split('/').pop(); if (/^\/?img\/p\/[^/]+$/.test(u || '') && HD.has(n)) return 'img/p/hd/' + n; if ((/\/product-media\/gallery\//.test(u || '') || /^\/?img\/p\/g\/[^/]+$/.test(u || '')) && HD.has('g/' + n)) return 'img/p/hd/g/' + n; return u; };
// Designed pictures for Google/Meta (tools/feed-images.py): the shop's cutout on its flavour background, flattened to one JPG.
// A product that has one sends it as image_link and its plain photo becomes the first additional_image_link;
// a product without one keeps its photo as before.
// Pair deals (owner 21.12.2026): a clean picture for Google Shopping – the packs only, on white, no text (the site keeps its designed banners).
// Kept apart from FEED_IMG because tools/feed-images.py rewrites that list and its folder.
const PAIR_IMG = { bpwsm: 'img/p/feed-pairs/bpwsm.jpg?v=1', bpmoo: 'img/p/feed-pairs/bpmoo.jpg?v=1', bpapp: 'img/p/feed-pairs/bpapp.jpg?v=1', bpdub: 'img/p/feed-pairs/bpdub.jpg?v=1', bpgum: 'img/p/feed-pairs/bpgum.jpg?v=1', bpwbc: 'img/p/feed-pairs/bpwbc.jpg?v=1' };
const feedImages = (p) => {
  const photos = [p.image, ...(Array.isArray(p.images) ? p.images : []).filter((u) => u && u !== p.image)].filter(Boolean).map((u) => abs(hd(u)));
  const main = PAIR_IMG[p.id] ? abs(PAIR_IMG[p.id]) : FEED_IMG[p.id] ? abs(FEED_IMG[p.id]) : photos.shift() || '';
  return { main, extra: photos.slice(0, 10) };
};
const money = (n) => Number(n).toFixed(2) + ' ILS';
// Merchant Center / Meta allow 150 characters. Titles look like "name | size | protein | pack | brand": drop whole
// "| …" parts from the end until it fits, and only if the first part alone is too long cut it at a word boundary.
const fitTitle = (t, max = 150) => {
  let s = String(t || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const parts = s.split(' | ');
  while (parts.length > 1 && parts.join(' | ').length > max) parts.pop();
  s = parts.join(' | ');
  if (s.length > max) {
    s = s.slice(0, max); const sp = s.lastIndexOf(' '); if (sp > max * 0.6) s = s.slice(0, sp);
    const op = s.lastIndexOf('('); if (op > s.lastIndexOf(')') && op > max * 0.5) s = s.slice(0, op);   // no half "(English name"
  }
  return s.replace(/[\s|,–-]+$/, '');
};

async function slugs() {
  try {
    const t = await (await fetch(SITE + '/js/data.js', { cache: 'no-store' })).text();
    const m = t.match(/const SLUGS = \{([\s\S]*?)\};/);
    const out = {};
    if (m) for (const [, id, s] of m[1].matchAll(/'([a-z0-9]+)':'([^']+)'/g)) out[id] = s;
    return out;
  } catch { return {}; }
}

async function products() {
  const cols = 'id,title,description,price,old_price,out_of_stock,vendor,category,tags,image,sku,images,hidden,status,zappy_id,zappy_title';
  if (await isLive()) return q(`select ${cols} from products order by id`);   // our own database after the move
  const get = (c) => fetch(`${SB.url}/rest/v1/products?select=${c}&order=id`, { headers: { apikey: SB.key } });
  let r = await get(cols);
  if (!r.ok) r = await get(cols.replace(',hidden,status,zappy_id,zappy_title', ''));   // older table without these columns
  if (!r.ok) throw new Error('products ' + r.status);
  return r.json();
}

// ChatGPT (OpenAI commerce) product feed: gzipped JSONL at /chatgpt-feed.jsonl.gz (rewritten here in vercel.json),
// used as the "hosted URL" of the Protein Stock profile in ChatGPT Business Hub.
// Spec: developers.openai.com/commerce/specs/file-upload/products. Same products, ids, titles and prices as the XML feed.
function chatgptRows(list, S) {
  const priceOf = (n) => Number(n).toFixed(2) + ' ILS';
  return list.filter((p) => !p.hidden && (!p.status || p.status === 'active') && p.image).map((p) => {
    const sale = Number(p.old_price) > Number(p.price);
    const title = fitTitle(p.zappy_title || p.title);
    const r = {
      item_id: String(p.zappy_id || p.id),
      title,
      description: (text(p.description) || title).slice(0, 5000),
      url: SITE + '/' + (S[p.id] ? 'product/' + S[p.id] : 'product?id=' + encodeURIComponent(p.id)),
      brand: p.vendor || 'Protein Stock',
      seller_name: 'Protein Stock',
      seller_url: SITE,
      image_url: abs(hd(p.image)),
      availability: p.out_of_stock ? 'out_of_stock' : 'in_stock',
      price: priceOf(sale ? p.old_price : p.price),
      condition: 'new',
      target_countries: ['IL'],
      store_country: 'IL',
      accepts_returns: true,
      return_deadline_in_days: 14,
      return_policy: SITE + '/return-policy',
      is_eligible_search: true,
      is_eligible_checkout: false,
    };
    if (sale) r.sale_price = priceOf(p.price);
    const extra = (Array.isArray(p.images) ? p.images : []).filter((u) => u && u !== p.image).slice(0, 10).map((u) => abs(hd(u)));
    if (extra.length) r.additional_image_urls = extra;
    if (/^(\d{8}|\d{12,14})$/.test(String(p.sku || ''))) r.gtin = String(p.sku);
    if (p.sku) r.mpn = String(p.sku);
    if (p.category) r.product_category = p.category;
    return r;
  });
}

export default async function handler(req, res) {
  try {
    const [list, S] = await Promise.all([products(), slugs()]);
    if (new URL(req.url, SITE).searchParams.get('format') === 'chatgpt') {
      const body = gzipSync(Buffer.from(chatgptRows(list, S).map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8'));
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', 'inline; filename="chatgpt-feed.jsonl.gz"');
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600');
      return res.end(body);
    }
    const items = list.filter((p) => !p.hidden && (!p.status || p.status === 'active')).map((p) => {
      const link = SITE + '/' + (S[p.id] ? 'product/' + S[p.id] : 'product?id=' + encodeURIComponent(p.id));
      const sale = Number(p.old_price) > Number(p.price);
      const img = feedImages(p);
      const gtin = /^\d{8,14}$/.test(String(p.sku || '')) ? p.sku : '';
      return `<item>
<g:id>${x(p.zappy_id || p.id)}</g:id>
<g:title>${x(fitTitle(p.zappy_title || p.title))}</g:title>
<g:description>${x((text(p.description) || p.title).slice(0, 4990))}</g:description>
<g:link>${x(link)}</g:link>
<g:image_link>${x(img.main)}</g:image_link>
${img.extra.map((u) => `<g:additional_image_link>${x(u)}</g:additional_image_link>`).join('\n')}
<g:availability>${p.out_of_stock ? 'out of stock' : 'in stock'}</g:availability>
<g:condition>new</g:condition>
<g:price>${money(sale ? p.old_price : p.price)}</g:price>
${sale ? `<g:sale_price>${money(p.price)}</g:sale_price>` : ''}
${p.vendor ? `<g:brand>${x(p.vendor)}</g:brand>` : ''}
${gtin ? `<g:gtin>${x(gtin)}</g:gtin>` : `<g:identifier_exists>no</g:identifier_exists>`}
${p.sku ? `<g:mpn>${x(p.sku)}</g:mpn>` : ''}
${p.category ? `<g:product_type>${x(p.category)}</g:product_type>` : ''}
</item>`.replace(/\n{2,}/g, '\n');
    });
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>פרוטאין סטוק - PROTEIN STOCK</title>
<link>${SITE}</link>
<description>Product feed</description>
<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items.join('\n')}
</channel>
</rss>`;
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600');
    res.end(xml);
  } catch (e) {
    console.error(e);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('feed temporarily unavailable');
  }
}
