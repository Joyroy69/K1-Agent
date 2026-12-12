# Read Aloud: off by default, manual playback, auto-read once, exclusions, failures, Unicode.
# Needs: cd www && python -m http.server 4011   (this file starts its own mock on 4019)
import json
import threading
import time

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4019'

BENGALI = '\u0986\u09ae\u09bf \u09ac\u09be\u0982\u09b2\u09be\u09af\u09bc \u09ac\u09b2\u09a4\u09c7 \u09aa\u09be\u09b0\u09bf\u0964 '
ANSWER = (
    '## Result\n\n'
    'The first paragraph is spoken. It has two sentences.\n\n'
    '- First bullet\n'
    '- Second bullet\n\n'
    '| Name | Value |\n|---|---|\n| alpha | 1 |\n| beta | 2 |\n\n'
    '```python\nprint("secret code line")\n```\n\n'
    'The last paragraph closes the answer.\n'
)
LONG = (BENGALI * 40) + '\U0001f600\U0001f680' * 30 + ' End.'

HITS = {'answers': []}


class Mock:
    def __init__(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        hits = HITS

        class H(BaseHTTPRequestHandler):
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
                body = json.loads(self.rfile.read(n) or b'{}')
                text = body.get('messages', [{}])[-1].get('content') or ''
                if isinstance(text, list):
                    text = ' '.join(p.get('text', '') for p in text if isinstance(p, dict))
                hits['answers'].append(text)
                out = ANSWER if 'long' not in text else LONG
                ch = [{'choices': [{'index': 0, 'delta': {'reasoning_content': 'Let me think in private. '}, 'finish_reason': None}]}]
                for line in out.split('\n'):
                    ch.append({'choices': [{'index': 0, 'delta': {'content': line + '\n'}, 'finish_reason': None}]})
                ch.append({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]})
                ch.append({'choices': [], 'usage': {'prompt_tokens': 9, 'completion_tokens': 9}})
                self._s(200, ''.join('data: ' + json.dumps(c) + '\n\n' for c in ch) + 'data: [DONE]\n\n', 'text/event-stream')

        self.srv = ThreadingHTTPServer(('127.0.0.1', 4019), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()


FAKE = r"""
window.__tts = { speaks: [], stops: 0, delay: 25, failOn: '', voices: [
  { id: 'en-us-1', name: 'English United States', lang: 'en-US', local: true },
  { id: 'bn-in-1', name: 'Bengali India', lang: 'bn-IN', local: true }
] };
window.__k1Tts = {
  voices: async () => ({ available: !window.__tts.noEngine, engine: 'fake', voices: window.__tts.noEngine ? [] : window.__tts.voices }),
  speak: (text, opts) => new Promise((res, rej) => {
    if (window.__tts.noEngine) { rej(new Error('No speech engine')); return; }
    window.__tts.speaks.push({ text: String(text), opts: opts || {} });
    setTimeout(() => {
      if (window.__tts.failOn && String(text).indexOf(window.__tts.failOn) >= 0) { rej(new Error('The voice could not read this text.')); return; }
      res();
    }, window.__tts.delay);
  }),
  stop: async () => { window.__tts.stops++; },
};
"""

PASS = []
FAIL = []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def boot(pg):
    pg.evaluate("""async (oai) => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
      await A.saveProviders([{id:'po',name:'Mock',type:'openai',baseUrl:oai}]);
      await A.saveModels([{id:'mo',providerId:'po',apiModel:'mock-a',label:'mock-a'}]);
      localStorage.setItem('sec:apikey:po','k'); await A.saveSettings({defaultModel:'mo'}); await D.kvSet('setupSkipped',true); }""", BASE)
    pg.reload()
    pg.wait_for_timeout(700)


def send(pg, text):
    pg.fill('#input', text)
    pg.click('#sendBtn')
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=30000)
    pg.wait_for_timeout(350)


def speaks(pg):
    return pg.evaluate('window.__tts.speaks.map(s => s.text)')


def open_settings(pg):
    for _ in range(3):
        if pg.locator('#drawer.open').count() == 0:
            pg.click('#menuBtn')
            pg.wait_for_timeout(350)
        if pg.locator('#drawer.open').count() > 0 and pg.locator('#dSettings').is_visible():
            pg.click('#dSettings')
            pg.wait_for_selector('#setTts', timeout=5000)
            return
    raise AssertionError('could not open settings')


def close_sheet(pg):
    if pg.locator('#sheet:not(.hidden)').count():
        pg.click('#sheetClose')
        pg.wait_for_timeout(300)


