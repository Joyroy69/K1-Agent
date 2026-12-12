# Settings > About: identity, the update checker against GitHub, and the licenses page.
# Needs: cd www && python -m http.server 4011
import json
import os

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
REPO_URL = 'https://github.com/joyroy69/K1-Agent'
SHOTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'shots')

FAILS = []


def check(name, cond, detail=''):
    if cond:
        print('PASS', name)
    else:
        print('FAIL', name, detail)
        FAILS.append(name)


def release(tag, apk=True):
    assets = [{'name': 'K1-release.apk', 'browser_download_url': REPO_URL + '/releases/download/' + tag + '/K1-release.apk', 'size': 5242880}] if apk else []
    return {'tag_name': tag, 'html_url': REPO_URL + '/releases/tag/' + tag, 'body': 'notes', 'assets': assets}


def serve(ctx, state):
    """Answer api.github.com according to state['mode']; 'hang' never answers."""
    def h(route):
        m = state['mode']
        if m == 'hang':
            return  # leave the request pending: proves the timeout
        if m == 'newer':
            body = json.dumps(release('v9.9.9'))
        elif m == 'same':
            body = json.dumps(release('v2.0.0'))
        elif m == '404':
            route.fulfill(status=404, headers={'access-control-allow-origin': '*'}, body='{}')
            return
        else:
            route.abort()
            return
        route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=body)
    ctx.route('https://api.github.com/**', h)


def open_about(pg):
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#licBtn')
    pg.evaluate("document.querySelector('#licBtn').scrollIntoView()")


def wait_state(pg, text, timeout=8000):
    pg.wait_for_function("(t) => document.querySelector('#updState').textContent.includes(t)", arg=text, timeout=timeout)


def clear_cache(pg):
    """Forget the last answer, so opening About really asks GitHub again."""
    pg.evaluate("""async () => { const D = await import('./js/db.js');
      await D.kvSet('updLast', null); await D.kvSet('updFail', 0); }""")


