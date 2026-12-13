// Which reasoning controls a provider, endpoint and exact model actually accept, and how the
// choice is serialized into the request. Nothing here guesses from open-source vs proprietary, a
// model name alone or a provider name alone: a route is described by a typed record, and every
// record says where it came from (verified documentation, live provider metadata, a saved manual
// profile, or nothing at all).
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
//  - MartLLM: model records carry supports_reasoning and supported_parameters (reasoning_effort,
//    reasoning, include_reasoning) but never the valid values, so a record that only names the
//    parameter stays "values unknown" until the user configures it.
//    https://martllm.com/docs/index.md  https://martllm.com/docs/responses.md
//    https://api.martllm.com/v1/models/deepseek/deepseek-v4.1-flash
//  - ExperientialLabs: the dashboard advertises low | medium | high | xhigh | max with default
//    medium and no Off for gpt-6.3-astra:free. That is a user-supplied profile, not verified
//    request syntax, so it is stored as User configured until the provider documents the mapping.
export const AUTO = 'auto';

/** The three wire protocols K1 speaks. The route decides which fields are legal. */
export const PROTO = { CHAT: 'chat', RESPONSES: 'responses', MESSAGES: 'messages' };

/** What the provider can be asked for, independent of what it shows back. */
export const CONTROL = {
  UNKNOWN: 'unknown',            // nothing known; chat stays usable, nothing is sent
  UNSUPPORTED: 'unsupported',    // confirmed: this route has no reasoning control
  PROVIDER: 'provider-managed',  // reasoning happens (or not) on the provider's terms
  MANDATORY: 'mandatory',        // always reasons, no way to switch it off
  CONFIGURABLE: 'configurable',  // K1 can choose a level
};

/** What the API gives back that K1 may display. Never a claim about hidden reasoning. */
export const DISPLAY = {
  TEXT: 'text',        // displayable thinking text
  SUMMARY: 'summary',  // a documented summary, not a full trace
  STATUS: 'status',    // an explicit activity/status signal, no text
  USAGE: 'usage',      // token counts only
  NONE: 'none',        // final answer only
  UNKNOWN: 'unknown',  // not known; accept whatever documented events arrive
};

/** Where a record came from. Shown to the user, and never mixed silently. */
export const SOURCE = {
  VERIFIED: 'verified',  // documented by the provider for this exact route
  METADATA: 'metadata',  // read from the provider's live model record
  USER: 'user',          // a manual profile the user confirmed
  UNKNOWN: 'unknown',
};

export const SOURCE_LABEL = {
  verified: 'Verified',
  metadata: 'Provider metadata',
  user: 'User configured',
  unknown: 'Not known',
};

const DAY = 24 * 60 * 60 * 1000;
/** Metadata older than this is shown as stale and refreshed on request, never silently trusted. */
export const META_TTL = 7 * DAY;

const host = (p) => {
  try { return new URL(String((p && p.baseUrl) || '')).host.toLowerCase(); } catch (e) { return ''; }
};

/** Base URL with meaningful path prefixes kept, trailing slashes dropped. Never includes a key. */
export function normBase(url) {
  const s = String(url || '').trim();
  return s ? s.replace(/\/+$/, '') : '';
}

/** The protocol this connection speaks. An explicit provider.protocol wins over the type default. */
export function protocolOf(provider) {
  const p = (provider && (provider.protocol || provider.type)) || '';
  if (p === 'anthropic' || p === PROTO.MESSAGES) return PROTO.MESSAGES;
  if (p === 'responses') return PROTO.RESPONSES;
  return PROTO.CHAT;
}

/** Everything that identifies a route: connection, normalized base, protocol, exact model id. */
export function routeFor(provider, apiModel) {
  const base = normBase(provider && provider.baseUrl);
  return {
    id: (provider && provider.id) || '',
    name: (provider && provider.name) || '',
    base,
    host: host(provider),
    protocol: protocolOf(provider),
    model: String(apiModel || ''),
  };
}

/**
 * A short, stable key for "this connection + endpoint + protocol + exact model". The connection id
 * keeps two accounts with the same model independent; the raw API key is never part of it.
 */
export const reasoningKey = (provider, apiModel) => {
  const r = routeFor(provider, apiModel);
  return [r.id || r.host, r.base, r.protocol, r.model].join('|');
};

const OPT = (id, label, hint, payload) => ({ id, label, hint, payload: payload || null });

