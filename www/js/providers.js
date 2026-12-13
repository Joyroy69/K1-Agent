// Provider adapters (run on the phone, calling the provider directly with the user's own key).
//
// stream({ provider, apiKey, apiModel, system, messages, tools, maxTokens, think, reasoning, signal })
// `reasoning` is the validated capability payload for this model ({ effort } or { budget } or
// { mode:'adaptive'|'off' }); when it is absent the legacy `think` level is mapped instead.
// is an async generator yielding:
//   { t:'delta', text }                    answer text
//   { t:'thought', text }                  reasoning text
//   { t:'call', id, name, args }           a tool call
//   { t:'raw', blocks }                    provider-specific blocks that must be sent back (Anthropic thinking)
//   { t:'usage', in, out, cached }
//   { t:'notice', text }                   something the UI should tell the user
//
// messages (neutral format):
//   { role:'user', text, images?:[{mime,data}] }
//   { role:'assistant', text, calls?:[{id,name,args}], raw?:[...], reasoning? }
//   { role:'tool', callId, name, content }
import { httpStream } from './native.js';
import { serializeReasoning, protocolOf, PROTO, fieldsText } from './capabilities.js';

const THINK_MODE = new Map(); // model id -> 'adaptive' | 'budget' | 'off', learned in this session
const BUDGET = { low: 2048, medium: 6000, high: 16000 };
const EFFORT = { low: 'low', medium: 'medium', high: 'high' };

/**
 * A rejection of the reasoning fields specifically, kept apart from auth, rate limit and network
 * errors so the UI can offer Change / Refresh / Retry with Auto. Never retried automatically: a
 * second billable attempt that silently drops the user's choice is exactly what must not happen.
 */
function reasoningRejected(status, text, field, value) {
  const err = new Error('The provider rejected ' + (field || 'the reasoning setting') + (value ? ' "' + value + '"' : '') + ' for this model.');
  err.status = status;
  err.kind = 'reasoning-rejected';
  err.field = field || '';
  err.value = value == null ? '' : String(value);
  err.detail = String(text || '').slice(0, 300);
  return err;
}

const looksLikeReasoningRejection = (text) => /reasoning|effort|thinking|budget|include_reasoning/i.test(String(text || ''));

/**
 * The kind of failure, so the UI can say what to do instead of showing one generic error. Kept in
 * one place because every adapter raises the same shapes: a status from the provider, a network
 * failure from the transport, or a build whose native plugin never reached the bridge.
 */
export function errorKind(e) {
  if (!e) return 'unknown';
  if (e.kind) return e.kind;
  const m = String(e.message || e || '');
  if (/plugin is not implemented|not running in the android app/i.test(m)) return 'native-plugin';
  if (/abort/i.test(String(e.name || ''))) return 'cancelled';
  const s = Number(e.status || 0);
  if (s === 401 || s === 403) return 'auth';
  if (s === 429) return 'rate-limit';
  if (s === 402 || /insufficient|quota|credit|billing/i.test(m)) return 'quota';
  if (s === 404) return 'not-found';
  if (s >= 500) return 'server';
  if (s) return 'request';
  if (/network|offline|failed to fetch|connect|dns|timed? ?out|socket/i.test(m)) return 'network';
  return 'unknown';
}

async function* sseEvents(body) {
  let buf = '';
  for await (const chunk of body) {
    buf += chunk;
    for (;;) {
      const m = /\r?\n\r?\n/.exec(buf);
      if (!m) break;
      const block = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      const data = [];
      block.split(/\r?\n/).forEach((l) => { if (l.startsWith('data:')) data.push(l.slice(5).replace(/^ /, '')); });
      if (data.length) yield data.join('\n');
    }
  }
  const tail = buf.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trim();
}

async function readAll(body) {
  let s = '';
  for await (const c of body) s += c;
  return s;
}

