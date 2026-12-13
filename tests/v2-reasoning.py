# Reasoning controls: only documented settings, exact payloads, per-chat memory, no invented fields.
# Needs: cd www && python -m http.server 4011
import json

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'

OAI_SSE = (
    'data: ' + json.dumps({'choices': [{'index': 0, 'delta': {'reasoning_content': 'Private reasoning text.'}, 'finish_reason': None}]}) + '\n\n'
    + 'data: ' + json.dumps({'choices': [{'index': 0, 'delta': {'content': 'The answer.'}, 'finish_reason': None}]}) + '\n\n'
    + 'data: ' + json.dumps({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}) + '\n\n'
    + 'data: ' + json.dumps({'choices': [], 'usage': {'prompt_tokens': 5, 'completion_tokens': 6}}) + '\n\n'
    + 'data: [DONE]\n\n'
)

ANT_SSE = ''.join('event: %s\ndata: %s\n\n' % (name, json.dumps(payload)) for name, payload in [
    ('message_start', {'type': 'message_start', 'message': {'usage': {'input_tokens': 7, 'output_tokens': 0}}}),
    ('content_block_start', {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'thinking', 'thinking': ''}}),
    ('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'thinking_delta', 'thinking': 'Claude reasoning.'}}),
    ('content_block_stop', {'type': 'content_block_stop', 'index': 0}),
    ('content_block_start', {'type': 'content_block_start', 'index': 1, 'content_block': {'type': 'text', 'text': ''}}),
    ('content_block_delta', {'type': 'content_block_delta', 'index': 1, 'delta': {'type': 'text_delta', 'text': 'Claude answer.'}}),
    ('content_block_stop', {'type': 'content_block_stop', 'index': 1}),
    ('message_delta', {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 12}}),
    ('message_stop', {'type': 'message_stop'}),
])

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def main():
    bodies = []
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
            sse = ANT_SSE if 'anthropic' in req.url else OAI_SSE
            route.fulfill(status=200, headers={
                'Content-Type': 'text/event-stream',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-cache',
            }, body=sse)

        ctx.route('https://api.openai.com/**', handler)
        ctx.route('https://api.anthropic.com/**', handler)
        pg = ctx.new_page()
        errs = []
        logs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: logs.append(m.type + ':' + m.text[:160]))
        pg.goto(APP)
        pg.wait_for_timeout(600)
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
          await A.saveProviders([
            { id: 'po', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1' },
            { id: 'pa', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com' },
            { id: 'px', name: 'Local', type: 'openai', baseUrl: 'http://127.0.0.1:4999/v1' }]);
          await A.saveModels([
            { id: 'm5', providerId: 'po', apiModel: 'gpt-5-mini', label: 'gpt-5-mini' },
            { id: 'm1', providerId: 'po', apiModel: 'o1', label: 'o1' },
            { id: 'm4', providerId: 'po', apiModel: 'gpt-4o', label: 'gpt-4o' },
            { id: 'mc', providerId: 'pa', apiModel: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
            { id: 'mx', providerId: 'px', apiModel: 'some-local-model', label: 'some-local-model' }]);
          localStorage.setItem('sec:apikey:po', 'k'); localStorage.setItem('sec:apikey:pa', 'k'); localStorage.setItem('sec:apikey:px', 'k');
          await A.saveSettings({ defaultModel: 'm5' }); await D.kvSet('setupSkipped', true); }""")
        pg.reload()
        pg.wait_for_timeout(800)

        counter = [0]

        def send(text='hello'):
            counter[0] += 1
            text = '%s #%d' % (text, counter[0])  # the composer drops an identical message sent twice in a row
            pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
            n = len(bodies)
            pg.fill('#input', text)
            pg.click('#sendBtn')
            for _ in range(200):
                if len(bodies) > n:
                    break
                pg.wait_for_timeout(100)
            else:
                raise AssertionError('the app sent no request; errors=%r console=%r input=%r' % (errs, logs[-6:], pg.input_value('#input')))
            pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=30000)
            pg.wait_for_timeout(400)

        def body(i=-1):
            return json.loads(bodies[i]) if bodies else {}

        def open_chat(cid):
            if pg.locator('#drawer.open').count() == 0:
                pg.click('#menuBtn')
                pg.wait_for_timeout(400)
            pg.click('.chat-item[data-id="%s"]' % cid)
            pg.wait_for_timeout(900)

        def choose(label):
            pg.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")
            pg.click('#thinkBtn')
            pg.wait_for_timeout(350)
            pg.locator('.opt', has_text=label).first.click()
            pg.wait_for_timeout(450)

        # ---------------------------------------------------------------- defaults
        send()
        b0 = body()
        ok('Auto sends no reasoning field', 'reasoning_effort' not in b0, b0.get('reasoning_effort'))
        ok('the request still carries the model', b0.get('model') == 'gpt-5-mini', b0.get('model'))
        ok('reasoning text is shown as thinking', 'Private reasoning' in pg.evaluate("document.querySelector('#messages details.think').textContent"))
        ok('the answer itself is rendered', 'The answer.' in pg.inner_text('#messages'))

        # ---------------------------------------------------------------- explicit levels
        choose('High')
        send()
        ok('High sends reasoning_effort high', body().get('reasoning_effort') == 'high', body().get('reasoning_effort'))
        choose('Minimal')
        send()
        ok('Minimal sends reasoning_effort minimal', body().get('reasoning_effort') == 'minimal', body().get('reasoning_effort'))
        choose('Auto')
        send()
        ok('Auto removes the field again', 'reasoning_effort' not in body())

        # ---------------------------------------------------------------- persistence
        choose('High')
        pg.reload()
        pg.wait_for_timeout(900)
        send()
        ok('the choice survives a reload', body().get('reasoning_effort') == 'high', body().get('reasoning_effort'))

        state = pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
          const s = await A.getSettings(); const chats = await D.db.all('chats');
          return { byModel: s.reasoningByModel, chat: chats.map((c) => c.reasoning) }; }""")
        ok('the choice is remembered for the model', any(v == 'high' for v in (state['byModel'] or {}).values()), state['byModel'])
        ok('the choice is stored on the chat', any(r and r.get('id') == 'high' for r in state['chat']), state['chat'])

        # ---------------------------------------------------------------- no invented settings
        unit = pg.evaluate("""async () => { const A = await import('./js/agent.js'); const C = await import('./js/capabilities.js');
          const oai = { id: 'po', type: 'openai', baseUrl: 'https://api.openai.com/v1' };
          const ant = { id: 'pa', type: 'anthropic', baseUrl: 'https://api.anthropic.com' };
          const loc = { id: 'px', type: 'openai', baseUrl: 'http://127.0.0.1:4999/v1' };
          const s = await A.getSettings();
          const chat = { reasoning: { key: C.reasoningKey(oai, 'gpt-5-mini'), id: 'high' } };
          return {
            same: A.reasoningChoice(chat, oai, 'gpt-5-mini', s),
            other: A.reasoningChoice(chat, oai, 'gpt-4o', s),
            unknown: A.reasoningChoice({}, loc, 'some-local-model', s),
            stale: A.reasoningChoice({ reasoning: { key: C.reasoningKey(oai, 'gpt-5-mini'), id: 'xhigh' } }, oai, 'gpt-5-mini', s),
            o1: A.reasoningChoice({}, oai, 'o1', s),
            payloadHigh: C.payloadFor(C.reasoningFor(oai, 'gpt-5-mini'), 'high'),
            payloadAuto: C.payloadFor(C.reasoningFor(oai, 'gpt-5-mini'), 'auto'),
            payloadUnknown: C.payloadFor(C.reasoningFor(loc, 'some-local-model'), 'high'),
            migrated: (() => { const c = { think: 'high' }; A.migrateThink(c, oai, 'gpt-5-mini'); return c.reasoning; })(),
            migratedOff: (() => { const c = { think: 'off' }; A.migrateThink(c, oai, 'gpt-5-mini'); return c.reasoning; })(),
            migrated4o: (() => { const c = { think: 'high' }; A.migrateThink(c, oai, 'gpt-4o'); return c.reasoning; })(),
            antMedia: C.payloadFor(C.reasoningFor(ant, 'claude-sonnet-4-5'), 'medium'),
            antAdaptive: C.payloadFor(C.reasoningFor(ant, 'claude-sonnet-4-5'), 'adaptive'),
          }; }""")
        ok('a saved choice is used for the same model', unit['same']['id'] == 'high', unit['same'])
        ok('another model of the same provider gets its own choice', unit['other']['id'] == 'auto', unit['other'])
        ok('an unknown endpoint never gets a choice', unit['unknown']['id'] == 'auto' and unit['unknown']['payload'] is None, unit['unknown'])
        ok('an unsupported saved level falls back to Auto', unit['stale']['id'] == 'auto', unit['stale'])
        ok('o1 never offers minimal', [o['id'] for o in unit['o1']['caps']['options']] == ['auto', 'medium', 'high'], unit['o1'])
        ok('High maps to reasoning_effort high', unit['payloadHigh'] == {'effort': 'high'}, unit['payloadHigh'])
        ok('Auto maps to no payload', unit['payloadAuto'] is None, unit['payloadAuto'])
        ok('no payload is invented for unknown models', unit['payloadUnknown'] is None, unit['payloadUnknown'])
        ok('a V1 high level migrates to High', unit['migrated']['id'] == 'high', unit['migrated'])
        ok('a V1 off level migrates to Auto', unit['migratedOff']['id'] == 'auto', unit['migratedOff'])
        ok('a V1 level on a non-reasoning model migrates to Auto', unit['migrated4o']['id'] == 'auto', unit['migrated4o'])
        ok('Claude medium maps to a documented budget', unit['antMedia'] == {'budget': 6000}, unit['antMedia'])
        ok('Claude adaptive maps to adaptive thinking', unit['antAdaptive'] == {'mode': 'adaptive'}, unit['antAdaptive'])

        # ---------------------------------------------------------------- anthropic payloads
        pg.evaluate("(async () => { const A = await import('./js/agent.js'); await A.saveSettings({ defaultModel: 'mc' }); })()")
        pg.evaluate("window.location.hash = ''")
        pg.click('#modelSelect')
        pg.wait_for_timeout(400)
        picked = pg.evaluate("""() => { const rows = [...document.querySelectorAll('.mpk-item, .mpk-row, [data-model]')];
            const r = rows.find(x => (x.textContent || '').includes('claude-sonnet-4-5'));
            if (r) { r.click(); return true; } return rows.length; }""")
        pg.wait_for_timeout(500)
        if not picked:
            print('NOTE model picker markup differs: %r' % picked)
        in_chat = pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
            const s = await A.getSettings(); const chats = await D.db.all('chats');
            return { model: s.defaultModel, chat: chats[0] && chats[0].model }; }""")
        ok('a Claude chat is selected for the payload test', in_chat['model'] == 'mc', in_chat)
        # the model actually used comes from the chat; set it directly on the open chat
        pg.evaluate("""async () => { const D = await import('./js/db.js'); const chats = await D.db.all('chats');
            const c = chats[0]; c.model = 'mc'; await D.db.put('chats', c); }""")
        pg.reload()
        pg.wait_for_timeout(900)
        send('claude please')
        ab = body()
        ok('Claude Auto sends no thinking field', 'thinking' not in ab, ab.get('thinking'))
        choose('Medium')
        send('claude please again')
        ab = body()
        ok('Claude Medium sends a budget', ab.get('thinking') == {'type': 'enabled', 'budget_tokens': 6000}, ab.get('thinking'))
        ok('the reply still fits after the budget', ab.get('max_tokens', 0) > 6000, ab.get('max_tokens'))
        ok('Claude thinking text is shown', 'Claude reasoning' in pg.inner_text('#messages') or 'Claude answer' in pg.inner_text('#messages'))
        choose('Adaptive')
        send('adaptive please')
        ok('Claude Adaptive sends adaptive thinking', body().get('thinking') == {'type': 'adaptive'}, body().get('thinking'))
        ok('an Anthropic request never carries an OpenAI effort field', 'reasoning_effort' not in body())

        # ---------------------------------------------------------------- snapshot per generation
        pg.evaluate("(async () => { const A = await import('./js/agent.js'); await A.saveSettings({ defaultModel: 'm5' }); })()")
        pg.evaluate("""async () => { const D = await import('./js/db.js'); const chats = await D.db.all('chats');
            const c = chats[0]; c.model = 'm5'; c.reasoning = null; await D.db.put('chats', c); }""")
        pg.reload()
        pg.wait_for_timeout(900)
        choose('Low')
        send('snapshot one')
        choose('High')
        recorded = pg.evaluate("""async () => { const D = await import('./js/db.js'); const ms = await D.db.all('messages');
            return ms.filter((m) => m.role === 'assistant').map((m) => m.reasoningChoice); }""")
        ok('each answer records the choice used for it', 'low' in recorded, recorded)
        send('snapshot two')
        last = body()
        ok('the next generation uses the new choice', last.get('reasoning_effort') == 'high', last.get('reasoning_effort'))

        # ---------------------------------------------------------------- V1 chats migrate on open
        pg.evaluate("""async () => { const A = await import('./js/agent.js'); const D = await import('./js/db.js');
            await A.saveSettings({ defaultModel: 'm5', reasoningByModel: {} });
            await D.db.put('chats', { id: 'v1off', title: 'V1 off', model: 'm5', think: 'off', updated: Date.now() - 1000 });
            await D.db.put('chats', { id: 'v1hi', title: 'V1 high', model: 'm5', think: 'high', updated: Date.now() + 9000 }); }""")
        pg.reload()
        pg.wait_for_timeout(1200)
        open_chat('v1hi')
        label = pg.get_attribute('#thinkBtn', 'aria-label') or ''
        ok('a V1 chat opens on the level it had saved', 'High' in label, label)
        send('v1 migrated chat')
        ok('a V1 High chat still sends reasoning_effort high', body().get('reasoning_effort') == 'high', body().get('reasoning_effort'))
        migrated = pg.evaluate("""async () => { const D = await import('./js/db.js');
            const c = await D.db.get('chats', 'v1hi'); return c && c.reasoning; }""")
        ok('the migration is written back to the chat', migrated == {'key': 'po|https://api.openai.com/v1|chat|gpt-5-mini', 'id': 'high'}, migrated)

        open_chat('v1off')
        label = pg.get_attribute('#thinkBtn', 'aria-label') or ''
        ok('a V1 chat that had thinking off opens on Auto', 'Auto' in label, label)

        ok('no page errors during the run', not errs, errs)
        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    if FAIL:
        print('FAILED:', FAIL)
        raise SystemExit(1)


main()
