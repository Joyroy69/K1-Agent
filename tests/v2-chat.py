# Chat surface: Markdown structure, tables, typography, thinking controls, streaming, actions.
# Needs: cd www && python -m http.server 4011   (this file starts its own mock on 4022)
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4022'

TABLE = (
    '| Rank | Ingredient | Concentration | Effectiveness | Typical initial results |\n'
    '|---|---|:---:|---:|---|\n'
    '| 1 | Triple-combination prescription cream | Prescription | Very high | 4-8 weeks |\n'
    '| 2 | Hydroquinone | 2-4% | Very high | 4-8 weeks |\n'
    '| 3 | Thiamidol | Proprietary formulations | High | 4-12 weeks |\n'
    '| 4 | Vitamin C | 10-20% | Moderate | 8-16 weeks |\n'
    '| 5 | | Empty cell | Low | |\n'
)

BODY = (
    '## Comparison\n\n'
    'A paragraph with **bold**, *italic*, ~~struck~~, `inline code` and a [link](https://example.com).\n'
    'A second line of the same paragraph.\n\n'
    + TABLE + '\n'
    '### Details\n\n'
    '- first\n'
    '  - nested one\n'
    '  - nested two\n'
    '- second\n\n'
    '1. step one\n'
    '2. step two\n\n'
    '- [x] done item\n'
    '- [ ] open item\n\n'
    '> a quote line\n\n'
    '```python\nprint("<b>not html</b>")\n```\n\n'
    '<script>window.__pwned = 1</script>\n'
)


class Mock(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    slow = False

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
        last = body.get('messages', [{}])[-1].get('content') or ''
        if isinstance(last, list):
            last = ' '.join(p.get('text', '') for p in last if isinstance(p, dict))
        slow = 'slow' in last

        chunks = []
        if slow:
            for i in range(3):
                chunks.append(({'choices': [{'index': 0, 'delta': {'reasoning_content': 'Reasoning step %d. ' % i}, 'finish_reason': None}]}, 0.12))
            for line in BODY.split('\n'):
                chunks.append(({'choices': [{'index': 0, 'delta': {'content': line + '\n'}, 'finish_reason': None}]}, 0.05))
        else:
            chunks.append(({'choices': [{'index': 0, 'delta': {'reasoning_content': 'Quick thought.'}, 'finish_reason': None}]}, 0))
            chunks.append(({'choices': [{'index': 0, 'delta': {'content': BODY}, 'finish_reason': None}]}, 0))
        chunks.append(({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}, 0))
        chunks.append(({'choices': [], 'usage': {'prompt_tokens': 11, 'completion_tokens': 22}}, 0))

        if not slow:
            out = ''.join('data: ' + json.dumps(c) + '\n\n' for c, _ in chunks) + 'data: [DONE]\n\n'
            self._s(200, out, 'text/event-stream')
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        for c, wait in chunks:
            self.wfile.write(('data: ' + json.dumps(c) + '\n\n').encode())
            self.wfile.flush()
            if wait:
                time.sleep(wait)
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 4022), Mock).serve_forever, daemon=True).start()

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def send(pg, text):
    before = pg.locator('#messages .msg.assistant').count()
    pg.fill('#input', text)
    pg.click('#sendBtn')
    pg.wait_for_function('(n) => document.querySelectorAll("#messages .msg.assistant").length > n', arg=before, timeout=40000)
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
    pg.wait_for_timeout(400)


def open_settings(pg):
    for _ in range(3):
        if pg.locator('#drawer.open').count() == 0:
            pg.click('#menuBtn')
            pg.wait_for_timeout(300)
        if pg.locator('#drawer.open').count() and pg.locator('#dSettings').is_visible():
            pg.click('#dSettings')
            pg.wait_for_selector('#setThinkVis', timeout=5000)
            return
    raise AssertionError('settings did not open')


