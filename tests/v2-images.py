# Multi-image messages: the documented per-model limit, honest over-limit reporting, real thumbnails,
# removal, per-provider scaling, and EXIF rotation for camera photos.
# Needs: cd www && python -m http.server 4011   (this file starts its own mock on 4025)
import json
import struct
import threading
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4025'


class Mock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _cors(self):
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Headers', '*'), ('Access-Control-Allow-Methods', '*')):
            self.send_header(k, v)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        b = json.dumps({'data': [{'id': 'mock-v'}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b)))
        self._cors()
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        self.rfile.read(n)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self._cors()
        self.end_headers()
        for ev in ({'choices': [{'index': 0, 'delta': {'content': 'Saw them.'}, 'finish_reason': None}]},
                   {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}):
            self.wfile.write(('data: ' + json.dumps(ev) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 4025), Mock).serve_forever, daemon=True).start()

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


JPEG_ORIENT_6 = None


def build_jpeg(w, h, orientation):
    """A real baseline JPEG with a real EXIF APP1 block carrying the given orientation tag."""
    def seg(marker, payload):
        return bytes([0xFF, marker]) + struct.pack('>H', len(payload) + 2) + payload

    # TIFF header, little endian, one IFD entry: 0x0112 Orientation SHORT
    tiff = b'II' + struct.pack('<H', 42) + struct.pack('<I', 8)
    entry = struct.pack('<HHI', 0x0112, 3, 1) + struct.pack('<H', orientation) + b'\x00\x00'
    ifd = struct.pack('<H', 1) + entry + struct.pack('<I', 0)
    exif = seg(0xE1, b'Exif\x00\x00' + tiff + ifd)

    # A minimal 8-bit greyscale scan: solid mid-grey, no DCT maths needed.
    wq = hq = 8
    dqt = seg(0xDB, b'\x00' + bytes([16] * 64))
    sof = seg(0xC0, struct.pack('>BHHB', 8, hq, wq, 1) + bytes([1, 0x11, 0]))
    dht_dc = seg(0xC4, b'\x00' + bytes([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]))
    dht_ac = seg(0xC4, b'\x10' + bytes([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]))
    sos = seg(0xDA, b'\x01\x01\x00\x00\x3f\x00')
    # DC category 0 then EOB, byte-aligned with padding.
    scan = b'\x00\x00'
    return b'\xFF\xD8' + dqt + exif + sof + dht_dc + dht_ac + sos + scan + b'\xFF\xD9'


def build_png(w, h, gray=200):
    raw = b''.join(b'\x00' + bytes([gray, gray, gray]) * w for _ in range(h))

    def chunk(t, d):
        c = t + d
        return struct.pack('>I', len(d)) + c + struct.pack('>I', zlib.crc32(c) & 0xFFFFFFFF)

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


