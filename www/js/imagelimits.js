// How many pictures one message may carry.
//
// Only limits that are documented by the provider are stated as such. Everything else is a
// conservative default, and the user can override it per model in Settings > Providers, so a model
// with a higher real limit is never silently blocked and a lower one is never silently overflowed.

/** Documented, per provider type. `null` means the provider publishes no number we can rely on. */
const DOCUMENTED = {
  anthropic: {
    max: 20,
    why: 'Anthropic documents a maximum of 20 images per request.',
    // Anthropic also caps the long edge and the bytes per image.
    edge: 8000,
    bytes: 5 * 1024 * 1024,
  },
  openai: {
    // The Responses and Chat Completions APIs accept many images, but no per-request count is
    // published, so this is deliberately a safe default rather than a claimed figure.
    max: null,
    why: '',
    edge: 2048,
    bytes: 20 * 1024 * 1024,
  },
  google: { max: null, why: '', edge: 3072, bytes: 20 * 1024 * 1024 },
};

/** Used when the provider publishes nothing and the user has not set a number. */
export const SAFE_DEFAULT = 5;

/** The longest edge K1 will send, per provider. Larger pictures are scaled down before sending. */
export function maxEdge(prov) {
  const d = DOCUMENTED[(prov && prov.type) || 'openai'];
  return (d && d.edge) || 1568;
}

export function maxBytes(prov) {
  const d = DOCUMENTED[(prov && prov.type) || 'openai'];
  return (d && d.bytes) || 5 * 1024 * 1024;
}

/**
 * The image limit for one model.
 * Order: the user's own number for this model, then a documented provider limit, then the default.
 * `source` says which of those applied, so the UI can be honest about where the number came from.
 */
export function imageLimit(model, prov, settings) {
  const per = (settings && settings.imageLimits) || {};
  const own = model && per[model.id];
  if (Number.isFinite(Number(own)) && Number(own) > 0) {
    return { max: Math.floor(Number(own)), source: 'you', why: 'Set in Settings > Providers for this model.' };
  }
  const d = DOCUMENTED[(prov && prov.type) || 'openai'];
  if (d && d.max) return { max: d.max, source: 'provider', why: d.why };
  return {
    max: SAFE_DEFAULT,
    source: 'default',
    why: 'This provider publishes no per-message image limit, so K1 uses a safe default of ' + SAFE_DEFAULT + '.',
  };
}

/** A short sentence for the composer counter and the over-limit warning. */
export function limitNote(model, prov, settings) {
  const r = imageLimit(model, prov, settings);
  return { max: r.max, source: r.source, text: r.max + ' picture' + (r.max === 1 ? '' : 's') + ' per message' + (r.source === 'provider' ? ' (provider limit)' : r.source === 'you' ? ' (your setting)' : ' (K1 default)') };
}
