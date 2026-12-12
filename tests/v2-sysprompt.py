# V1 custom system prompt, characterized end to end: storage, UI, every adapter, tool loops,
# regeneration, model switches, summarized chats and independence from other settings.
# Needs: cd www && python -m http.server 4011   (this file starts its own mocks on 4015/4016)
import json
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
OAI = 'http://127.0.0.1:4015'
ANT = 'http://127.0.0.1:4016'

# English, Bengali, emoji, Markdown, a quote, a table, trailing spaces: the marker must survive exactly.
MARKER = (
    '# Persona\n'
    'You are **Aurora**, a calm assistant.\n'
    '- Always answer in বাংলা when I write Bengali.\n'
    '- Keep replies short 🙂 — but never hide errors.\n'
    '- Use `inline code` and tables when useful.\n'
    '\n'
    'K1-MARK-7f3a: keep this line exactly.\n'
    'Signature: “Aurora · K1”  '
)

HITS = {'oai': [], 'ant': []}


def sse(chunks):
    return ''.join('data: ' + json.dumps(c) + '\n\n' for c in chunks) + 'data: [DONE]\n\n'


class OAIMock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _send(self, code, body, ct='application/json'):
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
        self._send(200, json.dumps({'data': [{'id': 'mock-a'}]}))

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        HITS['oai'].append(body)
        msgs = body.get('messages', [])
        sysm = ' '.join(str(m.get('content')) for m in msgs if m.get('role') == 'system')
        users = [m for m in msgs if m.get('role') == 'user']
        first = str((users[-1].get('content') if users else '') or '')
        toolmsgs = [m for m in msgs if m.get('role') == 'tool']
        if 'toolrun' in first and not toolmsgs:
            ch = [{'choices': [{'index': 0, 'delta': {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'c1', 'type': 'function',
                  'function': {'name': 'calculate', 'arguments': json.dumps({'expression': '2+2'})}}]}, 'finish_reason': None}]},
                  {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'tool_calls'}]},
                  {'choices': [], 'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}]
            return self._send(200, sse(ch), 'text/event-stream')
        text = 'TOOL_DONE' if toolmsgs else ('MARKER_SEEN' if 'Aurora' in sysm else 'MARKER_MISSING')
        ch = [{'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': text}, 'finish_reason': None}]},
              {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]},
              {'choices': [], 'usage': {'prompt_tokens': 100, 'completion_tokens': 8}}]
        self._send(200, sse(ch), 'text/event-stream')


class AntMock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def _send(self, code, body, ct='application/json'):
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
        self._send(200, json.dumps({'data': [{'id': 'claude-test'}]}))

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        HITS['ant'].append(body)
        ev = [
            ('message_start', {'type': 'message_start', 'message': {'id': 'm1', 'type': 'message', 'role': 'assistant', 'model': 'claude-test', 'content': [], 'stop_reason': None, 'usage': {'input_tokens': 5, 'output_tokens': 1}}}),
            ('content_block_start', {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}}),
            ('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': 'Anthropic ok'}}),
            ('content_block_stop', {'type': 'content_block_stop', 'index': 0}),
            ('message_delta', {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 3}}),
            ('message_stop', {'type': 'message_stop'}),
        ]
        out = ''.join('event: %s\ndata: %s\n\n' % (name, json.dumps(p)) for name, p in ev)
        self._send(200, out, 'text/event-stream')


for port, handler in ((4015, OAIMock), (4016, AntMock)):
    srv = ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

res = {}


def check(name, ok):
    res[name] = bool(ok)
    print(('PASS ' if ok else 'FAIL ') + name)


def sys_text(body):
    """The effective system instructions as the adapter serializes them."""
    s = body.get('system')
    if isinstance(s, list):
        return '\n'.join(str(b.get('text', '')) for b in s if isinstance(b, dict))
    if s:
        return str(s)
    # [OI]-compatible adapters carry the system prompt as the first message
    return '\n'.join(str(m.get('content') or '') for m in body.get('messages', []) if m.get('role') == 'system')


def wait_idle(pg, timeout=40000):
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=timeout)
    pg.wait_for_timeout(350)


