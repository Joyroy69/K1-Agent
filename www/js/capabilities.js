// Which reasoning controls a provider, endpoint and exact model actually accept, and how the
// choice is serialized into the request. Nothing here guesses from a model name alone: a family
// is only recognised when its host and id pattern are known, everything else is provider-managed.
//
// Sources (checked when this table was written):
//  - [OI] reasoning guide: reasoning_effort minimal | low | medium | high (gpt-5 family, o-series);
//    "none" disables reasoning on gpt-5.1 and later. gpt-4.x / 4o are not reasoning models.
//    https://platform.openai.com/docs/guides/reasoning
//  - Anthropic extended thinking: thinking.budget_tokens (min 1024) or adaptive thinking on
//    Opus 4.5 / Sonnet 4.5; thinking can be left out to turn it off.
//    https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking
//  - Gemini thinking: reasoning_effort low | medium | high on the [OI]-compatible endpoint,
//    thinkingBudget on the native API; 2.5 Pro cannot fully disable thinking.
//    https://ai.google.dev/gemini-api/docs/thinking
//  - DeepSeek reasoner always reasons and takes no effort parameter.
//    https://api-docs.deepseek.com/guides/reasoning_model
export const AUTO = 'auto';

const host = (p) => {
  try { return new URL(String((p && p.baseUrl) || '')).host.toLowerCase(); } catch (e) { return ''; }
};

/** A short, stable key for "this provider endpoint + this model". */
export const reasoningKey = (provider, apiModel) => (provider && provider.id ? provider.id : host(provider)) + '|' + String(apiModel || '');

const OPT = (id, label, hint, payload) => ({ id, label, hint, payload: payload || null });

const ANTHROPIC_BUDGETS = [
  OPT('low', 'Low', 'Short thinking, about 2k tokens of reasoning', { budget: 2048 }),
  OPT('medium', 'Medium', 'Balanced thinking for most tasks, about 6k tokens', { budget: 6000 }),
  OPT('high', 'High', 'Deep thinking for hard problems, about 16k tokens', { budget: 16000 }),
];

const OAI_EFFORTS = [
  OPT('minimal', 'Minimal', 'Shortest reasoning; cheapest and fastest', { effort: 'minimal' }),
  OPT('low', 'Low', 'Short thinking, small extra cost', { effort: 'low' }),
  OPT('medium', 'Medium', 'Balanced thinking for most tasks', { effort: 'medium' }),
  OPT('high', 'High', 'Deep thinking, costs more', { effort: 'high' }),
];

/**
 * Returns the controls that can be shown for this model.
 * { supported, mandatory, options, note, docs }
 * `options` always starts with Auto (send nothing, the provider decides).
 */