function httpError(status, text, provider) {
  let who = ''; try { if (provider && provider.baseUrl) who = ' (' + (provider.name ? provider.name + ' · ' : '') + new URL(provider.baseUrl).host + ')'; } catch (e) { /* no address */ }
  let detail = String(text || '').slice(0, 600);
  try {
    const j = JSON.parse(text);
    const e = j && (j.error || j);
    detail = (e && (e.message || (typeof e === 'string' ? e : ''))) || detail;
  } catch (e) { /* keep raw text */ }
  let hint = '';
  if (status === 401 || status === 403) hint = ' Check your API key in Settings.';
  if (status === 429) hint = ' Rate limit or no credit left on this key.';
  if (/image|vision|multimodal|modalit/i.test(detail) && /not support|unsupported|invalid|cannot|does not|only text|text-only|no support/i.test(detail)) hint = ' This model cannot read pictures. Remove the picture or switch to a vision model.' + hint;
  const err = new Error('Provider error ' + status + who + (detail ? ': ' + detail : '') + hint);
  err.status = status;
  return err;
}

/** Best guess whether a model can read pictures. Only well-known text-only families answer false. */
export function likelySeesImages(apiModel) {
  const id = String(apiModel || '').toLowerCase();
  if (/vision|vl\b|-vl-|llava|pixtral|gemini|claude|gpt-4o|gpt-4\.1|gpt-5|gpt-4-turbo|o3\b|o4|omni|llama-?4|kimi-k2\.?[5-9]|glm-4\.?[5-9]v|qwen.*(vl|omni)/.test(id)) return true;
  if (/deepseek|gpt-3\.5|o1-mini|o3-mini|coder|codestral|qwq|mistral-(7b|small|large|medium)|mixtral|command-r|gemma-?[12]\b|llama-?[23]|phi-?[1-3]|kimi|glm|minimax|qwen|sonar|text-|instruct/.test(id)) return false;
  return true;
}

const trimBase = (u) => String(u || '').replace(/\/+$/, '');

// ------------------------------------------------------------------ OpenAI-compatible
function openaiMessages(system, messages, passReasoning) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  let pendingImgs = [];
  messages.forEach((m, i) => {
    if (m.role === 'user') {
      if (m.images && m.images.length) {
        const parts = [];
        if (m.text) parts.push({ type: 'text', text: m.text });
        m.images.forEach((im) => parts.push({ type: 'image_url', image_url: { url: 'data:' + im.mime + ';base64,' + im.data } }));
        out.push({ role: 'user', content: parts });
      } else {
        out.push({ role: 'user', content: m.text || ' ' });
      }
    } else if (m.role === 'assistant') {
      const o = { role: 'assistant', content: m.text || (m.calls && m.calls.length ? null : ' ') };
      if (m.calls && m.calls.length) {
        o.tool_calls = m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }));
        if (passReasoning && m.reasoning) o.reasoning_content = m.reasoning;
      }
      out.push(o);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.callId, content: m.content || ' ' });
      if (m.images && m.images.length) pendingImgs.push(...m.images);
    }
    // a tool message cannot hold pictures here, so they follow as one user message after the run of tool results
    const nxt = messages[i + 1];
    if (pendingImgs.length && !(nxt && nxt.role === 'tool')) {
      out.push({ role: 'user', content: [{ type: 'text', text: '(Picture from the view_image tool)' }].concat(pendingImgs.map((im) => ({ type: 'image_url', image_url: { url: 'data:' + im.mime + ';base64,' + im.data } }))) });
      pendingImgs = [];
    }
  });
  return out;
}