def close_sheet(pg):
    if pg.locator('#sheet:not(.hidden)').count():
        pg.click('#sheetClose')
        pg.wait_for_timeout(250)


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 360, 'height': 760})
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        pg.evaluate("""async (oai) => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
          await A.saveProviders([{id:'po',name:'Mock',type:'openai',baseUrl:oai}]);
          await A.saveModels([{id:'mo',providerId:'po',apiModel:'mock-a',label:'mock-a'}]);
          localStorage.setItem('sec:apikey:po','k'); await A.saveSettings({defaultModel:'mo'}); await D.kvSet('setupSkipped',true); }""", BASE)
        pg.reload()
        pg.wait_for_timeout(700)
        send(pg, 'show me the table')

        # ---------------------------------------------------------------- tables
        ok('the table renders as a table', pg.locator('#messages table').count() == 1)
        head = pg.evaluate("""() => [...document.querySelectorAll('#messages thead th')].map(th => {
            const r = th.getBoundingClientRect(); const cs = getComputedStyle(th);
            return { t: th.textContent, w: Math.round(r.width), h: Math.round(r.height), ws: cs.whiteSpace, fs: parseFloat(cs.fontSize) }; })""")
        ok('every header is on one line', all(h['h'] < 45 for h in head), head)
        ok('the narrow Rank header keeps its word whole', [h for h in head if h['t'] == 'Rank'][0]['w'] >= 48, head[0])
        ok('header text is not shrunk below the body size', all(h['fs'] >= 13 for h in head), head)
        ok('alignment markers are applied', pg.evaluate("""() => { const th = [...document.querySelectorAll('#messages th')];
            const c = th.find(x => x.textContent === 'Concentration'); const e = th.find(x => x.textContent === 'Effectiveness');
            return [c && getComputedStyle(c).textAlign, e && getComputedStyle(e).textAlign]; }""") == ['center', 'right'])
        ok('empty cells stay in the grid', pg.evaluate("document.querySelectorAll('#messages tbody tr').length") == 5)
        ok('a wide table scrolls inside its own box', pg.evaluate("""() => { const s = document.querySelector('#messages .tbl-scroll');
            return s && s.scrollWidth > s.clientWidth; }"""))
        ok('the page itself never scrolls sideways', pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
        ok('table action bar is present', pg.locator('#messages .tbl-bar').count() == 1)

        pg.locator('#messages [data-tcopy=md]').click()
        pg.wait_for_timeout(300)
        clip = pg.evaluate("navigator.clipboard.readText()")
        ok('Copy as Markdown gives a valid table', clip.startswith('| Rank | Ingredient |') and clip.count('\n') >= 5, clip[:80])
        pg.locator('#messages [data-tcopy=csv]').click()
        pg.wait_for_timeout(300)
        csv = pg.evaluate("navigator.clipboard.readText()")
        ok('Copy as CSV gives a header row and data', csv.split('\r\n')[0].startswith('Rank,Ingredient,') and len(csv.split('\r\n')) == 6, csv[:80])

        # ---------------------------------------------------------------- markdown
        ok('bold, italic and strike are rendered', pg.evaluate("""() => !!document.querySelector('#messages .body strong') &&
            !!document.querySelector('#messages .body em') && !!document.querySelector('#messages .body del')"""))
        ok('inline code is rendered', pg.locator('#messages .body code').count() >= 1)
        ok('links open safely', pg.evaluate("""() => { const a = document.querySelector('#messages .body a');
            return !!a && a.getAttribute('href') === 'https://example.com' && a.getAttribute('rel').includes('noopener'); }"""))
        ok('a paragraph keeps its line break', pg.evaluate("""() => [...document.querySelectorAll('#messages .body p')].some(p => p.innerHTML.includes('<br>'))"""))
        ok('nested lists nest', pg.locator('#messages .body li ul li').count() == 2)
        ok('ordered lists render', pg.locator('#messages .body ol li').count() == 2)
        ok('task lists show boxes', pg.locator('#messages .body ul.task .cb').count() == 2)
        ok('quotes render', pg.locator('#messages .body blockquote').count() == 1)
        ok('code fences keep the source', pg.inner_text('#messages .code code') == 'print("<b>not html</b>")')
        ok('model HTML is escaped, not executed', pg.evaluate("!window.__pwned && !document.querySelector('#messages script')"))
        ok('escaped angle brackets are visible as text', '<script>' in pg.inner_text('#messages .body'))

        # code copy keeps the original
        pg.locator('#messages [data-copy]').first.click()
        pg.wait_for_timeout(300)
        ok('code copy keeps the exact source', pg.evaluate("navigator.clipboard.readText()") == 'print("<b>not html</b>")')

        # ---------------------------------------------------------------- typography
        typo = pg.evaluate("""() => { const b = document.querySelector('#messages .body');
            const p = b.querySelector('p'); const h2 = b.querySelector('h3'); const ul = b.querySelector('ul');
            const cs = getComputedStyle(b); const ps = getComputedStyle(p);
            return { fs: parseFloat(cs.fontSize), lh: parseFloat(cs.lineHeight), mb: parseFloat(ps.marginBottom),
                     h: parseFloat(getComputedStyle(h2).fontSize), pad: parseFloat(getComputedStyle(ul).paddingLeft),
                     wb: cs.wordBreak }; }""")
        ok('body text is about 16 px', 15.5 <= typo['fs'] <= 16.5, typo)
        ok('line height is 23-26 px', 23 <= typo['lh'] <= 26, typo)
        ok('paragraph spacing is modest', 6 <= typo['mb'] <= 16, typo)
        ok('headings stay close to body size', typo['h'] <= typo['fs'] * 1.3, typo)
        ok('lists are indented consistently', 18 <= typo['pad'] <= 30, typo)
        ok('long words wrap without breaking every letter', typo['wb'] in ('normal', 'break-word'), typo)

        # ---------------------------------------------------------------- actions
        ok('answer actions are present', pg.locator('#messages .acts [data-act=copy]').count() == 1 and pg.locator('#messages .acts [data-act=regen]').count() == 1)
        ok('overflow actions exist', pg.locator('#messages .acts [data-act=more]').count() == 1)
        pg.locator('#messages [data-act=more]').click()
        pg.wait_for_timeout(300)
        items = pg.evaluate("[...document.querySelectorAll('#rowMenu button span')].map(x => x.textContent)")
        ok('overflow menu offers Details, Markdown, Share and Report', items == ['Details', 'Copy as Markdown', 'Share answer', 'Report this reply'], items)
        pg.keyboard.press('Escape')
        pg.evaluate("document.querySelector('#rowScrim') && document.querySelector('#rowScrim').click()")
        pg.wait_for_timeout(200)

        # ---------------------------------------------------------------- thinking UI
        ok('a completed answer folds its reasoning', pg.evaluate("(() => { const d = document.querySelector('#messages details.think'); return !!d && !d.open; })()"))
        ok('the completed row has a duration or a plain label', pg.evaluate("""() => { const s = document.querySelector('#messages details.think summary');
            return /Thought/.test(s.textContent); }"""))

        # Expanded keeps it open
        open_settings(pg)
        pg.locator('#setThinkVis .btn', has_text='Expanded').click()
        close_sheet(pg)
        pg.wait_for_timeout(300)
        ok('Expanded keeps reasoning open after the answer', pg.evaluate("(() => { const d = document.querySelector('#messages details.think'); return !!d && d.open; })()"))
        open_settings(pg)
        pg.locator('#setThinkVis .btn', has_text='Hidden').click()
        close_sheet(pg)
        pg.wait_for_timeout(300)
        ok('Hidden removes the reasoning card', pg.locator('#messages details.think').count() == 0 and pg.locator('#messages .thinkrow').count() == 0)
        open_settings(pg)
        pg.locator('#setThinkVis .btn', has_text='Auto').click()
        close_sheet(pg)
        pg.wait_for_timeout(300)

        # duration off
        open_settings(pg)
        pg.locator('#setThinkDur .btn', has_text='Off').click()
        close_sheet(pg)
        pg.wait_for_timeout(300)
        ok('timing can be turned off', 'for' not in pg.inner_text('#messages details.think summary').lower())
        open_settings(pg)
        pg.locator('#setThinkDur .btn', has_text='On').click()
        close_sheet(pg)
        pg.wait_for_timeout(250)

        # ---------------------------------------------------------------- thinking sheet
        pg.click('#thinkBtn')
        pg.wait_for_timeout(400)
        ok('the thinking sheet is a proper dialog', pg.get_attribute('#sheet', 'role') in ('dialog', 'alertdialog'))
        ok('unknown models show a provider-managed row', pg.locator('.opt').count() >= 1 and 'provider managed' in pg.inner_text('.think-head').lower())
        ok('the sheet explains the scope', 'this chat' in pg.inner_text('.th-scope'))
        ok('the sheet has a radiogroup', pg.locator('[role=radiogroup] .opt[role=radio]').count() >= 1)
        box = pg.evaluate("""() => { const s = document.querySelector('#sheet'); const r = s.getBoundingClientRect();
            return { h: r.height, vh: window.innerHeight, scroll: s.scrollHeight > s.clientHeight }; }""")
        ok('the sheet fits the screen and scrolls if needed', box['h'] <= box['vh'] + 1, box)
        pg.screenshot(path='shots/v2-think-sheet.png')
        close_sheet(pg)

        # known model capabilities through the real table
        caps = pg.evaluate("""async () => { const C = await import('./js/capabilities.js');
            const out = {};
            for (const m of ['gpt-5-mini', 'o4-mini', 'o1', 'gpt-4o', 'gemini-2.5-pro', 'claude-sonnet-4-5']) {
              const r = C.reasoningFor({ type: 'openai', baseUrl: 'https://api.openai.com/v1' }, m);
              out[m] = { ids: r.options.map(o => o.id), note: r.note.slice(0, 40) };
            }
            const anthropic = C.reasoningFor({ type: 'anthropic', baseUrl: 'https://api.anthropic.com' }, 'claude-sonnet-4-5');
            const oldClaude = C.reasoningFor({ type: 'anthropic', baseUrl: 'https://api.anthropic.com' }, 'claude-3-5-sonnet');
            const gemini = C.reasoningFor({ type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' }, 'gemini-2.5-pro');
            return { out: out, anthropic: anthropic.options.map(o => o.id), oldClaude: oldClaude.options.map(o => o.id), gemini: gemini.options.map(o => o.id) }; }""")
        ok('GPT-5 exposes the real effort levels', caps['out']['gpt-5-mini']['ids'] == ['auto', 'minimal', 'low', 'medium', 'high'], caps['out']['gpt-5-mini'])
        ok('o-series exposes its levels', caps['out']['o4-mini']['ids'] == ['auto', 'low', 'medium', 'high'], caps['out']['o4-mini'])
        ok('o1 only offers what the API accepts', caps['out']['o1']['ids'] == ['auto', 'medium', 'high'], caps['out']['o1'])
        ok('a model without the knob only gets Auto', caps['out']['gpt-4o']['ids'] == ['auto'], caps['out']['gpt-4o'])
        ok('Claude 4.5 offers adaptive thinking and budgets', caps['anthropic'] == ['auto', 'adaptive', 'low', 'medium', 'high'], caps['anthropic'])
        ok('older Claude gets budgets but no adaptive mode', caps['oldClaude'] == ['auto', 'low', 'medium', 'high'], caps['oldClaude'])
        ok('Gemini gets thinking levels', caps['gemini'] == ['auto', 'low', 'medium', 'high'], caps['gemini'])

        # ---------------------------------------------------------------- streaming
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); await A.saveSettings({ streamMode: 'smooth' }); }""")
        pg.fill('#input', 'slow answer please')
        pg.click('#sendBtn')
        pg.wait_for_timeout(900)
        mid = pg.evaluate("""() => { const b = [...document.querySelectorAll('#messages .body')].pop(); return b ? b.innerText.length : 0; }""")
        ok('smooth streaming shows partial text', 0 < mid < len(BODY) - 50, (mid, len(BODY)))
        ok('a Show full response button appears', pg.locator('#messages .showall').count() == 1)
        pg.locator('#messages .showall').click()
        pg.wait_for_timeout(250)
        ok('Show full response reveals the received text at once', pg.locator('#messages .showall').count() == 0)
        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
        pg.wait_for_timeout(500)
        final = pg.inner_text('#messages .body >> nth=-1')
        ok('the finished answer is complete', 'Details' in final and 'a quote line' in final and 'open item' in final, final[-80:])
        ok('no text is duplicated at the end', final.count('Comparison') == 1, final.count('Comparison'))

        ok('no page errors during the run', not errs, errs)
        pg.screenshot(path='shots/v2-chat.png')
        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    if FAIL:
        print('FAILED:', FAIL)
        raise SystemExit(1)


main()