export function reasoningFor(provider, apiModel) {
  const model = String(apiModel || '').toLowerCase();
  const h = host(provider);
  const type = (provider && provider.type) || 'openai';
  const unknown = (why) => ({
    supported: false, mandatory: false, options: [OPT(AUTO, 'Auto', 'The provider decides; K1 sends no reasoning setting')],
    note: why, docs: '',
  });

  if (type === 'anthropic') {
    if (!/^claude/.test(model)) return unknown('This endpoint is not a Claude model, so K1 sends no reasoning setting.');
    // Adaptive thinking is documented for Opus 4.5 / Sonnet 4.5; older Claude versions take a token budget.
    const adaptive = /(opus|sonnet)-4[.-]?5|claude-(opus|sonnet)-4[.-]?5|opus-4[.-]?[6-9]/.test(model);
    const opts = [OPT(AUTO, 'Auto', 'The provider picks the thinking budget')];
    if (adaptive) opts.push(OPT('adaptive', 'Adaptive', 'The model decides how long to think for each step', { mode: 'adaptive' }));
    opts.push(...ANTHROPIC_BUDGETS); // Auto (send nothing) is how extended thinking stays off
    return {
      supported: true, mandatory: false, options: opts,
      note: adaptive ? 'Adaptive thinking is available on this model; the token levels set an explicit budget instead.' : 'Claude takes an explicit thinking budget on this model.',
      docs: 'https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking',
    };
  }

  if (h === 'api.openai.com') {
    if (/^(gpt-5\.1|gpt-5\.[2-9]|gpt-6)/.test(model)) {
      return {
        supported: true, mandatory: false,
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('off', 'Off', 'No reasoning on this model', { effort: 'none' }), ...OAI_EFFORTS, OPT('xhigh', 'Extra high', 'Longest reasoning where the model allows it', { effort: 'xhigh' })],
        note: 'This model accepts reasoning_effort, including turning reasoning off.', docs: 'https://platform.openai.com/docs/guides/reasoning',
      };
    }
    if (/^gpt-5/.test(model)) {
      return {
        supported: true, mandatory: false,
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), ...OAI_EFFORTS],
        note: 'The GPT-5 family accepts reasoning_effort from minimal to high; reasoning cannot be fully switched off on every variant.', docs: 'https://platform.openai.com/docs/guides/reasoning',
      };
    }
    if (/^o1(-|$)/.test(model)) {
      return {
        supported: true, mandatory: false,
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking, costs more', { effort: 'high' })],
        note: 'o1 accepts reasoning_effort medium or high only; lower values are rejected by the API.', docs: 'https://platform.openai.com/docs/guides/reasoning',
      };
    }
    if (/^o[3-9](-|$)/.test(model)) {
      return {
        supported: true, mandatory: false,
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('low', 'Low', 'Short thinking, small extra cost', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking for most tasks', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking, costs more', { effort: 'high' })],
        note: 'This reasoning model accepts reasoning_effort low to high; it always reasons, so there is no Off.', docs: 'https://platform.openai.com/docs/guides/reasoning',
      };
    }
    if (/^(gpt-4|gpt-3|chatgpt)/.test(model)) {
      return unknown('This model is not a reasoning model, so it has no thinking setting. K1 sends no effort parameter.');
    }
    return unknown('K1 has no verified capability data for this [OI] model, so the provider manages reasoning and K1 sends no effort parameter.');
  }

  if (/generativelanguage\.googleapis\.com$/.test(h) || h === 'gemini.googleapis.com') {
    if (/^gemini-2\.5-pro/.test(model)) {
      return {
        supported: true, mandatory: true,
        options: [OPT(AUTO, 'Auto', 'Dynamic thinking, chosen by Gemini'), OPT('low', 'Low', 'Short thinking', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking', { effort: 'high' })],
        note: 'Gemini 2.5 Pro always thinks; it cannot be switched off, only shortened.', docs: 'https://ai.google.dev/gemini-api/docs/thinking',
      };
    }
    if (/^gemini-2\.5/.test(model)) {
      return {
        supported: true, mandatory: false,
        options: [OPT(AUTO, 'Auto', 'Dynamic thinking, chosen by Gemini'), OPT('off', 'Off', 'No thinking (supported on 2.5 Flash)', { effort: 'none' }), OPT('low', 'Low', 'Short thinking', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking', { effort: 'high' })],
        note: 'Gemini 2.5 Flash accepts reasoning_effort on the [OI]-compatible endpoint.', docs: 'https://ai.google.dev/gemini-api/docs/thinking',
      };
    }
    return unknown('K1 has no verified capability data for this Gemini model, so the provider manages thinking.');
  }

  if (h === 'api.deepseek.com' || h.endsWith('.deepseek.com')) {
    if (/reasoner/.test(model)) {
      return {
        supported: false, mandatory: true, options: [OPT(AUTO, 'Auto', 'Reasoning is always on for this model')],
        note: 'deepseek-reasoner always reasons and has no effort parameter, so there is nothing to choose.', docs: 'https://api-docs.deepseek.com/guides/reasoning_model',
      };
    }
    return unknown('deepseek-chat does not reason, so there is no thinking setting.');
  }

  if (h === 'api.x.ai') {
    return unknown('xAI does not document a reasoning-effort field for this model, so K1 leaves the choice to the provider.');
  }

  return unknown('K1 has no verified capability data for this endpoint and model, so the provider manages reasoning. Sending an invented setting could bill extra or fail, so none is sent.');
}

/** Turn a saved choice into the exact fields the adapter must send. Null means "send nothing". */
export function payloadFor(caps, choiceId) {
  if (!caps || !caps.supported) return null;
  const opt = caps.options.find((o) => o.id === choiceId) || caps.options[0];
  return opt && opt.payload ? opt.payload : null;
}

/** The label of the chosen option, for the bulb's tooltip and the sheet's check mark. */
export function choiceLabel(caps, choiceId) {
  const opt = caps && caps.options.find((o) => o.id === choiceId);
  return opt ? opt.label : 'Auto';
}