def main():
    png_big = build_png(3000, 2000)
    png_small = build_png(40, 40)
    jpeg_rot = build_jpeg(8, 8, 6)

    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 400, 'height': 760})
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
            await A.saveProviders([
              { id: 'pa', name: 'Anthropic', type: 'anthropic', baseUrl: '%s' },
              { id: 'po', name: '[OI]', type: 'openai', baseUrl: '%s/v1' }]);
            await A.saveModels([
              { id: 'ma', providerId: 'pa', apiModel: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
              { id: 'mo', providerId: 'po', apiModel: 'some-unknown-model', label: 'some-unknown-model' }]);
            localStorage.setItem('sec:apikey:pa', 'k'); localStorage.setItem('sec:apikey:po', 'k');
            await A.saveSettings({ defaultModel: 'ma' });
            await D.kvSet('setupSkipped', true); }""" % (BASE, BASE))
        pg.reload()
        pg.wait_for_timeout(800)

        def attach(files):
            pg.set_input_files('#fileInput', files)
            pg.wait_for_timeout(900)

        def chips():
            return pg.evaluate("""() => ({
              photos: document.querySelectorAll('#chips .achip.photo').length,
              imgs: [...document.querySelectorAll('#chips .achip.photo img')].map((i) => ({ w: i.naturalWidth, h: i.naturalHeight, src: i.src.slice(0, 30) })),
              counter: (document.querySelector('#chips .achip-count') || {}).textContent || '',
              labels: [...document.querySelectorAll('#chips .achip .lbl')].map((x) => x.textContent),
            })""")

        def clear():
            # One at a time: each removal re-renders the row, so a burst of clicks uses stale indices.
            for _ in range(30):
                if not pg.locator('#chips [data-rm]').count():
                    break
                pg.evaluate("document.querySelector('#chips [data-rm]').click()")
                pg.wait_for_timeout(120)
            pg.wait_for_timeout(250)

        # ---------------------------------------------------------------- documented limit
        lim = pg.evaluate("""async () => { const L = await import('./js/imagelimits.js');
            const a = L.imageLimit({ id: 'ma' }, { type: 'anthropic' }, {});
            const o = L.imageLimit({ id: 'mo' }, { type: 'openai' }, {});
            const own = L.imageLimit({ id: 'ma' }, { type: 'anthropic' }, { imageLimits: { ma: 9 } });
            return { a, o, own, def: L.SAFE_DEFAULT }; }""")
        ok('Anthropic uses its documented limit of 20', lim['a']['max'] == 20 and lim['a']['source'] == 'provider', lim['a'])
        ok('a provider without a published number falls back to the safe default',
           lim['o']['max'] == lim['def'] and lim['o']['source'] == 'default', lim['o'])
        ok('the user\'s own number wins over the provider limit', lim['own']['max'] == 9 and lim['own']['source'] == 'you', lim['own'])

        # ---------------------------------------------------------------- thumbnails + counter
        attach([{'name': 'a.png', 'mimeType': 'image/png', 'buffer': png_small},
                {'name': 'b.png', 'mimeType': 'image/png', 'buffer': png_small},
                {'name': 'c.png', 'mimeType': 'image/png', 'buffer': png_small}])
        c = chips()
        ok('three pictures attach to one message', c['photos'] == 3, c)
        ok('each picture shows a real thumbnail', all(i['w'] > 0 and i['src'].startswith('data:image') for i in c['imgs']), c['imgs'])
        ok('the counter states pictures and the limit', c['counter'].strip() in ('3/20 pictures', '3/5 pictures'), c['counter'])

        # ---------------------------------------------------------------- over-limit is reported
        # Dismiss the live pill in place; removing #toast itself would break the container.
        pg.evaluate("() => { const t = document.querySelector('#toast'); if (t && t._dismiss) t._dismiss(); }")
        pg.wait_for_timeout(350)
        attach([{'name': 'd.png', 'mimeType': 'image/png', 'buffer': png_small}] * 22)
        c = chips()
        ok('the limit is enforced, not exceeded', c['photos'] == 20, c['photos'])
        toasts = pg.evaluate("() => { const t = document.querySelector('#toast'); return t ? t.textContent : ''; }")
        said = toasts or ''
        ok('dropping pictures is stated out loud', 'not added' in said, said)
        ok('the reason names the provider limit', '20' in said, said)

        # ---------------------------------------------------------------- removal frees room
        pg.evaluate("document.querySelector('#chips [data-rm]').click()")
        pg.wait_for_timeout(300)
        ok('removing one picture frees a slot', chips()['photos'] == 19, chips()['photos'])
        clear()
        ok('removing all clears the row', chips()['photos'] == 0)

        # ---------------------------------------------------------------- per-provider scaling
        pg.select_option('#modelSelect', 'mo')
        pg.wait_for_timeout(500)
        attach([{'name': 'big.png', 'mimeType': 'image/png', 'buffer': png_big}])
        dims = pg.evaluate("""async () => {
            const img = document.querySelector('#chips .achip.photo img');
            if (!img) return null;
            const bmp = await createImageBitmap(await (await fetch(img.src)).blob());
            return { w: bmp.width, h: bmp.height }; }""")
        ok('a large picture is scaled to the OpenAI edge cap (2048)', dims and max(dims['w'], dims['h']) == 2048, dims)
        ok('the aspect ratio is kept', dims and abs(dims['w'] / dims['h'] - 1.5) < 0.02, dims)
        clear()

        # ---------------------------------------------------------------- EXIF orientation
        attach([{'name': 'rot.jpg', 'mimeType': 'image/jpeg', 'buffer': jpeg_rot}])
        ex = pg.evaluate("""async () => { const I = await import('./js/image.js');
            const b = new Uint8Array(await (await fetch('data:image/jpeg;base64,%s')).arrayBuffer());
            return I.exifOrientation(b); }""" % __import__('base64').b64encode(jpeg_rot).decode())
        ok('the EXIF orientation is read from the JPEG', ex == 6, ex)
        missing = pg.evaluate("""async () => { const I = await import('./js/image.js');
            return I.exifOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])); }""")
        ok('a JPEG without an orientation tag reports upright', missing == 1, missing)
        clear()

        # ---------------------------------------------------------------- the request carries them
        bodies = []
        pg.route('%s/**' % BASE, lambda route: (bodies.append(route.request.post_data), route.continue_()))
        # The [OI] provider is the active one here; Anthropic Messages uses a different block shape.
        attach([{'name': 'x.png', 'mimeType': 'image/png', 'buffer': png_small},
                {'name': 'y.png', 'mimeType': 'image/png', 'buffer': png_small}])
        pg.fill('#input', 'two pictures')
        pg.click('#sendBtn')
        for _ in range(80):
            if bodies:
                break
            pg.wait_for_timeout(100)
        ok('the message was sent', bool(bodies))
        if bodies:
            body = json.loads(bodies[0])
            blocks = body.get('messages', [{}])[-1].get('content') or []
            imgs = [b for b in blocks if isinstance(b, dict) and b.get('type') == 'image_url']
            ok('both pictures travel in one user message', len(imgs) == 2, len(imgs))
        pg.wait_for_timeout(500)
        ok('the composer is cleared after sending', chips()['photos'] == 0)

        ok('no page errors during the run', not errs, errs[:3])
        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    raise SystemExit(1 if FAIL else 0)


main()