const autoOpt = (hint) => OPT(AUTO, 'Auto', hint || 'The provider decides; K1 sends no reasoning setting');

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

/** An empty record: chat works, nothing is sent, and the sheet offers Configure and Refresh. */
function unknownRecord(why, docs) {
  return {
    control: CONTROL.UNKNOWN, controlType: null, options: [autoOpt()], default: null, disable: null,
    display: DISPLAY.UNKNOWN, applied: 'unknown', source: SOURCE.UNKNOWN, fresh: 0,
    docs: docs || '', note: why, budget: null, verified: false,
  };
}

/** Confirmed "this route has no reasoning control": hide the effort list, explain why. */
function unsupportedRecord(why, docs) {
  return {
    control: CONTROL.UNSUPPORTED, controlType: null, options: [autoOpt('This model does not reason')],
    default: null, disable: null, display: DISPLAY.NONE, applied: 'unknown', source: SOURCE.VERIFIED,
    fresh: 0, docs: docs || '', note: why, budget: null, verified: true,
  };
}

/** The verified table: only routes whose provider documentation was read. */
function verifiedFor(route) {
  const model = route.model.toLowerCase();
  const h = route.host;

  if (route.protocol === PROTO.MESSAGES) {
    if (!/^claude/.test(model)) return null;
    const adaptive = /(opus|sonnet)-4[.-]?5|claude-(opus|sonnet)-4[.-]?5|opus-4[.-]?[6-9]/.test(model);
    const opts = [OPT(AUTO, 'Auto', 'The provider picks the thinking budget')];
    if (adaptive) opts.push(OPT('adaptive', 'Adaptive', 'The model decides how long to think for each step', { mode: 'adaptive' }));
    opts.push(...ANTHROPIC_BUDGETS);
    return {
      control: CONTROL.CONFIGURABLE, controlType: adaptive ? 'adaptive+budget' : 'budget',
      options: opts, default: null, disable: null, display: DISPLAY.TEXT, applied: 'unknown',
      source: SOURCE.VERIFIED, fresh: 0,
      docs: 'https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking',
      note: adaptive ? 'Adaptive thinking is available on this model; the token levels set an explicit budget instead.' : 'Claude takes an explicit thinking budget on this model.',
      budget: { min: 1024, unit: 'tokens' }, verified: true,
    };
  }

  if (h === 'api.openai.com') {
    const docs = 'https://platform.openai.com/docs/guides/reasoning';
    if (/^(gpt-5\.1|gpt-5\.[2-9]|gpt-6)/.test(model)) {
      return {
        control: CONTROL.CONFIGURABLE, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('off', 'Off', 'No reasoning on this model', { effort: 'none' }), ...OAI_EFFORTS, OPT('xhigh', 'Extra high', 'Longest reasoning where the model allows it', { effort: 'xhigh' })],
        default: null, disable: { effort: 'none' }, display: DISPLAY.UNKNOWN, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'This model accepts reasoning_effort, including turning reasoning off.', budget: null, verified: true,
      };
    }
    if (/^gpt-5/.test(model)) {
      return {
        control: CONTROL.CONFIGURABLE, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), ...OAI_EFFORTS],
        default: null, disable: null, display: DISPLAY.UNKNOWN, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'The GPT-5 family accepts reasoning_effort from minimal to high; reasoning cannot be fully switched off on every variant.', budget: null, verified: true,
      };
    }
    if (/^o1(-|$)/.test(model)) {
      return {
        control: CONTROL.CONFIGURABLE, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking, costs more', { effort: 'high' })],
        default: null, disable: null, display: DISPLAY.UNKNOWN, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'o1 accepts reasoning_effort medium or high only; lower values are rejected by the API.', budget: null, verified: true,
      };
    }
    if (/^o[3-9](-|$)/.test(model)) {
      return {
        control: CONTROL.MANDATORY, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'The provider picks the effort'), OPT('low', 'Low', 'Short thinking, small extra cost', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking for most tasks', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking, costs more', { effort: 'high' })],
        default: null, disable: null, display: DISPLAY.SUMMARY, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'This reasoning model accepts reasoning_effort low to high; it always reasons, so there is no Off. Only a summary is returned, never the full trace.', budget: null, verified: true,
      };
    }
    if (/^(gpt-4|gpt-3|chatgpt)/.test(model)) {
      return unsupportedRecord('This model is not a reasoning model, so it has no thinking setting. K1 sends no effort parameter.', docs);
    }
    return null;
  }

  if (/generativelanguage\.googleapis\.com$/.test(h) || h === 'gemini.googleapis.com') {
    const docs = 'https://ai.google.dev/gemini-api/docs/thinking';
    if (/^gemini-2\.5-pro/.test(model)) {
      return {
        control: CONTROL.MANDATORY, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'Dynamic thinking, chosen by Gemini'), OPT('low', 'Low', 'Short thinking', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking', { effort: 'high' })],
        default: null, disable: null, display: DISPLAY.SUMMARY, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'Gemini 2.5 Pro always thinks; it cannot be switched off, only shortened.', budget: null, verified: true,
      };
    }
    if (/^gemini-2\.5/.test(model)) {
      return {
        control: CONTROL.CONFIGURABLE, controlType: 'effort-enum',
        options: [OPT(AUTO, 'Auto', 'Dynamic thinking, chosen by Gemini'), OPT('off', 'Off', 'No thinking (supported on 2.5 Flash)', { effort: 'none' }), OPT('low', 'Low', 'Short thinking', { effort: 'low' }), OPT('medium', 'Medium', 'Balanced thinking', { effort: 'medium' }), OPT('high', 'High', 'Deep thinking', { effort: 'high' })],
        default: null, disable: { effort: 'none' }, display: DISPLAY.SUMMARY, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'Gemini 2.5 Flash accepts reasoning_effort on the [OI]-compatible endpoint.', budget: null, verified: true,
      };
    }
    return null;
  }

  if (h === 'api.deepseek.com' || h.endsWith('.deepseek.com')) {
    const docs = 'https://api-docs.deepseek.com/guides/reasoning_model';
    if (/reasoner/.test(model)) {
      return {
        control: CONTROL.MANDATORY, controlType: null, options: [autoOpt('Reasoning is always on for this model')],
        default: null, disable: null, display: DISPLAY.TEXT, applied: 'unknown',
        source: SOURCE.VERIFIED, fresh: 0, docs,
        note: 'deepseek-reasoner always reasons and has no effort parameter, so there is nothing to choose. It streams its thinking as text.', budget: null, verified: true,
      };
    }
    return unsupportedRecord('deepseek-chat does not reason, so there is no thinking setting.', docs);
  }

  return null;
}