// Some models allow shorter replies than the app asks for. Read the real limit from the refusal so the request can be sent again.
export function tokenCap(text, current) {
  const t = String(text || '');
  if (!/max_?(completion_)?tokens|max.?output|output tokens|maximum.{0,30}tokens/i.test(t)) return 0;
  const m = t.match(/(?:at most|maximum(?: value)?(?: of| is| allowed)?|less than or equal to|<=|up to|range of \[?\d+,\s*|\[\d+,\s*|limit(?: is)?|exceeds?)\D{0,30}(\d{3,6})/i);
  const n = m ? Number(m[1]) : 0;
  return n >= 256 && n < current ? n : 0;
}

/** Header lookup that does not care how the transport cased the names. */
function header(headers, name) {
  if (!headers) return '';
  const want = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return String(headers[k] || '');
  return '';
}

/** The provider's own id for this request, when it returns one. Never invented. */
function requestIdOf(headers, body) {
  return header(headers, 'x-request-id') || header(headers, 'request-id') || header(headers, 'x-amzn-requestid')
    || (body && typeof body.id === 'string' ? body.id : '') || '';
}

/** Usage as the provider reported it, with the subset fields kept separate so nothing is counted twice. */
function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const out = { in: Number(u.prompt_tokens || u.input_tokens || 0), out: Number(u.completion_tokens || u.output_tokens || 0), cached: 0, reasoning: 0, cost: null, currency: 'USD' };
  const cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || u.cache_read_input_tokens || 0;
  if (cached) out.cached = Number(cached);
  const rt = (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || (u.output_tokens_details && u.output_tokens_details.reasoning_tokens) || 0;
  if (rt) out.reasoning = Number(rt);
  if (u.cost_usd != null && isFinite(Number(u.cost_usd))) out.cost = Number(u.cost_usd);
  return out;
}

async function* openaiStream(o) {
  const { provider, apiKey, apiModel, system, messages, tools, think, reasoning: reasonOpt, signal } = o;
  if (protocolOf(provider) === PROTO.RESPONSES) { yield* responsesStream(o); return; }
  let maxTokens = o.maxTokens;
  const base = trimBase(provider.baseUrl);
  const isOpenAI = /api\.openai\.com/.test(base);
  const passReasoning = /deepseek/i.test(base) || provider.passReasoning === true;
  // An explicit capability payload wins. Without one the legacy level maps, so a V1 chat that
  // stored High keeps sending high until it is migrated.
  const payload = reasonOpt === undefined ? (EFFORT[think] ? { effort: EFFORT[think] } : null) : (reasonOpt || null);
  const fields = serializeReasoning(PROTO.CHAT, payload);
  const explicit = reasonOpt !== undefined;
  const flags = { usage: true, effort: (fields && fields.reasoning_effort) || '', maxParam: isOpenAI ? 'max_completion_tokens' : 'max_tokens' };
  const msgs = openaiMessages(system, messages, passReasoning);
  const url = base + '/chat/completions';
  const selected = o.selectedId || '';

  let res = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const body = { model: apiModel, messages: msgs, stream: true };
    if (flags.usage) body.stream_options = { include_usage: true };
    if (maxTokens) body[flags.maxParam] = maxTokens;
    if (flags.effort) body.reasoning_effort = flags.effort;
    if (tools && tools.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    res = await httpStream({
      url, method: 'POST', signal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
    });
    if (res.status < 400) break;
    const text = await readAll(res.body);
    if (res.status !== 400 && res.status !== 422) throw httpError(res.status, text, provider);
    if (flags.usage && /stream_options|include_usage/i.test(text)) { flags.usage = false; continue; }
    // A chosen effort the provider refuses is shown, not retried: retrying without it would send a
    // different request than the user chose, and could bill for it.
    if (flags.effort && looksLikeReasoningRejection(text)) {
      if (explicit) throw reasoningRejected(res.status, text, 'reasoning_effort', flags.effort);
      flags.effort = ''; yield { t: 'notice', text: 'This model does not support thinking. Answering without it.' }; continue;
    }
    if (flags.maxParam === 'max_tokens' && /max_completion_tokens/i.test(text)) { flags.maxParam = 'max_completion_tokens'; continue; }
    if (flags.maxParam === 'max_completion_tokens' && /max_tokens/i.test(text) && !/max_completion_tokens/i.test(text)) { flags.maxParam = 'max_tokens'; continue; }
    { const cap = maxTokens ? tokenCap(text, maxTokens) : 0; if (cap) { maxTokens = cap; yield { t: 'notice', text: 'This model allows replies up to ' + cap + ' tokens. Using that.' }; continue; } }
    throw httpError(res.status, text, provider);
  }

  yield { t: 'sent', endpoint: url, protocol: PROTO.CHAT, model: apiModel, selected, fields, requestId: requestIdOf(res.headers) };

  const calls = [];
  let reasoning = '';
  for await (const data of sseEvents(res.body)) {
    const payloadLine = data.trim();
    if (!payloadLine) continue;
    if (payloadLine === '[DONE]') break;
    let j;
    try { j = JSON.parse(payloadLine); } catch (e) { continue; }
    if (j.error) throw new Error(typeof j.error === 'string' ? j.error : j.error.message || 'Provider error');
    const ch = j.choices && j.choices[0];
    const d = ch && ch.delta;
    if (d) {
      // Reasoning text is only read from the documented display fields for an OpenAI-compatible
      // route; anything else would be guessing at a private field.
      const rs = d.reasoning_content || d.reasoning;
      if (typeof rs === 'string' && rs) { reasoning += rs; yield { t: 'thought', text: rs, kind: 'text' }; }
      else if (rs && typeof rs === 'object' && typeof rs.summary === 'string' && rs.summary) { yield { t: 'thought', text: rs.summary, kind: 'summary' }; }
      if (typeof d.content === 'string' && d.content) yield { t: 'delta', text: d.content };
      if (Array.isArray(d.tool_calls)) {
        d.tool_calls.forEach((tc) => {
          const i = tc.index == null ? 0 : tc.index;
          const cur = calls[i] || (calls[i] = { id: '', name: '', args: '' });
          if (tc.id) cur.id = tc.id;
          if (tc.function) {
            if (tc.function.name) cur.name += tc.function.name;
            if (tc.function.arguments) cur.args += tc.function.arguments;
          }
        });
      }
    }
    if (ch && ch.finish_reason === 'length') yield { t: 'stop', reason: 'length' };
    if (j.usage) {
      const u = usageOf(j.usage) || { in: 0, out: 0, cached: 0 };
      u.requestId = j.id || '';
      yield { t: 'usage', ...u };
    }
  }
  for (const c of calls) {
    if (!c) continue;
    let args = {};
    let bad = false;
    try { args = c.args ? JSON.parse(c.args) : {}; } catch (e) { bad = true; }
    yield { t: 'call', id: c.id || 'call_' + Math.random().toString(36).slice(2, 10), name: c.name, args, bad };
  }
  if (reasoning && calls.length) yield { t: 'reasoning', text: reasoning };
}

/**
 * OpenAI Responses API (/v1/responses). Only the documented event names are decoded; a reasoning
 * summary is labelled as a summary, and encrypted/opaque reasoning items are carried back to the
 * same provider untouched for tool loops but never shown, logged or exported.
 */
async function* responsesStream(o) {
  const { provider, apiKey, apiModel, system, messages, tools, think, reasoning: reasonOpt, signal } = o;
  const base = trimBase(provider.baseUrl);
  const payload = reasonOpt === undefined ? (EFFORT[think] ? { effort: EFFORT[think] } : null) : (reasonOpt || null);
  const fields = serializeReasoning(PROTO.RESPONSES, payload);
  const explicit = reasonOpt !== undefined;
  const url = base + '/responses';
  const selected = o.selectedId || '';

  const input = [];
  messages.forEach((m) => {
    if (m.role === 'user') {
      if (m.images && m.images.length) {
        const parts = [];
        if (m.text) parts.push({ type: 'input_text', text: m.text });
        m.images.forEach((im) => parts.push({ type: 'input_image', image_url: 'data:' + im.mime + ';base64,' + im.data }));
        input.push({ role: 'user', content: parts });
      } else input.push({ role: 'user', content: [{ type: 'input_text', text: m.text || ' ' }] });
    } else if (m.role === 'assistant') {
      if (m.text) input.push({ role: 'assistant', content: [{ type: 'output_text', text: m.text }] });
      (m.calls || []).forEach((c) => input.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.args || {}) }));
    } else if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.callId, output: m.content || ' ' });
    }
  });

  const body = { model: apiModel, input, stream: true };
  if (system) body.instructions = system;
  if (o.maxTokens) body.max_output_tokens = o.maxTokens;
  if (tools && tools.length) body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
  if (fields && fields.reasoning) body.reasoning = fields.reasoning;

  const res = await httpStream({
    url, method: 'POST', signal,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  });
  if (res.status >= 400) {
    const text = await readAll(res.body);
    if (fields && looksLikeReasoningRejection(text)) {
      if (explicit) throw reasoningRejected(res.status, text, 'reasoning.effort', fields.reasoning && fields.reasoning.effort);
    }
    throw httpError(res.status, text, provider);
  }

  yield { t: 'sent', endpoint: url, protocol: PROTO.RESPONSES, model: apiModel, selected, fields, requestId: requestIdOf(res.headers) };

  const calls = new Map();
  let summary = '';
  const opaque = [];
  for await (const data of sseEvents(res.body)) {
    const line = data.trim();
    if (!line || line === '[DONE]') continue;
    let j;
    try { j = JSON.parse(line); } catch (e) { continue; }
    if (j.type === 'error') throw new Error((j.error && j.error.message) || 'Provider error');
    const type = String(j.type || '');
    if (type === 'response.output_text.delta' && typeof j.delta === 'string' && j.delta) yield { t: 'delta', text: j.delta };
    else if (type === 'response.reasoning_summary_text.delta' && j.delta) { summary += j.delta; yield { t: 'thought', text: j.delta, kind: 'summary' }; }
    else if (type === 'response.reasoning_text.delta' && j.delta) yield { t: 'thought', text: j.delta, kind: 'text' };
    else if (type === 'response.output_item.added' && j.item && j.item.type === 'function_call') {
      calls.set(j.item.id || j.item.call_id || String(calls.size), { id: j.item.call_id || '', name: j.item.name || '', args: '' });
    } else if (type === 'response.function_call_arguments.delta' && j.delta) {
      const cur = calls.get(j.item_id) || { id: j.item_id || '', name: '', args: '' };
      cur.args += j.delta; calls.set(j.item_id, cur);
    } else if (type === 'response.output_item.done' && j.item) {
      const it = j.item;
      if (it.type === 'reasoning' && it.encrypted_content) opaque.push({ type: 'reasoning', encrypted_content: it.encrypted_content, id: it.id });
      if (it.type === 'function_call') {
        const cur = calls.get(it.id) || { id: it.call_id || '', name: it.name || '', args: '' };
        cur.id = it.call_id || cur.id; cur.name = it.name || cur.name;
        if (it.arguments) cur.args = it.arguments;
        calls.set(it.id, cur);
      }
    } else if (type === 'response.completed' && j.response) {
      const u = usageOf(j.response.usage) || { in: 0, out: 0, cached: 0 };
      u.requestId = j.response.id || '';
      if (j.response.model) u.model = j.response.model;
      yield { t: 'usage', ...u };
    }
  }
  for (const c of calls.values()) {
    let args = {};
    let bad = false;
    try { args = c.args ? JSON.parse(c.args) : {}; } catch (e) { bad = true; }
    yield { t: 'call', id: c.id || 'call_' + Math.random().toString(36).slice(2, 10), name: c.name, args, bad };
  }
  if (opaque.length) yield { t: 'raw', blocks: opaque };
  if (summary && calls.size) yield { t: 'reasoning', text: summary };
}

