// Read Aloud: Android TextToSpeech through the K1 native bridge, with a deterministic fake engine
// for tests (window.__k1Tts). Speech is derived from the final answer's Markdown, never from the
// rendered screen, the message object or any hidden channel.
import { Speech } from './native.js';
import { parseBlocks, plainText } from './md.js';

const MAX_CHUNK = 300;
const BIG_TABLE = 8;

/** Split text at sentence boundaries (including the Bengali danda), then at word boundaries. */
export function chunkText(text, max = MAX_CHUNK) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?\u0964\u06d4])\s+/);
  const out = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const s of sentences) {
    if (!s) continue;
    if ((cur + ' ' + s).trim().length <= max) { cur = (cur ? cur + ' ' : '') + s; continue; }
    push();
    if (s.length <= max) { cur = s; continue; }
    // one very long sentence: split on spaces, then on code points so Unicode is never cut
    let rest = s;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(' ', max);
      if (cut < max * 0.4) cut = max;
      const head = rest.slice(0, cut).trim();
      if (head) out.push(head);
      rest = rest.slice(cut).trim();
    }
    cur = rest;
  }
  push();
  return out;
}

const walkList = (items, out) => {
  for (const it of items) {
    const t = plainText(it.text);
    if (t) out.push({ text: t });
    if (it.children && it.children.length) walkList(it.children, out);
  }
};

/** Ordered speakable parts of a Markdown answer: paragraphs, headings, list items, small tables. */
export function speechParts(md) {
  const out = [];
  for (const b of parseBlocks(md)) {
    if (b.type === 'heading') { const t = plainText(b.text); if (t) out.push({ text: t }); }
    else if (b.type === 'para') { const t = plainText(b.lines.join(' ')); if (t) out.push({ text: t }); }
    else if (b.type === 'quote') { const t = plainText(b.lines.join(' ')); if (t) out.push({ text: t }); }
    else if (b.type === 'list') walkList(b.items, out);
    else if (b.type === 'table') out.push({ table: b });
    // fenced code, rules and raw markup are not spoken
  }
  return out;
}

const cellText = (c) => plainText(String(c || ''));

/** Turn table rows into "header: value" sentences, row by row. */
export function tableSentences(t) {
  const cols = t.head.length;
  const head = t.head.map(cellText);
  const rows = t.rows.map((r) => r.slice(0, cols).concat(Array(Math.max(0, cols - r.length)).fill('')));
  const out = [];
  rows.forEach((r) => {
    const bits = [];
    r.forEach((c, i) => {
      const v = cellText(c);
      if (!v) return;
      bits.push((head[i] ? head[i] + ': ' : '') + v);
    });
    if (bits.length) out.push(bits.join('. ') + '.');
  });
  return out;
}

/** Expand parts into utterances. Large tables are announced and offered as a manual action. */
export function utterancesOf(parts) {
  const out = [];
  for (const p of parts) {
    if (p.table) {
      const n = p.table.rows.length;
      if (n > BIG_TABLE) {
        out.push({ text: 'Table with ' + n + ' rows and ' + p.table.head.length + ' columns. Tap Read on the table to hear it.' });
        out.push({ skip: true, table: p.table });
      } else {
        tableSentences(p.table).forEach((s) => out.push({ text: s }));
      }
    } else if (p.text) out.push({ text: p.text });
  }
  const chunks = [];
  for (const u of out) {
    if (u.skip) { chunks.push(u); continue; }
    chunkText(u.text).forEach((t) => chunks.push({ text: t }));
  }
  return chunks;
}

/** Bengali text is spoken with a Bengali voice when the phone has one. */
export const langOf = (text) => (/[\u0980-\u09ff]/.test(String(text || '')) ? 'bn' : 'en');