/**
 * Live provider metadata (GET <base>/models/<id> on gateways that publish one) narrows a record.
 * It is data, never instructions: only known fields are read, and a parameter name alone does not
 * invent values.
 */
function withMetadata(base, meta) {
  if (!meta || !meta.record) return base;
  const r = meta.record;
  const params = Array.isArray(r.supported_parameters) ? r.supported_parameters.map(String) : null;
  const reasons = r.supports_reasoning;
  const names = params ? params.filter((p) => /^(reasoning_effort|reasoning|include_reasoning|thinking)$/.test(p)) : [];

  if (reasons === false) {
    return {
      ...unsupportedRecord('The provider says this model does not reason, so K1 sends no effort parameter.', meta.docs || base.docs),
      source: SOURCE.METADATA, fresh: meta.at || 0,
    };
  }

  // A verified record stays authoritative for its values; metadata only adds freshness.
  if (base.verified) return { ...base, fresh: meta.at || base.fresh };

  if (reasons === true && names.length) {
    const hasEffort = names.includes('reasoning_effort');
    return {
      ...base,
      control: CONTROL.CONFIGURABLE,
      controlType: hasEffort ? 'effort-enum' : 'documented',
      // The record names the parameter but not its values: offer Configure, invent nothing.
      options: [autoOpt()],
      default: null, disable: null,
      display: base.display === DISPLAY.UNKNOWN ? DISPLAY.UNKNOWN : base.display,
      source: SOURCE.METADATA, fresh: meta.at || 0,
      docs: meta.docs || base.docs,
      note: 'This provider publishes that the model takes ' + names.join(', ') + ' but not which values, so K1 sends no effort until you configure one.',
      budget: null, verified: false,
    };
  }

  return { ...base, source: SOURCE.METADATA, fresh: meta.at || base.fresh, docs: meta.docs || base.docs };
}