with sync_playwright() as p:
    b = p.chromium.launch()
    for mode in ('light', 'dark'):
        ctx = b.new_context(viewport={'width': 360, 'height': 740}, device_scale_factor=2, color_scheme=mode)
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        state = {'mode': 'newer'}
        serve(ctx, state)
        pg.goto(APP)
        pg.wait_for_timeout(500)
        pg.click('#sSkip')
        pg.wait_for_selector('#topFolderBtn')
        open_about(pg)
        wait_state(pg, 'available')

        app_ver = pg.evaluate("(async () => (await import('./js/config.js')).APP_VERSION)()")
        body = pg.inner_text('.sheet-body')
        check(mode + ': About shows the installed version', app_ver in body, app_ver)
        check(mode + ': developer name shown', 'Joyanto Roy Chowdhury' in body)
        check(mode + ': source link points at the repo', pg.get_attribute('#srcBtn', 'href') == REPO_URL,
              pg.get_attribute('#srcBtn', 'href'))
        check(mode + ': update state names the latest release', '9.9.9' in pg.inner_text('#updState'))
        href = pg.get_attribute('#updBox a', 'href') or ''
        check(mode + ': download link is the APK asset', href.endswith('/K1-release.apk'), href)
        check(mode + ': download link is not the release page', '/releases/tag/' not in href, href)
        check(mode + ': no manual button while a newer version is offered', pg.locator('#updGo').count() == 0)
        pg.evaluate("document.querySelector('#updBox').scrollIntoView()")
        pg.screenshot(path=os.path.join(SHOTS, 'about-' + mode + '.png'))

        # licenses page and back
        pg.evaluate('window.scrollTo(0,0)')
        pg.click('#licBtn')
        pg.wait_for_selector('text=Eclipse JGit')
        lic = pg.inner_text('.sheet-body')
        check(mode + ': licenses list K1 and the bundled libraries', 'K1 License' in lic and 'SIL OFL' in lic)
        pg.screenshot(path=os.path.join(SHOTS, 'lic-' + mode + '.png'))
        pg.click('#sheetBack')
        pg.wait_for_selector('#licBtn')

        # up to date: the manual button is there and runs a real check
        state['mode'] = 'same'
        pg.click('#sheetClose')
        clear_cache(pg)
        open_about(pg)
        wait_state(pg, 'Up to date')
        check(mode + ': same version reads Up to date', pg.inner_text('#updState').strip() == 'Up to date')
        check(mode + ': manual check button offered', pg.locator('#updGo').count() == 1)
        pg.click('#updGo')
        wait_state(pg, 'Up to date')
        check(mode + ': manual check completes and stays Up to date', pg.inner_text('#updState').strip() == 'Up to date')

        # no releases at all
        state['mode'] = '404'
        pg.click('#sheetClose')
        clear_cache(pg)
        open_about(pg)
        wait_state(pg, 'No releases yet')
        check(mode + ': empty repository reads No releases yet', pg.inner_text('#updState').strip() == 'No releases yet')
        check(mode + ': manual check still offered', pg.locator('#updGo').count() == 1)

        # offline
        state['mode'] = 'offline'
        pg.click('#sheetClose')
        clear_cache(pg)
        open_about(pg)
        wait_state(pg, 'No connection')
        check(mode + ': offline reads No connection', pg.inner_text('#updState').strip() == 'No connection')
        check(mode + ': offline offers Try again', 'Try again' in pg.inner_text('#updBox'))

        check(mode + ': no page errors', not errs, errs)
        ctx.close()

    # unit level: version compare, error mapping and the timeout
    pg = b.new_context().new_page()
    pg.goto(APP)
    pg.wait_for_timeout(300)
    r = pg.evaluate("""async () => {
      const U = await import('./js/update.js');
      const none = await U.checkUpdate('1.0.0', async () => ({ status: 404, ok: false }));
      const offline = await U.checkUpdate('1.0.0', async () => { throw new Error('x'); });
      const limited = await U.checkUpdate('1.0.0', async () => ({ status: 403, ok: false }));
      const bad = await U.checkUpdate('1.0.0', async () => ({ status: 500, ok: false }));
      const slow = await U.checkUpdate('1.0.0', (u, o) => new Promise((res, rej) => {
        o.signal.addEventListener('abort', () => rej(new Error('aborted')));
      }), null, 120);
      return [U.isNewer('1.38.0','1.37.0'), U.isNewer('1.37.0','1.37.0'), U.isNewer('1.10.0','1.9.9'),
              U.isNewer('1.9.9','1.10.0'), U.isNewer('x','1.0.0'), U.parseVer('v2.0.1'),
              U.isNewer('2.0.0','1.55.0'), U.isNewer('2.0.0','2.0.0'), U.isNewer('2.0.1','2.0.0'),
              none.none, offline.error, limited.limited, bad.error, slow.error, U.REPO];
    }""")
    print('unit:', r)
    check('unit: 1.38.0 > 1.37.0', r[0] is True)
    check('unit: equal versions are not newer', r[1] is False)
    check('unit: 1.10.0 > 1.9.9', r[2] is True)
    check('unit: 1.9.9 < 1.10.0', r[3] is False)
    check('unit: unreadable version is never newer', r[4] is False)
    check('unit: parseVer reads the tag', r[5] == [2, 0, 1])
    check('unit: V2 2.0.0 is newer than the V1 line', r[6] is True)
    check('unit: V2 does not see itself as newer', r[7] is False)
    check('unit: 2.0.1 is newer than 2.0.0', r[8] is True)
    check('unit: 404 means no releases', r[9] is True)
    check('unit: network failure says No connection', r[10] == 'No connection')
    check('unit: rate limit is reported as limited', r[11] is True)
    check('unit: other statuses are reported', r[12] == 'GitHub answered 500', r[12])
    check('unit: a hung request times out instead of hanging', r[13] == 'No connection', r[13])
    check('unit: the checker targets this repository', r[14] == 'joyroy69/K1-Agent')
    b.close()

print('\nRESULT', 'PASS' if not FAILS else 'FAIL %s' % FAILS)
raise SystemExit(0 if not FAILS else 1)