export class Reader {
  constructor(engine) {
    this.engine = engine;
    this.state = 'idle'; // idle | playing | paused | error
    this.messageId = null;
    this.session = 0;
    this.chunks = [];
    this.index = 0;
    this.voiceId = '';
    this.rate = 1;
    this.error = '';
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { this.listeners.forEach((fn) => { try { fn(this); } catch (e) { /* a listener must not break playback */ } }); }

  get busy() { return this.state === 'playing' || this.state === 'paused'; }
  speaking(messageId) { return this.busy && this.messageId === messageId; }

  async voices() {
    try { return await this.engine.voices(); } catch (e) { return { available: false, voices: [], error: String(e.message || e) }; }
  }

  configure({ voiceId, rate } = {}) {
    if (voiceId !== undefined) this.voiceId = String(voiceId || '');
    if (rate !== undefined) this.rate = Math.max(0.5, Math.min(2.5, Number(rate) || 1));
  }

  /** Start reading a message from the beginning (or from a chosen table). */
  async play(messageId, parts, opts = {}) {
    const chunks = opts.chunks || utterancesOf(parts);
    this.session++;
    const session = this.session;
    await this.engine.stop().catch(() => {});
    this.chunks = chunks.filter((c) => !c.skip);
    if (!this.chunks.length) {
      this.state = 'error';
      this.messageId = messageId;
      this.error = 'This answer has nothing that can be read aloud.';
      this.emit();
      return;
    }
    this.messageId = messageId;
    this.index = 0;
    this.state = 'playing';
    this.error = '';
    this.emit();
    await this._run(session);
  }

  async _run(session) {
    while (this.index < this.chunks.length) {
      if (session !== this.session) return;
      const chunk = this.chunks[this.index];
      const voice = this.voiceId || '';
      try {
        await this.engine.speak(chunk.text, { voiceId: voice, rate: this.rate, lang: langOf(chunk.text) });
      } catch (e) {
        if (session !== this.session) return;
        this.state = 'error';
        this.error = String((e && e.message) || e || 'Speech failed.');
        this.emit();
        return;
      }
      if (session !== this.session) return;
      this.index++;
    }
    this.state = 'idle';
    this.messageId = null;
    this.chunks = [];
    this.index = 0;
    this.emit();
  }

  pause() {
    if (this.state !== 'playing') return;
    this.session++;
    this.state = 'paused';
    this.engine.stop().catch(() => {});
    this.emit();
  }

  resume() {
    if (this.state !== 'paused') return;
    this.session++;
    const session = this.session;
    this.state = 'playing';
    this.emit();
    this._run(session);
  }

  stop() {
    this.session++;
    const was = this.state;
    this.state = 'idle';
    this.messageId = null;
    this.chunks = [];
    this.index = 0;
    this.error = '';
    this.engine.stop().catch(() => {});
    if (was !== 'idle') this.emit();
  }
}

/** The engine used in the app: the native bridge on Android, a fake in tests, speechSynthesis in a browser. */
function makeEngine() {
  if (typeof window !== 'undefined' && window.__k1Tts) return window.__k1Tts;
  if (Speech && Speech.available) return Speech;
  return webEngine();
}

function webEngine() {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  return {
    available: !!synth,
    async voices() {
      if (!synth) return { available: false, voices: [] };
      const vs = synth.getVoices().map((v) => ({ id: v.voiceURI, name: v.name, lang: v.lang, local: v.localService !== false }));
      return { available: vs.length > 0, engine: 'browser', voices: vs };
    },
    speak(text, opts) {
      return new Promise((resolve, reject) => {
        if (!synth) { reject(new Error('Speech is not available here.')); return; }
        const u = new SpeechSynthesisUtterance(text);
        if (opts && opts.rate) u.rate = opts.rate;
        if (opts && opts.voiceId) { const v = synth.getVoices().find((x) => x.voiceURI === opts.voiceId); if (v) u.voice = v; }
        u.onend = () => resolve();
        u.onerror = (e) => reject(new Error('Speech error: ' + (e && e.error ? e.error : 'unknown')));
        synth.speak(u);
      });
    },
    stop() { return new Promise((res) => { try { synth && synth.cancel(); } catch (e) { /* ignore */ } res(); }); },
  };
}

export const reader = new Reader(makeEngine());
