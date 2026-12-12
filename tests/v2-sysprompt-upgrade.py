# V1 -> V2 upgrade of the custom system prompt, and its independence from the V2 features.
# Seeds a settings record exactly as 1.55.0 saved it (no V2 keys at all), then checks that the
# prompt still reaches every adapter, survives model switches, thinking changes and Read Aloud,
# and that the older `instructions` key is still folded into it.
# Needs: cd www && python -m http.server 4011
import json

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}

MARKER = 'K1-V1-PROMPT-9a41\nYou are Nova. Always answer in one line.\nSignature: N\xe9va \u2014 \u09ac\u09be\u0982\u09b2\u09be'
LEGACY = 'K1-LEGACY-INSTR-3c02: keep this line too.'

# Exactly the settings object 1.55.0 wrote: note the absence of streamMode, ttsOn, reasoningByModel,
# thinkVisible, thinkAutoCollapse, thinkDuration, thinkSpeed.
V1_SETTINGS = {
    'theme': 'dark', 'mode': 'balanced', 'maxSteps': 20, 'autoApply': False, 'autoDefault': False,
    'maxOut': 32000, 'autoLearn': True, 'defaultModel': 'mo', 'defaultThink': 'off', 'termux': False,
    'gitTokenTermux': True, 'protectSecrets': True, 'outsideAsk': 'server', 'quietToasts': True,
    'imageProvider': '', 'imageModel': '', 'customSystemPrompt': MARKER, 'customSystemPromptMode': 'append',
}

REQ = {'oai': [], 'ant': []}
PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def oai_sse(text='The answer.'):
    ch = [{'choices': [{'index': 0, 'delta': {'reasoning_content': 'Private reasoning. '}, 'finish_reason': None}]},
          {'choices': [{'index': 0, 'delta': {'content': text}, 'finish_reason': None}]},
          {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]},
          {'choices': [], 'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}]
    return ''.join('data: ' + json.dumps(c) + '\n\n' for c in ch) + 'data: [DONE]\n\n'


def ant_sse(text='The answer.'):
    ev = [{'type': 'message_start', 'message': {'usage': {'input_tokens': 10, 'output_tokens': 1}}},
          {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}},
          {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': text}},
          {'type': 'content_block_stop', 'index': 0},
          {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 5}},
          {'type': 'message_stop'}]
    return ''.join('data: ' + json.dumps(e) + '\n\n' for e in ev)


def sys_text(body):
    s = body.get('system')
    if isinstance(s, list):
        return '\n'.join(str(b.get('text', '')) for b in s if isinstance(b, dict))
    if s:
        return str(s)
    return '\n'.join(str(m.get('content') or '') for m in body.get('messages', []) if m.get('role') == 'system')


FAKE_TTS = r"""
window.__tts = { speaks: [] };
window.__k1Tts = {
  voices: async () => ({ available: true, engine: 'fake', voices: [{ id: 'en-1', name: 'English', lang: 'en-US', local: true }] }),
  speak: (text) => { window.__tts.speaks.push(String(text)); return Promise.resolve(); },
  stop: async () => {},
};
"""


