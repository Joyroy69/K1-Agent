# Quick smoke: the app boots, renders a table answer, and the new sheets open.
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4018'

ANSWER = (
    '## Comparison\n\n'
    '| Rank | Ingredient | Concentration | Effectiveness | Typical initial results |\n'
    '|---|---|---|---|---|\n'
    '| 1 | Triple-combination prescription cream | Prescription | Very high | 4-8 weeks |\n'
    '| 2 | Hydroquinone | 2-4% | Very high | 4-8 weeks |\n'
    '| 3 | Thiamidol | Proprietary formulations | High | 4-12 weeks |\n'
    '\n'
    'Some **bold** and ~~struck~~ text, a [link](https://example.com), and:\n\n'
    '- one\n'
    '  - nested\n'
    '- [x] done\n'
    '- [ ] todo\n\n'
    '```python\nprint("hi")\n```\n'
)


class Mock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _s(self, code, body, ct='application/json'):
        b = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ct)
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Headers', '*'), ('Access-Control-Allow-Methods', '*')):
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        self._s(200, json.dumps({'data': [{'id': 'mock-a'}]}))

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        json.loads(self.rfile.read(n) or b'{}')
        ch = []
        for part in ('Let me think about this. ', 'Now the answer.'):
            ch.append({'choices': [{'index': 0, 'delta': {'reasoning_content': part}, 'finish_reason': None}]})
        for line in ANSWER.split('\n'):
            ch.append({'choices': [{'index': 0, 'delta': {'content': line + '\n'}, 'finish_reason': None}]})
        ch.append({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]})
        ch.append({'choices': [], 'usage': {'prompt_tokens': 10, 'completion_tokens': 20}})
        out = ''.join('data: ' + json.dumps(c) + '\n\n' for c in ch) + 'data: [DONE]\n\n'
        self._s(200, out, 'text/event-stream')


threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 4018), Mock).serve_forever, daemon=True).start()

errs = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 360, 'height': 760})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' else None)
    pg.goto(APP)
    pg.wait_for_timeout(700)
    pg.evaluate("""async (oai) => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
      await A.saveProviders([{id:'po',name:'M',type:'openai',baseUrl:oai}]);
      await A.saveModels([{id:'mo',providerId:'po',apiModel:'mock-a',label:'mock-a'}]);
      localStorage.setItem('sec:apikey:po','k'); await A.saveSettings({defaultModel:'mo'}); await D.kvSet('setupSkipped',true); }""", BASE)
    pg.reload()
    pg.wait_for_timeout(800)
    pg.fill('#input', 'table please')
    pg.click('#sendBtn')
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=30000)
    pg.wait_for_timeout(600)
    print('errors:', errs)
    print('tables:', pg.locator('#messages table').count())
    widths = pg.evaluate("""() => [...document.querySelectorAll('#messages th')].map(th => [th.textContent, Math.round(th.getBoundingClientRect().width), Math.round(th.getBoundingClientRect().height)])""")
    print('headers:', widths)
    print('task boxes:', pg.locator('#messages ul.task .cb').count())
    print('code block:', pg.locator('#messages .code pre code').count())
    print('acts:', pg.locator('#messages .acts').count(), 'speaker:', pg.locator('#messages [data-act=tts-play]').count())
    print('think:', pg.inner_text('#messages details.think summary') if pg.locator('#messages details.think').count() else 'none')
    pg.screenshot(path='shots/v2-smoke.png')
    pg.click('#menuBtn'); pg.click('#dSettings'); pg.wait_for_selector('#setThinkVis')
    print('settings sections:', pg.locator('#setThinkVis').count(), pg.locator('#setTts').count(), pg.locator('#setStream').count())
    pg.click('#sheetClose'); pg.wait_for_timeout(300)
    pg.click('#thinkBtn'); pg.wait_for_timeout(400)
    print('sheet title:', pg.inner_text('#sheetTitle'), 'options:', pg.locator('.opt').count())
    print('opt labels:', pg.evaluate("[...document.querySelectorAll('.opt .o-l')].map(x=>x.textContent)"))
    pg.screenshot(path='shots/v2-think-sheet.png')
    b.close()
