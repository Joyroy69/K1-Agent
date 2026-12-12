# Streaming: paced display, scroll follow, jump to latest, show full response, final fidelity.
# Needs: cd www && python -m http.server 4011   (this file starts its own mock on 4023)
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4023'

WORDS = [('paragraph %d word %d.\n\n' % (i // 10, i)) for i in range(160)]
ANSWER = ''.join(WORDS)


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
        b = json.dumps({'data': [{'id': 'mock-a'}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        self.rfile.read(n)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        for w in WORDS:
            ev = {'choices': [{'index': 0, 'delta': {'content': w + ' '}, 'finish_reason': None}]}
            self.wfile.write(('data: ' + json.dumps(ev) + '\n\n').encode())
            self.wfile.flush()
            time.sleep(0.02)
        self.wfile.write(('data: ' + json.dumps({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 4023), Mock).serve_forever, daemon=True).start()

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 400, 'height': 720})
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(500)
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
            await A.saveProviders([{ id: 'pm', name: 'Mock', type: 'openai', baseUrl: '%s/v1' }]);
            await A.saveModels([{ id: 'mm', providerId: 'pm', apiModel: 'mock-a', label: 'mock-a' }]);
            localStorage.setItem('sec:apikey:pm', 'k');
            await A.saveSettings({ defaultModel: 'mm', streamMode: 'smooth', thinkVisible: 'auto', thinkAutoCollapse: true });
            await D.kvSet('setupSkipped', true); }""" % BASE)
        pg.reload()
        pg.wait_for_timeout(900)

        # ---------------------------------------------------------------- paced stream, scroll follow
        pg.fill('#input', 'a long answer please')
        pg.click('#sendBtn')
        pg.wait_for_selector('#stopBtn:not(.hidden)', timeout=20000)
        pg.wait_for_function("(() => { const m = document.querySelector('#messages'); return m.scrollHeight - m.clientHeight > 500; })()", timeout=20000)
        shown_mid = pg.evaluate("document.querySelector('#messages .msg.assistant').innerText")
        ok('text appears while the answer is still arriving', 0 < len(shown_mid) < len(ANSWER) + 40, len(shown_mid))
        ok('the paced view trails the full text', len(shown_mid) < len(ANSWER), (len(shown_mid), len(ANSWER)))
        ok('show full response is offered while pacing', pg.locator('#messages [data-act="showall"]').count() == 1)

        # scroll up: the view must stay where the reader put it
        pg.evaluate("document.querySelector('#messages').scrollTop = 0")
        pg.wait_for_timeout(150)
        pos = pg.evaluate("document.querySelector('#messages').scrollTop")
        pg.wait_for_timeout(900)
        pos2 = pg.evaluate("document.querySelector('#messages').scrollTop")
        ok('scrolling up is not fought by auto-follow', pos < 60 and pos2 < 60, (pos, pos2))
        ok('jump to latest appears once the reader is away', pg.locator('#jumpBtn:not(.hidden)').count() == 1)

        pg.click('#jumpBtn')
        pg.wait_for_timeout(300)
        at_end = pg.evaluate("(() => { const m = document.querySelector('#messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 40; })()")
        ok('jump to latest returns to the bottom', at_end, at_end)
        ok('jump to latest hides itself again', pg.locator('#jumpBtn.hidden').count() == 1)

        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
        pg.wait_for_timeout(500)
        final = pg.inner_text('#messages .msg.assistant')
        ok('the finished answer matches the full response', ' '.join(ANSWER.split()) in ' '.join(final.split()), len(final))
        ok('no duplicated text at the end', final.count('paragraph 0 word 0.') == 1)
        ok('the paced marker is gone once done', pg.locator('#messages [data-act="showall"]').count() == 0)

        # ---------------------------------------------------------------- instant mode
        pg.evaluate("(async () => { const A = await import('./js/agent.js'); await A.saveSettings({ streamMode: 'instant' }); })()")
        pg.reload()
        pg.wait_for_timeout(800)
        pg.fill('#input', 'instant please')
        pg.click('#sendBtn')
        pg.wait_for_selector('#stopBtn:not(.hidden)', timeout=20000)
        pg.wait_for_timeout(600)
        first = pg.inner_text('#messages .msg.assistant')
        ok('instant mode shows everything received', 'paragraph 0 word 0.' in first and len(first) > 200, len(first))
        ok('instant mode never offers show full response', pg.locator('#messages [data-act="showall"]').count() == 0)
        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)

        # ---------------------------------------------------------------- scroll anchor on collapse
        pg.evaluate("(async () => { const A = await import('./js/agent.js'); await A.saveSettings({ streamMode: 'smooth' }); })()")
        pg.reload()
        pg.wait_for_timeout(800)
        pg.fill('#input', 'anchor check')
        pg.click('#sendBtn')
        pg.wait_for_selector('#stopBtn:not(.hidden)', timeout=20000)
        pg.wait_for_timeout(1500)
        pg.wait_for_function("(() => { const m = document.querySelector('#messages'); return m.scrollHeight - m.clientHeight > 500; })()", timeout=20000)
        pg.evaluate("document.querySelector('#messages').scrollTop = 0")
        pg.wait_for_timeout(400)
        before = pg.evaluate("document.querySelector('#messages').scrollTop")
        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
        pg.wait_for_timeout(400)
        after = pg.evaluate("document.querySelector('#messages').scrollTop")
        ok('a reader parked above the answer is not yanked down at the end', after == 0, (before, after))

        ok('no page errors during the run', not errs, errs)
        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    if FAIL:
        print('FAILED:', FAIL)
        raise SystemExit(1)


main()