def main():
    Mock()
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 380, 'height': 780})
        ctx.add_init_script(FAKE)
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        boot(pg)

        st = pg.evaluate("(async () => { const A = await import('./js/agent.js'); return A.getSettings(); })()")
        ok('master is off by default', st.get('ttsOn') is False, st.get('ttsOn'))
        ok('auto-read is off by default', st.get('ttsAuto') is False, st.get('ttsAuto'))

        send(pg, 'first answer')
        ok('no speaker button while Read Aloud is off', pg.locator('#messages [data-act=tts-play]').count() == 0)
        ok('nothing is spoken while off', speaks(pg) == [], speaks(pg))

        # master on through the settings UI
        open_settings(pg)
        pg.locator('#setTts .btn', has_text='On').click()
        pg.wait_for_timeout(400)
        ok('body gets the tts-on class', pg.evaluate("document.body.classList.contains('tts-on')"))
        ok('speaker appears on existing answers', pg.locator('#messages [data-act=tts-play]').count() == 1)
        ok('turning it on does not start reading', speaks(pg) == [], speaks(pg))
        hint = pg.inner_text('#ttsVoiceHint')
        ok('installed Bengali voice is accepted', 'Bengali' not in hint or 'No Bengali' not in hint, hint)
        voices = pg.evaluate("[...document.querySelectorAll('#setTtsVoice option')].map(o => o.value)")
        ok('voice list offers automatic plus installed voices', len(voices) == 3, voices)
        close_sheet(pg)

        # manual playback (slow enough that the controls stay visible)
        pg.evaluate("window.__tts.delay = 300")
        pg.locator('#messages [data-act=tts-play]').first.click()
        pg.wait_for_timeout(1200)
        s = speaks(pg)
        ok('manual playback speaks the answer', len(s) >= 1, s)
        ok('speech starts with the first paragraph', s and s[0].startswith('Result') or (s and 'first paragraph' in s[0]), s[:2])
        ok('code fence is never spoken', not any('secret code line' in x for x in s), s)
        ok('thinking text is never spoken', not any('Let me think' in x for x in s), s)
        ok('bullets are spoken as sentences', any('First bullet' in x for x in s), s)
        ok('token counts are never spoken', not any(' in ' in x and 'out' in x for x in s), s)
        ok('pause control is visible while playing', pg.locator('#messages [data-act=tts-pause]').count() == 1)

        n0 = len(s)
        pg.locator('#messages [data-act=tts-pause]').first.click()
        pg.wait_for_timeout(200)
        ok('pause stops the engine', pg.evaluate('window.__tts.stops') >= 1, pg.evaluate('window.__tts.stops'))
        ok('pause shows resume', pg.locator('#messages [data-act=tts-resume]').count() == 1)
        pg.wait_for_timeout(300)
        n1 = len(speaks(pg))
        pg.locator('#messages [data-act=tts-resume]').first.click()
        pg.wait_for_timeout(400)
        n2 = len(speaks(pg))
        ok('resume continues instead of restarting', n2 > n1 and speaks(pg)[n1] != speaks(pg)[0], [n1, n2])
        pg.locator('#messages [data-act=tts-stop]').first.click()
        pg.wait_for_timeout(200)
        ok('stop ends playback', pg.locator('#messages [data-act=tts-stop]').count() == 0)
        ok('stop returns the speaker button', pg.locator('#messages [data-act=tts-play]').count() == 1)

        # one complete pass, at test speed, proves the whole structure is spoken
        pg.evaluate("window.__tts.delay = 10")
        mark = len(speaks(pg))
        pg.locator('#messages [data-act=tts-play]').first.click()
        pg.wait_for_function("(n) => window.__tts.speaks.length >= n + 6", arg=mark, timeout=20000)
        pg.wait_for_timeout(400)
        full = speaks(pg)[mark:]
        ok('table rows are read header by header', any('Name: alpha' in x for x in full), full)
        ok('the closing paragraph is read', any('closes the answer' in x for x in full), full)
        ok('the last chunk is not dropped', full and 'closes the answer' in full[-1], full[-2:])
        pg.evaluate("(async () => (await import('./js/tts.js')).reader.stop())()")
        pg.wait_for_timeout(150)

        # rapid switching between messages must not overlap
        pg.evaluate("window.__tts.delay = 200")
        send(pg, 'second answer')
        buttons = pg.locator('#messages [data-act=tts-play]')
        ok('both answers can be read', buttons.count() == 2, buttons.count())
        buttons.nth(0).click()
        pg.wait_for_timeout(120)
        stops0 = pg.evaluate('window.__tts.stops')
        buttons.nth(1).click()
        pg.wait_for_timeout(250)
        ok('switching cancels the previous playback', pg.evaluate('window.__tts.stops') > stops0)
        pg.locator('#messages [data-act=tts-stop]').first.click()
        pg.wait_for_timeout(150)

        # auto-read
        pg.evaluate("window.__tts.delay = 30")
        open_settings(pg)
        pg.locator('#setTtsAuto .btn', has_text='On').click()
        pg.wait_for_timeout(250)
        pg.click('#sheetClose'); pg.wait_for_timeout(250)
        base = len(speaks(pg))
        send(pg, 'third answer')
        pg.wait_for_timeout(1200)
        auto = speaks(pg)[base:]
        ok('auto-read speaks a newly finished answer once', len(auto) >= 1, auto)
        ok('auto-read starts at the beginning', auto and auto[0].startswith('Result'), auto[:1])
        n = len(speaks(pg))
        pg.wait_for_timeout(2500)
        ok('auto-read never repeats by itself', len(speaks(pg)) == n, [n, len(speaks(pg))])
        pg.set_viewport_size({'width': 780, 'height': 380})
        pg.wait_for_timeout(600)
        ok('rotation does not replay speech', len(speaks(pg)) == n)
        pg.reload(); pg.wait_for_timeout(900)
        ok('reopening the app does not replay speech', speaks(pg) == [], speaks(pg))
        pg.set_viewport_size({'width': 380, 'height': 780})
        pg.wait_for_timeout(300)

        # manual playback is never interrupted by auto-read
        pg.evaluate("window.__tts.delay = 1200")
        pg.locator('#messages [data-act=tts-play]').first.click()
        pg.wait_for_timeout(300)
        m = len(speaks(pg))
        send(pg, 'fourth answer')
        ok('the user is still listening', pg.evaluate("(async () => (await import('./js/tts.js')).reader.busy)()"))
        ok('auto-read waits while the user is listening', len(speaks(pg)) == m, [m, len(speaks(pg))])
        pg.evaluate("(async () => (await import('./js/tts.js')).reader.stop())()")
        pg.wait_for_timeout(200)

        # failure: a voice that cannot read the text
        pg.evaluate("window.__tts.delay = 20")
        pg.evaluate("window.__tts.failOn = 'The first paragraph'")
        pg.locator('#messages [data-act=tts-play]').first.click()
        pg.wait_for_timeout(600)
        ok('a speech error is reported', pg.locator('#toast').count() > 0 or pg.locator('.toast').count() > 0)
        ok('a failed playback leaves no stuck controls', pg.locator('#messages [data-act=tts-stop]').count() == 0)
        ok('the speaker button comes back after a failure', pg.locator('#messages [data-act=tts-play]').count() >= 1)
        pg.evaluate("window.__tts.failOn = ''")

        # no engine at all
        pg.evaluate("window.__tts.noEngine = true")
        open_settings(pg)
        close_sheet(pg)
        pg.evaluate("window.__tts.noEngine = false")

        # missing Bengali voice hint
        pg.evaluate("window.__tts.voices = [{ id: 'en-us-1', name: 'English', lang: 'en-US', local: true }]")
        open_settings(pg)
        pg.wait_for_timeout(400)
        hint2 = pg.inner_text('#ttsVoiceHint')
        ok('missing Bengali voice is explained', 'Bengali' in hint2, hint2)
        close_sheet(pg)

        # master off stops everything immediately
        pg.locator('#messages [data-act=tts-play]').first.click()
        pg.wait_for_timeout(120)
        open_settings(pg)
        stops_before = pg.evaluate('window.__tts.stops')
        pg.locator('#setTts .btn', has_text='Off').click()
        pg.wait_for_timeout(400)
        ok('turning it off stops playback at once', pg.evaluate('window.__tts.stops') > stops_before)
        ok('speaker buttons disappear when off', pg.locator('#messages [data-act=tts-play]').count() == 0)
        close_sheet(pg)

        # unit: chunking, Unicode safety, structure
        unit = pg.evaluate("""async () => {
          const T = await import('./js/tts.js');
          const long = %s;
          const chunks = T.chunkText(long);
          const lone = chunks.some((c) => /[\\uD800-\\uDBFF]$/.test(c) || /^[\\uDC00-\\uDFFF]/.test(c));
          const parts = T.speechParts('## Head\\n\\nBody text.\\n\\n- item one\\n  - nested item\\n\\n```js\\ncode()\\n```\\n\\n| A | B |\\n|---|---|\\n| 1 | 2 |\\n');
          return { max: Math.max(...chunks.map((c) => c.length)), lone: lone, n: chunks.length,
                   kinds: parts.map((p) => p.text ? p.text : ('table:' + p.table.rows.length)) };
        }""" % json.dumps(LONG))
        ok('long text is split under the limit', unit['max'] <= 300, unit['max'])
        ok('no emoji is cut in half', not unit['lone'], unit['lone'])
        ok('headings, paragraphs, lists and tables are structured', unit['kinds'] == ['Head', 'Body text.', 'item one', 'nested item', 'table:1'], unit['kinds'])

        ok('no page errors during the run', not errs, errs)
        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    if FAIL:
        print('FAILED:', FAIL)
        raise SystemExit(1)


main()
