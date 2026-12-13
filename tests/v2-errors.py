# Typed failures: a refused reasoning level, a refused key, a rate limit and a missing Android bridge
# must each read differently, and a refused level must never be silently retried without it.
# Needs: cd www && python -m http.server 4011
import json

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def main():
    bodies = []
    plan = []  # queue of (status, payload) the fake provider should answer with

    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 380, 'height': 780})

        def handler(route):
            req = route.request
            if req.method == 'OPTIONS':
                route.fulfill(status=204, headers={
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': '*',
                    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
                })
                return
            bodies.append(req.post_data)
            status, payload = plan.pop(0) if plan else (400, {'error': {'message': 'unexpected'}})
            if status == 200 and isinstance(payload, str):
                route.fulfill(status=200, headers={'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache'}, body=payload)
            else:
                route.fulfill(status=status, headers={'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'}, body=json.dumps(payload))

        ctx.route('https://api.openai.com/**', handler)
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
          await A.saveProviders([{ id: 'po', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1' }]);
          await A.saveModels([{ id: 'm5', providerId: 'po', apiModel: 'gpt-5-mini', label: 'gpt-5-mini' }]);
          localStorage.setItem('sec:apikey:po', 'k');
          await A.saveSettings({ defaultModel: 'm5' }); await D.kvSet('setupSkipped', true); }""")
        pg.reload()
        pg.wait_for_timeout(800)

        counter = [0]

        def send():
            counter[0] += 1
            pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
            n = len(bodies)
            pg.fill('#input', 'hello #%d' % counter[0])
            pg.click('#sendBtn')
            for _ in range(300):
                if len(bodies) > n:
                    break
                pg.wait_for_timeout(100)
            else:
                raise AssertionError('the app sent no request; errors=%r' % (errs[:3],))
            pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=60000)
            pg.wait_for_timeout(600)

        def note():
            n = pg.locator('#messages .note.err').last
            return (n.get_attribute('data-err'), n.inner_text()) if n.count() else ('', '')

        # ---------------------------------------------------------------- a refused level is its own case
        pg.click('#thinkBtn')
        pg.wait_for_timeout(350)
        pg.locator('.opt', has_text='High').first.click()
        pg.wait_for_timeout(400)
        before = len(bodies)
        plan.append((400, {'error': {'message': "Unsupported value: 'reasoning_effort' does not support 'high' with this model"}}))
        send()
        kind, text = note()
        ok('a refused effort is reported as a refused level', kind == 'reasoning-rejected', (kind, text))
        ok('the note says what to do about it', 'Thinking' in text and 'Auto' in text, text)
        ok('it is not confused with a key problem', 'key' not in text.lower(), text)
        ok('the refused turn is not retried without the user asking', len(bodies) - before == 1, len(bodies) - before)
        ok('the reply is saved with its error kind', pg.evaluate("""async () => { const D = await import('./js/db.js');
          const m = (await D.db.all('messages')).filter((x) => x.role === 'assistant' && x.status === 'error');
          return m.length ? m[m.length - 1].error.kind : ''; }""") == 'reasoning-rejected')

        # the guess that was just refused must not be reused for the next turn
        pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
        plan.append((200, 'data: ' + json.dumps({'choices': [{'index': 0, 'delta': {'content': 'fine'}}]}) + '\n\ndata: [DONE]\n\n'))
        send()
        ok('the route keeps working after a refusal', 'fine' in pg.inner_text('#messages'), pg.inner_text('#messages')[-200:])

        # ---------------------------------------------------------------- a refused key
        pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
        plan.append((401, {'error': {'message': 'Incorrect API key provided'}}))
        send()
        kind, text = note()
        ok('a refused key is reported as a key problem', kind == 'auth', (kind, text))
        ok('it points at Settings, not at Thinking', 'Settings' in text and 'Thinking' not in text, text)
        ok('the HTTP status is shown', '401' in text, text)

        # ---------------------------------------------------------------- no credit
        pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
        plan.append((402, {'error': {'message': 'You exceeded your current quota, please check your plan and billing details'}}))
        send()
        kind, text = note()
        ok('no credit reads as no credit', kind == 'quota', (kind, text))

        # ---------------------------------------------------------------- a server fault
        pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
        plan.extend([(503, {'error': {'message': 'busy'}})] * 3)
        send()
        kind, text = note()
        ok('a provider fault is not blamed on the user', kind == 'server', (kind, text))

        # ---------------------------------------------------------------- classification unit checks
        unit = pg.evaluate("""async () => { const P = await import('./js/providers.js'); const N = await import('./js/native.js');
          const mk = (m, s) => { const e = new Error(m); if (s) e.status = s; return e; };
          const ab = new Error('aborted'); ab.name = 'AbortError';
          return {
            plugin: P.errorKind(new Error('"K1Native" plugin is not implemented on android')),
            bridge: N.bridgeMsg(new Error('"K1Native" plugin is not implemented on android')),
            aborted: P.errorKind(ab),
            net: P.errorKind(mk('Failed to fetch')),
            notFound: P.errorKind(mk('nope', 404)),
            unknown: P.errorKind(mk('something odd')),
            missing: P.errorKind(null),
          }; }""")
        ok('a build without the bridge is typed as such', unit['plugin'] == 'native-plugin', unit['plugin'])
        ok('its message names the bridge and where to look',
           'K1Native' in unit['bridge'] and 'Diagnostics' in unit['bridge'], unit['bridge'])
        ok('a user stop is typed as cancelled', unit['aborted'] == 'cancelled', unit['aborted'])
        ok('a dropped connection is typed as network', unit['net'] == 'network', unit['net'])
        ok('404 is typed as not found', unit['notFound'] == 'not-found', unit['notFound'])
        ok('an unknown failure stays unknown', unit['unknown'] == 'unknown', unit['unknown'])
        ok('a missing error does not throw', unit['missing'] == 'unknown', unit['missing'])

        ok('no page errors during the run', not errs, errs[:3])

        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    raise SystemExit(1 if FAIL else 0)


if __name__ == '__main__':
    main()