// ------------------------------------------------------------------ Anthropic
function anthropicMessages(messages, withThinking) {
  const out = [];
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  messages.forEach((m) => {
    if (m.role === 'user') {
      const blocks = [];
      (m.images || []).forEach((im) => blocks.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } }));
      blocks.push({ type: 'text', text: m.text || ' ' });
      push('user', blocks);
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.raw && m.raw.length) m.raw.forEach((b) => blocks.push(b)); // same-model thinking blocks go back unchanged, even with thinking off (new models think by themselves)
      if (m.text) blocks.push({ type: 'text', text: m.text });
      (m.calls || []).forEach((c) => blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args || {} }));
      push('assistant', blocks);
    } else if (m.role === 'tool') {
      const last = out[out.length - 1];
      const block = { type: 'tool_result', tool_use_id: m.callId, content: m.content || ' ' };
      if (m.images && m.images.length) block.content = m.images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } })).concat([{ type: 'text', text: m.content || ' ' }]);
      if (last && last.role === 'user') {
        // tool results must come before any other content of the same user turn
        let i = 0;
        while (i < last.content.length && last.content[i].type === 'tool_result') i++;
        last.content.splice(i, 0, block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    }
  });
  return out;
}

async function* anthropicStream(o) {
  const { provider, apiKey, apiModel, system, messages, tools, think, reasoning: reasonOpt, signal } = o;
  let maxTokens = o.maxTokens;
  const base = trimBase(provider.baseUrl);
  // `reasoning` comes from the capability record: it is exact for this route, so it wins over the
  // legacy level and a rejection is reported, never silently downgraded. `reasoning` undefined means
  // no capability data, so the legacy level applies and may still learn the model's shape.
  const rp = reasonOpt === undefined ? null : reasonOpt;
  const explicit = reasonOpt !== undefined;
  const chosen = explicit ? serializeReasoning(PROTO.MESSAGES, rp) : null;
  let budget = 0;
  let mode = 'off';
  if (explicit) {
    if (chosen && chosen.thinking && chosen.thinking.type === 'adaptive') mode = 'adaptive';
    else if (chosen && chosen.thinking && chosen.thinking.budget_tokens) { mode = 'budget'; budget = chosen.thinking.budget_tokens; }
    else mode = 'off';
  } else if (BUDGET[think]) {
    budget = BUDGET[think];
    mode = THINK_MODE.get(apiModel) || 'adaptive';
  }
  let thinkOn = mode !== 'off';

  let res = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const msgs = anthropicMessages(messages, thinkOn);
    // cache the stable prefix: everything before the newest turn
    if (msgs.length >= 2) {
      const prev = msgs[msgs.length - 2];
      const lastBlock = prev.content[prev.content.length - 1];
      if (lastBlock && lastBlock.type !== 'thinking' && lastBlock.type !== 'redacted_thinking') lastBlock.cache_control = { type: 'ephemeral' };
    }
    const body = { model: apiModel, max_tokens: maxTokens || 8192, stream: true, messages: msgs };
    if (system) body.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
    if (tools && tools.length) {
      body.tools = tools.map((t, i) => {
        const x = { name: t.name, description: t.description, input_schema: t.parameters };
        if (i === tools.length - 1) x.cache_control = { type: 'ephemeral' };
        return x;
      });
    }
    if (mode === 'adaptive') {
      body.thinking = { type: 'adaptive' };
      if (chosen && chosen.output_config) body.output_config = chosen.output_config;
      else if (EFFORT[think]) body.output_config = { effort: EFFORT[think] };
    } else if (mode === 'budget') {
      body.thinking = { type: 'enabled', budget_tokens: budget };
      body.max_tokens = Math.max(body.max_tokens, budget + 2048);
    }
    res = await httpStream({
      url: base + '/v1/messages', method: 'POST', signal,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status < 400) { if (budget || rp) THINK_MODE.set(apiModel, mode); break; }
    const text = await readAll(res.body);
    if (explicit && mode !== 'off' && (res.status === 400 || res.status === 422) && looksLikeReasoningRejection(text)) {
      throw reasoningRejected(res.status, text, chosen && chosen.thinking && chosen.thinking.budget_tokens ? 'thinking.budget_tokens' : 'thinking', budget || 'adaptive');
    }
    if (mode === 'adaptive' && !rp && (res.status === 400 || res.status === 422) && /thinking|adaptive|effort|output_config/i.test(text)) { mode = 'budget'; continue; }
    if (thinkOn && !explicit && (res.status === 400 || res.status === 422) && /thinking|budget/i.test(text)) {
      thinkOn = false; mode = 'off'; THINK_MODE.set(apiModel, 'off');
      yield { t: 'notice', text: 'This model does not support thinking. Answering without it.' };
      continue;
    }
    if (res.status === 400 || res.status === 422) { const cap = tokenCap(text, maxTokens || 8192); if (cap) { maxTokens = cap; yield { t: 'notice', text: 'This model allows replies up to ' + cap + ' tokens. Using that.' }; continue; } }
    throw httpError(res.status, text, provider);
  }

  const sentFields = chosen || (mode === 'adaptive' ? { thinking: { type: 'adaptive' } } : mode === 'budget' ? { thinking: { type: 'enabled', budget_tokens: budget } } : null);
  yield { t: 'sent', endpoint: base + '/v1/messages', protocol: PROTO.MESSAGES, model: apiModel, selected: o.selectedId || '', fields: sentFields, requestId: '' };

  let tin = 0; let tout = 0; let cached = 0;
  const blocks = [];
  for await (const data of sseEvents(res.body)) {
    let j;
    try { j = JSON.parse(data); } catch (e) { continue; }
    if (j.type === 'message_start' && j.message && j.message.usage) {
      const u = j.message.usage;
      cached = u.cache_read_input_tokens || 0;
      tin = (u.input_tokens || 0) + cached + (u.cache_creation_input_tokens || 0);
      tout = u.output_tokens || 0;
    } else if (j.type === 'content_block_start') {
      const cb = j.content_block || {};
      blocks[j.index] = { type: cb.type, id: cb.id, name: cb.name, text: '', thinking: '', signature: '', json: '', data: cb.data };
    } else if (j.type === 'content_block_delta') {
      const b = blocks[j.index];
      const d = j.delta || {};
      if (d.type === 'text_delta' && d.text) { if (b) b.text += d.text; yield { t: 'delta', text: d.text }; }
      else if (d.type === 'thinking_delta' && d.thinking) { if (b) b.thinking += d.thinking; yield { t: 'thought', text: d.thinking, kind: 'text' }; }
      else if (d.type === 'signature_delta' && b) b.signature += d.signature || '';
      else if (d.type === 'input_json_delta' && b) b.json += d.partial_json || '';
    } else if (j.type === 'message_delta' && j.usage) {
      tout = j.usage.output_tokens || tout;
      if (j.delta && j.delta.stop_reason === 'max_tokens') yield { t: 'stop', reason: 'length' };
    } else if (j.type === 'error') {
      throw new Error((j.error && j.error.message) || 'Provider error');
    }
  }
  const raw = [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === 'thinking') raw.push({ type: 'thinking', thinking: b.thinking, signature: b.signature });
    else if (b.type === 'redacted_thinking') raw.push({ type: 'redacted_thinking', data: b.data });
    else if (b.type === 'tool_use') {
      let args = {};
      let bad = false;
      try { args = b.json ? JSON.parse(b.json) : {}; } catch (e) { bad = true; }
      yield { t: 'call', id: b.id, name: b.name, args, bad };
    }
  }
  if (raw.length) yield { t: 'raw', blocks: raw };
  yield { t: 'usage', in: tin, out: tout, cached };
}

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
const NET_RE = /network|fetch|failed|timeout|timed out|connection|reset|offline|socket|unknownhost|unable to resolve|aborted by software/i;
const MAX_WAIT_MS = 10 * 60 * 1000;
/** Resolves after `ms`, as soon as the network comes back, or when the request is cancelled. */
function pause(ms, signal) {
  return new Promise((res) => {
    let t = null;
    const done = () => { clearTimeout(t); window.removeEventListener('online', done); if (signal) signal.removeEventListener('abort', done); res(); };
    t = setTimeout(done, ms);
    window.addEventListener('online', done, { once: true });
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}
/**
 * One reply stream. Busy servers and rate limits are retried a few times. A dropped connection waits for the network to
 * return (up to 10 minutes) and then asks again, also when it dropped in the middle of a reply: a { t: 'restart' } event
 * tells the caller to discard the partial reply, so the work continues instead of failing.
 */
export async function* stream(opts) {
  const run = () => (protocolOf(opts.provider) === PROTO.MESSAGES ? anthropicStream(opts) : openaiStream(opts));
  let busy = 0; let waited = 0; let drops = 0;
  for (;;) {
    let started = false;
    try {
      for await (const ev of run()) { started = true; yield ev; }
      if (drops) yield { t: 'notice', text: 'Back online: continued' };
      return;
    } catch (e) {
      const aborted = opts.signal && opts.signal.aborted;
      if (aborted) throw e;
      const isNet = !e.status && NET_RE.test(String((e && e.message) || e));
      const isBusy = RETRY_STATUS.has(e.status);
      if (!isNet && !isBusy) throw e;
      if (started) yield { t: 'restart' };
      if (isBusy) {
        if (++busy > 2) throw e;
        yield { t: 'notice', text: 'The provider is busy: trying again' };
        await pause(busy === 1 ? 1500 : 4000, opts.signal);
      } else {
        if (waited >= MAX_WAIT_MS) throw new Error('No connection for 10 minutes, so the request was stopped. Check the internet and send it again.');
        if (drops === 0 || drops % 6 === 0) yield { t: 'notice', text: 'No connection: waiting to reconnect' };
        const wait = Math.min(2000 * Math.pow(1.6, drops), 15000); drops++;
        const t0 = Date.now(); await pause(wait, opts.signal); waited += Date.now() - t0;
      }
      if (opts.signal && opts.signal.aborted) throw e;
    }
  }
}

/** Collect a plain-text reply (used for summaries and memory notes). */
export async function complete(opts) {
  let text = '';
  let usage = { in: 0, out: 0, cached: 0 };
  for await (const ev of stream({ ...opts, tools: null, think: 'off' })) {
    if (ev.t === 'delta') text += ev.text;
    else if (ev.t === 'usage') usage = ev;
  }
  return { text, usage };
}

/** List the model ids a key can use. Also serves as the "test my key" call. */
export async function listModels(provider, apiKey) {
  const base = trimBase(provider.baseUrl);
  const isAnthropic = provider.type === 'anthropic';
  const res = await httpStream({
    url: isAnthropic ? base + '/v1/models?limit=100' : base + '/models',
    method: 'GET',
    headers: isAnthropic
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: 'Bearer ' + apiKey },
  });
  const text = await readAll(res.body);
  if (res.status >= 400) throw httpError(res.status, text, provider);
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('Unexpected reply from the provider'); }
  const arr = Array.isArray(j.data) ? j.data : Array.isArray(j) ? j : [];
  const NOT_CHAT = /embed|tts|whisper|transcribe|speech|audio|realtime|image|imagen|veo|lyria|clip|dall-e|moderation|rerank|vision-only|aqa/i;
  return [...new Set(arr.map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean).map((id) => id.replace(/^models\//, '')).filter((id) => !NOT_CHAT.test(id)))].sort();
}

/** The few models most people want: stable names first (no dates, previews or experiments), shorter ids first. */
export function popularModels(ids, n = 8) {
  const BAD = /(\d{4}-\d{2}-\d{2}|-\d{6,8}$|preview|exp|latest|-\d{3}$|search|codex|oss|instruct|gemma|distill)/i;
  const score = (id) => (BAD.test(id) ? 100 : 0) + id.length;
  return [...ids].sort((a, b) => score(a) - score(b)).slice(0, n);
}

export const PRESETS = [
  { key: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com', hint: 'sk-ant-...', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] },
  { key: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', hint: 'sk-...', models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'o4-mini'] },
  { key: 'gemini', name: 'Gemini', type: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', hint: 'AIza...', models: ['gemini-2.5-pro', 'gemini-2.5-flash'] },
  { key: 'deepseek', name: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com', hint: 'sk-...', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { key: 'xai', name: 'xAI', type: 'openai', baseUrl: 'https://api.x.ai/v1', hint: 'xai-...', models: ['grok-4'] },
  { key: 'martllm', name: 'MartLLM', type: 'openai', baseUrl: 'https://api.martllm.com/v1', hint: 'ull_...', models: ['deepseek/deepseek-v4.1-flash'] },
  { key: 'experientiallabs', name: 'ExperientialLabs', type: 'openai', baseUrl: 'https://api.experientiallabs.ai/v1', hint: 'API key', models: ['gpt-6.3-astra:free'] },
  { key: 'custom', name: 'Custom', type: 'openai', baseUrl: '', hint: 'API key', models: [] },
];
/** One-tap fills for the Custom provider (any OpenAI-compatible service). */
export const QUICK_FILL = [
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', hint: 'sk-or-...' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', hint: 'gsk_...' },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', hint: 'API key' },
  { name: 'Together', baseUrl: 'https://api.together.xyz/v1', hint: 'API key' },
  { name: 'Ollama (local)', baseUrl: 'http://127.0.0.1:11434/v1', hint: 'any text' },
  { name: 'vLLM or LM Studio (local)', baseUrl: 'http://127.0.0.1:8000/v1', hint: 'any text' },
];
const META_FIELDS = ['supports_reasoning', 'supported_parameters', 'supports_tools', 'supports_vision', 'context_length', 'max_output_tokens', 'endpoints', 'architecture', 'input_modalities', 'output_modalities', 'display_name', 'owned_by', 'type', 'id'];
/**
 * Read one model's live record from a gateway that publishes it (GET <base>/models/<id>).
 * Only the fields listed in META_FIELDS are kept, and only as data: a string in the record is never
 * executed, never followed as a URL and never merged into a prompt.
 */
export async function fetchModelMeta(provider, apiKey, apiModel, opts) {
  const base = trimBase(provider.baseUrl);
  const model = String(apiModel || '');
  if (!base || !model) return null;
  const url = base + '/models/' + model.split('/').map(encodeURIComponent).join('/');
  let res;
  try {
    res = await httpStream({ url, method: 'GET', headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' }, signal: opts && opts.signal });
  } catch (e) { return null; }
  const text = await readAll(res.body);
  if (res.status >= 400) {
    const err = new Error(res.status === 401 || res.status === 403 ? 'The provider rejected the key while reading model information.' : 'The provider did not return model information (' + res.status + ').');
    err.status = res.status;
    throw err;
  }
  let j;
  try { j = JSON.parse(text); } catch (e) { return null; }
  const rec = j && j.data && !j.supports_reasoning ? j.data : j;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const record = {};
  META_FIELDS.forEach((k) => { const v = rec[k]; if (v !== undefined && (typeof v !== 'object' || Array.isArray(v))) record[k] = v; });
  return { record, at: Date.now(), source: url };
}