/** A saved manual profile: the user's explicit, scoped override. It wins over discovery. */
function withProfile(base, profile) {
  if (!profile || !profile.kind) return base;
  if (profile.kind === 'managed') {
    // "Provider managed": the user says this route has no control K1 should touch.
    return {
      ...base,
      control: CONTROL.PROVIDER, controlType: null, options: [autoOpt('Reasoning stays with the provider; K1 sends no reasoning setting')],
      default: null, disable: null, source: SOURCE.USER, fresh: profile.at || Date.now(),
      note: profile.note || 'Provider managed, set on this device: K1 sends no reasoning field for this model.',
      verified: false, profile: true,
    };
  }
  if (!Array.isArray(profile.values) || !profile.values.length) return base;
  const opts = [autoOpt(profile.autoHint || undefined)];
  profile.values.forEach((v) => {
    const id = String(v.id || '').trim();
    if (!id || id === AUTO) return;
    const label = String(v.label || id).slice(0, 40);
    const payload = profile.kind === 'budget'
      ? { budget: Number(v.value) || 0 }
      : profile.kind === 'adaptive' ? { mode: 'adaptive' } : { effort: String(v.value || id) };
    opts.push(OPT(id, label, String(v.hint || '').slice(0, 120) || ('Sends ' + (payload.effort || payload.budget || payload.mode)), payload));
  });
  const def = profile.default && opts.some((o) => o.id === profile.default) ? profile.default : null;
  const off = opts.find((o) => o.id === 'off') || null;
  return {
    ...base,
    control: CONTROL.CONFIGURABLE,
    controlType: profile.kind === 'budget' ? 'budget' : profile.kind === 'adaptive' ? 'adaptive' : 'effort-enum',
    options: opts, default: def, disable: off ? (off.payload || null) : null,
    display: profile.display && DISPLAY[String(profile.display).toUpperCase()] ? profile.display : (base.display === DISPLAY.UNKNOWN ? DISPLAY.UNKNOWN : base.display),
    source: SOURCE.USER, fresh: profile.at || Date.now(),
    docs: profile.docs || base.docs,
    note: profile.note || ('Saved on this device for ' + (base.route ? base.route.model : 'this model') + '. ' + (profile.confirmHint || 'Not confirmed by the provider yet, so check the request preview before you rely on it.')),
    budget: profile.kind === 'budget' ? { min: Number(profile.min) || 1024, unit: 'tokens' } : null,
    verified: false,
    profile: true,
  };
}

/**
 * The typed capability record for one route.
 * opts.profiles / opts.meta are the saved manual profiles and the cached live metadata, both keyed
 * by reasoningKey. A profile is a scoped override, so it is applied last and never merged silently.
 */
export function reasoningFor(provider, apiModel, opts) {
  const route = routeFor(provider, apiModel);
  const key = reasoningKey(provider, apiModel);
  const o = opts || {};
  const profiles = o.profiles || {};
  const meta = o.meta || {};

  const table = verifiedFor(route);
  let rec = table || unknownRecord(
    'K1 has no verified capability data for this endpoint and model, so the provider manages reasoning. Sending an invented setting could bill extra or fail, so none is sent.',
  );
  rec = withMetadata(rec, meta[key]);
  rec = withProfile(rec, profiles[key]);
  return { ...rec, key, route };
}

/** Turn a saved choice into the exact payload the adapter must send. Null means "send nothing". */
export function payloadFor(caps, choiceId) {
  if (!caps || !caps.options) return null;
  const opt = caps.options.find((o) => o.id === choiceId) || caps.options[0];
  return opt && opt.payload ? opt.payload : null;
}

/** The label of the chosen option, for the bulb's tooltip and the sheet's check mark. */
export function choiceLabel(caps, choiceId) {
  const opt = caps && caps.options && caps.options.find((o) => o.id === choiceId);
  return opt ? opt.label : 'Auto';
}

/** The compact chip text: short on purpose, the value itself is never shortened. */
export function chipLabel(caps, choiceId) {
  if (!caps) return 'Auto \u00b7 provider default';
  if (choiceId === AUTO || !choiceId) {
    if (caps.default) return 'Auto \u00b7 ' + choiceLabel(caps, caps.default) + ' default';
    if (caps.control === CONTROL.UNKNOWN || caps.control === CONTROL.PROVIDER) return 'Auto \u00b7 provider default';
    return 'Auto';
  }
  const label = choiceLabel(caps, choiceId);
  const opt = caps.options.find((o) => o.id === choiceId);
  if (opt && opt.payload && opt.payload.budget) return label + ' \u00b7 ' + Math.round(opt.payload.budget / 1000) + 'k';
  return label;
}

