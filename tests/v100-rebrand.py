# K1 1.0: rebrand, settings defaults and the reasoning card (streams open, folds when the answer is ready).
# Needs: cd www && python -m http.server 4011   (this file starts its own mock provider on 4014)
import json
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4014'
REASON = 'Checking the request, then drafting the answer.'
ANSWER = 'Here is the finished answer.'
HITS = []


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _sse(self, chunk):
        b = ('data: ' + json.dumps(chunk) + '\n\n').encode()
        self.wfile.write(b)
        self.wfile.flush()

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Headers', '*'), ('Access-Control-Allow-Methods', '*')):
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        b = json.dumps(HITS).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        HITS.append({'sys': str(body.get('system') or ''), 'model': body.get('model')})
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        for part in ('Checking the request, ', 'then drafting ', 'the answer.'):
            self._sse({'choices': [{'index': 0, 'delta': {'reasoning_content': part}, 'finish_reason': None}]})
            time.sleep(0.35)
        for part in ('Here is ', 'the finished ', 'answer.'):
            self._sse({'choices': [{'index': 0, 'delta': {'content': part}, 'finish_reason': None}]})
            time.sleep(0.2)
        self._sse({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]})
        self._sse({'choices': [], 'usage': {'prompt_tokens': 12, 'completion_tokens': 6}})
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


srv = ThreadingHTTPServer(('127.0.0.1', 4014), Mock)
threading.Thread(target=srv.serve_forever, daemon=True).start()

res = {}


def check(name, ok):
    res[name] = bool(ok)
    print(('PASS ' if ok else 'FAIL ') + name)


with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    ctx = b.new_context(viewport={'width': 360, 'height': 740}, device_scale_factor=2)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.set_default_timeout(20000)
    pg.goto(APP)
    pg.wait_for_timeout(700)
    pg.click('[data-p=custom]')
    pg.fill('#sUrl', BASE)
    pg.fill('#sKey', 'k')
    pg.fill('#mpMan', 'mock-a')
    pg.click('#mpAdd')
    pg.click('#sGo')
    pg.wait_for_selector('#modelSelect option', state='attached')
    pg.wait_for_timeout(2600)

    # --- branding
    check('title is K1', pg.title() == 'K1')
    check('drawer brand is K1', pg.inner_text('.brand').strip() == 'K1')
    check('composer placeholder', pg.get_attribute('#input', 'placeholder') == 'Message K1')
    body = pg.inner_text('body')
    check('no old branding in the UI', 'KDex' not in body and 'Kamil' not in body)
    check('logo asset loaded', pg.evaluate("(()=>{const i=document.querySelector('.logo-sm');return i&&i.complete&&i.naturalWidth>0})()"))

    # --- settings
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setMode')
    check('token saving offers Off', pg.locator('#setMode .btn[data-v=off]').count() == 1)
    check('token saving keeps four modes', pg.locator('#setMode .btn').count() == 4)
    check('max steps default 20', pg.input_value('#setSteps') == '20')
    check('max reply length default 32000', pg.input_value('#setOut') == '32000')
    pg.click('#setMode [data-v=off]')
    pg.wait_for_timeout(350)
    check('Off is saved', pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>s.mode)") == 'off')
    check('Off is drawn as selected', pg.get_attribute('#setMode .btn.on', 'data-v') == 'off')
    check('system prompt section still present', pg.locator('#setSysPrompt').count() == 1 and pg.locator('#setSysMode .btn').count() == 2)

    pg.evaluate("document.querySelector('#srcBtn').scrollIntoView()")
    pg.wait_for_timeout(200)
    check('source code button', pg.get_attribute('#srcBtn', 'href') == 'https://github.com/joyroy69/K1-Agent')
    about = pg.inner_text('#sheetBody')
    check('about shows developer', 'Joyanto Roy Chowdhury' in about)
    ver = pg.evaluate("(async () => (await import('./js/config.js')).APP_VERSION)()")
    check('about shows the app version', ver in about)
    pg.screenshot(path='shots/v100-settings-light.png', full_page=False)
    pg.click('#sheetClose')
    pg.wait_for_timeout(300)

    # --- reasoning card
    pg.fill('#input', 'explain the plan')
    pg.click('#sendBtn')
    pg.wait_for_selector('#messages details.think', timeout=20000)
    open_live = pg.get_attribute('#messages details.think', 'open')
    check('reasoning card opens while streaming', open_live is not None)
    check('reasoning card marked live', 'live' in (pg.get_attribute('#messages details.think', 'class') or ''))
    pg.screenshot(path='shots/v100-reasoning-live.png')
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
    pg.wait_for_timeout(500)
    check('reasoning folds when finished', pg.get_attribute('#messages details.think', 'open') is None)
    check('final answer is shown', ANSWER in pg.inner_text('#messages'))
    check('summary shows a thought time', 'Thought' in pg.inner_text('#messages details.think summary'))
    pg.screenshot(path='shots/v100-reasoning-done.png')
    pg.click('#messages details.think summary')
    pg.wait_for_timeout(300)
    check('tap opens the reasoning again', pg.get_attribute('#messages details.think', 'open') is not None)
    check('reasoning text kept', 'Checking the request' in pg.inner_text('#messages details.think'))
    pg.screenshot(path='shots/v100-chat-light.png')

    # --- dark theme
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setTheme')
    pg.click('#setTheme [data-v=dark]')
    pg.wait_for_timeout(400)
    pg.screenshot(path='shots/v100-settings-dark.png')
    pg.click('#sheetClose')
    pg.wait_for_timeout(400)
    pg.screenshot(path='shots/v100-chat-dark.png')

    # --- upgrade from the previous name: old settings and backups still work
    pg.evaluate("""async()=>{const D=await import('./js/db.js');
      const s=await D.kvGet('settings',{}); s.instructions='Always answer in Bengali.'; await D.kvSet('settings',s);}""")
    pg.reload(); pg.wait_for_timeout(800)
    mig = pg.evaluate("""async()=>{const A=await import('./js/agent.js');const s=await A.getSettings();
      return [s.customSystemPrompt, s.customSystemPromptMode, 'instructions' in s]}""")
    check('old custom instructions folded into the system prompt', mig == ['Always answer in Bengali.', 'append', False])
    pg.click('#menuBtn'); pg.click('#dSettings'); pg.wait_for_selector('#setSysPrompt')
    check('only one prompt box in Settings', pg.locator('#setSysPrompt').count() == 1 and pg.locator('#setInstr').count() == 0)
    pg.click('#sheetClose'); pg.wait_for_timeout(300)
    pg.evaluate("localStorage.removeItem('k1-theme'); localStorage.setItem('kdex-theme','dark')")
    pg.reload(); pg.wait_for_timeout(700)
    check('theme saved by the old version is honoured', pg.evaluate("document.documentElement.dataset.theme") == 'dark')
    check('no page errors', not errs)
    if errs:
        print('errors:', errs)
    b.close()

srv.shutdown()
bad = [k for k, v in res.items() if not v]
print('\n%d checks, %d failed' % (len(res), len(bad)))
print('RESULT', 'PASS' if not bad else 'FAIL', bad)
