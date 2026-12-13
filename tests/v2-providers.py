# MartLLM and ExperientialLabs: presets exist, no reasoning value is invented for them,
# and a user-configured profile is honoured once the user sets it.
# Needs: cd www && python -m http.server 4011
import json

from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:4011/'

PASS, FAIL = [], []


def ok(name, cond, extra=''):
    (PASS if cond else FAIL).append(name)
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  <<< ' + str(extra)))


def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={'width': 380, 'height': 780})
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(APP)
        pg.wait_for_timeout(900)

        presets = pg.evaluate("""async () => {
          const P = await import('./js/providers.js');
          const pick = (k) => P.PRESETS.find((x) => x.key === k) || null;
          const m = pick('martllm'), e = pick('experientiallabs');
          return {
            keys: P.PRESETS.map((x) => x.key),
            martllm: m && { name: m.name, base: m.baseUrl, type: m.type, models: m.models },
            exp: e && { name: e.name, base: e.baseUrl, type: e.type, models: e.models },
          };
        }""")
        ok('MartLLM is a preset', presets['martllm'] is not None, presets['keys'])
        ok('MartLLM points at its own endpoint', presets['martllm']['base'] == 'https://api.martllm.com/v1', presets['martllm'])
        ok('MartLLM speaks the [OI] chat protocol', presets['martllm']['type'] == 'openai', presets['martllm'])
        ok('ExperientialLabs is a preset', presets['exp'] is not None, presets['keys'])
        ok('ExperientialLabs points at its own endpoint',
           presets['exp']['base'] == 'https://api.experientiallabs.ai/v1', presets['exp'])
        ok('ExperientialLabs speaks the [OI] chat protocol', presets['exp']['type'] == 'openai', presets['exp'])

        caps = pg.evaluate("""async () => {
          const C = await import('./js/capabilities.js');
          const mk = (base) => ({ id: 'x', name: 'X', type: 'openai', baseUrl: base });
          const mart = mk('https://api.martllm.com/v1');
          const exp = mk('https://api.experientiallabs.ai/v1');
          const mrec = C.reasoningFor(mart, 'deepseek/deepseek-v4.1-flash');
          const erec = C.reasoningFor(exp, 'gpt-6.3-astra:free');
          return {
            mart: { control: mrec.control, ids: (mrec.options || []).map((o) => o.id), payload: C.payloadFor(mrec, 'high') },
            exp: { control: erec.control, ids: (erec.options || []).map((o) => o.id), payload: C.payloadFor(erec, 'high') },
            expSuggested: (() => {
              const s = C.suggestedProfileFor(exp, 'gpt-6.3-astra:free');
              return s && { label: s.label, kind: s.profile.kind, ids: s.profile.values.map((v) => v.id), def: s.profile.default };
            })(),
            expSuggestedOther: C.suggestedProfileFor(exp, 'some-other-model'),
            martSuggested: C.suggestedProfileFor(mart, 'deepseek/deepseek-v4.1-flash'),
          };
        }""")

        ok('MartLLM sends no invented reasoning value',
           caps['mart']['control'] == 'unknown' and caps['mart']['payload'] is None, caps['mart'])
        ok('MartLLM still offers a usable Auto choice', caps['mart']['ids'] == ['auto'], caps['mart'])
        ok('ExperientialLabs sends no invented reasoning value',
           caps['exp']['control'] == 'unknown' and caps['exp']['payload'] is None, caps['exp'])

        sug = caps['expSuggested'] or {}
        ok('ExperientialLabs has a suggested profile for its advertised model',
           sug.get('kind') == 'effort', caps['expSuggested'])
        ok('the suggested profile lists the five documented levels',
           sug.get('ids') == ['low', 'medium', 'high', 'xhigh', 'max'], sug)
        ok('the suggested profile defaults to Medium', sug.get('def') == 'medium', sug)
        ok('the suggested profile is not applied to other models', caps['expSuggestedOther'] is None, caps['expSuggestedOther'])
        ok('MartLLM gets no suggested profile (values are not documented)', caps['martSuggested'] is None, caps['martSuggested'])

        # A profile the user configures is honoured, and only then is a value serialized.
        prof = pg.evaluate("""async () => {
          const C = await import('./js/capabilities.js');
          const exp = { id: 'x', name: 'X', type: 'openai', baseUrl: 'https://api.experientiallabs.ai/v1' };
          const key = C.reasoningKey(exp, 'gpt-6.3-astra:free');
          const profiles = { [key]: { kind: 'effort', values: [
            { id: 'low', label: 'Low', value: 'low' },
            { id: 'medium', label: 'Medium', value: 'medium' },
            { id: 'high', label: 'High', value: 'high' }], default: 'medium' } };
          const rec = C.reasoningFor(exp, 'gpt-6.3-astra:free', { profiles });
          return {
            control: rec.control,
            ids: (rec.options || []).map((o) => o.id),
            payload: C.payloadFor(rec, 'high'),
            wire: C.serializeReasoning(rec.protocol || 'chat', C.payloadFor(rec, 'high')),
          };
        }""")
        ok('a user profile makes the route configurable', prof['control'] == 'configurable', prof)
        ok('the user profile offers exactly the configured levels',
           prof['ids'] == ['auto', 'low', 'medium', 'high'], prof['ids'])
        ok('the chosen level serializes to reasoning_effort',
           prof['payload'] == {'effort': 'high'} and prof['wire'] == {'reasoning_effort': 'high'}, prof)

        ok('no page errors', not errors, errors)

        b.close()

    print('\n%d passed, %d failed' % (len(PASS), len(FAIL)))
    raise SystemExit(1 if FAIL else 0)


main()