/**
 * The chip splits at its separator so the tail ("provider default", an effort value) can be dropped
 * when the composer row is too narrow, leaving a whole word instead of a clipped one.
 */
export function chipParts(label) {
  const at = String(label).indexOf(' \u00b7 ');
  return at < 0 ? { head: label, tail: '' } : { head: label.slice(0, at), tail: label.slice(at + 1) };
}

/**
 * The single serializer. Each protocol gets only its own field: a chat request never carries
 * reasoning.effort, a Responses request never carries a top-level reasoning_effort, and an
 * Anthropic request never carries either.
 */
export function serializeReasoning(protocol, payload) {
  if (!payload) return null;
  if (protocol === PROTO.MESSAGES) {
    if (payload.mode === 'adaptive') return { thinking: { type: 'adaptive' } };
    if (payload.budget) return { thinking: { type: 'enabled', budget_tokens: payload.budget } };
    if (payload.effort) return { output_config: { effort: payload.effort } };
    return null;
  }
  if (protocol === PROTO.RESPONSES) {
    if (payload.effort) return { reasoning: { effort: payload.effort } };
    return null;
  }
  if (payload.effort) return { reasoning_effort: payload.effort };
  return null;
}

/** A short human line for the reasoning fields, used by the preview and by Details. */
export function fieldsText(fields) {
  if (!fields) return 'No explicit effort';
  const out = [];
  if (fields.reasoning_effort) out.push('reasoning_effort: "' + fields.reasoning_effort + '"');
  if (fields.reasoning && fields.reasoning.effort) out.push('reasoning.effort: "' + fields.reasoning.effort + '"');
  if (fields.thinking && fields.thinking.type === 'adaptive') out.push('thinking: adaptive');
  if (fields.thinking && fields.thinking.budget_tokens) out.push('thinking.budget_tokens: ' + fields.thinking.budget_tokens);
  if (fields.output_config && fields.output_config.effort) out.push('output_config.effort: "' + fields.output_config.effort + '"');
  return out.join(', ') || 'No explicit effort';
}

/**
 * One description of what will be dispatched, shared by the chip, the preview, the sheet and the
 * per-message Details. `requested` comes from the serializer, so the preview cannot drift from the
 * request.
 */
export function describeRequest(caps, choiceId, protocol) {
  const id = choiceId || AUTO;
  const payload = payloadFor(caps, id);
  if (!payload) return { selected: choiceLabel(caps, id), requested: 'No explicit effort', fields: null };
  const proto = protocol || (caps && caps.route && caps.route.protocol) || PROTO.CHAT;
  const fields = serializeReasoning(proto, payload);
  return { selected: choiceLabel(caps, id), requested: fieldsText(fields), fields };
}

/** Is this cached metadata still worth showing as current? */
export function metaFresh(at, now) {
  if (!at) return false;
  return (now || Date.now()) - Number(at) < META_TTL;
}

/** Built-in profiles offered as one tap in Settings, for the routes the user asked about. */
export const SUGGESTED_PROFILES = [
  {
    host: 'api.experientiallabs.ai',
    match: /^gpt-6\.3-astra(:free)?$/i,
    label: 'ExperientialLabs gpt-6.3-astra',
    profile: {
      kind: 'effort',
      values: [
        { id: 'low', label: 'Low', value: 'low' },
        { id: 'medium', label: 'Medium', value: 'medium' },
        { id: 'high', label: 'High', value: 'high' },
        { id: 'xhigh', label: 'XHigh', value: 'xhigh' },
        { id: 'max', label: 'Max', value: 'max' },
      ],
      default: 'medium',
      autoHint: 'The provider decides; its documented default is Medium',
      docs: 'https://api.experientiallabs.ai/v1',
      note: 'Five levels from the provider dashboard (low, medium, high, xhigh, max) with Medium as the default and no Off. K1 has not confirmed the request field, so this profile is User configured until you check the preview.',
      confirmHint: 'Confirm the protocol and the five values in Advanced before relying on it.',
    },
  },
];

/** The suggested profile for a route, if one is known. */
export function suggestedProfileFor(provider, apiModel) {
  const h = host(provider);
  const model = String(apiModel || '');
  return SUGGESTED_PROFILES.find((s) => s.host === h && s.match.test(model)) || null;
}
