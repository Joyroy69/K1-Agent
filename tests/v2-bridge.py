# Settings > About > Diagnostics must tell the truth about the native bridge.
#
# The JS proxy for a Capacitor plugin exists even when the plugin was never registered in the running
# activity, so `registerPlugin('K1Native')` alone proves nothing. The app asks the native side with a
# harmless `ping`; these checks run both answers in a real browser.
#
# Needs: playwright with chromium. Starts its own server on port 4022.
import json
import os
import shutil
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 4022
FAILS = []


def check(name, cond, detail=''):
    if cond:
        print('PASS', name)
    else:
        print('FAIL', name, detail)
        FAILS.append(name)


# A stand-in for the Capacitor runtime. `mode` decides what the native side answers.
STUB = """
window.Capacitor = (function () {
  const mode = '%s';
  const ok = { ok: true, package: 'com.joyanto.k1agent.beta', version: '2.0.0-beta.2', sdk: 33,
               git: true, remote: true, tts: true };
  const notImplemented = () => { throw new Error('"K1Native" plugin is not implemented on android'); };
  const plugin = new Proxy({}, {
    get(_t, name) {
      if (name === 'then') return undefined;
      if (name === 'addListener') return async () => ({ remove: async () => {} });
      if (name === 'ping') return async () => { if (mode === 'broken') notImplemented(); return ok; };
      return async () => { if (mode === 'broken') notImplemented(); return {}; };
    },
  });
  return {
    version: '8.0.0',
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    registerPlugin: () => plugin,
  };
})();
"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def _stub_route(body):
    return lambda route, *_: route.fulfill(status=200, content_type='application/javascript', body=body)


web = tempfile.mkdtemp(prefix='k1-bridge-')
server = None
try:
    shutil.copytree(os.path.join(ROOT, 'www'), os.path.join(web, 'www'))
    handler = lambda *a, **k: Quiet(*a, directory=os.path.join(web, 'www'), **k)
    server = ThreadingHTTPServer(('127.0.0.1', PORT), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        b = p.chromium.launch()
        for mode, expected, native_row in (('ok', 'Ready', 'Available'), ('broken', 'Unavailable', 'Missing')):
            ctx = b.new_context(viewport={'width': 360, 'height': 780})
            # vendor/capacitor.js is what defines window.Capacitor, so it is replaced wholesale.
            # Playwright calls the handler as (route, request); the body is closed over per mode.
            ctx.route('**/vendor/capacitor.js', _stub_route(STUB % mode))
            pg = ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.goto('http://127.0.0.1:%d/' % PORT, wait_until='domcontentloaded', timeout=60000)
            pg.wait_for_timeout(600)
            fatal = pg.query_selector('#fatal')
            fatal_text = (fatal.inner_text() if fatal else '') or ''
            check(mode + ': no startup error', 'display: block' not in (pg.get_attribute('#fatal', 'style') or ''),
                  fatal_text[:300])
            if mode == 'broken':
                check('broken: toast warns about the bridge',
                      'cannot reach its Android bridge' in (pg.text_content('#toast') or ''))
                check('broken: toast points at diagnostics', 'About > Diagnostics' in (pg.text_content('#toast') or ''))
                # the warning stays until dismissed (error toasts do not fade), and it covers the skip button
                pg.click('#toast', force=True)
                pg.wait_for_function("!document.querySelector('#toast').classList.contains('show')", timeout=10000)
            pg.click('#sSkip')
            pg.wait_for_selector('#topFolderBtn')
            pg.click('#menuBtn')
            pg.click('#dSettings')
            pg.wait_for_selector('#brState')
            pg.wait_for_timeout(500)

            row = (pg.text_content('#brState') or '').strip()
            check(mode + ': About shows the bridge state', row == expected, row)

            pg.click('#brBtn')
            pg.wait_for_selector('#sheetTitle')
            body = pg.inner_text('#sheetBody') or ''
            check(mode + ': diagnostics names the plugin', 'K1Native' in body, body[:200])
            check(mode + ': diagnostics reports the plugin', native_row in body, body[:300])
            check(mode + ': diagnostics shows the build', '2.0.0' in body, body[:200])
            if mode == 'broken':
                check('broken: diagnostics says what to do', 'reinstall' in body.lower(), body[:300])
            else:
                check('ok: diagnostics has no error note', 'cannot reach its Android bridge' not in body, body[:300])
            check(mode + ': no script errors', not errs, errs)
            ctx.close()
        b.close()
finally:
    if server:
        server.shutdown()
    shutil.rmtree(web, ignore_errors=True)

print('\nRESULT', 'PASS' if not FAILS else 'FAIL %s' % FAILS)
raise SystemExit(0 if not FAILS else 1)