def send(pg, text):
    pg.fill('#input', text)
    pg.click('#sendBtn')
    pg.wait_for_function("document.querySelector('#stopBtn').classList.contains('hidden')", timeout=40000)
    pg.wait_for_timeout(350)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 360, 'height': 760})
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.set_default_timeout(25000)
    pg.add_init_script(FAKE_TTS)

    def oai(route):
        if route.request.method == 'OPTIONS':
            return route.fulfill(status=204, headers=CORS)
        REQ['oai'].append(json.loads(route.request.post_data or '{}'))
        route.fulfill(status=200, headers=dict(CORS, **{'content-type': 'text/event-stream'}), body=oai_sse())

    def ant(route):
        if route.request.method == 'OPTIONS':
            return route.fulfill(status=204, headers=CORS)
        REQ['ant'].append(json.loads(route.request.post_data or '{}'))
        route.fulfill(status=200, headers=dict(CORS, **{'content-type': 'text/event-stream'}), body=ant_sse())

    ctx.route('https://api.openai.com/**', oai)
    ctx.route('https://api.anthropic.com/**', ant)

    pg.goto(APP)
    pg.wait_for_timeout(600)
    pg.evaluate("""async ([v1]) => {
      const A = await import('./js/agent.js'); const D = await import('./js/db.js');
      await A.saveProviders([
        { id: 'po', name: '[OI]', type: 'openai', baseUrl: 'https://api.openai.com/v1' },
        { id: 'pa', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com' },
      ]);
      await A.saveModels([
        { id: 'mo', providerId: 'po', apiModel: 'gpt-5.1', label: 'gpt-5.1' },
        { id: 'mo2', providerId: 'po', apiModel: 'gpt-4o', label: 'gpt-4o' },
        { id: 'ma', providerId: 'pa', apiModel: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
      ]);
      localStorage.setItem('sec:apikey:po', 'k'); localStorage.setItem('sec:apikey:pa', 'k');
      await D.kvSet('settings', v1);
      await D.kvSet('setupSkipped', true);
    }""", [V1_SETTINGS])
    pg.reload()
    pg.wait_for_timeout(1000)

    # ---------------------------------------------------------------- upgrade keeps the prompt
    st = pg.evaluate("import('./js/agent.js').then(m => m.getSettings())")
    ok('upgrade: the saved V1 prompt is still there', st.get('customSystemPrompt') == MARKER, st.get('customSystemPrompt'))
    ok('upgrade: the append/override mode is kept', st.get('customSystemPromptMode') == 'append')
    ok('upgrade: V2 defaults are filled in around it', st.get('streamMode') == 'smooth' and st.get('ttsOn') is False)
    pg.click('#menuBtn')
    pg.click('#dSettings')
    pg.wait_for_selector('#setSysPrompt')
    ok('upgrade: the settings box shows the same text', pg.input_value('#setSysPrompt') == MARKER)
    pg.click('#sheetClose')
    pg.wait_for_timeout(250)

    REQ['oai'].clear()
    send(pg, 'after the upgrade')
    body = REQ['oai'][-1]
    txt = sys_text(body)
    ok('upgrade: the prompt reaches the [OI] request', 'K1-V1-PROMPT-9a41' in txt)
    ok('upgrade: exactly one copy', txt.count('K1-V1-PROMPT-9a41') == 1)
    ok('upgrade: the built-in prompt is still in front', txt.index('LANGUAGE AND LENGTH') < txt.index('K1-V1-PROMPT-9a41'))
    ok('upgrade: agent tool instructions survive', 'read_file' in txt and 'make_file' in txt)
    ok('upgrade: the tool list is still sent', bool(body.get('tools')), len(body.get('tools') or []))
    ok('upgrade: the model sees the prompt, the user does not', 'K1-V1-PROMPT-9a41' not in pg.inner_text('#messages'))

    # ---------------------------------------------------------------- model switch keeps it
    REQ['oai'].clear()
    pg.select_option('#modelSelect', 'mo2')
    pg.wait_for_timeout(500)
    send(pg, 'other model')
    txt2 = sys_text(REQ['oai'][-1])
    ok('model switch: the prompt is still sent', txt2.count('K1-V1-PROMPT-9a41') == 1)
    ok('model switch: the stored prompt is untouched',
       pg.evaluate("import('./js/agent.js').then(m => m.getSettings()).then(s => s.customSystemPrompt)") == MARKER)
    pg.select_option('#modelSelect', 'mo')
    pg.wait_for_timeout(400)

    # ---------------------------------------------------------------- thinking does not override it
    REQ['oai'].clear()
    pg.click('#thinkBtn')
    pg.wait_for_timeout(350)
    pg.locator('.opt', has_text='High').first.click()
    pg.wait_for_timeout(400)
    send(pg, 'think hard')
    b3 = REQ['oai'][-1]
    ok('thinking: High still sends reasoning_effort', b3.get('reasoning_effort') == 'high', b3.get('reasoning_effort'))
    ok('thinking: the prompt is unchanged and sent once', sys_text(b3).count('K1-V1-PROMPT-9a41') == 1)
    ok('thinking: the prompt text is identical to before', sys_text(b3) == txt, 'prompt changed with the thinking level')

    # ---------------------------------------------------------------- Anthropic adapter
    REQ['ant'].clear()
    pg.select_option('#modelSelect', 'ma')
    pg.wait_for_timeout(500)
    send(pg, 'anthropic turn')
    ab = REQ['ant'][-1]
    ast = sys_text(ab)
    ok('anthropic: system is a text block list', isinstance(ab.get('system'), list))
    ok('anthropic: the prompt is sent once', ast.count('K1-V1-PROMPT-9a41') == 1)
    ok('anthropic: the built-in prompt is kept', 'LANGUAGE AND LENGTH' in ast)
    ok('anthropic: tools are still sent', bool(ab.get('tools')))
    pg.select_option('#modelSelect', 'mo')
    pg.wait_for_timeout(400)

    # ---------------------------------------------------------------- Read Aloud never reads the prompt
    pg.evaluate("import('./js/agent.js').then(m => m.saveSettings({ ttsOn: true }))")
    pg.wait_for_timeout(400)
    pg.reload()
    pg.wait_for_timeout(900)
    ok('read aloud: a speaker button is offered on answers', pg.locator('#messages [data-act=tts-play]').count() >= 1)
    pg.locator('#messages [data-act=tts-play]').last.click()
    pg.wait_for_timeout(1200)
    spoken = ' '.join(pg.evaluate('window.__tts.speaks'))
    ok('read aloud: the answer is spoken', 'The answer.' in spoken, spoken[:120])
    ok('read aloud: the custom prompt is never spoken', 'K1-V1-PROMPT-9a41' not in spoken and 'Nova' not in spoken, spoken[:200])
    ok('read aloud: the built-in prompt is never spoken', 'LANGUAGE AND LENGTH' not in spoken)
    ok('read aloud: the thinking text is never spoken', 'Private reasoning' not in spoken)

    # ---------------------------------------------------------------- the older `instructions` key
    pg.evaluate("""async ([legacy]) => { const D = await import('./js/db.js'); const A = await import('./js/agent.js');
      const s = await A.getSettings(); delete s.customSystemPrompt; delete s.customSystemPromptMode;
      s.instructions = legacy; await D.kvSet('settings', s); }""", [LEGACY])
    pg.reload()
    pg.wait_for_timeout(900)
    st2 = pg.evaluate("import('./js/agent.js').then(m => m.getSettings())")
    ok('legacy: `instructions` is folded into the prompt', st2.get('customSystemPrompt') == LEGACY, st2.get('customSystemPrompt'))
    ok('legacy: the old key is dropped after the move', 'instructions' not in st2)
    REQ['oai'].clear()
    send(pg, 'legacy prompt')
    ok('legacy: the folded text reaches the request', 'K1-LEGACY-INSTR-3c02' in sys_text(REQ['oai'][-1]))

    # ---------------------------------------------------------------- disabling removes it
    pg.evaluate("import('./js/agent.js').then(m => m.saveSettings({ customSystemPrompt: '' }))")
    pg.wait_for_timeout(300)
    REQ['oai'].clear()
    send(pg, 'prompt off')
    off = sys_text(REQ['oai'][-1])
    ok('disabled: the custom text is gone', 'K1-LEGACY-INSTR-3c02' not in off)
    ok('disabled: the built-in prompt is still there', 'LANGUAGE AND LENGTH' in off)

    ok('no page errors', not errs, errs)
    b.close()

print('\nRESULT %d passed, %d failed' % (len(PASS), len(FAIL)))
if FAIL:
    print('FAILED:', FAIL)
raise SystemExit(0 if not FAIL else 1)
