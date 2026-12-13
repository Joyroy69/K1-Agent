# The thinking panel under a live reasoning stream: one stable node, no animation on the text,
# follow-latest that respects a manual scroll, a bounded height, and readable contrast in both themes.
# Needs: cd www && python -m http.server 4011   (this file starts its own mock on 4024)
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4024'

# Long enough to overflow the panel's height cap several times over.
LINES = ['reasoning line %03d: checking the shape of the problem before answering.\n' % i for i in range(90)]
HIDDEN_ANSWER = 'Answer without visible reasoning.'


class Mock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Headers', '*'), ('Access-Control-Allow-Methods', '*')):
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        b = json.dumps({'data': [{'id': 'mock-t'}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        # "hidden-*" models carry no visible reasoning at all.
        hide = str(body.get('model', '')).startswith('hidden')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()

        def ev(delta):
            self.wfile.write(('data: ' + json.dumps({'choices': [{'index': 0, 'delta': delta, 'finish_reason': None}]}) + '\n\n').encode())
            self.wfile.flush()

        if not hide:
            for ln in LINES:
                ev({'reasoning_content': ln})
                time.sleep(0.012)
        for w in HIDDEN_ANSWER.split(' '):
            ev({'content': w + ' '})
            time.sleep(0.01)
        ev({'content': 'Done.'})
        self.wfile.write(('data: ' + json.dumps({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 4024), Mock).serve_forever, daemon=True).start()

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


# WCAG 2.1 relative luminance and contrast ratio.
def rel_lum(rgb):
    def ch(c):
        c = c / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def contrast(a, b):
    la, lb = rel_lum(a), rel_lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


# Runs in the page: resolve the computed colours of the reasoning body against its own background.
READ_CONTRAST = """() => {
  const tb = document.querySelector('#messages details.think .tb');
  if (!tb) return null;
  const parse = (s) => (s.match(/\\d+/g) || []).slice(0, 3).map(Number);
  const cs = getComputedStyle(tb);
  // Walk up for the first opaque background: the panel itself paints --think-bg.
  let el = tb, bg = null;
  while (el) {
    const b = getComputedStyle(el).backgroundColor;
    const p = parse(b);
    const alpha = (b.match(/rgba?\\([^)]*\\)/) || [''])[0].includes('/') ? 1 : (b.match(/,\\s*([\\d.]+)\\s*\\)$/) || [0, 1])[1];
    if (p.length === 3 && Number(alpha) > 0.99) { bg = p; break; }
    el = el.parentElement;
  }
  return {
    fg: parse(cs.color), bg,
    fontSize: parseFloat(cs.fontSize), lineHeight: parseFloat(cs.lineHeight),
    animation: cs.animationName, opacity: cs.opacity, color: cs.color,
  };
}"""


def body_geometry(pg):
    return pg.evaluate("""() => { const tb = document.querySelector('#messages details.think .tb');
        if (!tb) return null;
        const r = tb.getBoundingClientRect();
        return { h: r.height, vh: window.innerHeight, scrollTop: tb.scrollTop, scrollHeight: tb.scrollHeight,
                 maxH: getComputedStyle(tb).maxHeight }; }""")


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 400, 'height': 720})
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
            await A.saveProviders([{ id: 'pt', name: 'Mock', type: 'openai', baseUrl: '%s/v1' }]);
            await A.saveModels([
              { id: 'mt', providerId: 'pt', apiModel: 'mock-t', label: 'mock-t' },
              { id: 'mh', providerId: 'pt', apiModel: 'hidden-1', label: 'hidden-1' }]);
            localStorage.setItem('sec:apikey:pt', 'k');
            await A.saveSettings({ defaultModel: 'mt', streamMode: 'instant', thinkVisible: 'expanded',
                                    thinkAutoCollapse: false, thinkSpeed: 'instant' });
            await D.kvSet('setupSkipped', true); }""" % BASE)
        pg.reload()
        pg.wait_for_timeout(900)

        # Tag the card the moment it exists, and record every replacement of it from then on.
        pg.evaluate("""() => {
          window.__seen = new Set(); window.__swaps = 0;
          new MutationObserver(() => {
            const nd = document.querySelector('#messages details.think');
            if (!nd) return;
            if (!window.__seen.has(nd)) { window.__seen.add(nd); window.__seenTagged = (window.__seenTagged || 0) + 1; }
          }).observe(document.querySelector('#messages'), { childList: true, subtree: true });
        }""")

        pg.fill('#input', 'stream some reasoning')
        pg.click('#sendBtn')
        pg.wait_for_selector('#messages details.think', timeout=20000)

        # While the stream is running, the DOM node must never be replaced.
        pg.evaluate("""() => { window.__node = document.querySelector('#messages details.think'); }""")
        pg.wait_for_timeout(700)
        mid_text = pg.evaluate("document.querySelector('#messages details.think .tb').textContent")
        still_same = pg.evaluate("document.querySelector('#messages details.think') === window.__node")
        ok('the reasoning card is the same DOM node while it streams', still_same)
        ok('reasoning text is arriving', len(mid_text) > 80, len(mid_text))
        ok('the card was created exactly once', pg.evaluate("window.__seenTagged") == 1, pg.evaluate("window.__seenTagged"))

        anim = pg.evaluate("""() => { const tb = document.querySelector('#messages details.think .tb');
            const cs = getComputedStyle(tb);
            return { name: cs.animationName, dur: cs.animationDuration }; }""")
        ok('the reasoning text carries no animation', anim['name'] == 'none', anim)

        ind = pg.evaluate("""() => { const i = document.querySelector('#messages details.think .ind');
            return i ? getComputedStyle(i).animationName : 'missing'; }""")
        ok('the header indicator is the only animated element', ind not in ('none', 'missing'), ind)

        # Height cap: the panel must never swallow the conversation view.
        geo = body_geometry(pg)
        ok('the reasoning body stays under the viewport height', geo['h'] <= geo['vh'] * 0.62, (geo['h'], geo['vh']))
        ok('the reasoning body has a bounded max height', geo['maxH'] not in ('none', ''), geo['maxH'])

        # Auto-follow: while streaming, the panel sits at its newest line.
        pg.wait_for_timeout(500)
        at_end = pg.evaluate("""() => { const tb = document.querySelector('#messages details.think .tb');
            return tb.scrollHeight - tb.scrollTop - tb.clientHeight < 30; }""")
        ok('the panel follows new reasoning to the bottom', at_end, body_geometry(pg))

        # Manual scroll up must suspend following, and stay suspended.
        pg.evaluate("document.querySelector('#messages details.think .tb').scrollTop = 0")
        pg.wait_for_timeout(400)
        pos1 = pg.evaluate("document.querySelector('#messages details.think .tb').scrollTop")
        pg.wait_for_timeout(600)
        pos2 = pg.evaluate("document.querySelector('#messages details.think .tb').scrollTop")
        ok('scrolling up inside the panel stops auto-follow', pos2 < 60, (pos1, pos2))

        # Returning near the bottom resumes it.
        pg.evaluate("""() => { const tb = document.querySelector('#messages details.think .tb');
            tb.scrollTop = tb.scrollHeight; }""")
        pg.wait_for_timeout(700)
        resumed = pg.evaluate("""() => { const tb = document.querySelector('#messages details.think .tb');
            return tb.scrollHeight - tb.scrollTop - tb.clientHeight < 30; }""")
        ok('coming back to the bottom resumes auto-follow', resumed)

        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
        pg.wait_for_timeout(500)
        ok('the panel survives to the end of the stream', pg.evaluate("document.querySelector('#messages details.think') === window.__node"))
        ok('no page errors during the run', not errs, errs[:3])

        # ---------------------------------------------------------------- contrast, both themes
        for theme in ('light', 'dark'):
            pg.evaluate("(t) => document.documentElement.setAttribute('data-theme', t)", theme)
            pg.wait_for_timeout(250)
            c = pg.evaluate(READ_CONTRAST)
            if not c or not c['bg']:
                ok('%s theme: reasoning colours resolvable' % theme, False, c)
                continue
            ratio = contrast(c['fg'], c['bg'])
            ok('%s theme: reasoning text reaches 4.5:1' % theme, ratio >= 4.5, round(ratio, 2))
            print('    %s: fg=%s bg=%s ratio=%.2f size=%spx/%spx' % (theme, c['color'], c['bg'], ratio, c['fontSize'], c['lineHeight']))
            ok('%s theme: body text is at least 14px' % theme, c['fontSize'] >= 14, c['fontSize'])
            ok('%s theme: line height is at least 21px' % theme, c['lineHeight'] >= 21, c['lineHeight'])

        pg.evaluate("() => document.documentElement.setAttribute('data-theme', 'light')")

        # ---------------------------------------------------------------- models without visible reasoning
        pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
        pg.select_option('#modelSelect', 'mh') if pg.locator('#modelSelect option[value="mh"]').count() else None
        pg.wait_for_timeout(400)
        pg.fill('#input', 'no visible reasoning please')
        pg.click('#sendBtn')
        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=30000)
        pg.wait_for_timeout(600)
        stray = pg.evaluate("""() => { const boxes = [...document.querySelectorAll('#messages .msg.assistant')];
            const b = boxes[boxes.length - 1];
            if (!b) return null;
            return { think: !!b.querySelector('details.think'), row: !!b.querySelector('.thinkrow'),
                     emptyTb: !!b.querySelector('details.think .tb') && !b.querySelector('details.think .tb').textContent.trim(),
                     text: b.innerText.slice(0, 80) }; }""")
        ok('no thinking panel appears for a model without visible reasoning', stray is not None and not stray['think'], stray)
        ok('no empty reasoning body is left behind', not (stray and stray['emptyTb']), stray)
        ok('the answer still renders normally for that model', stray is not None and 'Answer without visible reasoning' in (stray['text'] or ''), stray)

        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    raise SystemExit(1 if FAIL else 0)


main()
