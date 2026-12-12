# Flattened "designed" product pictures for the Google / Meta product feed (api/product-feed.js).
# The shop shows a product as its transparent cutout (img/pc/<id>.webp) on its flavour background (img/fbg2/<key>.webp),
# layered in CSS. Google needs one ready picture per product, so this bakes the same look (as the Meta carousel cards:
# background cover, pack centred with ~11% margin and a soft drop shadow) into img/p/feed/<id>.jpg, 1080x1080,
# and lists them in api/_lib/feed-images.js. Products without a cutout + background keep their old photo in the feed.
# Built only from the site's own files, so the feed shows exactly what the shop shows (the larger ChatGPT originals in
# gpt_cut/out2 were retouched afterwards and no longer match). Needs Pillow.
# Run after adding or changing cutouts/backgrounds:  python tools/feed-images.py
import hashlib, json, os, re
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'img', 'p', 'feed')
S = 1080                                 # width; the picture is portrait 2:3 (1080x1620)
H = 1620
# Google Shopping shows products in tall tiles (~9:16) and centre-crops each picture into them; a square picture with
# fruit near its edges was letterboxed with white bands instead. A 2:3 picture needs only a small trim of plain
# background to fill the tile, and the pack stays inside the central 1080x1080 square for square crops (Meta).
MARGIN = round(S * 119 / 1080)           # same padding as the carousel cards
SHADOW_Y, SHADOW_BLUR, SHADOW_A = round(S * 48 / 1080), S * 26 / 1080, 0.35

app = open(os.path.join(ROOT, 'js', 'app.js'), encoding='utf8').read()
cut = set(re.search(r"const CUT_IMG=new Set\(\[([^\]]*)\]\)", app).group(1).replace("'", '').split(','))
groups = json.loads(re.search(r"const BG_OF=\(\(\)=>\{const g=(\{.*?\}),o=\{\}", app).group(1))
bg_of = {i: k for k, ids in groups.items() for i in ids}
# WellBe supplements: cutout + their own background, listed in js/demo-supps.js (app.js adds them to CUT_IMG / BG_OF)
supps = os.path.join(ROOT, 'js', 'demo-supps.js')
if os.path.exists(supps):
    for pid, key in re.findall(r"\{\s*id:'([a-z0-9]+)'[^{}]*?\bbg:'([a-z0-9_]+)'", open(supps, encoding='utf8').read()):
        cut.add(pid); bg_of[pid] = key


def background(key):
    im = Image.open(os.path.join(ROOT, 'img', 'fbg2', f'{key}.webp')).convert('RGB')
    cw = min(im.width, round(im.height * S / H))   # background-size: cover, centred
    ch = round(cw * H / S)
    l, t = (im.width - cw) // 2, (im.height - ch) // 2
    return im.crop((l, t, l + cw, t + ch)).resize((S, H), Image.LANCZOS)


def pack(pid):
    im = Image.open(os.path.join(ROOT, 'img', 'pc', f'{pid}.webp')).convert('RGBA')
    box = im.split()[3].point(lambda v: 255 if v > 8 else 0).getbbox()
    im = im.crop(box)
    room = S - 2 * MARGIN
    f = min(room / im.width, room / im.height)
    return im.resize((max(1, round(im.width * f)), max(1, round(im.height * f))), Image.LANCZOS)


def card(pid, key):
    canvas = background(key).convert('RGBA')
    p = pack(pid)
    x, y = (S - p.width) // 2, (H - p.height) // 2
    shadow = Image.new('RGBA', (S, H), (0, 0, 0, 0))
    a = p.split()[3].point(lambda v: round(v * SHADOW_A))
    shadow.paste(Image.new('RGBA', p.size, (0, 0, 0, 255)), (x, y + SHADOW_Y), a)
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(SHADOW_BLUR)))
    canvas.alpha_composite(p, (x, y))
    return canvas.convert('RGB')


# Google Merchant Center asks that pictures made with generative AI say so in their IPTC metadata. The backgrounds and the pack
# cutouts were made/retouched with ChatGPT, so each picture carries DigitalSourceType = composite with AI-made parts.
XMP = ('<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
       'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" '
       'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" '
       'Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia"/>'
       '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>').encode('utf8')

os.makedirs(OUT, exist_ok=True)
made, skipped = {}, []
for pid in sorted(cut):
    key = bg_of.get(pid)
    if not key or not os.path.exists(os.path.join(ROOT, 'img', 'fbg2', f'{key}.webp')):
        skipped.append(pid)
        continue
    path = os.path.join(OUT, f'{pid}.jpg')
    card(pid, key).save(path, 'JPEG', quality=85, optimize=True, progressive=True, xmp=XMP)
    h = hashlib.md5(open(path, 'rb').read()).hexdigest()[:8]
    made[pid] = f'img/p/feed/{pid}.jpg?v={h}'   # img/ is cached for a year: a new picture gets a new address

for f in os.listdir(OUT):                    # drop pictures of products that no longer qualify
    if f.endswith('.jpg') and f[:-4] not in made:
        os.remove(os.path.join(OUT, f))

with open(os.path.join(ROOT, 'api', '_lib', 'feed-images.js'), 'w', encoding='utf8', newline='\n') as fh:
    fh.write('// Generated by tools/feed-images.py: product id -> designed feed picture (cutout on its flavour background).\n')
    fh.write('export const FEED_IMG = ' + json.dumps(dict(sorted(made.items())), separators=(',', ':')) + ';\n')
print(len(made), 'designed feed pictures;', len(skipped), 'cutouts without a background keep their photo:', ' '.join(skipped))