with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    ctx = b.new_context(viewport={'width': 360, 'height': 760}, device_scale_factor=2)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.set_default_timeout(25000)
    pg.goto(APP)
    pg.wait_for_timeout(600)
    # Seed both providers (the UI path is covered by other suites; this keeps the test focused).
    pg.evaluate("""async ([oai, ant]) => {
      const D = await import('./js/db.js');
      const A = await import('./js/agent.js');
      const ps = [
        { id: 'po', name: 'Mock [OI]', type: 'openai', baseUrl: oai },
        { id: 'pa', name: 'Mock Anthropic', type: 'anthropic', baseUrl: ant },
      ];
      await A.saveProviders(ps);
      await A.saveModels([
        { id: 'mo', providerId: 'po', apiModel: 'mock-a', label: 'mock-a' },
        { id: 'ma', providerId: 'pa', apiModel: 'claude-test', label: 'claude-test' },
      ]);
      localStorage.setItem('sec:apikey:po', 'k');
      localStorage.setItem('sec:apikey:pa', 'k');
      await A.saveSettings({ defaultModel: 'mo' });
      await D.kvSet('setupSkipped', true);
    }""", [OAI, ANT])
    pg.reload()
    pg.wait_for_timeout(900)

    # --- entry point: Settings > System prompt
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysPrompt')
    check('V1 entry point exists', pg.locator('#setSysPrompt').count() == 1)
    check('append/override modes kept', pg.locator('#setSysMode .btn').count() == 2)
    pg.fill('#setSysPrompt', MARKER)
    pg.dispatch_event('#setSysPrompt', 'change')
    pg.wait_for_timeout(400)
    stored = pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>[s.customSystemPrompt,s.customSystemPromptMode])")
    check('storage keeps the text byte for byte', stored[0] == MARKER)
    check('append is the default mode', stored[1] == 'append')
    pg.click('#sheetClose')
    pg.wait_for_timeout(300)

    # --- first send: appended, exactly once, base instructions intact
    HITS['oai'].clear()
    pg.fill('#input', 'hello one')
    pg.click('#sendBtn')
    wait_idle(pg)
    body = HITS['oai'][-1]
    st = sys_text(body)
    check('append: marker present', 'K1-MARK-7f3a' in st)
    check('append: exactly one copy', st.count('K1-MARK-7f3a') == 1)
    check('append: built-in instructions still there', 'LANGUAGE AND LENGTH' in st)
    check('append: custom text comes after the built-in prompt', st.index('LANGUAGE AND LENGTH') < st.index('K1-MARK-7f3a'))
    check('marker not shown as chat text', 'Aurora · K1' not in pg.inner_text('#messages'))
    check('model sees the marker', 'MARKER_SEEN' in pg.inner_text('#messages'))

    # --- follow-up in the same chat
    HITS['oai'].clear()
    pg.fill('#input', 'hello two')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('follow-up: exactly one copy', st.count('K1-MARK-7f3a') == 1)
    check('follow-up: history keeps the marker out of user messages', all('K1-MARK-7f3a' not in str(m.get('content')) for m in HITS['oai'][-1]['messages'] if m.get('role') == 'user'))

    # --- regenerate
    HITS['oai'].clear()
    pg.click('#messages .msg.assistant:last-of-type [data-act=regen]')
    pg.wait_for_timeout(1200)
    wait_idle(pg)
    check('regenerate sent a request', len(HITS['oai']) >= 1)
    st = sys_text(HITS['oai'][-1]) if HITS['oai'] else ''
    check('regenerate: exactly one copy', st.count('K1-MARK-7f3a') == 1)

    # --- tool continuation: the second request of the loop must not duplicate it
    HITS['oai'].clear()
    pg.fill('#input', 'toolrun please')
    pg.click('#sendBtn')
    wait_idle(pg, 60000)
    check('tool loop sent two requests', len(HITS['oai']) >= 2)
    if len(HITS['oai']) >= 2:
        check('tool continuation: one copy on the first request', sys_text(HITS['oai'][0]).count('K1-MARK-7f3a') == 1)
        check('tool continuation: one copy after the tool result', sys_text(HITS['oai'][-1]).count('K1-MARK-7f3a') == 1)
        check('tool loop finished', 'TOOL_DONE' in pg.inner_text('#messages'))

    # --- independence from unrelated settings
    before = sys_text(HITS['oai'][-1])
    pg.evaluate("""async () => { const A = await import('./js/agent.js');
      await A.saveSettings({ theme: 'dark', mode: 'off', autoLearn: false, defaultThink: 'high' }); }""")
    HITS['oai'].clear()
    pg.fill('#input', 'hello three')
    pg.click('#sendBtn')
    wait_idle(pg)
    check('theme/token/thinking settings do not change the prompt', sys_text(HITS['oai'][-1]) == before)

    # --- provider switch: Anthropic gets it through its own instruction field
    HITS['ant'].clear()
    pg.select_option('#modelSelect', 'ma')
    pg.wait_for_timeout(500)
    pg.fill('#input', 'hello anthropic')
    pg.click('#sendBtn')
    wait_idle(pg)
    ab = HITS['ant'][-1]
    check('anthropic: system sent as text blocks', isinstance(ab.get('system'), list))
    ast = sys_text(ab)
    check('anthropic: marker present once', ast.count('K1-MARK-7f3a') == 1)
    check('anthropic: built-in instructions kept', 'LANGUAGE AND LENGTH' in ast)
    pg.select_option('#modelSelect', 'mo')
    pg.wait_for_timeout(400)

    # --- override mode
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysMode')
    pg.click('#setSysMode [data-v=override]')
    pg.wait_for_timeout(300)
    pg.click('#sheetClose')
    pg.wait_for_timeout(250)
    HITS['oai'].clear()
    pg.fill('#input', 'override please')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('override: only the custom text is sent', st.strip() == MARKER.strip())
    check('override: built-in prompt gone', 'LANGUAGE AND LENGTH' not in st)

    # --- clearing
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysPrompt')
    pg.fill('#setSysPrompt', '')
    pg.dispatch_event('#setSysPrompt', 'change')
    pg.wait_for_timeout(300)
    check('clearing empties the saved text', pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>s.customSystemPrompt)") == '')
    pg.click('#sheetClose')
    pg.wait_for_timeout(250)
    HITS['oai'].clear()
    pg.fill('#input', 'cleared please')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('cleared: no marker in the request', 'K1-MARK-7f3a' not in st)
    check('cleared: built-in prompt is back', 'LANGUAGE AND LENGTH' in st)

    # --- restore and restart: the user never retypes the prompt
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysPrompt')
    pg.fill('#setSysPrompt', MARKER)
    pg.dispatch_event('#setSysPrompt', 'change')
    pg.click('#setSysMode [data-v=append]')
    pg.wait_for_timeout(400)
    pg.reload()
    pg.wait_for_timeout(900)
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysPrompt')
    check('restart: the textarea shows the exact marker', pg.input_value('#setSysPrompt') == MARKER)
    pg.click('#sheetClose')
    pg.wait_for_timeout(250)
    HITS['oai'].clear()
    pg.fill('#input', 'after restart')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('restart: still one copy in the request', st.count('K1-MARK-7f3a') == 1)

    # --- old, summarized chat
    pg.evaluate("""async () => { const D = await import('./js/db.js');
      const chats = await D.db.all('chats'); const c = chats.sort((a,b)=>(b.updated||0)-(a.updated||0))[0];
      c.summary = 'The user asked about greetings.'; await D.db.put('chats', c); }""")
    pg.evaluate("""async () => { const M = await import('./js/main.js'); }""")
    pg.reload()
    pg.wait_for_timeout(900)
    HITS['oai'].clear()
    pg.fill('#input', 'summarised chat still works')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('summarized chat: marker present once', st.count('K1-MARK-7f3a') == 1)
    check('summarized chat: summary included', 'greetings' in st)

    # --- no-folder chat (Scratch)
    pg.click('#menuBtn')
    pg.click('#dNew')
    pg.wait_for_timeout(700)
    HITS['oai'].clear()
    pg.fill('#input', 'scratch chat please')
    pg.click('#sendBtn')
    wait_idle(pg)
    st = sys_text(HITS['oai'][-1])
    check('scratch chat: marker present once', st.count('K1-MARK-7f3a') == 1)
    check('scratch chat: no project instructions leak in', 'PROJECT:' not in st)

    check('no page errors', not errs)
    if errs:
        print('errors:', errs)
    b.close()

bad = [k for k, v in res.items() if not v]
print('\n%d checks, %d failed' % (len(res), len(bad)))
print('RESULT', 'PASS' if not bad else 'FAIL', bad)
