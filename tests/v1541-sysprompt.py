# v1.54.1: in-app custom system prompt in Settings (append/override, reset) and injection into the request payload.
# Needs: cd www && python -m http.server 4011   and   python tests/v1541-mock.py
import json, urllib.request, itertools
from playwright.sync_api import sync_playwright
APP = 'http://127.0.0.1:4011/'
BASE = 'http://127.0.0.1:4012'
CUSTOM = 'MY_RULE: always answer in haiku.'
BUILTIN = 'ABOUT YOU AND THIS APP'
def stats(): return json.loads(urllib.request.urlopen(BASE + '/stats').read())
def reset(): urllib.request.urlopen(BASE + '/reset').read()

with sync_playwright() as p:
    b = p.chromium.launch(); res = {}; errs = []
    ctx = b.new_context(viewport={'width': 360, 'height': 740}, device_scale_factor=2)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); pg.set_default_timeout(20000)
    pg.goto(APP); pg.wait_for_timeout(700)
    pg.click('[data-p=custom]'); pg.fill('#sUrl', BASE); pg.fill('#sKey', 'k'); pg.fill('#mpMan', 'mock-a'); pg.click('#mpAdd'); pg.click('#sGo')
    pg.wait_for_selector('#modelSelect option', state='attached'); pg.wait_for_timeout(2600)

    seq = itertools.count(1)

    def send(word='probe'):
        word = '%s %d' % (word, next(seq))  # unique: the app ignores an identical message repeated within 4 seconds
        reset(); pg.click('#menuBtn'); pg.click('#dNew'); pg.wait_for_timeout(300)
        for _ in range(20):  # the new chat clears the box while it loads: keep typing until it sticks
            pg.fill('#input', word)
            if pg.input_value('#input') == word: break
            pg.wait_for_timeout(150)
        assert pg.input_value('#input') == word, 'could not type into the message box'
        pg.click('#sendBtn')
        for _ in range(80):
            if stats(): break
            pg.wait_for_timeout(250)
        pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=30000)
        pg.wait_for_timeout(300)
        h = stats()
        assert h, 'no request reached the mock provider'
        return h

    def settings():
        pg.click('#menuBtn'); pg.click('#dSettings'); pg.wait_for_selector('#setSysPrompt')

    def close(): pg.click('#sheetClose'); pg.wait_for_timeout(250)

    h = send(); res['default: built-in prompt sent'] = BUILTIN in h[0]['sys']
    res['default: no custom text'] = CUSTOM not in h[0]['sys']

    settings()
    res['ui: textarea'] = pg.locator('#setSysPrompt').count() == 1
    res['ui: two mode buttons'] = pg.locator('#setSysMode .btn').count() == 2
    res['ui: reset button'] = pg.locator('#setSysReset').count() == 1 and pg.locator('#setSysReset').is_visible()
    res['ui: default mode append'] = pg.get_attribute('#setSysMode .btn.on', 'data-v') == 'append'
    pg.fill('#setSysPrompt', CUSTOM); pg.dispatch_event('#setSysPrompt', 'change'); pg.wait_for_timeout(400)
    res['save: stored text'] = pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>s.customSystemPrompt)") == CUSTOM
    close()

    pg.reload(); pg.wait_for_timeout(1200); settings()
    res['persist: text after reload'] = pg.input_value('#setSysPrompt') == CUSTOM
    res['persist: append still on'] = pg.get_attribute('#setSysMode .btn.on', 'data-v') == 'append'
    close()

    h = send(); res['append: custom appended at the end'] = h[0]['sys'].rstrip().endswith(CUSTOM) and BUILTIN in h[0]['sys']

    settings()
    pg.click('#setSysMode .btn[data-v=override]'); pg.wait_for_timeout(400)
    res['save: mode stored'] = pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>s.customSystemPromptMode)") == 'override'
    close()
    h = send(); res['override: prompt replaced'] = h[0]['sys'].strip() == CUSTOM
    res['override: built-in gone'] = BUILTIN not in h[0]['sys']

    pg.reload(); pg.wait_for_timeout(1200); settings()
    res['persist: override after reload'] = pg.get_attribute('#setSysMode .btn.on', 'data-v') == 'override'
    pg.click('#setTheme .btn[data-v=dark]'); pg.wait_for_timeout(300)
    res['dark: fields visible'] = pg.locator('#setSysPrompt').is_visible() and pg.locator('#setSysReset').is_visible()
    pg.screenshot(path='shots/v1541-dark.png')
    pg.click('#setTheme .btn[data-v=light]'); pg.wait_for_timeout(300)
    res['light: fields visible'] = pg.locator('#setSysPrompt').is_visible() and pg.locator('#setSysReset').is_visible()
    pg.screenshot(path='shots/v1541-light.png')
    pg.click('#setTheme .btn[data-v=system]'); pg.wait_for_timeout(200)

    pg.click('#setSysReset'); pg.wait_for_timeout(500)
    res['reset: textarea cleared'] = pg.input_value('#setSysPrompt') == ''
    res['reset: mode back to append'] = pg.get_attribute('#setSysMode .btn.on', 'data-v') == 'append'
    res['reset: stored empty'] = pg.evaluate("import('./js/agent.js').then(m=>m.getSettings()).then(s=>s.customSystemPrompt)") == ''
    close()
    h = send(); res['reset: built-in prompt again'] = BUILTIN in h[0]['sys'] and CUSTOM not in h[0]['sys']

    print(*[f'{k} => {v}' for k, v in res.items()], sep='\n')
    ok = all(res.values()) and not errs
    print('PASS' if ok else 'FAIL', errs); b.close(); assert ok



