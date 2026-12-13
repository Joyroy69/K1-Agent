// K1 (Android) - UI layer. All data stays on this phone.
import { $, $$, esc, uid, fmtBytes, fmtTok, ago, dayKey, dayKeyAgo, copyText } from './util.js';
import { db, kvGet, kvSet } from './db.js';
import { secure, fs, App, Termux, AllFiles, Work, Launch, setBars, isNative, Speech, bridgeStatus, Camera } from './native.js';
import * as D from './diag.js';
import { highlight, langOf } from './highlight.js';
import { diffHtml } from './diffview.js';
import { BINARY_EXT, isGitInternal } from './tools.js';
import { PRESETS, QUICK_FILL, listModels, popularModels, likelySeesImages, fetchModelMeta, errorKind } from './providers.js';
import { getTermuxPath, setTermuxPath, hasCustomTermuxPath, runTermux, isRiskyCommand } from './termux.js';
import * as CI from './ci.js';
import { renderMarkdown, tableData, tableMarkdown, tableCsv } from './md.js';
import { reader, speechParts, tableSentences } from './tts.js';
import { reasoningFor, choiceLabel, chipLabel, chipParts, reasoningKey, describeRequest, serializeReasoning, fieldsText, metaFresh, SOURCE_LABEL } from './capabilities.js';
import * as A from './agent.js';
import * as G from './git.js';
import { isSecretPath, isEnvLike, maskEnv, protectionOn, scrub, redactPatterns } from './secrets.js';
import { SUPPORT_EMAIL, APP_VERSION, UPDATE_CHANNEL } from './config.js';
import { checkUpdate, isNewer, REPO_URL } from './update.js';
import { officeText, isOffice, isPdf, pdfText, PDF_MAX_BYTES } from './docs.js';
import { prepareImage } from './image.js';
import { imageLimit, maxEdge, SAFE_DEFAULT } from './imagelimits.js';
import { isHtmlName, bundleFromFolder, bundleText } from './preview.js';
import { testServer, saveSecret, dropSecret, getSecret, remoteFolderOf, rememberServer, closeServer, remoteRead, remoteWrite, BIG_FILE } from './remote.js';
import { scratchFolder, scratchFiles, scratchCount, scratchClear, scratchUsage, SCRATCH_CAP } from './scratch.js';
import { toolLabel, opLabel } from './toollabels.js';
import { openEditor } from './editor.js';

const S = {
  settings: null, providers: [], models: [], folders: [], chats: [],
  chat: null, folder: null, think: 'off', running: false, abort: null, runChat: null,
  approvals: new Map(), approvalTm: new Map(), els: new Map(), attach: [], sheetStack: [], queue: [],
  msgCache: new Map(), liveGen: new Set(), autoRead: new Set(), ttsMsg: null, ttsVoices: null, runReasoning: null,
};
const ICON = (n) => '<svg class="ic"><use href="#i-' + n + '"/></svg>';
/** The folder the file tools work on right now: the project, or this chat's Scratch desk. */
const curF = () => S.folder || (S.chat ? scratchFolder(S.chat.id) : null);
const folderFor = (id) => (String(id || '').startsWith('scratch-') ? scratchFolder(String(id).slice(8)) : (S.folders.find((x) => x.id === id) || S.folder));
const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);

// ------------------------------------------------------------ helpers
let toastT; let toastH;
/** Picks the look of a notification from its wording: ok, warn, err or info. */
function toastKind(t) {
  if (/^(nothing|open a folder|pick or type|add your git|clone does not)/i.test(t)) return 'warn';
  if (/could not|couldn't|can't|cannot|failed|went wrong|rejected|denied|not a k1|no backup|not found|no connection|error/i.test(t)) return 'err';
  if (/^(saved|saving|copied|done|cloned|undone|restored|reported|remembered|token saved|key updated|provider saved|git removed|git identity saved|repository created|all conversations deleted|committed|pushed|pulled|fetched)/i.test(t)) return 'ok';
  return 'info';
}
/** Notification levels. Quiet (the default) shows only errors, warnings and results of long tasks (opts.result). Everything else (confirmations of things the screen already shows) appears only in All. */
const shows = (kind, opts) => !(!S.settings || S.settings.quietToasts !== false) || kind === 'err' || kind === 'warn' || !!opts.result || !!opts.action;
/** One quiet status line above the message box: offline, waiting, provider busy. Replaces popups for these. */
let netTimer;
function netLine(text) {
  const el = $('#netLine'); if (!el) return;
  clearTimeout(netTimer);
  if (!text) { if (!el.classList.contains('hidden')) { el.classList.add('hidden'); el.innerHTML = ''; } return; }
  el.innerHTML = '<span class="spin"></span><span>' + esc(text) + '</span>'; el.classList.remove('hidden');
  if (/^Offline/.test(text)) netTimer = setTimeout(() => netLine('Still waiting. Tap Stop to cancel.'), 5 * 60 * 1000);
}
/** Shows "Copied" on the button itself for a moment, instead of a popup. */
function flashCopied(el, ok) {
  if (!ok || !el) { toast('Could not copy'); return; }
  const lbl = el.querySelector && el.querySelector('.lbl');
  if (lbl) { const o = lbl.textContent; lbl.textContent = 'Copied'; setTimeout(() => { lbl.textContent = o; }, 1400); return; }
  const u = el.querySelector && el.querySelector('use');
  if (u) { const o = u.getAttribute('href'); u.setAttribute('href', '#i-check'); setTimeout(() => u.setAttribute('href', o), 1400); }
}
const TOAST_ICON = { ok: 'check', err: 'alert', warn: 'alert', info: 'info' };
/** Shortens one very long word (a URL, a path) in the middle, so both its start and its end stay visible. */
const midCut = (t) => String(t).replace(/\S{38,}/g, (w) => w.slice(0, 20) + '\u2026' + w.slice(-14));
/** Swipe a notification left, right or up to dismiss it. */
function swipeable(el) {
  if (el._sw) return; el._sw = true;
  let x0 = 0; let y0 = 0; let dx = 0; let dy = 0; let on = false; let id = null;
  const base = 'translate(-50%,0)';
  el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; on = true; id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = dy = 0; el.style.transition = 'none'; try { el.setPointerCapture(id); } catch (x) { /* ignore */ } });
  el.addEventListener('pointermove', (e) => {
    if (!on) return; dx = e.clientX - x0; dy = Math.min(0, e.clientY - y0);
    if (Math.abs(dx) > 6 || dy < -6) el._moved = true;
    el.style.transform = 'translate(calc(-50% + ' + dx + 'px),' + dy + 'px)';
    el.style.opacity = String(Math.max(0.15, 1 - Math.max(Math.abs(dx) / 260, -dy / 120)));
  });
  const end = () => {
    if (!on) return; on = false; try { el.releasePointerCapture(id); } catch (x) { /* ignore */ }
    el.style.transition = '';
    if (Math.abs(dx) > 70 || dy < -40) {
      const out = dx > 70 ? 'calc(-50% + 140%)' : dx < -70 ? 'calc(-50% - 140%)' : '-50%';
      el.style.transform = 'translate(' + out + ',' + (dy < -40 ? '-80px' : '0') + ')'; el.style.opacity = '0';
      clearTimeout(toastT); toastH = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('show'); el.style.transform = el.style.opacity = ''; }, 200);
    } else { el.style.transform = el.style.opacity = ''; if (!el.classList.contains('show')) el.style.transform = base; }
    setTimeout(() => { el._moved = false; }, 0);
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}
// While a notification is on screen the first touch anywhere only dismisses it (nothing else is triggered); the next touch works normally.
let tapEat = 0;
document.addEventListener('pointerdown', (e) => {
  const el = $('#toast'); if (!el || el.classList.contains('hidden') || !el.classList.contains('show') || el.contains(e.target)) return;
  if (el._dismiss) el._dismiss(); tapEat = Date.now() + 700; e.stopPropagation();
}, true);
document.addEventListener('click', (e) => { if (tapEat && Date.now() < tapEat) { tapEat = 0; e.stopPropagation(); e.preventDefault(); } }, true);
/** Notification: a short pill for one line, a card when there is a detail. Tap a card to see the full text and copy it. `opts.action = { label, fn }` adds a button. */
function toast(t, opts = {}) {
  const el = $('#toast'); if (!el) return; const text = String(t == null ? '' : t).trim(); if (!text) return;
  const kind = opts.kind || toastKind(text);
  if (!shows(kind, opts)) return;
  let title = text; let detail = '';
  const cut = /^(.{3,60}?)(?: \u00b7 |: )(.+)$/.exec(text);
  if (cut) { title = cut[1]; detail = cut[2]; } else if (text.length > 70) { const m = /^(.{20,70}?[.!?])\s+(.+)$/.exec(text); if (m) { title = m[1]; detail = m[2]; } }
  const card = !!detail || !!opts.action;
  let open = false;
  const draw = () => {
    el.className = 'toast ' + kind + (card ? ' card' : ' pill') + (open ? ' open show' : ' show');
    el.innerHTML = '<span class="tic">' + ICON(TOAST_ICON[kind]) + '</span><span class="ttx"><span class="tt1">' + esc(open ? title : midCut(title)) + '</span>' + (detail ? '<span class="tt2">' + esc(open ? detail : midCut(detail)) + '</span>' : '') + '</span>' +
      (opts.action ? '<button type="button" class="tact" data-a="1">' + esc(opts.action.label) + '</button>' : ''); 
  };
  draw(); el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  const hide = () => { el.classList.remove('show'); toastH = setTimeout(() => el.classList.add('hidden'), 220); };
  const arm = (ms) => { clearTimeout(toastT); toastT = setTimeout(hide, ms); };
  clearTimeout(toastH);
  el._dismiss = hide;
  swipeable(el);
  el.onclick = async (e) => {
    if (el._moved) { el._moved = false; return; }
    if (e.target.closest('[data-a]')) { try { opts.action.fn(); } catch (x) { /* ignore */ } hide(); return; }
    if (card && !open) { open = true; draw(); el.classList.add('show'); arm(9000); return; }
    hide();
  };
  arm(kind === 'err' || card ? 4200 : 2400);
  if (kind === 'err') D.log('error', text);
}
window.__toast = toast;
window.__errLine = errLine;
window.__errTest = (t) => { const d = explainGitError(t); return d; };
function confirmBox(title, text, yes = 'OK', html) {
  return new Promise((res) => {
    $('#dlgTitle').textContent = title; if (html) $('#dlgText').innerHTML = html; else $('#dlgText').textContent = text;
    $('#dlgText').classList.toggle('pf-host', !!html); $('#dlgYes').firstElementChild.textContent = yes;
    $('#dialog').classList.remove('hidden');
    const done = (v) => { $('#dialog').classList.add('hidden'); $('#dlgText').classList.remove('pf-host'); $('#dlgYes').onclick = $('#dlgNo').onclick = null; res(v); };
    $('#dlgYes').onclick = () => done(true); $('#dlgNo').onclick = () => done(false);
  });
}
/** Dialog with two actions plus Cancel. Resolves 0 (first), 1 (second) or -1 (cancel). */
function choiceBox(title, text, labels, opts) {
  const noCancel = !!(opts && opts.noCancel); const stack = !!(opts && opts.stack);
  return new Promise((res) => {
    $('#dlgYes').parentElement.classList.toggle('stack', stack);
    $('#dlgTitle').textContent = title; $('#dlgText').textContent = text;
    $('#dlgYes').firstElementChild.textContent = labels[0]; $('#dlgAlt').firstElementChild.textContent = labels[1] || ''; $('#dlgAlt').classList.toggle('hidden', labels.length < 2);
    if (noCancel) $('#dlgNo').classList.add('hidden');
    $('#dialog').classList.remove('hidden');
    const done = (v) => { $('#dialog').classList.add('hidden'); $('#dlgYes').parentElement.classList.remove('stack'); $('#dlgAlt').classList.add('hidden'); $('#dlgNo').classList.remove('hidden'); $('#dialog').onclick = null; $('#dlgYes').onclick = $('#dlgNo').onclick = $('#dlgAlt').onclick = null; res(v); };
    $('#dlgYes').onclick = () => done(0); $('#dlgAlt').onclick = () => done(1); $('#dlgNo').onclick = () => done(-1);
    if (noCancel) $('#dialog').onclick = (e) => { if (e.target === $('#dialog')) done(-1); };
  });
}
function applyTheme() {
  const t = S.settings.theme;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  try { localStorage.setItem('k1-theme', t); } catch (e) { /* ignore */ }
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (bg) document.querySelectorAll('meta[name=theme-color]').forEach((m) => m.setAttribute('content', bg));
  setBars(dark, bg || undefined);
}
function fitViewport() {
  const set = () => document.documentElement.style.setProperty('--vh', (window.visualViewport ? window.visualViewport.height : innerHeight) + 'px');
  set();
  if (window.visualViewport) { visualViewport.addEventListener('resize', set); visualViewport.addEventListener('scroll', set); }
  addEventListener('resize', set);
}
const modelLabel = (m) => {
  const l = m.label || m.apiModel; const pv = S.providers.find((q) => q.id === m.providerId);
  return pv && l.endsWith(' (' + pv.name + ')') ? l.slice(0, -(pv.name.length + 3)) : l; // the provider is shown on its own line in the picker
};
const modelProvider = (m) => { const pv = S.providers.find((q) => q.id === m.providerId); return pv ? pv.name : ''; };
function openModelPicker() {
  const el = $('#modelSelect'); const multi = S.providers.length > 1; const cur = el.value;
  const back = document.createElement('div'); back.className = 'mpk-back';
  back.innerHTML = '<div class="mpk-card" role="listbox">' + S.models.map((m) => '<button type="button" class="mpk-row" role="option" data-id="' + esc(m.id) + '"><span class="mpk-t"><span class="mpk-n">' + esc(modelLabel(m)) + '</span>' + (multi && modelProvider(m) ? '<span class="mpk-p">' + esc(modelProvider(m)) + '</span>' : '') + '</span><span class="mpk-r' + (m.id === cur ? ' on' : '') + '"></span></button>').join('') + '</div>';
  const close = () => back.remove(); const t0 = Date.now();
  back.onclick = (e) => { if (Date.now() - t0 < 450) return; // the tap that opened the picker must not close it
    const b = e.target.closest('.mpk-row'); if (b) { el.value = b.dataset.id; el.dispatchEvent(new Event('change')); close(); } else if (!e.target.closest('.mpk-card')) close(); };
  document.body.appendChild(back);
}
function currentModelId() { return $('#modelSelect').value || (S.models[0] && S.models[0].id); }

// ------------------------------------------------------------ boot
async function boot() {
  window.__stage = 'boot'; D.install(); fitViewport();
  // A build whose plugins never reached the bridge still renders; say so at once instead of letting
  // every native feature fail one by one with Capacitor's own wording.
  if (isNative) {
    bridgeStatus().then((b) => {
      S.bridge = b;
      if (b.ok) return;
      D.log('error', 'Native bridge unavailable: ' + (b.error || 'K1Native did not answer'));
      toast('This build cannot reach its Android bridge. See Settings > About > Diagnostics.');
    });
  }
  S.settings = await A.getSettings(); applyTheme(); CI.onBuild((w) => drawCi(w));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  window.__stage = 'settings-ok';
  S.providers = await A.getProviders(); S.models = await A.getModels(); S.folders = await A.getFolders(); S.folders.forEach(rememberServer);
  window.__stage = 'wiring'; wire();
  if (!S.models.length && !(await kvGet('setupSkipped', false))) { showSetup(true); document.documentElement.classList.add('ready'); window.__stage = 'ready'; return; }
  await enter(); document.documentElement.classList.add('ready'); window.__stage = 'ready';
  autoUpdateCheck().catch(() => {});
  Launch.onLaunch(() => Launch.take().then(handleLaunch)); Launch.take().then(handleLaunch);
}
/** Opens Android's permission screen; when the user comes back it checks the result. */
async function askAllFiles(done) {
  let r = null;
  try { r = await AllFiles.request(); } catch (e) { toast('Could not open the settings screen'); if (done) done(); return; }
  const check = async () => {
    const st = await AllFiles.status(); G.resetGitCache();
    toast(st.granted ? 'Fast file access is on' : 'Fast file access is still off');
    if (done) done();
  };
  // Android 8 to 10 answer with a small box; the answer is already in when the request returns (unless the settings page had to open)
  if (r && r.legacy && !r.settings) { await check(); return; }
  const back = async () => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', back);
    const st = await AllFiles.status(); G.resetGitCache();
    toast(st.granted ? 'Fast file access is on' : 'Fast file access is still off');
    if (done) done();
  };
  document.addEventListener('visibilitychange', back);
}
/** Once per install: ask for direct file access. It is optional; the app works without it, only slower. */
async function offerAllFiles() {
  if (!isNative) return;
  const st = await AllFiles.status();
  if (!st.supported || st.granted) return;
  if (await kvGet('allFilesAsked', 0) >= 2) return;
  await kvSet('allFilesAsked', (await kvGet('allFilesAsked', 0)) + 1);
  const r = await choiceBox('Fast file access', st.legacy ? 'Allow storage access so files and Git run at full speed, like Termux. Android asks once: tap Allow.' : 'Allow "All files access" so files and Git run at full speed, like Termux. Android opens a settings screen: turn on the switch for K1, then come back.', ['Allow', 'Not now'], { noCancel: true });
  if (r === 0) await new Promise((res) => askAllFiles(res));
}
async function enter() {
  $('#setup').classList.add('hidden');
  applyTts();
  fillModels();
  await loadChats();
  const last = await kvLast();
  const pending = await kvGet('draft:new', ''); // an unsent message in a new chat: open that new chat so it is there
  // The last place the user worked decides: a chat, or a folder without any chat (Files, Git).
  const place = await kvGet('lastPlace', null);
  const pf = place && place.kind === 'folder' ? S.folders.find((f) => f.id === place.id) : null;
  if (!pending && pf) {
    const lc = last && S.chats.find((c) => c.id === last);
    const mine = lc && lc.folderId === pf.id ? lc : S.chats.find((c) => c.folderId === pf.id); // chats are sorted newest first
    if (mine) await openChat(mine.id); else await newChat(pf);
    return;
  }
  if (!pending && last && S.chats.find((c) => c.id === last)) await openChat(last); else await newChat();
}
/** Remembers that the user last worked in this folder, with or without a chat, so the app opens there next time. */
function markFolder(f) { if (f) kvSet('lastPlace', { kind: 'folder', id: f.id, at: Date.now() }).catch(() => {}); }
function markChatPlace() { kvSet('lastPlace', { kind: 'chat', at: Date.now() }).catch(() => {}); }
async function kvLast() { const r = await db.get('kv', 'lastChat'); return r && r.value; }
function fillModels(sel) {
  const el = $('#modelSelect');
  if (!S.models.length) { el.innerHTML = '<option value="">Connect a model</option>'; return; }
  el.innerHTML = S.models.map((m) => '<option value="' + esc(m.id) + '">' + esc(modelLabel(m)) + '</option>').join('');
  const want = sel || (S.chat && S.chat.model) || S.settings.defaultModel;
  if (want && S.models.find((m) => m.id === want)) el.value = want;
}

// ------------------------------------------------------------ setup / add provider
/** Model chooser shared by setup and Settings: suggested models, on-demand full list with search, manual id. */
function modelPicker(box, prov, getKey, suggested, have) {
  const picked = new Set(); const manual = []; let all = null; let q = '';
  const present = new Set(have || []);
  const draw = () => {
    const pool = (all || suggested).filter((id) => !present.has(id));
    let ids = q ? pool.filter((id) => id.toLowerCase().includes(q)) : (all ? popularModels(pool, 8) : pool.slice(0, 8));
    const total = ids.length; ids = ids.slice(0, q ? 10 : 8);
    box.innerHTML =
      '<div class="h3">Models</div>' +
      (all ? '<input id="mpQ" class="inp" placeholder="Search ' + all.length + ' models" value="' + esc(q) + '" autocapitalize="off" autocomplete="off">' : '') +
      '<div id="mpList" style="max-height:230px;overflow:auto;margin:8px 0">' +
      (ids.map((id) => '<label class="row-item" style="padding:8px 12px"><input type="checkbox" class="cb" data-id="' + esc(id) + '"' + (picked.has(id) ? ' checked' : '') + '><span class="grow t">' + esc(id) + '</span></label>').join('') ||
        '<div class="note">' + (all ? 'No match. Type the model id below.' : 'No suggestions for this provider. Type a model id below or load the list.') + '</div>') +
      (all && !q && pool.length > ids.length ? '<div class="note">Popular models only. Search the other ' + (pool.length - ids.length) + ' or type any model id below.</div>' : (total > ids.length ? '<div class="note">Showing the first ' + ids.length + '. Search to narrow down.</div>' : '')) + '</div>' +
      manual.map((m) => '<div class="row-item"><div class="grow t">' + esc(m) + '</div><button class="icon-btn" data-rm="' + esc(m) + '" aria-label="Remove ' + esc(m) + '">' + ICON('x') + '</button></div>').join('') +
      '<div class="row" style="display:flex;gap:8px;margin-bottom:8px"><input id="mpMan" class="inp" style="flex:1" placeholder="Type a model id" autocapitalize="off" autocomplete="off"><button id="mpAdd" class="btn sm"><span class="lbl">Add</span></button></div>' +
      (all ? '' : '<button id="mpLoad" class="btn" style="width:100%"><span class="lbl">Load full list from provider</span></button>') + '<div id="mpMsg"></div>';
    $$('[data-id]', box).forEach((c) => c.onchange = () => { c.checked ? picked.add(c.dataset.id) : picked.delete(c.dataset.id); });
    $$('[data-rm]', box).forEach((b) => b.onclick = () => { manual.splice(manual.indexOf(b.dataset.rm), 1); draw(); });
    const add = () => { const v = $('#mpMan').value.trim(); if (v && !manual.includes(v) && !present.has(v)) manual.push(v); draw(); };
    $('#mpAdd').onclick = add; $('#mpMan').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    if ($('#mpQ')) { $('#mpQ').oninput = (e) => { q = e.target.value.trim().toLowerCase(); const pos = e.target.selectionStart; draw(); const n = $('#mpQ'); n.focus(); n.setSelectionRange(pos, pos); }; }
    if ($('#mpLoad')) $('#mpLoad').onclick = async () => {
      const key = await getKey(); if (!key) { $('#mpMsg').innerHTML = '<div class="err">Enter your API key first.</div>'; return; }
      const b = $('#mpLoad'); b.disabled = true; b.firstElementChild.textContent = 'Loading...';
      try { all = await listModels(prov, key); if (!all.length) throw new Error('The provider returned no models.'); draw(); }
      catch (e) { b.disabled = false; b.firstElementChild.textContent = 'Load full list from provider'; $('#mpMsg').innerHTML = '<div class="err">' + esc(e.message || 'Could not load the list') + '</div>'; }
    };
  };
  draw();
  return () => { const v = $('#mpMan'); if (v && v.value.trim() && !manual.includes(v.value.trim())) manual.push(v.value.trim()); return [...picked, ...manual]; };
}

function showSetup(first, title) {
  const box = $('#setup'); box.classList.remove('hidden');
  let preset = PRESETS[0]; let keep = { name: '', url: '', key: '' };
  let getPicked = () => [];
  const draw = () => {
    box.innerHTML = '<div class="wrap"><img class="logo" src="img/logo.png" alt="" width="72" height="72"><h1>' + (first ? 'Welcome to K1' : (title || 'Add a provider')) + '</h1>' +
      '<p class="sub">Use your own API key. It is stored encrypted on this phone and sent only to the provider you choose.</p>' +
      '<div class="pgrid">' + PRESETS.map((p) => '<button type="button" class="btn sm' + (p.key === preset.key ? ' on' : '') + '" data-p="' + p.key + '"><span class="lbl">' + p.name + '</span></button>').join('') + '</div>' +
      '<label class="field"><span>Name</span><input id="sName" value="' + esc(keep.name || preset.name) + '"></label>' +
      '<label class="field ' + (preset.key === 'custom' ? '' : 'hidden') + '" id="sUrlF"><span>Base URL (OpenAI-compatible)</span><input id="sUrl" placeholder="https://example.com/v1" value="' + esc(keep.url || preset.baseUrl) + '" autocapitalize="off"><small>Works with any OpenAI-compatible service or server on your own network. Tap one to fill it in:</small><div class="qf">' + QUICK_FILL.map((q, i) => '<button type="button" class="btn sm" data-qf="' + i + '"><span class="lbl">' + esc(q.name) + '</span></button>').join('') + '</div></label>' +
      '<label class="field"><span>API key</span><input id="sKey" type="password" placeholder="' + esc(preset.hint) + '" autocomplete="off" autocapitalize="off" value="' + esc(keep.key) + '"></label>' +
      '<div id="sPick"></div><div id="sMsg"></div>' +
      '<button id="sGo" class="btn primary" type="button" style="width:100%"><span class="lbl">Save provider</span></button>' +
      '<div class="safe">' + ICON('lock') + '<span>No account, no server. Chats and files never leave your phone except to your provider.</span></div>' +
      (first ? '<button id="sSkip" class="btn" type="button" style="width:100%"><span class="lbl">Skip for now</span></button><div class="note">Files, Git and Settings work without a model. You can connect one later in Settings, or when you start a chat.</div>'
        : '<button id="sCancel" class="btn" type="button" style="width:100%"><span class="lbl">Cancel</span></button>') + '</div>';
    $$('[data-p]', box).forEach((b) => b.onclick = () => { keep = { name: '', url: '', key: $('#sKey').value }; preset = PRESETS.find((p) => p.key === b.dataset.p); draw(); });
    const prov = () => ({ id: 'tmp', name: '', type: preset.type, baseUrl: (preset.key === 'custom' ? $('#sUrl').value : preset.baseUrl).trim() });
    getPicked = modelPicker($('#sPick'), { get baseUrl() { return prov().baseUrl; }, type: preset.type }, async () => $('#sKey').value.trim(), preset.models.map((x) => x), []);
    if (preset.models.length) { /* preselect the first two suggestions */ $$('[data-id]', box).slice(0, 2).forEach((c) => { c.checked = true; c.dispatchEvent(new Event('change')); }); }
    $('#sGo').onclick = go;
    if ($('#sCancel')) $('#sCancel').onclick = () => box.classList.add('hidden');
    if ($('#sSkip')) $('#sSkip').onclick = async () => { await kvSet('setupSkipped', true); await enter(); };
    $$('[data-qf]', box).forEach((b) => b.onclick = () => { const q = QUICK_FILL[Number(b.dataset.qf)]; $('#sName').value = q.name.replace(/ \(.*\)/, ''); $('#sUrl').value = q.baseUrl; $('#sKey').placeholder = q.hint; });
  };
  const go = async () => {
    const msg = $('#sMsg'); msg.innerHTML = '';
    const name = $('#sName').value.trim() || preset.name;
    const baseUrl = (preset.key === 'custom' ? $('#sUrl').value : preset.baseUrl).trim().replace(/\/+$/, '');
    const key = $('#sKey').value.trim();
    if (!baseUrl || !/^https?:\/\//.test(baseUrl)) { msg.innerHTML = '<div class="err">Enter a valid base URL.</div>'; return; }
    if (!key) { msg.innerHTML = '<div class="err">Enter your API key.</div>'; return; }
    const picked = [...new Set(getPicked())].slice(0, 20);
    if (!picked.length) { msg.innerHTML = '<div class="err">Pick or type at least one model.</div>'; return; }
    const same = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
    for (const q of S.providers) {
      if (same(q.baseUrl) === same(baseUrl) && await secure.get(A.keyName(q.id)) === key) { msg.innerHTML = '<div class="err">This provider is already added (' + esc(q.name) + '). Add more models from its card in Settings.</div>'; return; }
    }
    let uniq = name; for (let n = 2; S.providers.some((q) => q.name === uniq); n++) uniq = name + ' (' + n + ')';
    const prov = { id: uid(), name: uniq, type: preset.type, baseUrl };
    await secure.set(A.keyName(prov.id), key);
    S.providers.push(prov); await A.saveProviders(S.providers);
    picked.forEach((api) => S.models.push({ id: uid(), providerId: prov.id, apiModel: api, label: api + (S.providers.length > 1 ? ' (' + prov.name + ')' : '') }));
    await A.saveModels(S.models);
    toast('Provider saved');
    if (first) await enter(); else { $('#setup').classList.add('hidden'); fillModels(); if (S.sheetStack.length) openSettings(); }
  };
  draw();
}

/** Settings: add models to an existing provider. */
async function openAddModels(p) {
  const body = sheet('Add models', { back: openSettings });
  const preset = PRESETS.find((x) => x.baseUrl === p.baseUrl);
  const have = S.models.filter((m) => m.providerId === p.id).map((m) => m.apiModel);
  body.innerHTML = '<div class="note" style="text-align:left;margin-top:0">' + esc(p.name) + '</div><div id="amPick"></div><div id="amMsg"></div>';
  const get = modelPicker($('#amPick'), p, () => secure.get(A.keyName(p.id)), preset ? preset.models : [], have);
  const foot = $('#sheetFoot'); foot.classList.remove('hidden'); foot.innerHTML = '<button id="amSave" class="btn primary" style="width:100%"><span class="lbl">Add selected models</span></button>';
  $('#amSave').onclick = async () => {
    const add = [...new Set(get())].filter((id) => !have.includes(id));
    if (!add.length) { toast('Pick or type a model first.'); return; }
    add.forEach((api) => S.models.push({ id: uid(), providerId: p.id, apiModel: api, label: api + (S.providers.length > 1 ? ' (' + p.name + ')' : '') }));
    await A.saveModels(S.models); fillModels(); foot.classList.add('hidden'); toast(add.length + ' model(s) added'); openSettings();
  };
}

// ------------------------------------------------------------ chats
async function loadChats() {
  S.chats = (await db.all('chats')).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  drawChatList();
}
function drawChatList() {
  const q = $('#chatSearch').value.trim().toLowerCase();
  const list = S.chats.filter((c) => !q || (c.title || '').toLowerCase().includes(q));
  const row = (c) => {
    const f = S.folders.find((x) => x.id === c.folderId);
    return '<div class="chat-item' + (S.chat && S.chat.id === c.id ? ' on' : '') + '" data-id="' + c.id + '"><div class="t">' + esc(c.title || 'New chat') +
      '<span class="s">' + (f ? esc(f.name) + ' \u00b7 ' : '') + ago(c.updated) + '</span></div>' + (c.pinned ? '<svg class="ic pinmark"><use href="#i-pin"/></svg>' : '') +
      '<button class="icon-btn" data-menu="' + c.id + '" aria-label="Chat menu">' + ICON('dots') + '</button></div>';
  };
  const pinned = list.filter((c) => c.pinned), rest = list.filter((c) => !c.pinned);
  $('#chatList').innerHTML = list.length
    ? (pinned.length ? '<div class="chat-head">Pinned</div>' + pinned.map(row).join('') + (rest.length ? '<div class="chat-head">Recent</div>' : '') : '') + rest.map(row).join('')
    : '<div class="note">' + (q ? 'No chats match' : 'No chats yet') + '</div>';
}
let lpBlockUntil = 0; let lpOpenAt = 0; // while the opening finger is down the guard is open-ended; it ends 300 ms after the finger lifts
document.addEventListener('pointerup', () => { if (lpBlockUntil === Infinity) lpBlockUntil = Date.now() + 300; }, true);
document.addEventListener('touchend', () => { if (lpBlockUntil === Infinity) lpBlockUntil = Date.now() + 300; }, true);
/** Press and hold a chat row to open the same menu as the three dots. Works with the system long-press (contextmenu), so Android cannot steal it. */
function chatLongPress() {
  const list = $('#chatList'); let t = null, row = null, x0 = 0, y0 = 0;
  const cancel = () => { clearTimeout(t); t = null; if (row) { row.classList.remove('pressing'); row = null; } };
  const open = (r, pt) => {
    if ($('#rowMenu')) return; lpBlockUntil = Infinity; lpOpenAt = Date.now();
    try { if (navigator.vibrate) navigator.vibrate(12); } catch (err) { /* not supported */ }
    openRowMenu(r, r.dataset.id, pt);
  };
  list.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('[data-menu]')) return;
    const it = e.target.closest('.chat-item[data-id]'); if (!it) return;
    cancel(); row = it; x0 = e.clientX; y0 = e.clientY; it.classList.add('pressing');
    t = setTimeout(() => { const r = row; if (!r) return; const pt = { x: x0, y: y0 }; cancel(); open(r, pt); }, 400);
  });
  // Only real finger movement or a scroll cancels. A system pointercancel does not: Android sends it right when its own long press begins.
  list.addEventListener('pointermove', (e) => { if (t && (Math.abs(e.clientX - x0) > 12 || Math.abs(e.clientY - y0) > 12)) cancel(); });
  list.addEventListener('pointerup', cancel, true); list.addEventListener('scroll', cancel, true);
  list.addEventListener('touchmove', (e) => { const f = e.touches[0]; if (t && f && (Math.abs(f.clientX - x0) > 12 || Math.abs(f.clientY - y0) > 12)) cancel(); }, { passive: true });
  list.addEventListener('contextmenu', (e) => {
    const it = e.target.closest('.chat-item[data-id]'); if (!it) return;
    e.preventDefault(); const pt = { x: e.clientX || x0, y: e.clientY || y0 }; cancel(); open(it, pt);
  });
}
/** Text size of command output (the A- and A+ buttons); kept between visits. */
function outFs() { let v = 11; try { v = Number(localStorage.getItem('k1.outfs') || localStorage.getItem('kdex.outfs')) || 11; } catch (e) { /* storage blocked */ } return Math.max(8, Math.min(16, v)); }
function setOutFs(n) { n = Math.max(8, Math.min(16, n)); document.documentElement.style.setProperty('--outfs', n + 'px'); document.querySelectorAll('.fnum').forEach((b) => { b.textContent = n; b.classList.toggle('chg', n !== 11); }); try { localStorage.setItem('k1.outfs', String(n)); } catch (e) { /* storage blocked */ } }
setOutFs(outFs());
function closeRowMenu() {
  const m = $('#rowMenu'); if (m) m.remove(); const c = $('#rowScrim'); if (c) c.remove();
  document.querySelectorAll('.menu-on').forEach((x) => x.classList.remove('menu-on'));
  document.querySelectorAll('.dimming').forEach((x) => x.classList.remove('dimming'));
}
/** Dims the other rows while a menu is open; the pressed row stays distinct. */
function markMenuRow(row, list) { if (!row || !list) return; row.classList.add('menu-on'); list.classList.add('dimming'); }
/** Small menu next to a chat row: Pin, Rename, Delete. */
function openRowMenu(btn, id, pt) {
  closeRowMenu(); if (!pt) lpBlockUntil = 0;
  const c = S.chats.find((x) => x.id === id); if (!c) return;
  // A transparent layer under the menu: the first tap outside only closes the menu and does nothing else.
  const sc = document.createElement('div'); sc.id = 'rowScrim'; sc.className = 'rowscrim';
  // Close on click (not pointerdown): the scrim must still be under the finger when the
  // synthesized click arrives, otherwise that click lands on the chat row underneath.
  // A tap has its own pointerdown on this layer; a click without one is the leftover of the finger that opened the menu.
  const away = (e) => { e.preventDefault(); e.stopPropagation(); if (!sc._down && Date.now() < lpBlockUntil) return; closeRowMenu(); };
  // Close the moment the finger touches (Android can swallow the first click after a long press). The layer stays a moment so that tap cannot reach the chat under it.
  sc.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); if (Date.now() - lpOpenAt < 150 && lpBlockUntil !== 0) return; sc._down = true; const mm = $('#rowMenu'); if (mm) mm.remove(); setTimeout(closeRowMenu, 450); });
  sc.addEventListener('click', away); sc.addEventListener('contextmenu', (e) => { if (Date.now() < lpBlockUntil) { e.preventDefault(); return; } away(e); });
  document.body.appendChild(sc);
  const m = document.createElement('div'); m.id = 'rowMenu'; m.className = 'rowmenu';
  m.innerHTML = '<button data-a="pin">' + ICON('pin') + '<span>' + (c.pinned ? 'Unpin' : 'Pin') + '</span></button><button data-a="rename">' + ICON('edit') + '<span>Rename</span></button><button data-a="del" class="danger">' + ICON('trash') + '<span>Delete</span></button>';
  document.body.appendChild(m);
  markMenuRow(btn.closest('.chat-item'), $('#chatList'));
  // Below the row, or above it when there is no room, like the file menu: the pressed row is never covered.
  // A long press and the three dots give the same place.
  const rowEl = btn.closest('.chat-item') || btn; const r = rowEl.getBoundingClientRect(); const mh = m.offsetHeight, mw = m.offsetWidth;
  m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(window.innerHeight - mh - 8, r.bottom + 4 + mh > window.innerHeight - 8 ? r.top - mh - 4 : r.bottom + 4)) + 'px';
  m.onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; closeRowMenu();
    const row = await db.get('chats', id); if (!row) return;
    if (b.dataset.a === 'pin') { row.pinned = !row.pinned; await db.put('chats', row); if (S.chat && S.chat.id === id) S.chat.pinned = row.pinned; await loadChats(); toast(row.pinned ? 'Pinned' : 'Unpinned'); }
    else if (b.dataset.a === 'rename') {
      const v = await askText('Rename chat', 'Chat name', row.title || 'New chat', true);
      if (!v) return;
      row.title = v.slice(0, 80); await db.put('chats', row); if (S.chat && S.chat.id === id) S.chat.title = row.title; await loadChats();
    } else {
      const busyHere = S.running && S.runChat && S.runChat.id === id;
      if (!await confirmBox('Delete chat?', 'This chat and its backups are removed from the phone.' + (busyHere ? ' Its running task stops too.' : ''), 'Delete')) return;
      if (S.running && S.runChat && S.runChat.id === id) { stopRun(); await waitIdle(); }
      await A.removeChat(id); await loadChats(); if (S.chat && S.chat.id === id) await newChat(null);
      await db.del('kv', 'draft:' + id).catch(() => {});
    }
  };
}
async function newChat(folder) {
  reader.stop();
  await flushDraft(); $('#input').value = ''; autoGrow();
  S.chat = { id: uid(), title: '', model: currentModelId(), think: S.settings.defaultThink || 'off', auto: !!S.settings.autoDefault && !(folder && folder.remote), folderId: folder ? folder.id : null, updated: Date.now() };
  S.folder = folder || null; S.think = S.chat.think; S.chat.fresh = true;
  S.els.clear(); if (!S.running) S.approvals.clear();
  fillModels(S.chat.model); drawCtx(); drawThink(); drawPlan(); $('#messages').innerHTML = ''; renderEmpty(); setRunning(S.running); updateApproveBar(); closeDrawer(); drawRing();
  await loadDraft();
}
/** Content shared from another app, or a notification tap: open the right chat and drop the shared text/files into the composer. */
async function handleLaunch(l) {
  if (!l || !$('#setup').classList.contains('hidden')) return;
  if (l.chat && (!S.chat || S.chat.id !== l.chat) && S.chats.find((c) => c.id === l.chat)) await openChat(l.chat);
  const sh = l.share; if (!sh) return;
  const used = (await db.byIndex('messages', 'chatId', S.chat.id)).length > 0;
  if (used) { const r = await choiceBox('Shared to K1', 'Add it to this chat, or start a new one?', ['New chat', 'This chat'], { noCancel: true }); if (r === -1) return; if (r === 0) await newChat(S.folder); }
  const txt = [sh.subject, sh.text].filter(Boolean).join('\n\n');
  const input = $('#input'); if (txt) { input.value = (input.value ? input.value + '\n\n' : '') + txt; autoGrow(); }
  const bad = [];
  for (const f of sh.files || []) { if (f.status === 'ok' && typeof f.text === 'string') S.attach.push({ name: f.name, text: f.text }); else bad.push(f.name); }
  if (bad.length) toast(bad.length === 1 ? bad[0] + " can't be read (too large or not text)." : bad.length + " files can't be read (too large or not text).");
  drawChips(); input.focus();
}
window.__k1Launch = handleLaunch;
async function openChat(id) {
  reader.stop();
  if (!(S.chat && S.chat.id === id)) { await flushDraft(); $('#input').value = ''; autoGrow(); }
  const live = S.running && S.runChat && S.runChat.id === id; // the task of this chat is still running: use its live chat object
  const c = live ? S.runChat : await db.get('chats', id); if (!c) return newChat();
  S.chat = c; S.folder = S.folders.find((f) => f.id === c.folderId) || null; S.think = c.think || 'off'; touchFolder(S.folder);
  await db.put('kv', { key: 'lastChat', value: id }); markChatPlace();
  fillModels(c.model); drawCtx(); drawThink(); drawPlan();
  S.els.clear(); if (!S.running) S.approvals.clear();
  if (!live) await A.repairHistory(id);
  const msgs = (await db.byIndex('messages', 'chatId', id)).sort((a, b) => a.id - b.id);
  const box = $('#messages'); box.innerHTML = '';
  followBottom = true; lastScrollTop = 0;
  if (!msgs.length) renderEmpty();
  msgs.forEach((m) => renderMsg(m));
  trimCont(); scrollEnd(true); closeDrawer(); drawChatList(); setRunning(S.running); updateApproveBar(); drawRing();
  await loadDraft();
}
/** Hand a text file to the user: share sheet when available; on the phone otherwise save it into a folder they pick; in a browser a normal download. */
async function saveOut(name, text) {
  const file = new File([text], name, { type: 'text/plain' });
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  if (isNative) {
    try {
      const f = await fs.pickFolder();
      await fs.writeText(f.uri, name, text);
      if (!S.folders.some((x) => x.uri === f.uri)) await fs.releaseFolder(f.uri).catch(() => {}); // a one-off save should not keep access to that folder
      toast('Saved ' + name + ' in ' + (f.name || 'the folder'));
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast('Could not save the file: ' + ((e && e.message) || 'unknown error')); }
    return;
  }
  try {
    const url = URL.createObjectURL(file); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Saving ' + name);
  } catch (e) { toast(await copyText(text) ? 'Could not download, copied instead' : 'Could not save the file'); }
}
function renderEmpty() {
  $('#messages').innerHTML = '<div class="empty"><img src="img/logo.png" alt="" width="64" height="64"><h2>How can I help?</h2><div>' +
    (S.folder ? 'Working in <b>' + esc(S.folder.name) + '</b>. Ask me to read, search or change files.' : 'Ask anything, attach files, or tap the <b>folder</b> button above to let me work on a project. You can add or change the folder any time.') + '</div></div>';
}
async function persistChat() {
  if (!S.chat) return;
  S.chat.updated = Date.now(); S.chat.model = currentModelId(); S.chat.think = S.think;
  S.chat.folderId = S.folder ? S.folder.id : null;
  await db.put('chats', S.chat); await db.put('kv', { key: 'lastChat', value: S.chat.id }); markChatPlace();
}

// ------------------------------------------------------------ context bar (folder chip)
function drawCtx() {
  $('#chipFolderName').textContent = S.folder ? S.folder.name : 'Add folder';
  const rm = !!(S.folder && S.folder.remote); // a server: no Git panel and no Termux terminal
  $$('#ctxBar .nf').forEach((b) => b.classList.toggle('hidden', !S.folder));
  if (rm) { $('#chipGit').classList.add('hidden'); $('#chipTerm').classList.add('hidden'); }
  const fu = $('#chipFolder use'); if (fu) fu.setAttribute('href', rm ? '#i-server' : '#i-folder');
  drawScratch();
  if (S.folder) { updateChangesChip(); if (!rm) updateGitChip(); }
  updateTermChip(); drawCi(CI.getBuild());
}
async function updateGitChip() {
  if (!S.folder) return;
  const b = await G.isRepo(S.folder).then((ok) => ok ? G.currentBranch(S.folder) : null).catch(() => null);
  $('#chipGitLbl').textContent = b || 'Git';
}
async function updateChangesChip() {
  drawScratch();
  if (!S.chat) return;
  const b = (await db.byIndex('backups', 'chatId', S.chat.id)).filter((x) => !x.undone);
  $('#chipChangesLbl').textContent = b.length ? 'Changes (' + b.length + ')' : 'Changes';
}

// ------------------------------------------------------------ message rendering
function nearBottom() {
  const m = $('#messages');
  return m.scrollHeight - m.scrollTop - m.clientHeight < 140;
}
function showJump() { const j = $('#jumpBtn'); if (j) j.classList.remove('hidden'); }
function hideJump() { const j = $('#jumpBtn'); if (j) j.classList.add('hidden'); }
// Following the stream is a decision the reader makes by scrolling: at the bottom we follow,
// a deliberate move up stops it until they come back or press Jump to latest.
let followBottom = true;
let lastScrollTop = 0;
function scrollEnd(force) {
  const m = $('#messages');
  if (force || followBottom || nearBottom()) { m.scrollTop = m.scrollHeight; lastScrollTop = m.scrollTop; hideJump(); }
  else showJump();
}
const thinkSeconds = (ms) => {
  const s = Number(ms || 0) / 1000;
  return (s < 10 ? s.toFixed(1) : String(Math.round(s))) + ' s';
};

/**
 * What a failed turn means and what the user can do about it. A refused reasoning level is its own
 * case: the request itself was fine, so the answer is "change the level", not "check your key".
 */
function errorNote(m) {
  if (!m.error || m.status !== 'error') return '';
  const e = m.error;
  const kind = e.kind || errorKind(e);
  const t = {
    'reasoning-rejected': ['Thinking level rejected', 'This model refused the level K1 sent. Open Thinking to pick another one, or use Auto.'],
    auth: ['Key rejected', 'The provider refused this key. Check it in Settings > Providers.'],
    'rate-limit': ['Rate limited', 'The provider is limiting this key right now. Wait a moment, then send again.'],
    quota: ['No credit left', 'This key is out of credit or quota with the provider.'],
    'not-found': ['Model or endpoint not found', 'Check the model id and the base URL in Settings > Providers.'],
    server: ['Provider problem', 'The provider returned a server error. This is on their side; try again shortly.'],
    network: ['No connection', 'K1 could not reach the provider. Check your internet and the base URL.'],
    'native-plugin': ['Android bridge missing', 'This build cannot reach Android. Open Settings > About > Diagnostics.'],
    cancelled: ['Stopped', 'You stopped this reply.'],
  }[kind];
  if (!t) return '';
  return '<div class="note err" data-err="' + esc(kind) + '"><b>' + esc(t[0]) + '</b> ' + esc(t[1]) +
    (e.status ? ' <span class="mut">(HTTP ' + e.status + ')</span>' : '') + '</div>';
}
/** The compact row: "Thought for 2.4 s" only when the provider gave us real timing. */
function thinkLabelOf(m, live, sv) {
  const showMs = !sv || sv.thinkDuration !== false;
  const summary = m.thoughtKind === 'summary';
  if (live && !m.text) return summary ? 'Reasoning summary\u2026' : 'Thinking\u2026';
  // Under 100 ms the timing is noise, not evidence: show the plain row instead of "0.0 s".
  if (showMs && m.thinkMs >= 100) return (summary ? 'Reasoning summary' : 'Thought') + ' for ' + thinkSeconds(m.thinkMs);
  return live ? (summary ? 'Reasoning summary\u2026' : 'Thinking\u2026') : (summary ? 'Reasoning summary' : 'Thought');
}
/** One computation shared by the HTML builder and the in-place painter, so they can never disagree. */
function thinkState(m, live, el, sv) {
  const vis = (sv && sv.thinkVisible) || 'auto';
  if (vis === 'hidden') return null;
  if (!m.thought) {
    // Explicit provider activity but no displayable text: one compact live row, no empty panel.
    if (live && m.thinkStatus && !m.text) return { row: 'Thinking\u2026', live: true };
    // No provider-visible reasoning: a plain row, never an empty expand button.
    if (!live && m.thinkMs >= 100 && sv && sv.thinkDuration !== false) return { row: thinkLabelOf(m, false, sv), live: false };
    return null;
  }
  let open;
  if (live) {
    if (vis === 'always') open = false;
    else if (vis === 'expanded') open = true;
    else open = sv && sv.thinkAutoCollapse === false ? true : !m.text;
    if (el.dataset.userOpen === '1') open = true;
    if (el.dataset.userClosed === '1') open = false;
  } else open = el.dataset.userOpen === '1' || (vis === 'expanded' && el.dataset.userClosed !== '1');
  return { open, text: live ? pacedThought(m, sv) : m.thought, label: thinkLabelOf(m, live, sv), live: !!live };
}
function thinkHtml(m, live, el, sv) {
  const st = thinkState(m, live, el, sv);
  if (!st) return '';
  if (st.row !== undefined) return '<div class="thinkrow' + (st.live ? ' live' : '') + '">' + ICON('bulb') + '<span class="lbl">' + esc(st.row) + '</span></div>';
  return '<details class="think' + (live ? ' live' : '') + '" data-tk="' + m.id + '"' + (st.open ? ' open' : '') + '><summary>' + ICON('bulb') +
    '<span class="lbl">' + st.label + '</span>' + (live ? '<span class="ind"></span>' : '') + ICON('chev') + '</summary><div class="tb">' + esc(st.text) + '</div></details>';
}
/**
 * Keeps one live reasoning card for as long as the same message streams.
 * Rebuilding the card on every chunk restarted its entrance animation and dropped the inner scroll
 * position, so this reuses the existing node and only appends text (with a short tail overlap so a
 * word split across two chunks is never glued back together wrong).
 */
const THINK_TAIL = 64;
// How far from the end the reader may sit and still be considered "following".
const THINK_SLACK = 24;
function thinkAtEnd(tb) { return tb.scrollHeight - tb.scrollTop - tb.clientHeight <= THINK_SLACK; }
function followThink(nd) {
  const tb = nd.querySelector('.tb');
  // A direct assignment, not scrollTo({behavior:'smooth'}): animating on every chunk is what made
  // the text jitter. Following is also a reader decision, so a manual scroll up suspends it.
  if (tb && nd.dataset.follow !== '0') tb.scrollTop = tb.scrollHeight;
}
function paintThink(el, st) {
  let nd = el.querySelector(':scope > details.think');
  let row = el.querySelector(':scope > .thinkrow');
  if (st.row !== undefined) {
    // A plain row carries no streamed body, so nothing needs preserving: rebuild it only on change.
    if (nd) { nd.remove(); nd = null; }
    if (!row) { row = document.createElement('div'); row.className = 'thinkrow'; row.innerHTML = ICON('bulb') + '<span class="lbl"></span>'; el.insertBefore(row, el.firstChild); }
    const cls = 'thinkrow' + (st.live ? ' live' : '');
    if (row.className !== cls) row.className = cls;
    const lbl = row.querySelector('.lbl');
    if (lbl.textContent !== st.row) lbl.textContent = st.row;
    return row;
  }
  if (row) { row.remove(); row = null; }
  const cls = 'think' + (st.live ? ' live' : '');
  if (!nd) {
    nd = document.createElement('details');
    nd.className = cls;
    nd.innerHTML = '<summary>' + ICON('bulb') + '<span class="lbl"></span><span class="ind"></span>' + ICON('chev') + '</summary><div class="tb"></div>';
    el.insertBefore(nd, el.firstChild);
    // Entrance plays once, on the frame the card first appears, and never again.
    nd.classList.add('anim');
    nd.addEventListener('animationend', () => nd.classList.remove('anim'), { once: true });
    nd.open = st.open;
    nd.dataset.follow = '1';
    nd.querySelector('summary').addEventListener('click', () => setTimeout(() => {
      if (nd.open) { el.dataset.userOpen = '1'; delete el.dataset.userClosed; }
      else { delete el.dataset.userOpen; el.dataset.userClosed = '1'; }
    }, 0));
    const tb0 = nd.querySelector('.tb');
    tb0.addEventListener('scroll', () => { nd.dataset.follow = thinkAtEnd(tb0) ? '1' : '0'; }, { passive: true });
  } else {
    if (nd.classList.contains('anim')) nd.classList.remove('anim');
    if (nd.open !== st.open) nd.open = st.open;
  }
  if (nd.className !== cls) nd.className = cls;
  const lbl = nd.querySelector('.lbl');
  if (lbl.textContent !== st.label) lbl.textContent = st.label;
  const tb = nd.querySelector('.tb');
  const cur = tb.textContent || '';
  if (st.text !== cur) {
    const grown = st.text.length > cur.length && st.text.startsWith(cur.slice(-THINK_TAIL));
    if (grown) tb.appendChild(document.createTextNode(st.text.slice(cur.length)));
    else tb.textContent = st.text;
    followThink(nd);
  }
  return nd;
}
/**
 * Paints the answer body and any trailing note without touching the reasoning card, which lives
 * above it and must survive untouched from one streaming frame to the next.
 */
function paintBody(el, note, body) {
  let noteEl = el.querySelector(':scope > .note');
  if (!note) { if (noteEl) noteEl.remove(); }
  else if (!noteEl) { noteEl = document.createElement('div'); el.insertBefore(noteEl, el.querySelector('.body')); }
  if (note && noteEl.outerHTML !== note) { noteEl.outerHTML = note; noteEl = el.querySelector(':scope > .note'); }
  let b = el.querySelector(':scope > .body');
  if (!body) { if (b) b.remove(); return; }
  if (!b) {
    b = document.createElement('div');
    b.className = 'body';
    const anchor = el.querySelector(':scope > .note');
    el.insertBefore(b, anchor ? anchor.nextSibling : el.querySelector('details.think') ? el.querySelector('details.think').nextSibling : el.firstChild);
  }
  if (b.innerHTML !== body) b.innerHTML = body;
}
function actsHtml(m, sv) {
  const busy = reader.speaking(m.id);
  let h = '<div class="acts">';
  h += '<button class="icon-btn" data-act="copy" aria-label="Copy answer">' + ICON('copy') + '</button>';
  h += '<button class="icon-btn" data-act="regen" aria-label="Regenerate answer">' + ICON('refresh') + '</button>';
  if (sv && sv.ttsOn && m.text && m.status !== 'error') {
    if (busy && reader.state === 'playing') h += '<button class="icon-btn tts-on" data-act="tts-pause" aria-label="Pause reading">' + ICON('pause') + '</button>';
    else if (busy) h += '<button class="icon-btn tts-on" data-act="tts-resume" aria-label="Resume reading">' + ICON('play') + '</button>';
    else h += '<button class="icon-btn" data-act="tts-play" aria-label="Read this answer aloud">' + ICON('speaker') + '</button>';
    if (busy) h += '<button class="icon-btn tts-on" data-act="tts-stop" aria-label="Stop reading">' + ICON('stop') + '</button>';
  }
  h += '<button class="icon-btn" data-act="more" aria-label="More actions for this answer" aria-haspopup="menu">' + ICON('more') + '</button>';
  return h + '</div>';
}

// Visual pacing: the network is never slowed down; the screen reveals received text at a
// readable rate, with a bounded backlog and a "Show full response" escape hatch.
const PACE = { instant: 0, smooth: 0.3, readable: 0.12 };
const paceState = new Map();
const pacePending = new Map();
let paceTimer = null;
function paceOf(m) {
  let p = paceState.get(m.id);
  if (!p) { p = { shown: 0, tShown: 0 }; paceState.set(m.id, p); }
  return p;
}
function pacedText(m) {
  const mode = (S.settings && S.settings.streamMode) || 'smooth';
  if (mode === 'instant' || m._showAll || m.status !== 'streaming') return m.text || '';
  const p = paceOf(m);
  const len = (m.text || '').length;
  if (p.shown > len) p.shown = len;
  return (m.text || '').slice(0, p.shown);
}
function pacedThought(m, sv) {
  const speed = (sv && sv.thinkSpeed) || 'smooth';
  if (speed === 'instant' || m.status !== 'streaming') return m.thought || '';
  return (m.thought || '').slice(0, paceOf(m).tShown);
}
function scheduleRender(m) {
  pacePending.set(m.id, m);
  if (!paceTimer) paceTimer = setTimeout(paceTick, 70);
}
function paceTick() {
  paceTimer = null;
  const items = [...pacePending.values()];
  pacePending.clear();
  const mode = (S.settings && S.settings.streamMode) || 'smooth';
  const tSpeed = (S.settings && S.settings.thinkSpeed) || 'smooth';
  for (const m of items) {
    if (m.status !== 'streaming' || mode === 'instant' || m._showAll) { renderMsg(m); continue; }
    const p = paceOf(m);
    const text = m.text || '';
    const backlog = text.length - p.shown;
    if (backlog > 0) {
      p.shown = Math.min(text.length, p.shown + Math.max(6, Math.ceil(backlog * PACE[mode])));
      if (text.length - p.shown > 700) p.shown = text.length - 700; // never hold back a huge tail
    }
    const thought = m.thought || '';
    if (tSpeed === 'instant') p.tShown = thought.length;
    else if (p.tShown < thought.length) p.tShown = Math.min(thought.length, p.tShown + Math.max(8, Math.ceil((thought.length - p.tShown) * (tSpeed === 'readable' ? 0.15 : 0.4))));
    renderMsg(m);
    if (p.shown < text.length || p.tShown < thought.length) pacePending.set(m.id, m);
  }
  if (pacePending.size && !paceTimer) paceTimer = setTimeout(paceTick, 70);
}

function renderMsg(m) {
  const box = $('#messages');
  const empty = $('.empty', box); if (empty) empty.remove();
  let el = S.els.get(m.id);
  if (!el) { el = document.createElement('div'); el.dataset.id = m.id; S.els.set(m.id, el); box.appendChild(el); }
  S.msgCache.set(m.id, m);
  if (S.msgCache.size > 400) S.msgCache.delete(S.msgCache.keys().next().value);
  if (m.status !== 'streaming') { paceState.delete(m.id); pacePending.delete(m.id); }
  el.style.display = m.auto || (m.role === 'assistant' && m.empty && !m.text && !m.thought) ? 'none' : '';
  const anchor = nearBottom() ? null : box.scrollTop;
  if (m.role === 'user') {
    el.className = 'msg user';
    el.innerHTML = (m.images && m.images.length ? '<div class="thumbs">' + m.images.map((i) => '<img alt="" src="data:' + i.mime + ';base64,' + i.data + '">').join('') + '</div>' : m.imagesRemoved ? '<div class="gone">' + m.imagesRemoved + ' picture' + (m.imagesRemoved > 1 ? 's' : '') + ' removed</div>' : '') +
      (m.fileData && m.fileData.length ? '<div class="ufiles">' + m.fileData.map((f, i) => '<button type="button" class="ufile" data-ufile="' + m.id + ':' + i + '" aria-label="Save ' + esc(f.name) + '">' + ICON('file') + '<span class="nm">' + esc(f.name) + '</span><span class="sz">' + esc(fmtBytes(f.size)) + '</span></button>').join('') + '</div>' : (m.files && m.files.length ? '<div class="fnames">' + m.files.map(esc).join(', ') + '</div>' : '')) +
      (m.text ? '<div class="bubble">' + esc(m.text) + '</div>' : '') + (m.steered ? '<div class="steer">Sent while working</div>' : '');
  } else if (m.role === 'assistant') {
    el.className = 'msg assistant';
    const live = m.status === 'streaming';
    const sv = S.settings || {};
    const txt = pacedText(m);
    // The reasoning card and the answer body are painted in place; only the parts that cannot
    // change while streaming (notes, actions, footer) go through innerHTML.
    const tp = thinkState(m, live, el, sv);
    const note = errorNote(m);
    // The typed note already says what happened, so the raw bracket line would only repeat it.
    const shown = note ? String(txt).replace(/\n*\[Error: [^\]]*\]\s*$/, '') : txt;
    let body = '';
    if (shown) body = renderMarkdown(shown);
    else if (live && !m.calls.length && !m.thought) body = '<span class="dots"></span>';
    if (live && m.text && txt.length < m.text.length) body += '<button type="button" class="showall" data-act="showall">Show full response</button>';
    if (!live && (m.text || m.status === 'error')) {
      body += actsHtml(m, sv);
      if (m.tin || m.tout) body += '<div class="meta">' + fmtTok(m.tin) + ' in \u00b7 ' + fmtTok(m.tout) + ' out</div>';
    }
    if (!live && m.cont) body += '<div class="controw"><button class="btn primary sm" type="button" data-act="cont"><span class="lbl">Continue</span></button></div>';
    if (tp) paintThink(el, tp);
    else el.querySelectorAll(':scope > details.think, :scope > .thinkrow').forEach((n) => n.remove());
    paintBody(el, note, body);
    if (!body && !note && !tp) el.style.display = 'none'; else el.style.display = '';
  } else if (m.role === 'event') {
    el.className = 'msg event'; el.innerHTML = ICON('folder') + '<span>' + esc(m.label || '') + '</span>';
  } else if (m.role === 'tool') {
    el.className = 'msg tool-wrap';
    el.innerHTML = toolCard(m);
    if (m.name === 'update_plan' && m.steps) {
      const prev = $('.tool-wrap[data-plan]', box); // one live checklist: update it in place
      if (prev && prev !== el) { prev.innerHTML = el.innerHTML; S.els.set(m.id, prev); el.remove(); } else el.dataset.plan = '1';
    }
  }
  if (anchor !== null) box.scrollTop = anchor; // keep the reading position when a card above changes height
  scrollEnd();
}
const TOOL_ICON = { git_status: 'branch', git_diff: 'branch', git_log: 'branch', git_commit: 'branch', git_push: 'up', git_pull: 'down', unzip: 'file', zip: 'file', run_command: 'terminal', request_env_var: 'lock', start_job: 'terminal', check_job: 'terminal', stop_job: 'terminal', list_jobs: 'terminal', update_plan: 'list', save_notes: 'list', make_file: 'file', list_dir: 'folder', find_files: 'search', search: 'search', find_symbol: 'search', read_file: 'file', write_file: 'edit', edit_file: 'edit', delete_file: 'trash', web_fetch: 'search', view_image: 'file', project_map: 'folder', project_checks: 'list', check_tools: 'terminal', github_runs: 'branch', github_run_log: 'branch', github_issues: 'branch', calculate: 'list', convert_units: 'list', remember: 'file', clipboard_read: 'file', clipboard_write: 'file', set_alarm: 'list', set_timer: 'list', generate_image: 'file', pre_push_check: 'list', bump_version: 'edit', release: 'up', release_info: 'list', review_changes: 'search', report_findings: 'list' };
function planCard(m) {
  const done = m.steps.filter((x) => x.status === 'done').length;
  return '<div class="tool plan"><div class="th">' + ICON('list') + '<span class="nm">Plan</span><span class="pa">' + done + ' of ' + m.steps.length + ' done</span></div><div class="steps">' +
    m.steps.map((x) => '<div class="stp ' + x.status + '"><span class="dot"></span><span class="tx">' + esc(x.text) + '</span></div>').join('') + '</div></div>';
}
/** Plain card for reading a web page: site and page, a short status, and the reason when it fails. */
function webCard(m) {
  const st = m.status || 'running';
  const label = { running: 'Reading', pending: 'Waiting', applied: 'Done', rejected: 'Skipped', error: "Couldn't read", cancelled: 'Stopped' }[st] || st;
  const cls = st === 'applied' ? 'applied' : st === 'error' || st === 'cancelled' ? 'error' : st === 'pending' ? 'pending' : st;
  let host = '', page = '';
  try { const u = new URL((m.plan && m.plan.diff && m.plan.diff[0] && m.plan.diff[0].text) || m.args); host = u.hostname.replace(/^www\./, ''); page = (u.pathname + u.search).replace(/^\/$/, ''); } catch (e) { host = String(m.args || '').slice(0, 60); }
  if (page.length > 50) page = page.slice(0, 49) + '\u2026';
  let h = '<div class="tool wcard"><div class="th">' + ICON('globe') + '<span class="nm">Read web page</span><span class="st ' + cls + '">' + esc(label) + '</span></div>' +
    '<div class="wsite"><b>' + esc(host) + '</b>' + esc(page) + '</div>';
  if (st === 'error' && m.content) h += '<div class="wwhy">' + esc(String(m.content).replace(/^Error:\s*/i, '').split('\n')[0].slice(0, 140)) + '</div>';
  if (st === 'pending' && m.plan) {
    if (m.plan.tip) h += '<div class="wtip">You\u2019ve allowed ' + m.plan.tip + ' sites in this chat. Allow every website here so it stops asking?<br><button class="btn sm" data-tool="allweb" data-id="' + m.id + '"><span class="lbl">Allow every website</span></button></div>';
    h += '<div class="tf"><span style="flex:1"></span><button class="btn sm" data-tool="reject" data-id="' + m.id + '"><span class="lbl">Reject</span></button><button class="btn primary sm" data-tool="apply" data-id="' + m.id + '"><span class="lbl">Read</span></button></div>' +
      '<div class="tf"><button class="linkbtn" data-tool="always" data-id="' + m.id + '">Always allow ' + esc(host) + ' in this chat</button></div>';
  }
  return h + '</div>';
}
function findingsCard(m) {
  const f = m.findings || { items: [], summary: '' };
  let h = '<div class="tool rvcard"><div class="th">' + ICON('search') + '<span class="nm">Review</span><span class="pa">' + esc(m.args || '') + '</span></div>';
  if (!f.items.length) h += '<div class="rvok">' + ICON('check') + '<span>No problems found</span></div>';
  else h += f.items.map((x, i) => '<div class="rvrow"><span class="rvic sv-' + x.severity + '">' + ICON(x.severity === 'risk' ? 'warn' : x.severity === 'leftover' ? 'bug' : 'info') + '</span><div class="rvtx"><div class="rvt">' + esc(x.title) + '</div>' + (x.path ? '<div class="rvp">' + esc(x.path) + (x.line ? ':' + x.line : '') + '</div>' : '') + '</div><button class="btn sm" data-tool="fixfind" data-id="' + m.id + '" data-i="' + i + '"><span class="lbl">Fix</span></button></div>').join('');
  if (f.summary) h += '<div class="rvsum">' + esc(f.summary) + '</div>';
  return h + '</div>';
}
function toolCard(m) {
  if (m.name === 'update_plan' && m.steps) return planCard(m);
  if (m.name === 'report_findings' && m.findings) return findingsCard(m);
  if (m.name === 'web_fetch') return webCard(m);
  if (m.name === 'make_file' && m.file) {
    return '<div class="tool"><div class="th">' + ICON('file') + '<span class="nm">' + esc(m.file.name) + '</span><span class="pa">' + esc(fmtBytes(m.file.size)) + '</span></div>' +
      '<div class="tf"><span class="lbl" style="flex:1">Ready</span><button class="btn sm" data-tool="copyfile" data-id="' + m.id + '">' + ICON('copy') + '<span class="lbl">Copy</span></button>' +
      (isHtmlName(m.file && m.file.name) ? '<button class="btn sm iconly" data-tool="prevfile" data-id="' + m.id + '" aria-label="Preview">' + ICON('eye') + '</button>' : '') + '<button class="btn primary sm" data-tool="getfile" data-id="' + m.id + '">' + ICON('down') + '<span class="lbl">Download</span></button></div></div>';
  }
  const st = m.status || 'running';
  let h = '<div class="tool"><div class="th">' + ICON(TOOL_ICON[m.name] || 'file') + '<span class="nm">' + esc(toolLabel(m.name)) + '</span><span class="pa">' + esc(m.args || '') + '</span><span class="st ' + st + '">' + esc(st === 'running' ? 'working' : st) + '</span></div>';
  if (m.plan) {
    h += '<div class="diff">' + (m.plan.diff || []).map((l) => '<span class="dl ' + (l.t === 'add' ? 'a' : l.t === 'del' ? 'd' : l.t === 'warn' ? 'w' : 'c') + '">' + esc((l.t === 'add' ? '+ ' : l.t === 'del' ? '- ' : '  ') + (l.text || '')) + '</span>').join('') +
      (m.plan.more ? '<span class="dl c">... ' + m.plan.more + ' more lines</span>' : '') + '</div>';
    h += '<div class="tf"><span class="lbl" style="flex:1">' + esc(opLabel(m.plan.op)) + (m.plan.auto ? ' · allowed' : '') + (m.plan.risky && st === 'pending' ? ' · risky' : '') + (m.plan.outside && st === 'pending' ? ' · outside folder' : '') + ((m.plan.web || m.plan.path === 'git' || m.plan.path === 'zip' || m.plan.path === 'unzip' || m.plan.path === 'terminal' || m.plan.path === 'device' || m.plan.path === 'image' || m.plan.path === 'release' || m.plan.path === 'version') ? '' : ' · +' + m.plan.added + ' −' + m.plan.removed) + '</span>';
    if (st === 'pending' && m.plan.warn) h += '</div><div class="tf warnrow"><button class="btn sm" data-tool="reject" data-id="' + m.id + '"><span class="lbl">Cancel</span></button><span style="flex:1"></span><button class="btn sm" data-tool="apply" data-id="' + m.id + '"><span class="lbl">Push anyway</span></button><button class="btn primary sm" data-tool="fix" data-id="' + m.id + '"><span class="lbl">Fix it</span></button>';
    else if (st === 'pending') h += '<button class="btn sm" data-tool="reject" data-id="' + m.id + '"><span class="lbl">Reject</span></button><button class="btn primary sm" data-tool="apply" data-id="' + m.id + '"><span class="lbl">' + (m.plan.path === 'terminal' ? 'Run' : m.plan.web ? 'Read' : m.plan.path === 'image' ? 'Create' : m.plan.path === 'device' ? 'Allow' : m.plan.path === 'release' ? 'Release' : 'Apply') + '</span></button>' +
      ((m.plan.path === 'terminal' || m.plan.web) && m.plan.allowKeys && m.plan.allowKeys.length && !m.plan.risky && !m.plan.ask ? '</div><div class="tf"><button class="linkbtn" data-tool="always" data-id="' + m.id + '">Always allow ' + esc(m.plan.allowKeys.map((k) => k.replace(/^web:/, '')).join(', ')) + ' in this chat</button>' : '');
    else if (st === 'applied' && m.backupId) h += '<button class="btn sm" data-tool="undo" data-b="' + m.backupId + '">' + ICON('undo') + '<span class="lbl">Undo</span></button>';
    h += '</div>';
    if (m.plan.path === 'terminal' && m.content && st !== 'pending') { const oc = m.content.slice(-3000); h += '<pre class="out">' + esc(oc) + '</pre>' + (oc.split('\n').length > 12 ? '<div class="tf outx"><span class="fsz hidden"><button class="fbtn" data-tool="fs-" type="button" aria-label="Smaller text">A\u2212</button><button class="fnum' + (outFs() !== 11 ? ' chg' : '') + '" data-tool="fs0" type="button" aria-label="Reset text size">' + outFs() + '</button><button class="fbtn" data-tool="fs+" type="button" aria-label="Larger text">A+</button></span><span style="flex:1"></span><button class="linkbtn" data-tool="xout" type="button">Expand</button></div>' : ''); }
    if (m.check) h += '<div class="tf chk ' + (m.check.ok ? 'good' : 'bad') + '">' + ICON('shield-check') + '<span class="lbl" style="flex:1">' + (m.check.ok ? 'Check passed' : 'Check failed') + ' \u00b7 ' + esc(String(m.check.cmd).slice(0, 160)) + '</span></div>' + (m.check.ok ? '' : '<pre class="out">' + esc(m.check.text) + '</pre>');
    if (m.preview && m.preview.length) h += '<div class="genimg"><img alt="Generated picture" src="data:' + m.preview[0].mime + ';base64,' + m.preview[0].data + '"></div>';
  } else if (m.status === 'error' || m.status === 'cancelled') {
    h += '<pre class="out wrap">' + esc((m.content || '').slice(0, 400)) + '</pre>';
  }
  return h + '</div>';
}

// ------------------------------------------------------------ approvals
function pendingCount() { return S.approvals.size; }
/** True when the running task belongs to the chat on screen. */
function runHere() { return !!(S.running && S.runChat && S.chat && S.chat.id === S.runChat.id); }
function updateApproveBar() {
  const n = !S.running || runHere() ? pendingCount() : 0; const bar = $('#approveBar');
  drawRunStrip();
  if (!n) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden'); $('#approveText').textContent = n + ' waiting for your approval';
}
/** One line under the top bar while a task runs in another chat: where it is, and a way back. */
function drawRunStrip() {
  const el = $('#runStrip'); if (!el) return;
  if (!S.running || !S.runChat || runHere()) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const title = S.runChat.title || 'New chat';
  const wait = pendingCount() > 0;
  el.innerHTML = (wait ? '' : '<span class="spin"></span>') + '<span class="rs-t">' + (wait ? 'Waiting for your approval in ' : 'Working in ') + '\u201c' + esc(title) + '\u201d</span><button type="button" class="linkbtn" data-a="view"><span class="lbl">View</span></button>';
  el.classList.remove('hidden');
  $('[data-a=view]', el).onclick = () => openChat(S.runChat.id);
}
/** Resolves once the running task has ended (used before deleting its chat or starting another). */
async function waitIdle(ms = 8000) {
  const t0 = Date.now();
  while (S.running && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50));
}
function decide(id, v) {
  const r = S.approvals.get(Number(id)); if (!r) return;
  S.approvals.delete(Number(id)); S.approvalTm.delete(Number(id)); r(v); updateApproveBar();
}

// ------------------------------------------------------------ sending
const WEIRD_MIME = /^image\/(png|jpe?g|webp|gif)$/;
// Small ring next to the other composer icons: how full the chat history is for the chosen token-saving mode.
async function drawRing() {
  const btn = $('#ctxBtn'); if (!btn) return;
  const id = S.chat && S.chat.id; let u = null;
  try { if (id && !S.chat.fresh) u = await A.contextUsage(id); } catch (e) { u = null; }
  if (!u || !u.used || (S.chat && S.chat.id !== id)) { btn.classList.add('hidden'); return; }
  const r = 7.5, c = 2 * Math.PI * r, col = u.pct < 70 ? 'var(--ok)' : u.pct < 90 ? '#e0a14d' : 'var(--bad)';
  btn.innerHTML = '<svg class="ic" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="' + r + '" fill="none" stroke="currentColor" stroke-opacity=".22" stroke-width="2.2"/><circle cx="10" cy="10" r="' + r + '" fill="none" stroke="' + col + '" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="' + (c * u.pct / 100).toFixed(1) + ' ' + c.toFixed(1) + '" transform="rotate(-90 10 10)"/></svg>';
  btn.setAttribute('aria-label', 'Context ' + u.pct + '% used'); btn.title = 'Context ' + u.pct + '% used'; btn.dataset.pct = u.pct; btn.dataset.used = u.used; btn.dataset.budget = u.budget; btn.dataset.mode = u.mode;
  btn.classList.remove('hidden');
}
async function showRing() {
  const b = $('#ctxBtn'); const pct = b.dataset.pct, used = +b.dataset.used, budget = +b.dataset.budget;
  const k = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : String(n));
  const mode = b.dataset.mode.charAt(0).toUpperCase() + b.dataset.mode.slice(1);
  const v = await choiceBox('Context ' + pct + '% used', k(used) + ' of ' + k(budget) + ' tokens (' + mode + ' mode). When it fills up, older messages are summarised automatically.', ['OK', 'New chat'], { noCancel: true });
  if (v === 1) newChat(S.folder);
}
function setRunning(v) {
  S.running = v; if (!v) S.runChat = null;
  const stop = runHere(); const sb = $('#stopBtn'); if (sb) sb.classList.toggle('hidden', !stop);
  drawQueue(); drawRunStrip();
}
/** Back on the main screen. It never stops a task: while one runs it asks first, otherwise it needs a second press to leave. */
let backAt = 0; let backAsking = false;
async function onBackRoot() {
  if (backAsking) return;
  if (S.running) {
    backAsking = true;
    const v = await choiceBox('A task is running', 'Leaving now may stop it.', ['Stay', 'Leave'], { noCancel: true });
    backAsking = false;
    if (v === 1) App.exitApp();
    return;
  }
  if (Date.now() - backAt < 2000) { App.exitApp(); return; }
  backAt = Date.now();
  const h = $('#exitHint'); if (h) { h.classList.add('show'); clearTimeout(h._t); h._t = setTimeout(() => h.classList.remove('show'), 2000); }
}
window.__k1Back = onBackRoot;
function stopRun() {
  if (S.abort) S.abort.abort();
  [...S.approvals.keys()].forEach((id) => decide(id, 'reject'));
}
function noModelNotice() {
  const box = $('#messages'); const empty = $('.empty', box); if (empty) empty.remove();
  if ($('#nmNotice')) { $('#nmNotice').scrollIntoView(); return; }
  const d = document.createElement('div'); d.className = 'msg'; d.id = 'nmNotice';
  d.innerHTML = '<div class="card"><div class="t">Connect a model to chat</div><p>Files, Git and Settings work without one. To get replies, add a provider and your API key.</p><button class="btn primary sm" id="nmGo"><span class="lbl">Connect a model</span></button></div>';
  box.appendChild(d); d.scrollIntoView();
  $('#nmGo').onclick = () => { d.remove(); showSetup(false, 'Connect a model'); };
}
const lastSent = { text: '', at: 0 };
/** Some phone keyboards give back the word they were still composing right after the box is cleared. Clear it again if the same text returns. */
let ghostSeq = 0;
function ghostGuard(sent) {
  const input = $('#input'); const my = ++ghostSeq;
  [60, 200, 500, 1000].forEach((ms) => setTimeout(() => { if (my === ghostSeq && input.value.trim() === sent) { input.value = ''; autoGrow(); } }, ms));
}
async function send(regenerate) {
  if (S.running && runHere()) { // a task runs here: a typed message waits in line and joins at the next step
    if (regenerate) return;
    const qt = $('#input').value.trim();
    if (!qt && !S.attach.length) return;
    if (S.attach.length) { toast('Attachments can be added when the task is done', { kind: 'warn' }); return; }
    S.queue.push(qt); $('#input').value = ''; autoGrow(); dropDraft(false); ghostGuard(qt); drawQueue(); return;
  }
  if (S.running) { // a task runs in another chat: one task at a time, so ask what to do
    if (!regenerate && !$('#input').value.trim() && !S.attach.length) return;
    const v = await choiceBox('Another task is running', 'Finish or stop \u201c' + (S.runChat && S.runChat.title || 'New chat') + '\u201d before starting a new one here.', ['Wait', 'Stop it'], { noCancel: true });
    if (v !== 1) return;
    stopRun(); await waitIdle(); if (S.running) return;
  }
  const input = $('#input'); const text = regenerate ? '' : input.value.trim();
  if (!regenerate && !text && !S.attach.length) return;
  if (!regenerate && text && !S.attach.length && text === lastSent.text && Date.now() - lastSent.at < 4000) { input.value = ''; autoGrow(); return; }
  if (!S.models.length) { noModelNotice(); return; }
  const attach = regenerate ? [] : S.attach;
  const images = attach.filter((a) => a.img).map((a) => ({ mime: a.mime, data: a.data }));
  const files = attach.filter((a) => !a.img);
  if (!regenerate) {
    input.value = ''; autoGrow(); dropDraft(!!(S.chat && S.chat.fresh));
    // The pictures are now part of the message, so the private camera copies can go.
    if (S.attach.some((a) => a.path)) Camera.clear();
    S.attach = []; drawChips();
    if (text) { lastSent.text = text; lastSent.at = Date.now(); ghostGuard(text); }
  }
  if (S.chat.fresh && !S.chat.title) { S.chat.title = (text || (attach[0] && attach[0].name) || 'New chat').slice(0, 48); }
  const tu = $('#turnUndo'); if (tu) tu.remove();
  $$('.controw').forEach((x) => x.remove()); const pd = $('#planDone'); if (pd) pd.remove(); input.placeholder = 'Message K1';
  delete S.chat.fresh; await persistChat(); loadChats();
  const chat = S.chat; const folder = S.folder; const think = S.think; const planOn = !!chat.plan; let runOk = true; S.queue = [];
  const here = () => !!(S.chat && S.chat.id === chat.id); // false while the user looks at another chat: the task keeps running, the screen is not touched
  S.abort = new AbortController(); S.runChat = chat; setRunning(true);
  // The turn's snapshot: the chip keeps showing the live choice, and this records what this
  // generation actually uses so "next" can be marked while it streams.
  try {
    const mi = currentModelInfo();
    if (mi.model && mi.prov) {
      const rr = A.reasoningChoice(chat, mi.prov, mi.model.apiModel, S.settings);
      S.runReasoning = { key: rr.key, id: rr.id };
    }
  } catch (e) { S.runReasoning = null; }
  drawThink();
  Work.start('Working on your request'); const t0 = Date.now();
  const ui = {
    onUser: (m) => { if (here()) renderMsg(m); },
    onAssistant: (m) => { if (m.role === 'assistant' && m.status === 'streaming') { S.liveGen.add(m.id); if (S.liveGen.size > 200) S.liveGen.delete(S.liveGen.values().next().value); } if (here()) renderMsg(m); },
    onDelta: (m) => { if (here()) { netLine(''); scheduleRender(m); } },
    onTool: (m) => { if (!here()) return; renderMsg(m); if (m.status === 'applied' || m.status === 'rejected') updateChangesChip(); else if (m.name === 'make_file' && m.status === 'done') drawScratch(); },
    takeQueued: async () => { const q = S.queue.splice(0); drawQueue(); return q; }, hasQueued: () => S.queue.length > 0,
    requestSecret: (info, signal) => askSecret(info, signal), askUser: (q, opts, signal) => { Work.needs('A question is waiting for you', chat.id); return askChoice(q, opts, signal); }, watchBuild: (folder, sha, label) => { CI.watchBuild(folder, sha, label); },
    onNotice: (t) => { if (/^No connection/i.test(t)) { netLine('Offline. Waiting to reconnect...'); Work.start('Waiting for connection'); } else if (/^Back online/i.test(t)) { netLine(''); Work.start('Working on your request'); } else if (/busy/i.test(t)) netLine('The provider is busy. Trying again...'); else toast(t, { kind: 'warn' }); }, onMemory: (n) => toast('Remembered: ' + n[0]),
    requestApproval: (tm, signal) => new Promise((resolve) => {
      const first = !pendingCount(); S.approvals.set(tm.id, resolve); S.approvalTm.set(tm.id, tm); updateApproveBar();
      if (first) Work.needs('Waiting for your approval', chat.id);
      signal.addEventListener('abort', () => decide(tm.id, 'reject'), { once: true });
    }),
  };
  try {
    await A.runTurn({ chat, text, images, attachFiles: files, attachNames: attach.map((a) => a.name), folder, modelId: currentModelId(), think, plan: planOn, signal: S.abort.signal, ui, regenerate: !!regenerate });
    netLine('');
    if (!S.abort || !S.abort.signal.aborted) Work.done(true, 'Your request is done.', chat.id);
    D.log('run', 'Agent run \u00b7 ' + Math.round((Date.now() - t0) / 100) / 10 + 's');
  } catch (e) {
    runOk = false; netLine(''); D.log('error', 'Agent run failed: ' + (e.message || e)); Work.done(false, String(e.message || 'Something went wrong').slice(0, 120), chat.id);
    toast(e.message || 'Something went wrong', { kind: 'err' });
    const m = { chatId: chat.id, role: 'assistant', text: '[Error: ' + (e.message || 'failed') + ']', status: 'error', calls: [], at: Date.now(), error: { kind: errorKind(e), status: e.status || 0, message: String(e.message || 'failed').slice(0, 300) } };
    m.id = await db.put('messages', m); if (here()) renderMsg(m);
  }
  if (S.queue.length) { // a message that never got picked up goes back into the box so nothing is lost
    const left = S.queue.splice(0).join('\n'); ghostSeq++;
    if (here()) { const inp = $('#input'); inp.value = left + (inp.value ? '\n' + inp.value : ''); autoGrow(); toast('Your message was not sent. It is back in the box.', { kind: 'warn' }); }
  }
  const wasAway = !here(); const stopped = !!(S.abort && S.abort.signal.aborted);
  if (!wasAway && !stopped && runOk) autoReadLatest(chat);
  Work.stop(); setRunning(false); S.abort = null; S.runReasoning = null; updateApproveBar(); loadChats();
  if (wasAway) { if (!stopped) toast('Task finished in \u201c' + (chat.title || 'New chat') + '\u201d', { result: true, action: { label: 'View', fn: () => openChat(chat.id) } }); return; }
  updateChangesChip(); drawRing(); if (planOn && runOk && !stopped) showPlanCard(); showTurnUndo(t0);
}
/** Puts a ready-made request in the chat and sends it (used by Fix buttons). */
async function quickSend(text) {
  if (S.running) { toast('Wait for the current task to finish', { kind: 'warn' }); return; }
  if (!S.models.length) { noModelNotice(); return; }
  const input = $('#input'); input.value = text; autoGrow(); await send();
}
/** Build status bar above the message box: shows the GitHub build of the last push and a Fix it button when it fails. */
async function drawCi(w) {
  const old = $('#ciBar'); if (old) old.remove();
  if (!w || !S.folder || S.folder.id !== w.folderId || w.phase === 'off' && !w.msg) return;
  const tries = await CI.fixTries(w.folderId);
  const el = document.createElement('div'); el.id = 'ciBar'; el.className = 'cibar ' + w.phase;
  const busy = w.phase === 'waiting' || w.phase === 'running';
  const ic = busy ? '<span class="spin"></span>' : w.phase === 'passed' ? '<span class="ciic ok">' + ICON('check') + '</span>' : '<span class="ciic bad">' + ICON(w.phase === 'failed' ? 'warn' : 'info') + '</span>';
  el.innerHTML = ic + '<span class="grow">' + esc(CI.describe(w, tries)) + '</span>' +
    (w.phase === 'failed' && tries < CI.MAX_FIX_TRIES ? '<button class="btn primary sm" data-a="fix"><span class="lbl">Fix it</span></button>' : '') +
    (!busy ? '<button class="btn sm" data-a="x" aria-label="Dismiss"><span class="lbl">Close</span></button>' : '');
  $('#approveBar').before(el);
  const fx = $('[data-a=fix]', el); if (fx) fx.onclick = async () => {
    const n = await CI.addFixTry(w.folderId); CI.stopWatch();
    await quickSend('The GitHub build for my last push failed' + (w.run ? ' (run #' + w.run.id + ')' : '') + '. Read its log with github_run_log, find the cause, fix it with the smallest edits, run pre_push_check, and commit. Do not push without asking me. This is fix try ' + n + ' of ' + CI.MAX_FIX_TRIES + '.');
  };
  const cx = $('[data-a=x]', el); if (cx) cx.onclick = () => CI.stopWatch();
}
/** After a task that changed two or more files: one tap to undo the whole task, or review the list. */
async function showTurnUndo(since) {
  const old = $('#turnUndo'); if (old) old.remove();
  if (!S.chat) return;
  const live = (await db.byIndex('backups', 'chatId', S.chat.id)).filter((b) => !b.undone && b.at >= since).sort((a, b) => b.id - a.id);
  if (live.length < 2) return;
  const el = document.createElement('div'); el.id = 'turnUndo'; el.className = 'turnundo';
  el.innerHTML = '<span class="grow">' + live.length + ' changes made</span><button class="btn sm" data-a="review"><span class="lbl">Review</span></button><button class="btn sm danger" data-a="undo">' + ICON('undo') + '<span class="lbl">Undo all</span></button>';
  $('#messages').appendChild(el); scrollEnd(true);
  $('[data-a=review]', el).onclick = openChanges;
  $('[data-a=undo]', el).onclick = async () => {
    if (!await confirmBox('Undo this whole task?', 'The ' + live.length + ' changes made in this task are rolled back, newest first. Other earlier changes stay.', 'Undo all')) return;
    for (const b of live) await undoOne(b.id);
    el.remove(); updateChangesChip();
  };
}
async function regenerate() {
  if (S.running) return;
  const msgs = (await db.byIndex('messages', 'chatId', S.chat.id)).sort((a, b) => a.id - b.id);
  let i = msgs.length - 1; while (i >= 0 && msgs[i].role !== 'user') i--;
  if (i < 0) return;
  for (const m of msgs.slice(i + 1)) { await db.del('messages', m.id); const el = S.els.get(m.id); if (el) el.remove(); S.els.delete(m.id); }
  await send(true);
}

// ------------------------------------------------------------ attachments
/** The model and provider the composer is currently attached to, for limits and vision checks. */
function activeModel() {
  const m = S.models.find((x) => x.id === currentModelId());
  const prov = m ? S.providers.find((p) => p.id === m.providerId) : null;
  return { model: m, prov };
}
function activeLimit() {
  const { model, prov } = activeModel();
  return imageLimit(model, prov, S.settings);
}
const imageCount = () => S.attach.filter((a) => a.img).length;

/**
 * Adds pictures up to the model's limit and says plainly when some were dropped.
 * Silently truncating would leave the user believing every picture was sent.
 */
async function addImages(list) {
  const lim = activeLimit();
  const room = Math.max(0, lim.max - imageCount());
  const files = Array.from(list);
  const take = files.slice(0, room);
  const edge = maxEdge(activeModel().prov);
  for (const f of take) {
    try {
      const im = await prepareImage(f, edge);
      S.attach.push({ img: true, name: f.name || 'photo.jpg', mime: im.mime, data: im.data });
    } catch (e) { toast(e.message, { kind: 'err' }); }
  }
  const dropped = files.length - take.length;
  if (dropped > 0) {
    toast('Only ' + lim.max + ' picture' + (lim.max === 1 ? '' : 's') + ' per message here, so ' + dropped + ' ' +
      (dropped === 1 ? 'was' : 'were') + ' not added. ' + lim.why, { kind: 'warn' });
  }
  drawChips();
  if (take.length) warnNoVision();
}
/** Photos straight from the in-app camera. Native only; the browser build has no camera button. */
async function takePhoto() {
  if (!Camera.available) { toast('Taking a photo works only in the Android app.', { kind: 'warn' }); return; }
  const lim = activeLimit();
  if (imageCount() >= lim.max) { toast('This model takes ' + lim.max + ' picture' + (lim.max === 1 ? '' : 's') + ' per message. Remove one first.', { kind: 'warn' }); return; }
  try {
    const r = await Camera.capture({ multi: lim.max > 1 });
    if (r.cancelled || !r.photos.length) return;
    const room = Math.max(0, lim.max - imageCount());
    const edge = maxEdge(activeModel().prov);
    const take = r.photos.slice(0, room);
    for (const ph of take) {
      try {
        // A capture arrives as JPEG bytes; reuse the same pipeline so orientation and size match a picked file.
        const blob = await (await fetch('data:' + ph.mime + ';base64,' + ph.data)).blob();
        const f = new File([blob], ph.name || 'photo.jpg', { type: ph.mime || 'image/jpeg' });
        const im = await prepareImage(f, edge);
        S.attach.push({ img: true, name: f.name, mime: im.mime, data: im.data, path: ph.path || '' });
      } catch (e) { toast(e.message, { kind: 'err' }); }
    }
    for (const extra of r.photos.slice(room)) await Camera.discard(extra.path);
    const skipped = r.photos.length - take.length;
    if (skipped > 0) toast(skipped + ' photo' + (skipped === 1 ? '' : 's') + ' not added: ' + lim.max + ' per message here. ' + lim.why, { kind: 'warn' });
    drawChips();
    if (take.length) warnNoVision();
  } catch (e) {
    toast(e.message || 'The camera could not be opened.', { kind: 'err' });
  }
}
async function removeAttach(i) {
  const a = S.attach[i];
  if (!a) return;
  if (a.path) await Camera.discard(a.path);
  S.attach.splice(i, 1);
  drawChips();
}
function drawChips() {
  const lim = activeLimit();
  const n = imageCount();
  const over = n > lim.max;
  const counter = n ? '<span class="achip-count' + (over ? ' over' : '') + '" title="' + esc(lim.why) + '">' + n + '/' + lim.max + ' pictures</span>' : '';
  $('#chips').innerHTML = S.attach.map((a, i) => '<span class="achip' + (a.img ? ' photo' : '') + '">' +
    (a.img ? '<img alt="" src="data:' + a.mime + ';base64,' + a.data + '">' : ICON('file')) +
    '<span class="lbl" style="max-width:120px">' + esc(a.name) + '</span>' +
    '<button type="button" class="icon-btn" data-rm="' + i + '" aria-label="Remove ' + esc(a.name) + '">' + ICON('x') + '</button></span>').join('') + counter;
}
/** Documents and text files. Pictures go through addImages first, so the limit is applied once. */
async function addFiles(list) {
  const all = Array.from(list);
  const pics = all.filter((f) => WEIRD_MIME.test(f.type));
  const rest = all.filter((f) => !WEIRD_MIME.test(f.type));
  if (pics.length) await addImages(pics);
  for (const f of rest) {
    try {
      if (isPdf(f.name)) {
        if (f.size > PDF_MAX_BYTES) toast(f.name + ' is too large (max 15 MB).', { kind: 'warn' });
        else { const r = await pdfText(f); S.attach.push({ name: f.name, text: '[PDF: ' + r.pages + ' page' + (r.pages === 1 ? '' : 's') + (r.cut ? ', first ' + r.read + ' pages read because the file is long' : '') + ']\n' + r.text }); }
      }
      else if (isOffice(f.name)) { if (f.size > 8 * 1048576) toast(f.name + ' is too large (max 8 MB).', { kind: 'warn' }); else { let t = await officeText(f); let note = ''; if (t.length > 400 * 1024) { t = t.slice(0, 400 * 1024); note = '\n[Text cut: the file is long]'; } S.attach.push({ name: f.name, text: t + note }); } }
      else if (f.size > 400 * 1024) toast(f.name + ' is too large (max 400 KB). Put it in a project folder instead.', { kind: 'warn' });
      else { const t = await f.text(); if (t.includes('\u0000')) toast(f.name + ' looks like a binary file.', { kind: 'warn' }); else S.attach.push({ name: f.name, text: t }); }
    } catch (e) { toast(e.message, { kind: 'err' }); }
  }
  drawChips();
}
function warnNoVision() {
  const m = S.models.find((x) => x.id === currentModelId());
  if (m && !likelySeesImages(m.apiModel) && !(S.visionWarned = S.visionWarned || new Set()).has(m.id) && S.visionWarned.add(m.id)) toast("Pictures may not work. This model may not read pictures; if the reply ignores it, switch to a vision model (for example Claude, GPT-4o or Gemini).", { kind: 'warn' });
}
// ---- drafts: what is typed in the message box survives leaving the chat, closing the app or a phone shutdown
let draftTimer = null;
const draftKey = () => (S.chat && !S.chat.fresh ? 'draft:' + S.chat.id : 'draft:new');
async function flushDraft() {
  clearTimeout(draftTimer); draftTimer = null;
  if (!S.chat) return; // no chat is open yet (app start): there is nothing to save and the stored draft must stay
  const t = $('#input'); if (!t) return; const v = t.value; const key = draftKey();
  try {
    if (!v.trim() || redactPatterns(v) !== v) await db.del('kv', key); // empty, or it looks like a key or token: do not keep it
    else await kvSet(key, v);
  } catch (e) { /* storage unavailable */ }
}
const scheduleDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(flushDraft, 600); };
async function loadDraft() {
  const t = $('#input'); if (!t || t.value) return;
  try { const v = await kvGet(draftKey(), ''); if (v && !t.value) { t.value = v; autoGrow(); } } catch (e) { /* none */ }
}
async function dropDraft(fresh) {
  clearTimeout(draftTimer); draftTimer = null;
  try { await db.del('kv', fresh ? 'draft:new' : draftKey()); if (S.chat) await db.del('kv', 'draft:' + S.chat.id); } catch (e) { /* none */ }
}
function autoGrow() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }

// ------------------------------------------------------------ thinking pill
/** The Continue button belongs only to the newest message of a chat. */
function trimCont() { const last = $('#messages').lastElementChild; $$('.controw').forEach((x) => { if (x.closest('.msg') !== last) x.remove(); }); }
function drawPlan() {
  const on = !!(S.chat && S.chat.plan); const b = $('#planBtn'); if (!b) return;
  b.classList.toggle('on', on); const l = 'Plan mode: ' + (on ? 'on' : 'off'); b.setAttribute('aria-label', l); b.title = l;
  $('#planHint').classList.toggle('hidden', !on); $('#composer .box').classList.toggle('plan', on);
}
/** Messages typed while the task runs wait here as small chips until the agent picks them up. */
function drawQueue() {
  const el = $('#queueBar'); if (!el) return;
  const show = runHere() && S.queue.length > 0;
  el.classList.toggle('hidden', !show);
  el.innerHTML = show ? S.queue.map((t, i) => '<div class="qchip">' + ICON('clock') + '<span>' + esc(t) + '</span><button class="icon-btn" type="button" data-q="' + i + '" aria-label="Remove this message">' + ICON('x') + '</button></div>').join('') : '';
  $$('[data-q]', el).forEach((b) => { b.onclick = () => { S.queue.splice(+b.dataset.q, 1); drawQueue(); }; });
}
/** After a Plan mode answer: build it, or ask for changes. */
function showPlanCard() {
  const old = $('#planDone'); if (old) old.remove();
  if (!S.chat) return;
  const el = document.createElement('div'); el.id = 'planDone'; el.className = 'turnundo';
  el.innerHTML = '<span class="grow">Plan ready</span><button class="btn sm" data-a="rev">' + ICON('edit') + '<span class="lbl">Revise</span></button><button class="btn primary sm" data-a="go">' + ICON('check') + '<span class="lbl">Build this plan</span></button>';
  $('#messages').appendChild(el); scrollEnd(true);
  $('[data-a=rev]', el).onclick = () => { const i = $('#input'); i.placeholder = 'What should change in the plan?'; i.focus(); };
  $('[data-a=go]', el).onclick = async () => { el.remove(); if (S.chat) { S.chat.plan = false; drawPlan(); persistChat(); } await quickSend('Build the plan above now. Make the changes.'); };
}
/** The model behind the composer's bulb: provider endpoint + exact model decide the controls. */
function currentModelInfo() {
  const model = S.models.find((x) => x.id === currentModelId()) || S.models[0] || null;
  const prov = model ? S.providers.find((p) => p.id === model.providerId) || null : null;
  return { model, prov };
}
function currentReasoning() {
  const { model, prov } = currentModelInfo();
  if (!model || !prov) return { caps: reasoningFor(null, ''), id: 'auto', key: '' };
  return A.reasoningChoice(S.chat || {}, prov, model.apiModel, S.settings);
}
const legacyThink = (id) => ({ auto: 'off', off: 'off', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high', adaptive: 'medium' }[id] || 'off');
/** V1 chats stored a bare think level; translate it the first time the chat is shown. */
function migrateChatReasoning() {
  if (!S.chat || S.chat.reasoning) return;
  const { model, prov } = currentModelInfo();
  if (!model || !prov) return;
  A.migrateThink(S.chat, prov, model.apiModel, S.settings);
  persistChat();
}
/** The choice that will be sent for the next message, which is the snapshot while a reply streams. */
function activeReasoningSnapshot() {
  return S.runReasoning || null;
}

function drawThink() {
  migrateChatReasoning();
  const r = currentReasoning();
  const chip = $('#thinkChip');
  const label = chipLabel(r.caps, r.id);
  const snap = activeReasoningSnapshot();
  // While a reply streams, the chip names where the running choice came from and says that a change
  // now lands on the next message, so a tap never looks like it rewrote the request in flight.
  const next = snap && snap.key === r.key && snap.id !== r.id;
  const source = SOURCE_LABEL[r.caps.source] || 'Not known';
  if (chip) {
    const full = next ? label + ' \u00b7 next' : (snap ? label + ' \u00b7 ' + source : label);
    const { head, tail } = chipParts(label);
    // Richest text first; drop the detail before the state suffix, and the suffix only if it still
    // does not fit, so the chip never ends mid-word.
    const suffix = full.slice(label.length);
    const options = tail ? [full, head + suffix, head] : [full, head];
    chip.textContent = options[0];
    if (chip.scrollWidth > chip.clientWidth + 1) {
      chip.textContent = options.find((t, i) => {
        if (!i) return false;
        chip.textContent = t;
        return chip.scrollWidth <= chip.clientWidth + 1;
      }) || options[options.length - 1];
    }
    const tl = 'Reasoning: ' + label + ' \u00b7 ' + source + (next ? '. Applies to your next message' : '') + '. Tap to change.';
    chip.setAttribute('aria-label', tl); chip.title = tl;
    chip.classList.toggle('on', r.id !== 'auto');
    chip.classList.toggle('unknown', r.caps.control === 'unknown');
  }
  const btn = $('#thinkBtn');
  const tl2 = 'Thinking: ' + label + (r.caps.control === 'mandatory' ? ' (always on for this model)' : '') + (r.caps.control === 'unknown' ? ' (provider default)' : '');
  btn.setAttribute('aria-label', tl2); btn.title = tl2;
  btn.classList.toggle('on', r.id !== 'auto');
}
/** Save one choice for this chat and route, and remember it as the default for this route. */
async function setReasoning(id, opts) {
  const { model, prov } = currentModelInfo();
  if (!S.chat || !model || !prov) return;
  const r = A.reasoningChoice(S.chat, prov, model.apiModel, S.settings);
  const o = opts || {};
  S.chat.reasoning = { key: r.key, id };
  S.think = legacyThink(id);
  S.chat.think = S.think;
  const byModel = { ...(S.settings.reasoningByModel || {}) };
  byModel[r.key] = id;
  S.settings.reasoningByModel = byModel;
  await persistChat();
  if (o.defaultForNew) {
    const defaults = { ...(S.settings.reasoningDefaultByRoute || {}) };
    defaults[r.key] = id;
    S.settings.reasoningDefaultByRoute = defaults;
    await save({ reasoningDefaultByRoute: defaults });
  }
  await save({ reasoningByModel: byModel });
  drawThink();
}

/** The reasoning-related request fields, exactly as the transport will serialize them. */
function reasoningPreview(caps, id) {
  return describeRequest(caps, id, caps.route.protocol);
}

/** One compact line naming the protocol in words a user can check against provider docs. */
function protocolLabel(p) {
  if (p === 'messages') return 'Anthropic Messages (/v1/messages)';
  if (p === 'responses') return 'Responses (/v1/responses)';
  return 'Chat Completions (/chat/completions)';
}

/** Screenshot 2 regression: a scrollable, accessible sheet instead of the old fixed popup. */
function openThinkSheet() {
  migrateChatReasoning();
  const { model, prov } = currentModelInfo();
  const body = sheet('Reasoning');
  if (!model || !prov) { body.innerHTML = '<div class="note">Pick a model first, then choose how hard it thinks.</div>'; return; }
  const r = A.reasoningChoice(S.chat, prov, model.apiModel, S.settings);
  const caps = r.caps;
  const prev = reasoningPreview(caps, r.id);
  const fresh = caps.fresh ? (metaFresh(caps.fresh) ? 'Refreshed ' + ago(caps.fresh) : 'Stale since ' + ago(caps.fresh)) : '';
  const def = caps.default ? choiceLabel(caps, caps.default) : '';
  const snap = activeReasoningSnapshot();
  const streaming = snap && snap.key === r.key && snap.id !== r.id;
  // Even a route with nothing to choose gets one selectable row (Auto / Provider managed), so the
  // sheet never looks broken and the explanation sits next to the value it explains.
  const showList = caps.options.length > 0;
  body.innerHTML =
    '<div class="think-head"><div class="th-m">' + esc(model.apiModel) + '</div><div class="th-s">' + esc(prov.name) + ' \u00b7 ' + esc(protocolLabel(caps.route.protocol)) + ' \u00b7 ' + esc(controlLabel(caps.control)) + '</div></div>' +
    '<div class="kv"><span>Capabilities</span><span>' + esc(SOURCE_LABEL[caps.source] || 'Not known') + (fresh ? ' \u00b7 ' + esc(fresh) : '') + '</span></div>' +
    '<div class="kv"><span>Current</span><span>' + esc(chipLabel(caps, r.id)) + '</span></div>' +
    (def ? '<div class="kv"><span>Provider default</span><span>' + esc(def) + '</span></div>' : '') +
    '<div class="kv"><span>Sends</span><span class="mono">' + esc(prev.requested) + '</span></div>' +
    (r.stale ? '<div class="note warn">The saved level "' + esc(r.stale) + '" is not offered for this route any more, so K1 is showing Auto. Pick a level to replace it.</div>' : '') +
    (streaming ? '<div class="note">A reply is streaming with ' + esc(choiceLabel(caps, snap.id)) + '. This choice applies to your next message.</div>' : '') +
    '<div class="note th-note">' + esc(caps.note) + '</div>' +
    (showList ? '<div class="optlist" role="radiogroup" aria-label="Reasoning effort">' +
      caps.options.map((o) => '<button type="button" class="opt' + (o.id === r.id ? ' on' : '') + '" role="radio" aria-checked="' + (o.id === r.id ? 'true' : 'false') + '" data-think="' + esc(o.id) + '">' +
        '<span class="o-l">' + esc(o.label) + '</span><span class="o-h">' + esc(o.hint || '') + '</span>' + (o.id === r.id ? ICON('check') : '') + '</button>').join('') +
      '</div>' : '') +
    '<div class="row2">' +
      '<button id="thSettings" class="btn" type="button">' + ICON('gear') + '<span class="lbl">Configure</span></button>' +
      '<button id="thRefresh" class="btn" type="button">' + ICON('refresh') + '<span class="lbl">Refresh</span></button>' +
    '</div>' +
    (caps.profile || r.id !== 'auto' ? '<button id="thReset" class="btn" type="button" style="width:100%;margin-top:8px"><span class="lbl">Reset to automatic</span></button>' : '') +
    '<div class="note th-scope">Saved for this chat and this route (' + esc(prov.name) + ' \u00b7 ' + esc(model.apiModel) + '). Other chats, models and accounts keep their own choice. A change applies to your next message, never to a reply already streaming.</div>' +
    (caps.docs ? '<a class="btn th-docs" href="' + esc(caps.docs) + '" target="_blank" rel="noopener"><span class="lbl">Provider documentation</span></a>' : '');
  $$('[data-think]', body).forEach((b) => b.onclick = async () => {
    const id = b.dataset.think;
    await setReasoning(id);
    closeSheet();
    toast('Reasoning: ' + choiceLabel(caps, id));
  });
  $('#thSettings', body).onclick = () => openReasoningSettings(prov, model);
  $('#thRefresh', body).onclick = async () => { await refreshReasoningMeta(prov, model); openThinkSheet(); };
  const rst = $('#thReset', body);
  if (rst) rst.onclick = async () => {
    const profiles = { ...(S.settings.reasoningProfiles || {}) };
    delete profiles[r.key];
    S.settings.reasoningProfiles = profiles;
    await save({ reasoningProfiles: profiles });
    await setReasoning('auto');
    closeSheet();
    toast('Reset to automatic');
  };
}

/**
 * Settings > Providers > [connection] > Models > [model] > Reasoning.
 * Automatic detection, Provider managed and Manual configuration, with the evidence, a local
 * preview of only the reasoning fields, and a Refresh that never blocks chat.
 */
function openReasoningSettings(prov, model) {
  const body = sheet('Reasoning \u00b7 ' + model.apiModel, { back: openSettings });
  const r = A.reasoningChoice(S.chat || {}, prov, model.apiModel, S.settings);
  const caps = r.caps;
  const profile = (S.settings.reasoningProfiles || {})[r.key] || null;
  const mode = profile ? (profile.kind === 'managed' ? 'managed' : 'manual') : 'auto';
  const meta = (S.settings.reasoningMeta || {})[r.key] || null;
  const fresh = caps.fresh ? (metaFresh(caps.fresh) ? 'Refreshed ' + ago(caps.fresh) : 'Stale since ' + ago(caps.fresh)) : 'Never refreshed';
  const seg = (id, opts, cur) => '<div class="seg" id="' + id + '">' + opts.map(([v, l]) => '<button type="button" class="btn sm' + (v === cur ? ' on' : '') + '" data-v="' + v + '"><span class="lbl">' + l + '</span></button>').join('') + '</div>';
  const valuesText = profile && profile.values ? profile.values.map((v) => v.label || v.value).join(', ') : '';

  body.innerHTML =
    '<div class="think-head"><div class="th-m">' + esc(model.apiModel) + '</div><div class="th-s">' + esc(prov.name) + ' \u00b7 ' + esc(protocolLabel(caps.route.protocol)) + '</div></div>' +
    '<div class="kv"><span>Capabilities</span><span>' + esc(SOURCE_LABEL[caps.source] || 'Not known') + '</span></div>' +
    '<div class="kv"><span>Last refresh</span><span>' + esc(fresh) + '</span></div>' +
    '<div class="kv"><span>Reasoning</span><span>' + esc(controlLabel(caps.control)) + '</span></div>' +
    (caps.control === 'unknown' ? '<div class="note warn">Effort values unknown. K1 sends no reasoning field, so chat works with the provider default. Refresh to read the provider\'s model record, or configure the values your provider documents.</div>' : '') +
    '<div class="field"><span>How K1 decides</span>' + seg('rsMode', [['auto', 'Automatic'], ['managed', 'Provider managed'], ['manual', 'Manual']], mode) +
      '<small><b>Automatic</b> uses verified documentation and the provider\'s own model record. <b>Provider managed</b> sends nothing and lets the provider decide. <b>Manual</b> saves the values you enter for this exact route only.</small></div>' +
    '<div id="rsManual" class="' + (mode === 'manual' ? '' : 'hidden') + '">' +
      '<label class="field"><span>Protocol for this connection</span><select id="rsProto">' +
        [['chat', 'Chat Completions (/chat/completions)'], ['responses', 'Responses (/responses)'], ['messages', 'Anthropic Messages (/v1/messages)']]
          .map(([v, l]) => '<option value="' + v + '"' + (caps.route.protocol === v ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select><small>Only the adapter fields for this protocol are sent. Changing it changes where every model on this connection goes, so check the preview.</small></label>' +
      '<label class="field"><span>Value type</span><select id="rsKind">' +
        [['effort', 'Effort names (reasoning_effort / reasoning.effort)'], ['budget', 'Token budget (thinking.budget_tokens)'], ['adaptive', 'Adaptive thinking']]
          .map(([v, l]) => '<option value="' + v + '"' + ((profile && profile.kind) === v ? ' selected' : (v === 'effort' ? ' selected' : '')) + '>' + l + '</option>').join('') +
      '</select></label>' +
      '<label class="field"><span>Effort names, in order</span><input id="rsValues" value="' + esc(valuesText) + '" placeholder="low, medium, high" autocapitalize="off" autocomplete="off"><small>Provider-defined names, separated by commas. K1 sends each name unchanged and keeps their order and case. No Off is added unless you list it.</small></label>' +
      '<label class="field"><span>Default for new chats</span><input id="rsDefault" value="' + esc(profile && profile.default ? profile.default : '') + '" placeholder="medium" autocapitalize="off" autocomplete="off"><small>Optional. Shown as the provider default in the sheet; Auto still sends nothing unless you pick it.</small></label>' +
      '<div class="field"><span>Displayable output</span>' + seg('rsDisplay', [['', 'Unknown'], ['text', 'Thinking text'], ['summary', 'Summary'], ['status', 'Status'], ['usage', 'Usage'], ['none', 'None']], (profile && profile.display) || '') + '<small>What this route is documented to return. It only labels the panel; K1 never asks for extra output just to fill it.</small></div>' +
      '<label class="field"><span>Budget bounds</span><input id="rsMin" type="number" min="0" step="1" value="' + esc(profile && profile.min ? String(profile.min) : '1024') + '"><small>Minimum thinking tokens accepted by this route, when the budget type is used.</small></label>' +
      '<div class="note">Manual values are labelled <b>User configured</b> and stay unverified until the provider documents them. Save overrides survive restarts and refreshes.</div>' +
    '</div>' +
    '<div class="row2" style="margin-top:8px">' +
      '<button id="rsRefresh" class="btn" type="button">' + ICON('refresh') + '<span class="lbl">Refresh</span></button>' +
      '<button id="rsReset" class="btn" type="button">' + ICON('x') + '<span class="lbl">Reset to automatic</span></button>' +
    '</div>' +
    '<div id="rsPreview" class="note mono"></div>' +
    '<button id="rsSave" class="btn primary" type="button" style="width:100%;margin-top:8px"><span class="lbl">Save</span></button>' +
    (caps.docs ? '<a class="btn th-docs" href="' + esc(caps.docs) + '" target="_blank" rel="noopener"><span class="lbl">Provider documentation</span></a>' : '') +
    (meta && meta.source ? '<div class="note">Model record read from ' + esc(meta.source) + '</div>' : '');

  const drawPreview = () => {
    const kind = $('#rsKind', body).value;
    const proto = $('#rsProto', body).value;
    const vals = String($('#rsValues', body).value || '').split(',').map((x) => x.trim()).filter(Boolean);
    const payload = kind === 'budget' ? { budget: Number($('#rsMin', body).value) || 0 } : kind === 'adaptive' ? { mode: 'adaptive' } : { effort: vals[0] || 'medium' };
    const fields = serializeReasoning(proto, payload);
    const el = $('#rsPreview', body);
    if (el) el.textContent = 'Preview: ' + (fields ? fieldsText(fields) : 'No explicit effort') + ' (nothing is sent until you pick a level in chat)';
  };
  $$('#rsMode .btn', body).forEach((b) => b.onclick = () => {
    $$('#rsMode .btn', body).forEach((x) => x.classList.toggle('on', x === b));
    $('#rsManual', body).classList.toggle('hidden', b.dataset.v !== 'manual');
    drawPreview();
  });
  ['rsKind', 'rsProto', 'rsValues', 'rsMin'].forEach((id) => { const el = $('#' + id, body); if (el) el.oninput = drawPreview; });
  drawPreview();

  $('#rsRefresh', body).onclick = async () => { await refreshReasoningMeta(prov, model); openReasoningSettings(prov, model); };
  $('#rsReset', body).onclick = async () => {
    const profiles = { ...(S.settings.reasoningProfiles || {}) };
    delete profiles[r.key];
    S.settings.reasoningProfiles = profiles;
    await save({ reasoningProfiles: profiles });
    await setReasoning('auto');
    toast('Reset to automatic');
    openReasoningSettings(prov, model);
  };
  $('#rsSave', body).onclick = async () => {
    const chosen = ($('#rsMode .btn.on', body) || {}).dataset;
    const modeV = chosen ? chosen.v : 'auto';
    const profiles = { ...(S.settings.reasoningProfiles || {}) };
    const proto = $('#rsProto', body).value;
    if (modeV === 'auto') delete profiles[r.key];
    else if (modeV === 'managed') profiles[r.key] = { kind: 'managed', at: Date.now() };
    else {
      const kind = $('#rsKind', body).value;
      const names = String($('#rsValues', body).value || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 12);
      if (!names.length) { toast('Enter at least one value name', { kind: 'warn' }); return; }
      const values = names.map((n) => ({ id: n.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'), label: n, value: n }));
      const def = String($('#rsDefault', body).value || '').trim();
      const disp = ($('#rsDisplay .btn.on', body) || {}).dataset;
      profiles[r.key] = { kind, values, default: def ? (values.find((v) => v.value.toLowerCase() === def.toLowerCase()) || {}).id || null : null, display: disp ? disp.v : '', min: Number($('#rsMin', body).value) || 1024, at: Date.now() };
    }
    S.settings.reasoningProfiles = profiles;
    await save({ reasoningProfiles: profiles });
    if (proto !== caps.route.protocol) {
      const providers = S.providers.map((p) => (p.id === prov.id ? { ...p, protocol: proto, type: proto === 'messages' ? 'anthropic' : 'openai' } : p));
      S.providers = providers; await A.saveProviders(providers);
    }
    const byModel = { ...(S.settings.reasoningByModel || {}) };
    delete byModel[r.key];
    S.settings.reasoningByModel = byModel; await save({ reasoningByModel: byModel });
    toast('Reasoning saved');
    drawThink();
    openThinkSheet();
  };
}

function controlLabel(c) {
  // An unknown route still behaves as provider-managed: K1 sends nothing and the provider decides.
  // The difference is only in how sure K1 is, which the Capabilities line already says.
  return ({ unknown: 'Provider managed', unsupported: 'No reasoning', 'provider-managed': 'Provider managed', mandatory: 'Always on', configurable: 'Configurable' })[c] || 'Provider managed';
}

/** Read the provider's own model record. Never blocks chat, never sends a prompt. */
async function refreshReasoningMeta(prov, model) {
  const key = reasoningKey(prov, model.apiModel);
  let apiKey = '';
  try { apiKey = (await secure.get(A.keyName(prov.id))) || ''; } catch (e) { apiKey = ''; }
  if (!apiKey) { toast('Add the key for ' + prov.name + ' first', { kind: 'warn' }); return; }
  toast('Refreshing model information...');
  try {
    const meta = await fetchModelMeta(prov, apiKey, model.apiModel);
    const all = { ...(S.settings.reasoningMeta || {}) };
    if (!meta) { delete all[key]; }
    else all[key] = meta;
    S.settings.reasoningMeta = all;
    await save({ reasoningMeta: all });
    toast(meta ? 'Model information updated' : 'This provider publishes no model record; nothing changed');
  } catch (e) {
    toast(String((e && e.message) || e), { kind: 'err' });
  }
  drawThink();
}

/**
 * Assistant message > Details. Read from that message's own saved record, never from the composer,
 * so an old reply keeps the settings it was actually sent with.
 */
function openMsgDetails(m) {
  const body = sheet('Details');
  const q = m.request || null;
  const kv = (k, v, cls) => '<div class="kv"><span>' + esc(k) + '</span><span' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(v) + '</span></div>';
  let h = '';
  if (!q) {
    h += '<div class="note">Not recorded. This reply was sent by an earlier version of K1, so its reasoning settings are unknown. New replies record what was requested and what the provider reported.</div>';
    h += kv('Model', m.model || 'Not recorded');
  } else {
    const caps = reasoningFor({ id: '', name: q.connection, baseUrl: q.endpoint || '', protocol: q.protocol }, q.model, { profiles: S.settings.reasoningProfiles, meta: S.settings.reasoningMeta });
    const selLabel = q.selected ? choiceLabel(caps, q.selected) : (m.reasoningChoice === 'auto' ? 'Auto' : (m.reasoningChoice || 'Auto'));
    h += '<div class="h3">Reasoning</div>';
    h += kv('Selected', selLabel);
    h += kv('Requested', q.requested || 'Not sent');
    const def = caps.default ? choiceLabel(caps, caps.default) : '';
    h += kv('Provider default', def || 'Not documented');
    h += kv('Applied', q.applied === 'rejected' ? 'Rejected by the provider' : q.applied === 'accepted' ? 'Not reported by provider (request accepted)' : 'Not reported by provider');
    h += kv('Capability source', SOURCE_LABEL[q.source] || 'Not known');
    if (m.rejected) h += '<div class="note warn">The provider rejected ' + esc(m.rejected.field || 'the reasoning field') + (m.rejected.value ? ' "' + esc(m.rejected.value) + '"' : '') + (m.rejected.status ? ' with HTTP ' + m.rejected.status : '') + '. Nothing was retried automatically. Open Reasoning to change the level, refresh what the provider supports, or retry with Auto.</div>';
    h += '<div class="h3">Request</div>';
    h += kv('Provider', q.connection || 'Not recorded');
    h += kv('Model requested', q.model || 'Not recorded');
    if (q.modelReturned) h += kv('Model returned', q.modelReturned);
    h += kv('Protocol', protocolLabel(q.protocol));
    h += kv('Endpoint', q.endpoint || 'Not recorded');
    h += kv('Status', m.status === 'error' ? 'Failed' : m.status === 'streaming' ? 'Streaming' : 'Completed');
    if (q.dur != null) h += kv('Total duration', (q.dur / 1000).toFixed(1) + ' s');
    if (q.ttfb != null) h += kv('Time to first answer', (q.ttfb / 1000).toFixed(1) + ' s');
    h += kv('Input tokens', m.tin != null && m.tin !== 0 ? fmtTok(m.tin) : 'Not reported');
    h += kv('Output tokens', m.tout != null && m.tout !== 0 ? fmtTok(m.tout) : 'Not reported');
    if (q.reasoningTokens) h += kv('Reasoning tokens', fmtTok(q.reasoningTokens));
    if (q.cost != null) h += kv('Cost', '$' + Number(q.cost).toFixed(6) + ' (provider reported)');
    h += kv('Request ID', q.requestId || 'Not returned');
    if (q.requestId) h += '<div class="note">Compare this id with the provider\'s own activity log. A request id, a 200 response or a token count does not prove the effort level; only a documented provider report of the effective effort does.</div>';
    if (m.thought) h += kv('Reasoning shown', m.thoughtKind === 'summary' ? 'Summary only (not a full trace)' : 'Displayable thinking text');
    else h += kv('Reasoning shown', 'None returned');
  }
  const turn = [...S.msgCache.values()].filter((x) => x.chatId === m.chatId && x.role === 'assistant' && x.request && x.id <= m.id).sort((a, b) => a.id - b.id);
  if (turn.length > 1) {
    h += '<div class="h3">Requests in this turn</div>' + turn.slice(-6).map((x) => '<div class="kv"><span>' + esc(x.request.model || '') + ' \u00b7 ' + esc(x.request.protocol || '') + '</span><span>' + esc(x.request.requested || 'Not sent') + '</span></div>').join('');
  }
  body.innerHTML = h;
}

/** Secondary answer actions live behind the overflow button. */
function openMsgMenu(anchor, m) {
  popMenu(anchor, [
    { a: 'details', icon: 'info', label: 'Details' },
    { a: 'copy-md', icon: 'code', label: 'Copy as Markdown' },
    { a: 'share', icon: 'upload', label: 'Share answer' },
    { a: 'report', icon: 'flag', label: 'Report this reply' },
  ], async (a) => {
    if (a === 'details') { openMsgDetails(m); return; }
    if (a === 'copy-md') { toast(await copyText(m.text || '') ? 'Answer copied as Markdown' : 'Could not copy'); return; }
    if (a === 'report') { reportReply(m.id); return; }
    const file = new File([m.text || ''], 'k1-answer.md', { type: 'text/markdown' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'K1 answer' }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    toast(await copyText(m.text || '') ? 'Answer copied; sharing is not available here' : 'Could not share');
  });
}

// ------------------------------------------------------------ Read Aloud wiring
function applyTts() {
  const on = !!(S.settings && S.settings.ttsOn);
  document.body.classList.toggle('tts-on', on);
  if (!on) reader.stop();
  else { reader.configure({ voiceId: S.settings.ttsVoice, rate: S.settings.ttsRate }); fillTtsVoices(); }
  // The speaker buttons are part of the answer actions: refresh them either way.
  S.msgCache.forEach((m) => { if (S.els.get(m.id)) renderMsg(m); });
}
async function fillTtsVoices() {
  const sel = $('#setTtsVoice');
  const hint = $('#ttsVoiceHint');
  const r = await reader.voices();
  S.ttsVoices = r;
  const vs = (r && r.voices) || [];
  if (sel) {
    const saved = (S.settings && S.settings.ttsVoice) || '';
    sel.innerHTML = '<option value="">Automatic (match the answer language)</option>' + vs.map((v) => '<option value="' + esc(v.id) + '"' + (v.id === saved ? ' selected' : '') + '>' + esc(v.name + ' (' + v.lang + ')') + '</option>').join('');
  }
  if (hint) {
    const en = vs.filter((v) => /^en/i.test(v.lang)).length;
    const bn = vs.filter((v) => /^bn/i.test(v.lang)).length;
    hint.textContent = !r || !r.available
      ? 'No offline voice is installed. Use "Android voice settings" to add one.'
      : (!bn ? 'No Bengali voice is installed. Bengali answers need one: add it in Android voice settings.' : (!en ? 'No English voice is installed: add it in Android voice settings.' : ''));
  }
}
function playMessage(m) {
  const parts = speechParts(m.text || '');
  reader.configure({ voiceId: S.settings.ttsVoice, rate: S.settings.ttsRate });
  S.ttsMsg = m.id;
  reader.play(m.id, parts).catch((e) => toast(String((e && e.message) || e), { kind: 'err' }));
}
/** Auto-read exactly one newly completed answer, once per generation id. */
function autoReadLatest(chat) {
  if (!S.settings || !S.settings.ttsOn || !S.settings.ttsAuto) return;
  if (reader.busy) return; // never interrupt manual playback
  if (!S.chat || S.chat.id !== chat.id) return;
  const done = [...S.msgCache.values()].filter((m) => m.chatId === chat.id && m.role === 'assistant' && m.status === 'done' && m.text && !m.cont && !(m.calls && m.calls.length));
  const last = done.sort((a, b) => a.id - b.id).pop();
  if (!last || !S.liveGen.has(last.id) || S.autoRead.has(last.id)) return;
  S.autoRead.add(last.id);
  playMessage(last);
}
reader.onChange((r) => {
  const ids = new Set([S.ttsMsg, r.messageId].filter(Boolean));
  S.ttsMsg = r.messageId;
  ids.forEach((id) => { const m = S.msgCache.get(id); if (m && S.els.get(id)) renderMsg(m); });
  if (r.state === 'error' && r.error) { toast(r.error, { kind: 'err' }); r.state = 'idle'; }
});

// ------------------------------------------------------------ drawer
function openDrawer() { $('#drawer').classList.add('open'); $('#scrim').classList.remove('hidden'); }
function closeDrawer() { $('#drawer').classList.remove('open'); $('#scrim').classList.add('hidden'); }

// ------------------------------------------------------------ sheets
function sheet(title, opts = {}) {
  endEdit();
  S.sheetStack.push(title);
  $$('#sheet .sheet-head button').forEach((b) => { b.disabled = false; });
  $('#sheetTitle').innerHTML = '<span>' + esc(title) + '</span>'; $('#sheetTitle').title = title; $('#sheet').classList.remove('hidden');
  $('#sheetBack').classList.toggle('hidden', !opts.back); $('#sheetBack').onclick = opts.back || null;
  const nb = $('#sheetNew'); if (nb) nb.remove();
  const tabs = $('#sheetTabs'); tabs.classList.add('hidden'); tabs.innerHTML = '';
  $('#sheetFoot').classList.add('hidden'); $('#sheetFoot').innerHTML = '';
  const body = $('#sheetBody'); body.innerHTML = ''; body.scrollTop = 0; return body;
}
/** Drag the grip or title bar down to close a sheet, like a native bottom sheet. */
function sheetDrag() {
  const card = $('#sheet .sheet-card'); const root = $('#sheet'); if (!card || card._drag) return; card._drag = true;
  const zone = [$('#sheetGrip'), $('.sheet-head', card)];
  let on = false; let y0 = 0; let t0 = 0; let dy = 0; let id = null; let h = 1;
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reset = () => { card.style.transition = card.style.transform = ''; root.style.transition = root.style.background = ''; };
  zone.forEach((z) => {
    z.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; on = true; id = e.pointerId; y0 = e.clientY; t0 = Date.now(); dy = 0; h = card.offsetHeight || 1; card.style.transition = root.style.transition = 'none'; try { z.setPointerCapture(id); } catch (x) { /* ignore */ } });
    z.addEventListener('pointermove', (e) => {
      if (!on) return; dy = Math.max(0, e.clientY - y0);
      card.style.transform = 'translateY(' + dy + 'px)';
      root.style.background = 'rgba(0,0,0,' + (0.45 * (1 - Math.min(1, dy / h))).toFixed(3) + ')';
    });
    const end = () => {
      if (!on) return; on = false; try { z.releasePointerCapture(id); } catch (x) { /* ignore */ }
      const v = dy / Math.max(1, Date.now() - t0);
      const t = calm ? '0s' : '.2s';
      card.style.transition = 'transform ' + t + ' ease'; root.style.transition = 'background ' + t + ' ease';
      if (dy > h * 0.25 || (v > 0.6 && dy > 30)) {
        if (S.edGuard) { card.style.transform = ''; root.style.background = ''; setTimeout(reset, calm ? 0 : 220); closeSheetAsk(); return; }
        card.style.transform = 'translateY(100%)'; root.style.background = 'rgba(0,0,0,0)';
        setTimeout(() => { closeSheet(); reset(); }, calm ? 0 : 200);
      } else { card.style.transform = ''; root.style.background = ''; setTimeout(reset, calm ? 0 : 220); }
    };
    z.addEventListener('pointerup', end); z.addEventListener('pointercancel', end);
  });
}
/** Touch swipe that dismisses a panel from anywhere on it. axis 'x' (towards negative) or 'y' (towards positive). */
function swipeDismiss(el, o) {
  let x0 = 0; let y0 = 0; let t0 = 0; let mode = null; let d = 0; let size = 1;
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const X = o.axis === 'x'; const sign = X ? -1 : 1;
  el.addEventListener('touchstart', (e) => { if (e.touches.length !== 1) { mode = 'skip'; return; } x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); mode = null; d = 0; size = (X ? el.offsetWidth : el.offsetHeight) || 1; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (mode === 'skip') return;
    const dx = e.touches[0].clientX - x0; const dy = e.touches[0].clientY - y0;
    const main = (X ? dx : dy) * sign; const cross = Math.abs(X ? dy : dx);
    if (mode === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      mode = (main > 0 && main > cross * 1.2 && o.can(e.target)) ? 'drag' : 'skip';
      if (mode === 'drag') o.begin();
    }
    if (mode !== 'drag') return;
    if (e.cancelable) e.preventDefault();
    d = Math.max(0, main); o.move(d, size);
  }, { passive: false });
  const end = () => {
    if (mode !== 'drag') { mode = null; return; }
    mode = null; const v = d / Math.max(1, Date.now() - t0);
    if (d > size * 0.3 || (v > 0.6 && d > 30)) o.commit(calm); else o.cancel(calm);
  };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
}
/** True when something between the touch and the panel is scrolled, so a swipe should scroll it instead. */
function scrolledAbove(target, stop) {
  for (let n = target; n && n !== stop; n = n.parentElement) { if (n.scrollTop > 0 && n.scrollHeight > n.clientHeight) return true; if (/^(TEXTAREA|INPUT)$/.test(n.tagName)) return true; }
  return false;
}
function touchSwipes() {
  const dr = $('#drawer'); const sc = $('#scrim');
  swipeDismiss(dr, {
    axis: 'x', can: () => true, begin: () => { dr.style.transition = 'none'; },
    move: (d, w) => { dr.style.transform = 'translateX(' + (-d) + 'px)'; sc.style.opacity = String(1 - Math.min(1, d / w)); },
    commit: (calm) => { dr.style.transition = calm ? 'none' : 'transform .18s ease'; dr.style.transform = 'translateX(-102%)'; setTimeout(() => { closeDrawer(); dr.style.transition = dr.style.transform = sc.style.opacity = ''; }, calm ? 0 : 180); },
    cancel: (calm) => { dr.style.transition = calm ? 'none' : 'transform .18s ease'; dr.style.transform = ''; sc.style.opacity = ''; setTimeout(() => { dr.style.transition = ''; }, calm ? 0 : 200); },
  });
  const card = $('#sheet .sheet-card'); const root = $('#sheet');
  const rs = () => { card.style.transition = card.style.transform = ''; root.style.transition = root.style.background = ''; };
  swipeDismiss(card, {
    axis: 'y', can: (t) => !t.closest('#sheetGrip, .sheet-head, .ed, .edfoot') && !scrolledAbove(t, card), begin: () => { card.style.transition = root.style.transition = 'none'; },
    move: (d, h) => { card.style.transform = 'translateY(' + d + 'px)'; root.style.background = 'rgba(0,0,0,' + (0.45 * (1 - Math.min(1, d / h))).toFixed(3) + ')'; },
    commit: (calm) => { card.style.transition = calm ? 'none' : 'transform .2s ease'; root.style.transition = calm ? 'none' : 'background .2s ease'; card.style.transform = 'translateY(100%)'; root.style.background = 'rgba(0,0,0,0)'; setTimeout(() => { closeSheet(); rs(); }, calm ? 0 : 200); },
    cancel: (calm) => { card.style.transition = calm ? 'none' : 'transform .2s ease'; root.style.transition = calm ? 'none' : 'background .2s ease'; card.style.transform = ''; root.style.background = ''; setTimeout(rs, calm ? 0 : 220); },
  });
}
// Update checks: when the app starts or comes back after a while (6 hours), when Settings > About is opened (1 hour),
// and on demand. A failed check waits 15 minutes before the next quiet try, and an unchanged answer (304) costs no rate limit.
const UPD_AUTO_MS = 6 * 3600 * 1000; const UPD_OPEN_MS = 5 * 60 * 1000; const UPD_RETRY_MS = 15 * 60 * 1000;
let updBusy = null;
/** One check at a time. Returns { r } with the fresh answer, or { skipped } when the saved answer is recent enough. */
function refreshUpdate(maxAgeMs, force) {
  if (updBusy) return updBusy;
  updBusy = (async () => {
    const last = await kvGet('updLast', null); const now = Date.now(); const good = last && last.r && last.r.ok ? last.r : null;
    if (!force) {
      if (good && now - last.at < maxAgeMs) return { skipped: true };
      if (now - (await kvGet('updFail', 0)) < UPD_RETRY_MS) return { skipped: true };
    }
    const r = await checkUpdate(APP_VERSION, null, good);
    if (r.ok) { await kvSet('updLast', { at: now, r }); await kvSet('updFail', 0); } else await kvSet('updFail', now);
    return { r };
  })().finally(() => { updBusy = null; });
  return updBusy;
}
/** Settings > About: shows the last known update result, refreshes it quietly when it is over an hour old, and lets the user check now. */
async function drawUpdate(body) {
  const st = $('#updState', body); const box = $('#updBox', body); if (!st || !box) return;
  if (UPDATE_CHANNEL !== 'stable') {
    // A beta build sits next to the real app under its own key: a production APK could not install over it.
    st.textContent = 'Test build';
    box.innerHTML = '<div class="note" style="text-align:left">Beta builds do not update from GitHub releases. Install a newer beta from its build page.</div>';
    return;
  }
  const show = (r) => {
    if (!r) { st.textContent = 'Not checked'; box.innerHTML = '<button id="updGo" class="btn" style="width:100%"><span class="lbl">Check for updates</span></button>'; }
    else if (!r.ok) { st.textContent = r.error || 'Could not check'; box.innerHTML = '<button id="updGo" class="btn" style="width:100%"><span class="lbl">Try again</span></button>'; }
    else if (r.newer) { st.textContent = r.latest + ' available'; box.innerHTML = '<a class="btn primary" style="display:flex;width:100%;justify-content:center;text-decoration:none" href="' + esc(r.apk || r.url) + '" target="_blank" rel="noopener"><span class="lbl">Download ' + esc(r.latest) + (r.size ? ' (' + fmtBytes(r.size) + ')' : '') + '</span></a><small style="display:block;margin-top:6px;color:var(--mut);font-size:13px;line-height:1.4">Open the downloaded file to install. Your chats and settings stay.</small>'; }
    else { st.textContent = r.none ? 'No releases yet' : 'Up to date'; box.innerHTML = '<button id="updGo" class="btn" style="width:100%"><span class="lbl">Check for updates</span></button>'; }
    const g = $('#updGo', body); if (g) g.onclick = async () => { st.textContent = 'Checking...'; g.disabled = true; const x = await refreshUpdate(0, true); if (body.isConnected) show(x.r || null); };
  };
  const last = await kvGet('updLast', null);
  const known = last && last.r && last.r.ok ? Object.assign({}, last.r, { newer: isNewer(last.r.latest, APP_VERSION) }) : null;
  show(known);
  if (!known || Date.now() - last.at >= UPD_OPEN_MS) {
    const hold = known; if (known) st.textContent = 'Checking...';
    const x = await refreshUpdate(UPD_OPEN_MS, false);
    // A failed check is a real answer ("No connection", "GitHub answered 503") only when there is nothing
    // better to show: with a saved result the download link stays, and the button offers "Try again".
    if (body.isConnected) show(x.r && (x.r.ok || !hold) ? x.r : hold);
  }
}
/** Quietly, at most every 6 hours, on start and when the app comes back to the screen. Tells the user once per new version. */
async function autoUpdateCheck() {
  if (!isNative || UPDATE_CHANNEL !== 'stable') return;
  const x = await refreshUpdate(UPD_AUTO_MS, false); const r = x.r;
  if (r && r.ok && r.newer && (await kvGet('updToldFor', '')) !== r.latest) { await kvSet('updToldFor', r.latest); toast('Update ' + r.latest + ' is available. See Settings > About.', { result: true }); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoUpdateCheck().catch(() => {}); });
function openLicenses() {
  const body = sheet('Licenses', { back: () => openSettings() });
  const item = (n, l, t) => '<div class="kv" style="display:block"><b>' + esc(n) + '</b> <span style="color:var(--mut)">' + esc(l) + '</span><div style="color:var(--mut);font-size:13px;margin-top:2px">' + esc(t) + '</div></div>';
  body.innerHTML = '<div class="note" style="text-align:left">K1 is source-available. Source: <a class="link" href="' + REPO_URL + '" target="_blank" rel="noopener">GitHub</a></div>' +
    item('K1', 'K1 License', 'Copyright (c) 2026 Joyanto Roy Chowdhury. You may use it and send improvements; you may not redistribute or sell it.') + item('Capacitor', 'MIT', 'Ionic and contributors') + item('Inter font', 'SIL OFL 1.1', 'The Inter Project Authors') + item('Eclipse JGit', 'EDL (BSD-3-Clause)', 'Eclipse Foundation and contributors') + item('AndroidX libraries', 'Apache 2.0', 'Google') + item('pdf.js', 'Apache 2.0', 'Mozilla and contributors') + item('fflate', 'MIT', 'Arjun Barrett') + item('CodeMirror', 'MIT', 'Marijn Haverbeke and contributors') + item('isomorphic-git and LightningFS', 'MIT', 'The isomorphic-git authors') + item('buffer', 'MIT', 'Feross Aboukhadijeh and contributors');
}
function closeSheet() { endEdit(); $('#sheet').classList.add('hidden'); $('#sheetFoot').classList.add('hidden'); S.sheetStack = []; }
/** Closes the code editor session: drops its guard and frees the editor. */
function endEdit() {
  const c = S.edClean; S.edGuard = S.edClean = S.edBack = null; S.edTok = null;
  $('#sheet').classList.remove('ed-on'); $('#sheetFoot').classList.remove('edfoot');
  if (c) { try { c(); } catch (e) { /* ignore */ } }
}
/** Close the sheet, but first let the editor ask about unsaved changes. */
async function closeSheetAsk() { if (S.edGuard && !(await S.edGuard())) return; closeSheet(); }

/** Use `f` (or no folder) in the current chat. Messages stay; the model is told about the change. */
async function touchFolder(f) { if (!f) return; const x = S.folders.find((y) => y.id === f.id); if (x) { x.used = Date.now(); f.used = x.used; await A.saveFolders(S.folders); } }
/** True when a folder on this phone no longer exists (deleted, moved, or access removed). Servers and the scratch desk are never "missing". */
async function folderMissing(f) {
  if (!f || f.remote || !f.uri) return false;
  try { const st = await fs.stat(f.uri, ''); return !(st && st.exists); } catch (e) { return true; }
}
/** Replaces the red "Not found" error: says what happened and offers a way out. `again` runs after a new folder is chosen. */
function showFolderGone(f, again) {
  const body = sheet(f.name);
  body.innerHTML = '<div class="gone"><div class="gone-ic">' + ICON('folder') + '</div><div class="t">This folder was deleted or moved</div>' +
    '<p class="note" style="margin:6px 0 18px">K1 can\'t find "' + esc(f.name) + '" on this phone. Your chats are still saved.</p>' +
    '<button id="goneNew" class="btn primary" type="button" style="width:100%">' + ICON('folder') + '<span class="lbl">Choose another folder</span></button>' +
    '<button id="goneRm" class="btn" type="button" style="width:100%;margin-top:10px;color:var(--text-danger)">' + ICON('trash') + '<span class="lbl">Remove from app</span></button></div>';
  $('#goneNew').onclick = async () => {
    let r; try { r = await fs.pickFolder(); } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast(e.message || 'Could not open the folder', { kind: 'err' }); return; }
    if (!r || !r.uri) return;
    const old = f.uri; f.uri = r.uri; if (r.name) f.name = r.name;
    const x = S.folders.find((y) => y.id === f.id); if (x) { x.uri = r.uri; if (r.name) x.name = r.name; }
    await A.saveFolders(S.folders);
    try { if (old && old !== r.uri) await fs.releaseFolder(old); } catch (e) { /* ignore */ }
    drawCtx(); drawChatList(); closeSheet(); toast('Now using ' + (r.name || f.name));
    if (again) again();
  };
  $('#goneRm').onclick = async () => {
    if (!await confirmBox('Remove folder?', 'This only removes "' + f.name + '" from the list. Your chats are not deleted.', 'Remove')) return;
    try { await fs.releaseFolder(f.uri); } catch (e) { /* ignore */ }
    S.folders = S.folders.filter((x) => x.id !== f.id); await A.saveFolders(S.folders);
    if (S.folder && S.folder.id === f.id) { S.folder = null; if (S.chat) { S.chat.folderId = null; await persistChat().catch(() => {}); } drawCtx(); }
    closeSheet();
  };
}
async function applyFolder(f) {
  const c = S.chat; if (!c) return;
  if (f && await folderMissing(f)) { showFolderGone(f, () => applyFolder(f)); return; }
  rememberServer(f);
  touchFolder(f); markFolder(f);
  const cur = S.folder;
  if ((cur && f && cur.id === f.id) || (!cur && !f)) { closeSheet(); return; }
  const had = (await db.byIndex('messages', 'chatId', c.id)).some((x) => x.role === 'user');
  if (had && cur && f) {
    const r = await choiceBox('Change folder?', 'This chat is working in "' + cur.name + '". Use "' + f.name + '" here, or start a new chat for it?', ['Use here', 'New chat'], { noCancel: true });
    if (r === 1) { closeSheet(); await newChat(f); await persistChat(); loadChats(); return; }
    if (r !== 0) return;
  }
  if (S.running && S.runChat && S.runChat.id === c.id) {
    if (await choiceBox('Change folder?', 'A task is running in this chat. Changing the folder stops it.', ['Change']) !== 0) return;
    stopRun(); await waitIdle();
  }
  S.folder = f; c.folderId = f ? f.id : null;
  c.allow = []; // "Always allow" belongs to the old folder
  if (had) {
    const ev = { chatId: c.id, role: 'event', status: 'done', at: Date.now(),
      label: f ? 'Folder: ' + f.name : 'Folder removed',
      text: f ? 'The user changed the project folder. You now work in "' + f.name + '"' + (cur ? ' (before: "' + cur.name + '")' : ' (before: no folder)') + '. File results from earlier messages may belong to another location, so read again before relying on them.'
        : 'The user removed the project folder. You now work on the private Scratch desk of this chat (file tools only; no terminal or Git).' };
    ev.id = await db.put('messages', ev); renderMsg(ev); scrollEnd(true);
    await persistChat(); loadChats();
  } else if ($('.empty', $('#messages'))) renderEmpty();
  drawCtx(); updateApproveBar(); closeSheet();
  if (f && f.remote && c.auto) { c.auto = false; await db.put('chats', c); updateTermChip(); toast('Auto is off for servers. Turn it on in this chat if you want.', { kind: 'warn' }); }
  toast(f ? 'Using ' + f.name + ' in this chat' : 'Folder removed from this chat');
  if (f && !f.remote) detectRepo(f);
  if (f && !cur) { const n = await scratchCount(c.id).catch(() => 0); if (n) await offerScratchMove(c, f, n); }
}
/** Look at an existing repository (for example one made in Termux). Reads only; nothing is changed or deleted. */
async function detectRepo(f) {
  try {
    const r = await G.inspectRepo(f); if (!r || S.folder !== f) return;
    const app = await G.getGitSettings(); const id = r.issues.find((x) => x.code === 'identity' && x.cand);
    if (id && !app.name && !app.email) await G.saveGitSettings({ name: id.cand.name, email: id.cand.email });
    const o = r.remotes.find((x) => x.name === 'origin') || r.remotes[0];
    const ssh = r.issues.some((x) => x.code === 'ssh');
    setTimeout(() => toast('Git repository found · ' + (r.branch || 'no commits') + (o ? ' · ' + o.host + '/' + o.path : ' · no remote') + (id && !app.name && !app.email ? ' · identity imported' : '') + (ssh ? ' · SSH remote needs HTTPS' : '')), 1800);
    updateGitChip();
  } catch (e) { /* detection is best effort */ }
}

async function openProjects() {
  const body = sheet('Folder for this chat');
  const paths = {};
  let fq = '';
  const byRecent = () => S.folders.map((f, i) => [f, i]).sort((a, b) => ((b[0].used || 0) - (a[0].used || 0)) || (a[1] - b[1])).map((x) => x[0]);
  const loadPaths = async () => { for (const f of S.folders) paths[f.id] = f.remote ? f.user + '@' + f.host + ' \u00b7 ' + f.root : await getTermuxPath(f).catch(() => null); };
  await loadPaths();
  const draw = () => {
    body.innerHTML = '<button id="pOpen" class="btn primary" style="width:100%;margin-bottom:8px">' + ICON('folder') + '<span class="lbl">Open a folder...</span></button>' +
      '<button id="pPath" class="btn" style="width:100%;margin-bottom:8px">' + ICON('edit') + '<span class="lbl">Open by path...</span></button>' +
      '<button id="pClone" class="btn" style="width:100%;margin-bottom:8px">' + ICON('branch') + '<span class="lbl">Clone a repository...</span></button>' +
      '<button id="pServer" class="btn" style="width:100%;margin-bottom:8px">' + ICON('server') + '<span class="lbl">Connect a server...</span></button>' +
      (S.folder ? '<button id="pDetach" class="btn" style="width:100%;margin-bottom:8px">' + ICON('x') + '<span class="lbl">Remove folder from this chat</span></button>' : '') +
      '<button id="pNone" class="btn" style="width:100%;margin-bottom:8px">' + ICON('plus') + '<span class="lbl">New chat without a folder</span></button>' +
      '<div class="safe">' + ICON('lock') + '<span>I can only touch the folder you pick. A backup is saved before every change.</span></div>' +
      (S.folders.length ? '<div class="h3">Your folders</div>' : '') +
      (S.folders.length >= 6 ? '<label class="fsearch">' + ICON('search') + '<input id="fQ" placeholder="Search folders" autocomplete="off" value="' + esc(fq) + '"></label>' : '') +
      byRecent().map((f) => '<div class="row-item frow" data-f="' + f.id + '">' + ICON(f.remote ? 'server' : 'folder') + '<div class="grow"><div class="t">' + esc(f.name) + '</div><div class="s">' + (S.folder && S.folder.id === f.id ? 'Used in this chat' : f.used ? 'Opened ' + ago(f.used) : 'Tap to use in this chat') + '</div></div>' +
        '<button class="icon-btn rbtn" data-nf="' + f.id + '" aria-label="New chat in this folder">' + ICON('plus') + '</button>' + (f.remote ? '<button class="icon-btn rbtn" data-es="' + f.id + '" aria-label="Edit server">' + ICON('edit') + '</button>' : '') + '<button class="icon-btn rbtn" data-ck="' + f.id + '" aria-label="Checks after edits for ' + esc(f.name) + '">' + ICON('shield-check') + '</button><button class="icon-btn rbtn" data-rmf="' + f.id + '" aria-label="Remove">' + ICON('trash') + '</button>' +
        '<div class="fp"><span class="fpath">' + esc(paths[f.id] || 'Path unknown').replace(/\//g, '/<wbr>') + '</span>' + (paths[f.id] && !f.remote ? '<button class="icon-btn rbtn" data-cp="' + f.id + '" aria-label="Copy path of ' + esc(f.name) + '">' + ICON('copy') + '</button>' : '') + '</div></div>').join('') +
      '<div class="note" style="margin-top:12px">Android does not allow picking the whole storage or the Download folder. Choose a subfolder, for example one you create for a project.</div>';
    $('#pOpen').onclick = async () => {
      await offerAllFiles().catch(() => {});
      try {
        const r = await fs.pickFolder(); if (!r || !r.uri) return;
        let f = S.folders.find((x) => x.uri === r.uri);
        if (!f) { f = { id: uid(), name: r.name || 'Folder', uri: r.uri }; S.folders.push(f); await A.saveFolders(S.folders); }
        await applyFolder(f);
      } catch (e) { if (!/cancel/i.test(e.message || '')) toast(e.message || 'Could not open the folder', { kind: 'err' }); }
    };
    const filt = () => { const q = fq.trim().toLowerCase(); $$('[data-f]', body).forEach((r) => { const f = S.folders.find((x) => x.id === r.dataset.f); r.style.display = !q || (f && f.name.toLowerCase().includes(q)) ? '' : 'none'; }); };
    if ($('#fQ')) { $('#fQ').oninput = (e) => { fq = e.target.value; filt(); }; filt(); }
    $('#pPath').onclick = openByPath;
    $('#pClone').onclick = cloneFlow;
    $('#pServer').onclick = () => openServerForm();
    $$('[data-es]', body).forEach((b) => b.onclick = () => openServerForm(S.folders.find((x) => x.id === b.dataset.es)));
    $$('[data-ck]', body).forEach((b) => b.onclick = () => openChecks(S.folders.find((x) => x.id === b.dataset.ck)));
    if ($('#pDetach')) $('#pDetach').onclick = () => applyFolder(null);
    $('#pNone').onclick = () => { closeSheet(); newChat(null); };
    $$('[data-f]', body).forEach((r) => r.onclick = async (e) => {
      if (e.target.closest('[data-rmf]') || e.target.closest('[data-nf]') || e.target.closest('[data-cp]') || e.target.closest('[data-es]') || e.target.closest('[data-ck]')) return;
      await applyFolder(S.folders.find((x) => x.id === r.dataset.f));
    });
    $$('[data-cp]', body).forEach((b) => b.onclick = async () => { flashCopied(b, await copyText(paths[b.dataset.cp])); });
    $$('[data-nf]', body).forEach((b) => b.onclick = async () => { const f = S.folders.find((x) => x.id === b.dataset.nf); touchFolder(f); closeSheet(); await newChat(f); await persistChat(); loadChats(); });
    $$('[data-rmf]', body).forEach((b) => b.onclick = async () => {
      const f = S.folders.find((x) => x.id === b.dataset.rmf);
      if (!await confirmBox(f.remote ? 'Remove server?' : 'Remove folder?', f.remote ? 'This removes "' + f.name + '" and its saved password or key from this phone. Nothing on the server changes.' : 'This only removes "' + f.name + '" from the list and releases access. Your files are not deleted.', 'Remove')) return;
      try { if (f.remote) { await closeServer(f.id); await dropSecret(f.id); } else await fs.releaseFolder(f.uri); } catch (e) { /* ignore */ }
      S.folders = S.folders.filter((x) => x.id !== f.id); await A.saveFolders(S.folders);
      if (S.folder && S.folder.id === f.id) { S.folder = null; if (S.chat) S.chat.folderId = null; drawCtx(); }
      draw();
    });
  };
  draw();
}

/** Per-folder check that runs after the agent changes a file (for example npm run lint). */
function openChecks(f) {
  if (!f) return;
  const body = sheet('Checks after edits', { back: openProjects });
  const ck = f.checks || { on: false, cmd: '', glob: '' };
  const needTerm = !f.remote && !(S.settings && S.settings.termux);
  body.innerHTML = '<div class="note" style="text-align:left;margin-top:0">Runs after I change a file in <b>' + esc(f.name) + '</b>. If it fails, I see the errors right away and fix them. A passing check shows as one line.</div>' +
    '<label class="gr" style="border:0"><input type="checkbox" class="cb" id="ckOn"' + (ck.on ? ' checked' : '') + '><span>Run a check after edits</span></label>' +
    '<label class="field"><span>Command</span><input id="ckCmd" value="' + esc(ck.cmd || '') + '" placeholder="npm run lint" autocapitalize="off" autocomplete="off" spellcheck="false"></label>' +
    '<label class="field"><span>Files</span><input id="ckGlob" value="' + esc(ck.glob || '') + '" placeholder="*.js, *.ts" autocapitalize="off" autocomplete="off" spellcheck="false"></label>' +
    '<div class="note" style="text-align:left">Only runs when a changed file matches Files (empty means every file). Use {files} in the command to pass the changed files. ' + (f.remote ? 'It runs on the server.' : needTerm ? 'It needs Terminal: turn it on in Settings.' : 'It runs in Termux.') + '</div>';
  const save = async () => { f.checks = { on: $('#ckOn').checked, cmd: $('#ckCmd').value.trim(), glob: $('#ckGlob').value.trim() }; await A.saveFolders(S.folders); };
  ['#ckOn', '#ckCmd', '#ckGlob'].forEach((q) => { $(q).onchange = save; });
  $('#ckCmd').oninput = () => { if ($('#ckCmd').value.trim() && !$('#ckOn').checked) { $('#ckOn').checked = true; } };
}

/** Open any folder by typing its path. The path is checked as you type, and nothing is opened until it exists. */
async function openByPath() {
  const body = sheet('Open by path', { back: openProjects });
  const st = await AllFiles.status();
  const ok = !!st.granted || !!st.web;
  body.innerHTML = '<p class="note" style="text-align:left;margin-top:0">Type or paste the full path of a folder on this phone, for example <code>/storage/emulated/0/Projects/my-app</code>. It must exist before it can be opened.</p>' +
    '<input id="opPath" class="inp" type="text" inputmode="url" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="/storage/emulated/0/..." style="width:100%;font:14px ui-monospace,Menlo,monospace">' +
    '<div id="opMsg" class="opmsg"></div>' +
    (ok ? '' : '<button id="opAllow" class="btn" style="width:100%;margin-top:8px">' + ICON('shield') + '<span class="lbl">' + (st.legacy ? 'Allow storage access' : 'Allow all files access') + '</span></button>') +
    '<button id="opGo" class="btn primary" style="width:100%;margin-top:10px">' + ICON('folder') + '<span class="lbl">Check and open</span></button>';
  const inp = $('#opPath'); const msg = $('#opMsg'); let found = null; let seq = 0;
  const show = (kind, text) => { msg.className = 'opmsg ' + kind; msg.textContent = text; };
  const check = async () => {
    const v = inp.value.trim(); const my = ++seq; found = null;
    if (!v) { show('', ''); return null; }
    if (!ok) { show('err', st.legacy ? 'Allow storage access first.' : 'Turn on "All files access" first.'); return null; }
    show('', 'Checking...');
    try {
      const r = await fs.openPath(v); if (my !== seq) return null;
      found = r; show('good', 'Folder found \u00b7 ' + r.items + ' item' + (r.items === 1 ? '' : 's') + (r.writable ? '' : ' \u00b7 read only') + (r.full && r.full !== v ? '\n' + r.full : '')); return r;
    } catch (e) { if (my === seq) show('err', (e && e.message) || 'Could not check this path.'); return null; }
  };
  let t = null; inp.oninput = () => { clearTimeout(t); t = setTimeout(check, 400); };
  if ($('#opAllow')) $('#opAllow').onclick = () => askAllFiles(() => openByPath());
  const go = async () => {
    const r = found || await check(); if (!r) { if (!msg.textContent) show('err', 'Type a folder path.'); return; }
    if (r.root && !await confirmBox('Open the whole storage?', 'This gives the agent your entire shared storage, every folder on the phone. Every change still asks you first. A single project folder is safer.', 'Open anyway')) return;
    try {
      let f = S.folders.find((x) => x.uri === r.uri);
      if (!f) { f = { id: uid(), name: r.name || 'Folder', uri: r.uri }; S.folders.push(f); await A.saveFolders(S.folders); }
      D.log('info', 'Opened folder by path');
      await applyFolder(f);
    } catch (e) { show('err', (e && e.message) || 'Could not open the folder'); }
  };
  $('#opGo').onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
  setTimeout(() => inp.focus(), 150);
}

// ------------------------------------------------------------ servers (SSH and SFTP)
/** Add or edit a server: test the connection first, save only when it works, then use it in this chat. */
async function openServerForm(edit) {
  const body = sheet(edit ? 'Edit server' : 'Connect a server', { back: openProjects });
  const old = edit ? await getSecret(edit.id) : {};
  let auth = edit ? edit.auth : 'password';
  const v = (q) => ($(q).value || '').trim();
  body.innerHTML =
    '<div class="field"><span>Name</span><input id="svName" placeholder="My VPS" autocomplete="off" value="' + esc(edit ? edit.name : '') + '"></div>' +
    '<div class="field"><span>Host and port</span><div style="display:flex;gap:8px"><input id="svHost" style="flex:1" type="text" inputmode="url" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="vps.example.com" value="' + esc(edit ? edit.host : '') + '"><input id="svPort" style="width:84px" inputmode="numeric" autocomplete="off" value="' + esc(edit ? edit.port : 22) + '"></div></div>' +
    '<div class="field"><span>User</span><input id="svUser" type="text" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="root" value="' + esc(edit ? edit.user : '') + '"></div>' +
    '<div class="field"><span>Sign in with</span><div class="seg" id="svAuth"><button type="button" class="btn sm" data-v="password"><span class="lbl">Password</span></button><button type="button" class="btn sm" data-v="key"><span class="lbl">Key</span></button></div></div>' +
    '<div class="field" id="svPassBox"><span>Password</span><input id="svPass" type="password" autocomplete="off" placeholder="' + (edit && old.password ? 'Saved. Leave empty to keep it.' : '') + '"></div>' +
    '<div class="field" id="svKeyBox"><span>Private key (RSA or ECDSA)</span><textarea id="svKey" class="keybox" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="' + (edit && old.key ? 'Saved. Leave empty to keep it.' : '-----BEGIN OPENSSH PRIVATE KEY-----') + '"></textarea>' +
    '<button id="svKeyFile" type="button" class="btn sm" style="margin-top:8px"><span class="lbl">Choose key file</span></button>' +
    '<div class="field" style="margin-top:12px"><span>Passphrase, if the key has one</span><input id="svPhrase" type="password" autocomplete="off"></div></div>' +
    '<div class="field"><span>Start folder</span><input id="svRoot" type="text" inputmode="url" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="/var/www/site" value="' + esc(edit ? edit.root : '/') + '"></div>' +
    '<div class="note" style="text-align:left;margin-top:0">File changes stay inside the start folder. Commands run with the permissions of this user, and each one asks first. The password or key stays on this phone, in secure storage.</div>' +
    '<div id="svOut"></div><button id="svGo" class="btn primary" style="width:100%;margin-top:8px"><span class="lbl">Test and connect</span></button>';
  const showAuth = () => { $$('#svAuth .btn', body).forEach((b) => b.classList.toggle('on', b.dataset.v === auth)); $('#svPassBox').classList.toggle('hidden', auth !== 'password'); $('#svKeyBox').classList.toggle('hidden', auth !== 'key'); };
  $$('#svAuth .btn', body).forEach((b) => b.onclick = () => { auth = b.dataset.v; showAuth(); });
  showAuth();
  $('#svKeyFile').onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.style.display = 'none'; document.body.appendChild(inp);
    inp.onchange = async () => { const f = inp.files && inp.files[0]; inp.remove(); if (!f) return; if (f.size > 20000) { toast('That file is too large to be a key.', { kind: 'warn' }); return; } $('#svKey').value = await f.text(); };
    inp.addEventListener('cancel', () => inp.remove()); inp.click();
  };
  const out = $('#svOut'); const go = $('#svGo');
  const say = (kind, text) => { out.innerHTML = text ? '<div class="opmsg ' + kind + '">' + esc(text) + '</div>' : ''; };
  let result = null; let profile = null; let secret = null;
  const useIt = async () => {
    const id = profile.id;
    await saveSecret(id, secret);
    await closeServer(id);
    const keep = edit ? S.folders.find((x) => x.id === id) : null;
    const f = { ...remoteFolderOf(profile), used: Date.now() };
    if (keep && keep.used) f.used = Date.now();
    S.folders = S.folders.filter((x) => x.id !== id).concat([f]); await A.saveFolders(S.folders);
    rememberServer(f);
    if (S.folder && S.folder.id === id) S.folder = f;
    D.log('info', 'Server saved');
    await applyFolder(f);
  };
  go.onclick = async () => {
    if (result) { go.disabled = true; try { await useIt(); } catch (e) { go.disabled = false; say('err', (e && e.message) || 'Could not save the server.'); } return; }
    const host = v('#svHost'); const user = v('#svUser'); let root = v('#svRoot') || '/'; const port = parseInt(v('#svPort'), 10) || 22;
    if (!host) { say('err', 'Enter the host, for example vps.example.com.'); return; }
    if (!user) { say('err', 'Enter the user name.'); return; }
    if (port < 1 || port > 65535) { say('err', 'The port must be between 1 and 65535.'); return; }
    if (!root.startsWith('/')) root = '/' + root;
    secret = auth === 'password' ? { password: $('#svPass').value || old.password || '' } : { key: $('#svKey').value.trim() || old.key || '', passphrase: $('#svPhrase').value || (!$('#svKey').value.trim() ? old.passphrase : '') || '' };
    if (auth === 'password' && !secret.password) { say('err', 'Enter the password.'); return; }
    if (auth === 'key' && !secret.key) { say('err', 'Paste the private key or choose the key file.'); return; }
    profile = { id: edit ? edit.id : 'srv-' + uid(), name: v('#svName') || host, host, port, user, auth, root };
    go.disabled = true; say('', 'Connecting...');
    try {
      const r = await testServer(profile, secret);
      if (!r.rootFound || !r.rootIsDir) { say('err', 'Signed in, but the folder ' + root + ' was not found on the server. Check the start folder.'); go.disabled = false; return; }
      profile.root = r.root || root; profile.fingerprint = r.fingerprint;
      result = r;
      out.innerHTML = '<div class="sv-rows">' + ['Reached ' + host, 'Signed in as ' + user, 'Folder ' + profile.root + ' found'].map((t) => '<div class="sv-row">' + ICON('check') + '<span>' + esc(t) + '</span></div>').join('') + '</div><div class="sv-fp">Server key ' + esc(String(r.fingerprint || '').slice(0, 47)) + '</div>';
      go.firstElementChild.textContent = 'Use in this chat'; go.disabled = false; go.scrollIntoView({ block: 'end', behavior: 'smooth' });
      $$('input,textarea,#svAuth .btn,#svKeyFile', body).forEach((x) => { x.addEventListener('input', () => { result = null; go.firstElementChild.textContent = 'Test and connect'; }); });
    } catch (e) { say('err', (e && e.message) || 'Could not connect.'); go.disabled = false; }
  };
}

/** A progress card for an upload or download. Returns { set(done, total), signal }. */
function xferCard(body, name) {
  const ac = new AbortController();
  body.innerHTML = '<div class="xfer"><div class="t" style="font-size:14px;overflow-wrap:anywhere">' + esc(name) + '</div><div class="bar"><div id="xBar"></div></div><div class="row2"><span id="xTxt">Starting...</span><button id="xCancel" class="btn sm" type="button"><span class="lbl">Cancel</span></button></div></div>';
  $('#xCancel').onclick = () => { ac.abort(); $('#xCancel').disabled = true; };
  return { signal: ac.signal, set: (d, t) => { const b = $('#xBar'); if (b) b.style.width = (t ? Math.min(100, Math.round(d * 100 / t)) : 0) + '%'; const x = $('#xTxt'); if (x) x.textContent = fmtBytes(d) + ' of ' + fmtBytes(t); } };
}
const XFER_MAX = 300 * 1048576;
async function downloadFromServer(p, back) {
  const fo = S.folder; const name = baseOf(p);
  const st = await fs.stat(fo.uri, p).catch(() => null); const size = (st && st.size) || 0;
  if (size > XFER_MAX) { toast(name + ' is too large to download here (limit ' + fmtBytes(XFER_MAX) + '). Zip a part of it on the server first.', { kind: 'warn' }); return; }
  if (size > BIG_FILE && !await confirmBox('Download ' + fmtBytes(size) + '?', 'This can take a while and uses your mobile data.', 'Download')) return;
  const x = xferCard(sheet(name, { back }), name);
  try {
    const bytes = await remoteRead(fo.uri, p, { signal: x.signal, onProgress: x.set });
    await saveBytes(name, bytes, 'application/octet-stream');
  } catch (e) { if (x.signal.aborted) toast('Download cancelled'); else toast((e && e.message) || 'Download failed', { kind: 'err' }); }
  back();
}
function uploadToServer(dir) {
  const fo = S.folder; const back = () => openFiles(dir);
  const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.style.display = 'none'; document.body.appendChild(inp);
  inp.addEventListener('cancel', () => inp.remove());
  inp.onchange = async () => {
    const list = Array.from(inp.files || []); inp.remove(); if (!list.length) return;
    const done = [];
    for (const f of list) {
      const dest = (dir ? dir + '/' : '') + f.name;
      if (f.size > XFER_MAX) { toast(f.name + ' is too large to upload from here (limit ' + fmtBytes(XFER_MAX) + ').', { kind: 'warn' }); continue; }
      if (f.size > BIG_FILE && !await confirmBox('Upload ' + fmtBytes(f.size) + '?', 'This can take a while and uses your mobile data.', 'Upload')) continue;
      const st = await fs.stat(fo.uri, dest).catch(() => null);
      if (st && st.exists && !await confirmBox('Replace "' + f.name + '"?', 'A file with this name is already on the server. The old one is replaced and cannot be restored from the app.', 'Replace')) continue;
      const x = xferCard(sheet('Upload', { back }), f.name);
      try { await remoteWrite(fo.uri, dest, new Uint8Array(await f.arrayBuffer()), { signal: x.signal, onProgress: x.set }); done.push(f.name); }
      catch (e) { if (x.signal.aborted) { toast('Upload cancelled'); break; } toast((e && e.message) || 'Upload failed', { kind: 'err' }); break; }
    }
    if (done.length) toast('Uploaded ' + (done.length === 1 ? done[0] : done.length + ' files'));
    back();
  };
  inp.click();
}

// ------------------------------------------------------------ HTML preview
const pvState = { name: '', load: null, text: '' };
function closePreview() { const o = $('#pv'); if (o) o.remove(); pvState.load = null; }
/** Full-screen preview of a page in a closed box. load() returns { html, notes }; text is the source used for "Save a copy". */
async function openPreview(name, first, text) { return showPreview(name, async () => first, text); }
async function showPreview(name, load, text) {
  closePreview();
  const o = document.createElement('div'); o.id = 'pv'; o.className = 'pv';
  o.innerHTML = '<div class="pv-bar"><button class="icon-btn" id="pvX" aria-label="Close preview">' + ICON('x') + '</button><div class="pv-name">' + esc(name) + '</div><button class="icon-btn" id="pvR" aria-label="Reload">' + ICON('reload') + '</button><button class="icon-btn" id="pvS" aria-label="Save a copy">' + ICON('down') + '</button></div>' +
    '<div class="pv-body"><div class="pv-load">Loading...</div></div><div class="pv-foot" id="pvF"></div>';
  document.body.appendChild(o); pvState.name = name; pvState.load = load; pvState.text = text || '';
  $('#pvX').onclick = closePreview; $('#pvR').onclick = () => pvRender(); $('#pvS').onclick = async () => { if (pvState.text) await saveOut(pvState.name.split('/').pop(), pvState.text); };
  await pvRender();
}
async function pvRender() {
  const o = $('#pv'); if (!o || !pvState.load) return;
  const body = $('.pv-body', o);
  try {
    const r = await pvState.load(); if (!$('#pv')) return;
    body.innerHTML = ''; const fr = document.createElement('iframe');
    fr.className = 'pv-frame'; fr.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals'); fr.setAttribute('title', 'Page preview'); fr.setAttribute('referrerpolicy', 'no-referrer');
    fr.srcdoc = r.html; body.appendChild(fr);
    $('#pvF').innerHTML = '<div>The page runs in a closed box inside the app. Files and pictures on the web do not load.</div>' + (r.notes || []).map((n) => '<div class="pv-note">' + esc(n) + '</div>').join('');
  } catch (e) { body.innerHTML = '<div class="err" style="margin:16px">' + esc(e.message || 'Could not open the preview.') + '</div>'; }
}
/** Preview a project file: reads the page and the local files it uses from the folder. */
async function previewFile(p) {
  const folder = curF(); if (!folder) return; let src = '';
  try { const t = await fs.readText(folder.uri, p, 1500000); src = t.text || ''; } catch (e) { /* the loader reports it */ }
  await showPreview(p.split('/').pop(), () => bundleFromFolder(folder, p), src);
}


// ------------------------------------------------------------ Scratch: private files of a chat without a folder
async function drawScratch() {
  const b = $('#chipScratch'); if (!b) return;
  const chat = S.chat; const n = chat && !S.folder ? await scratchCount(chat.id).catch(() => 0) : 0;
  if (S.chat !== chat) return;
  b.classList.toggle('hidden', !n); if (n) $('#chipScratchLbl').textContent = 'Scratch · ' + n;
  const au = $('#chipAuto'); if (au) au.classList.toggle('hidden', !(S.folder || n)); // approvals matter in Scratch too
}
/** Small menu next to a tapped row. items: [{ a, label, icon, danger }]. */
/** Shortens a long file name in the middle, so the start and the extension both stay visible. Returns '' when the name is short. */
function midName(n, max) {
  n = String(n || ''); if (n.length <= max) return '';
  const ext = (n.match(/(\.[A-Za-z0-9]{1,6}){1,2}$/) || [''])[0];
  const tail = Math.max(10, Math.min(ext.length + 4, max - 8));
  return n.slice(0, max - 1 - tail) + '\u2026' + n.slice(n.length - tail);
}
function popMenu(anchor, items, pick, title) {
  closeRowMenu();
  const sc = document.createElement('div'); sc.id = 'rowScrim'; sc.className = 'rowscrim';
  sc.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); const mm = $('#rowMenu'); if (mm) mm.remove(); setTimeout(closeRowMenu, 450); });
  sc.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeRowMenu(); });
  document.body.appendChild(sc);
  const m = document.createElement('div'); m.id = 'rowMenu'; m.className = 'rowmenu';
  const shortT = title ? (midName(title, 24) || String(title)) : ''; // small name above the menu, always
  m.innerHTML = (shortT ? '<div class="rmt" title="' + esc(title) + '">' + esc(shortT) + '</div>' : '') + items.map((i) => '<button data-a="' + i.a + '"' + (i.danger ? ' class="danger"' : '') + '>' + ICON(i.icon) + '<span>' + i.label + '</span></button>').join('');
  document.body.appendChild(m);
  markMenuRow(anchor.closest('.row-item'), anchor.closest('.row-item') && anchor.closest('.row-item').parentElement);
  const r = anchor.getBoundingClientRect(); const mh = m.offsetHeight, mw = m.offsetWidth;
  m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(window.innerHeight - mh - 8, r.bottom - 4 + mh > window.innerHeight - 8 ? r.top - mh : r.bottom - 4)) + 'px';
  m.onclick = (e) => { const b = e.target.closest('[data-a]'); if (!b) return; closeRowMenu(); pick(b.dataset.a); };
}
/** Saves bytes through the phone's share sheet, like a file card does; falls back to a folder pick or a browser download. */
async function saveBytes(name, bytes, mime) {
  const file = new File([bytes], name, { type: mime });
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  if (isNative) {
    try {
      const f = await fs.pickFolder();
      await fs.writeBytes(f.uri, name, bytes);
      if (!S.folders.some((x) => x.uri === f.uri)) await fs.releaseFolder(f.uri).catch(() => {});
      toast('Saved ' + name + ' in ' + (f.name || 'the folder'));
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast('Could not save the file: ' + ((e && e.message) || 'unknown error'), { kind: 'err' }); }
    return;
  }
  const url = URL.createObjectURL(file); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Saving ' + name);
}
/** Files the viewer can show: pictures up to 8 MB, text and code up to 1 MB. Anything else gets no "Open" in its menu. */
const isImgName = (n) => /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(String(n || ''));
function canOpenFile(name, size) {
  const sz = Number(size) || 0;
  if (isImgName(name)) return sz > 0 && sz <= 8 * 1048576;
  return !BINARY_EXT.test(name) && sz <= 1048576;
}
/** The menu of a file row, the same in the phone folder, Scratch and a server. kind: 'local' | 'scratch' | 'server'. */
async function fileMenu(row, kind, p, size, reopen) {
  const nm = baseOf(p); const fo = curF(); if (!fo) return;
  const git = kind === 'local' && isGitInternal(p);
  const prot = kind !== 'server' && isSecretPath(p) && await protectionOn(); // renaming would make a secret file look ordinary
  const open = canOpenFile(nm, size);
  const items = [];
  if (open) items.push({ a: 'open', label: 'Open', icon: 'file' });
  if (open && !isImgName(nm) && !git && !prot) items.push({ a: 'edit', label: 'Edit', icon: 'code' });
  if (kind !== 'server' && isHtmlName(nm)) items.push({ a: 'prev', label: 'Preview', icon: 'eye' });
  if (!git && !prot) items.push({ a: 'ren', label: 'Rename', icon: 'edit' });
  if (open && !isImgName(nm)) items.push({ a: 'copy', label: 'Copy', icon: 'copy' });
  if (kind === 'server') items.push({ a: 'dl', label: 'Download', icon: 'down' });
  if (!git) items.push({ a: 'del', label: 'Delete', icon: 'trash', danger: true });
  popMenu(row, items, async (a) => {
    if (a === 'open') { const b = sheet(p, { back: reopen }); openFileView(p, b); }
    else if (a === 'edit') startEdit(p, reopen);
    else if (a === 'prev') previewFile(p);
    else if (a === 'dl') downloadFromServer(p, reopen);
    else if (a === 'ren') await renameFile(fo, p, reopen);
    else if (a === 'copy') {
      if (prot && !await confirmBox('Copy secrets?', 'This file holds secrets. Its text goes to the clipboard, where other apps can read it.', 'Copy')) return;
      try { const t = await fs.readText(fo.uri, p, 1048576); toast(t.binary ? 'This file is not text' : (await copyText(t.text)) ? 'Copied ' + nm : 'Could not copy', { kind: t.binary ? 'warn' : undefined, result: true }); } catch (e) { toast(e.message || 'Could not copy', { kind: 'err' }); }
    } else if (a === 'del') {
      const msg = kind === 'server' ? 'It is removed from the server and cannot be restored from the app.' : kind === 'scratch' ? 'The file is removed from Scratch. This cannot be undone.' : 'The file is removed from the folder. This cannot be undone from the app.';
      if (!await confirmBox('Delete "' + nm + '"?', msg, 'Delete')) return;
      try { await fs.remove(fo.uri, p); } catch (e) { toast((e && e.message) || 'Could not delete the file', { kind: 'err' }); }
      if (kind === 'scratch') drawScratch();
      reopen();
    }
  }, nm);
}
/** Asks for a new name and renames the file in its own folder. */
async function renameFile(fo, p, after) {
  const nm = baseOf(p); const dir = p.slice(0, p.length - nm.length);
  const v = await askText('Rename file', 'File name', nm, true);
  if (!v || v === nm) return;
  if (/[\\/]/.test(v) || v === '.' || v === '..') { toast('Use a file name only, without slashes.', { kind: 'warn' }); return; }
  try {
    const st = await fs.stat(fo.uri, dir + v);
    if (st && st.exists) { toast('"' + v + '" already exists here.', { kind: 'warn' }); return; }
    await fs.rename(fo.uri, p, dir + v);
    toast('Renamed to ' + v);
  } catch (e) { toast((e && e.message) || 'Could not rename the file', { kind: 'err' }); return; }
  after();
}
async function openScratch() {
  if (!S.chat || S.folder) return;
  const chat = S.chat; const body = sheet('Scratch');
  const draw = async () => {
    const files = (await scratchFiles(chat.id)).sort((a, b) => a.path.localeCompare(b.path));
    if (!files.length) { closeSheet(); drawScratch(); return; }
    const total = files.reduce((n, f) => n + f.size, 0);
    body.innerHTML = '<div class="note" style="text-align:left">Temporary files for this chat. Only you and this app can see them. ' + fmtBytes(total) + ' of ' + fmtBytes(SCRATCH_CAP) + ' used.</div>' +
      files.map((f) => '<div class="row-item" data-p="' + esc(f.path) + '" data-s="' + f.size + '"><div class="grow"><div class="t">' + esc(f.path) + '</div></div><div class="s">' + fmtBytes(f.size) + '</div></div>').join('') +
      '<div class="sc-acts"><button id="scNew" class="btn" type="button"><span class="lbl">New file</span></button><button id="scMove" class="btn" type="button"><span class="lbl">Move to a folder</span></button><button id="scZip" class="btn" type="button"><span class="lbl">Download all (zip)</span></button><button id="scClear" class="btn danger" type="button"><span class="lbl">Clear this scratch</span></button></div>';
    $$('[data-p]', body).forEach((row) => row.onclick = () => fileMenu(row, 'scratch', row.dataset.p, row.dataset.s, openScratch));
    $('#scZip').onclick = async () => {
      try {
        if (!window.fflate) throw new Error('The zip engine did not load.');
        const z = {}; (await scratchFiles(chat.id)).forEach((f) => { z[f.path] = f.data; });
        await saveBytes('k1-scratch.zip', window.fflate.zipSync(z), 'application/zip');
      } catch (e) { toast(e.message || 'Could not make the zip', { kind: 'err' }); }
    };
    $('#scClear').onclick = async () => {
      if (!await confirmBox('Clear this scratch?', files.length + ' file' + (files.length === 1 ? '' : 's') + ' will be deleted. The chat and its messages stay.', 'Clear')) return;
      await scratchClear(chat.id); closeSheet(); drawScratch(); toast('Scratch cleared');
    };
    $('#scNew').onclick = () => newFileDialog('', openScratch);
    $('#scMove').onclick = () => scratchMove(chat);
  };
  await draw();
}
/** Copies the Scratch files into a folder, then empties Scratch. A file whose name already exists is kept: the copy gets "-scratch" in its name. */
async function moveScratchInto(chat, fo) {
  const files = await scratchFiles(chat.id); let renamed = 0;
  for (const f of files) {
    let dest = f.path; const st = await fs.stat(fo.uri, dest).catch(() => null);
    if (st && st.exists) { dest = dest.replace(/(\.[^./]+)?$/, (m) => '-scratch' + (m || '')); renamed++; }
    await fs.writeBytes(fo.uri, dest, f.data);
  }
  await scratchClear(chat.id); return { n: files.length, renamed };
}
function movedToast(r, name) { toast('Moved ' + r.n + ' file' + (r.n === 1 ? '' : 's') + ' to ' + name + (r.renamed ? '. ' + r.renamed + ' renamed with "-scratch" because the name already existed' : ''), r.renamed ? { kind: 'warn' } : {}); }
/** "Move to a folder" in the Scratch sheet: pick a folder, copy the files, continue the chat there. */
async function scratchMove(chat) {
  let r; try { r = await fs.pickFolder(); } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast(e.message || 'Could not open the folder', { kind: 'err' }); return; }
  if (!r || !r.uri) return;
  const n = await scratchCount(chat.id); if (!n) return;
  const name = r.name || 'the folder';
  if (!await confirmBox('Move ' + n + ' file' + (n === 1 ? '' : 's') + '?', 'It is copied into "' + name + '" and removed from Scratch. This chat then works in that folder.', 'Move')) return;
  let fo = S.folders.find((x) => x.uri === r.uri);
  if (!fo) fo = { id: uid(), name: r.name || 'Folder', uri: r.uri };
  let res; try { res = await moveScratchInto(chat, fo); } catch (e) { toast('Could not copy: ' + (e.message || 'unknown error'), { kind: 'err' }); return; }
  if (!S.folders.some((x) => x.id === fo.id)) { S.folders.push(fo); await A.saveFolders(S.folders); }
  await applyFolder(fo); drawScratch(); movedToast(res, name);
}
/** A folder was just added to a chat that has Scratch files: offer to take them along. */
async function offerScratchMove(chat, fo, n) {
  const no = $('#dlgNo').firstElementChild; const was = no.textContent; no.textContent = 'Not now';
  const ok = await confirmBox('Move ' + n + ' Scratch file' + (n === 1 ? '' : 's') + '?', 'This chat now works in "' + fo.name + '". Copy the Scratch files into it so the agent can use them.', 'Move');
  no.textContent = was; if (!ok || S.chat !== chat) return;
  try { const res = await moveScratchInto(chat, fo); drawScratch(); movedToast(res, fo.name); } catch (e) { toast('Could not copy: ' + (e.message || 'unknown error'), { kind: 'err' }); }
}
const inGitDir = (p) => /(^|\/)\.git(\/|$)/.test(String(p || ''));
const joinP = (d, n) => (d ? d.replace(/\/+$/, '') + '/' : '') + n;
/** Returns why a new file or folder name cannot be used, or '' when it is fine. */
function badName(v, what) {
  if (!v) return 'Enter a name.';
  if (/[\\/]/.test(v)) return 'Use a ' + what + ' name only, without slashes.';
  if (v === '.' || v === '..' || /^\.\.+$/.test(v)) return 'This name cannot be used.';
  if (/[\u0000-\u001f<>:"|?*]/.test(v)) return 'This name has characters that are not allowed.';
  if (v.length > 120) return 'This name is too long.';
  return '';
}
const NEW_EXTS = ['.html', '.js', '.css', '.json', '.py', '.md', '.txt', '.xml', '.sh', '.yaml'];
/** The usual name for each kind of file; tapping a chip fills it in. */
const DEFAULT_NAME = { '.html': 'index.html', '.css': 'style.css', '.js': 'script.js', '.json': 'data.json', '.py': 'main.py', '.md': 'README.md', '.txt': 'notes.txt', '.xml': 'data.xml', '.sh': 'run.sh', '.yaml': 'config.yaml' };
const starterPage = (name) => '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>' + esc(name.replace(/\.[^.]+$/, '') || 'New page') + '</title>\n</head>\n<body>\n  <h1>Hello</h1>\n</body>\n</html>\n';
async function pathTaken(fo, p) { try { const st = await fs.stat(fo.uri, p); return !!(st && st.exists); } catch (e) { return false; } }
/** "New file" dialog: name, extension chips, a preview of the path, a starter page for HTML. Opens the editor on the new file. */
function newFileDialog(dir, after, opts = {}) {
  const fo = curF(); if (!fo) return;
  const kind = fo.remote ? 'server' : 'local';
  return new Promise((res) => {
    const el = document.createElement('div'); el.className = 'dialog'; el.id = 'nfDlg';
    el.innerHTML = '<div class="dialog-card"><div class="dlg-title">New file</div>' +
      '<input id="nfName" class="nf-in" placeholder="File name" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="120">' +
      '<div class="nf-chips" id="nfChips">' + NEW_EXTS.map((x) => '<button type="button" class="nf-chip" data-x="' + x + '">' + x + '</button>').join('') + '</div>' +
      '<div class="nf-prev" id="nfPrev"></div><div class="nf-err hidden" id="nfErr" role="alert"></div>' +
      '<label class="nf-chk hidden" id="nfStartRow"><input type="checkbox" id="nfStart" checked><span>Add basic HTML template</span></label>' +
      (kind === 'server' ? '<div class="nf-note">The file is created straight on the server.</div>' : '') +
      '<div class="dlg-actions stack"><button id="nfGo" class="btn primary" type="button" disabled><span class="lbl">Create and edit</span></button><button id="nfNo" class="btn" type="button"><span class="lbl">Cancel</span></button></div></div>';
    const dlg = $('#dialog'); dlg.parentNode.insertBefore(el, dlg);
    const $n = (id) => el.querySelector('#' + id); const input = $n('nfName');
    let dup = false; let tick = 0; let open = true;
    const close = (v) => { if (!open) return; open = false; el.remove(); res(v); };
    const draw = async () => {
      const v = input.value.trim(); const my = ++tick;
      const bad = v ? badName(v, 'file') : '';
      const ext = (v.match(/\.([^.]+)$/) || [])[1] || '';
      let err = bad;
      if (!err && v && BINARY_EXT.test(v)) err = 'Only text files can be created here.';
      dup = false;
      if (!err && v) { dup = await pathTaken(fo, joinP(dir, v)); if (my !== tick) return; if (dup) err = '"' + v + '" already exists here.'; }
      $n('nfErr').textContent = err; $n('nfErr').classList.toggle('hidden', !err);
      $n('nfPrev').textContent = v && !bad ? 'Creates ' + joinP(dir, v) : (dir ? 'In ' + dir : 'In the project folder');
      $n('nfStartRow').classList.toggle('hidden', !/^html?$/i.test(ext));
      $n('nfGo').disabled = !v || !!err;
      el.querySelectorAll('.nf-chip').forEach((c) => c.classList.toggle('on', !!ext && c.dataset.x === '.' + ext.toLowerCase()));
    };
    input.addEventListener('input', draw);
    el.querySelectorAll('.nf-chip').forEach((c) => c.addEventListener('mousedown', (e) => e.preventDefault()));
    el.querySelectorAll('.nf-chip').forEach((c) => c.addEventListener('click', () => {
      const v = input.value.trim(); const x = c.dataset.x;
      if (!v || Object.values(DEFAULT_NAME).includes(v)) input.value = DEFAULT_NAME[x]; // untouched: the usual name for this kind
      else input.value = (/\.[^./]+$/.test(v) ? v.replace(/\.[^./]+$/, '') : v.replace(/\.$/, '')) + x; // the user's own name: only the ending changes
      try { const e = input.value.length - x.length; input.setSelectionRange(e, e); } catch (e2) { /* ignore */ } draw();
    }));
    $n('nfNo').onclick = () => close(false);
    el.addEventListener('click', (e) => { if (e.target === el) close(false); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!$n('nfGo').disabled) $n('nfGo').click(); } });
    $n('nfGo').onclick = async () => {
      const v = input.value.trim(); if ($n('nfGo').disabled) return;
      if (!/\.[^.]+$/.test(v) || /\.$/.test(v)) {
        const r = await choiceBox('No file extension', '"' + v + '" has no extension, so it will not be coloured as code. Create it anyway?', ['Create file']);
        if (r !== 0) return;
      }
      const p = joinP(dir, v);
      if (await pathTaken(fo, p)) { draw(); return; } // somebody made it meanwhile: never overwrite
      $n('nfGo').disabled = true;
      const html = /\.html?$/i.test(v) && $n('nfStart').checked;
      try { await fs.writeText(fo.uri, p, html ? starterPage(v) : ''); } catch (e) { $n('nfGo').disabled = false; toast((e && e.message) || 'Could not create the file', { kind: 'err' }); return; }
      close(true);
      if (opts.afterCreate) opts.afterCreate(p);
      const prot = kind !== 'server' && isSecretPath(p) && await protectionOn();
      if (prot) { toast('Created ' + v); after(); return; }
      startEdit(p, after);
    };
    setTimeout(() => input.focus(), 60); draw();
  });
}
/** "New folder": one name, never over an existing one. */
async function newFolderDialog(dir, after) {
  const fo = curF(); if (!fo) return;
  const v = await askText('New folder', 'Folder name', '');
  if (!v) return;
  const bad = badName(v, 'folder');
  if (bad) { toast(bad, { kind: 'warn' }); return; }
  if (v === '.git' && !dir) { toast('This name cannot be used.', { kind: 'warn' }); return; }
  const p = joinP(dir, v);
  if (await pathTaken(fo, p)) { toast('"' + v + '" already exists here.', { kind: 'warn' }); return; }
  try { await fs.mkdir(fo.uri, p); } catch (e) { toast((e && e.message) || 'Could not create the folder', { kind: 'err' }); return; }
  toast('Created ' + p); after();
}
/** Every file and folder below a path, with a cap so a huge tree is not walked for ever. */
async function walkTree(fo, p, out, cap = 2000) {
  for (const e of await fs.list(fo.uri, p)) {
    if (out.files.length + out.dirs.length >= cap) { out.more = true; return out; }
    if (e.isDir) { out.dirs.push(e.path); await walkTree(fo, e.path, out, cap); if (out.more) return out; } else out.files.push(e);
  }
  return out;
}
/** Renames a folder. A server renames it in one step; the phone folder has no rename call, so the files are copied and the old folder removed. */
async function renameFolderTo(fo, from, to) {
  if (fo.remote) { await fs.rename(fo.uri, from, to); return; }
  const t = await walkTree(fo, from, { files: [], dirs: [] }, 400);
  const bytes = t.files.reduce((n, f) => n + (f.size || 0), 0);
  if (t.more || bytes > 31457280) throw new Error('This folder is too big to rename here (over 400 files or 30 MB). Rename it with the terminal (mv).');
  const map = (q) => to + q.slice(from.length);
  await fs.mkdir(fo.uri, to);
  for (const d of t.dirs) await fs.mkdir(fo.uri, map(d));
  for (const f of t.files) await fs.writeBytes(fo.uri, map(f.path), await fs.readBytes(fo.uri, f.path));
  await fs.remove(fo.uri, from);
}
/** Menu of a folder row (press and hold), in the same style as the file menu. */
async function folderMenu(row, p, reopen) {
  const fo = curF(); if (!fo) return; const nm = baseOf(p); const git = inGitDir(p);
  const items = [];
  if (!git) { items.push({ a: 'nf', label: 'New file here', icon: 'file' }, { a: 'ren', label: 'Rename', icon: 'edit' }); }
  items.push({ a: 'cp', label: 'Copy path', icon: 'copy' });
  if (!git) items.push({ a: 'del', label: 'Delete', icon: 'trash', danger: true });
  popMenu(row, items, async (a) => {
    if (a === 'nf') await newFileDialog(p, () => openFiles(p));
    else if (a === 'cp') toast((await copyText(p)) ? 'Copied ' + p : 'Could not copy', { result: true });
    else if (a === 'ren') {
      const v = await askText('Rename folder', 'Folder name', nm, true);
      if (!v || v === nm) return;
      const bad = badName(v, 'folder'); if (bad) { toast(bad, { kind: 'warn' }); return; }
      const dir = p.slice(0, p.length - nm.length); const to = dir + v;
      if (await pathTaken(fo, to)) { toast('"' + v + '" already exists here.', { kind: 'warn' }); return; }
      try { await renameFolderTo(fo, p, to); toast('Renamed to ' + v); } catch (e) { toast((e && e.message) || 'Could not rename the folder', { kind: 'err' }); }
      reopen();
    } else if (a === 'del') {
      let t = { files: [], dirs: [] }; try { t = await walkTree(fo, p, { files: [], dirs: [] }); } catch (e) { /* count unknown */ }
      const n = t.files.length;
      const inside = t.more ? 'the more than ' + n + ' files inside it' : n === 0 ? 'everything inside it' : 'the ' + n + ' file' + (n === 1 ? '' : 's') + ' inside it';
      const msg = (n === 0 && !t.more && !t.dirs.length ? 'This removes the empty folder.' : 'This removes the folder and ' + inside + '.') + (fo.remote ? ' It is removed from the server and cannot be restored from the app.' : ' This cannot be undone from the app.');
      if (!await confirmBox('Delete folder "' + nm + '"?', msg, 'Delete')) return;
      try { await fs.remove(fo.uri, p); toast('Deleted ' + nm); } catch (e) { toast((e && e.message) || 'Could not delete the folder', { kind: 'err' }); }
      reopen();
    }
  }, nm);
}
/** Press and hold on a folder row opens its menu (also the system long-press); a short tap still opens the folder. */
function folderLongPress(body, reopen) {
  let t = null; let row = null; let x0 = 0; let y0 = 0;
  const cancel = () => { clearTimeout(t); t = null; if (row) { row.classList.remove('pressing'); row = null; } };
  const fire = (r) => { S.fmLp = Date.now(); try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) { /* not supported */ } folderMenu(r, r.dataset.p, reopen); };
  body.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return; const r = e.target.closest('.row-item[data-d="1"]'); if (!r) return;
    cancel(); row = r; x0 = e.clientX; y0 = e.clientY; r.classList.add('pressing');
    t = setTimeout(() => { const q = row; cancel(); if (q) fire(q); }, 450);
  });
  body.addEventListener('pointermove', (e) => { if (t && (Math.abs(e.clientX - x0) > 12 || Math.abs(e.clientY - y0) > 12)) cancel(); });
  body.addEventListener('pointerup', cancel, true); body.addEventListener('scroll', cancel, true);
  body.addEventListener('contextmenu', (e) => { const r = e.target.closest('.row-item[data-d="1"]'); if (!r) return; e.preventDefault(); cancel(); if (Date.now() - (S.fmLp || 0) > 700) fire(r); });
}
async function openFiles(path = '') {
  if (!S.folder) return;
  if (await folderMissing(S.folder)) { const g = S.folder; showFolderGone(g, () => openFiles(path)); return; }
  markFolder(S.folder);
  const body = sheet(S.folder.name + (path ? ' / ' + path : ''), { back: path ? () => openFiles(path.split('/').slice(0, -1).join('/')) : null });
  body.innerHTML = '<div class="note">Loading...</div>';
  try {
    const es = (await fs.list(S.folder.uri, path)).sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name));
    const here = () => openFiles(path); const canNew = !inGitDir(path);
    const empty = '<div class="note">This folder is empty</div>' + (canNew ? '<div class="ef-acts"><button id="efFile" class="btn primary" type="button">' + ICON('plus') + '<span class="lbl">New file</span></button><button id="efDir" class="btn" type="button">' + ICON('folder') + '<span class="lbl">New folder</span></button></div>' : '');
    body.innerHTML = (S.folder.remote ? '<button id="rfUp" class="btn" style="width:100%;margin-bottom:8px">' + ICON('upload') + '<span class="lbl">Upload a file...</span></button>' : '') + (es.length ? es.map((e) => '<div class="row-item" data-p="' + esc(e.path) + '" data-d="' + (e.isDir ? 1 : 0) + '" data-s="' + (e.size || 0) + '">' + ICON(e.isDir ? 'folder' : 'file') + '<div class="grow"><div class="t">' + esc(e.name) + '</div>' + (e.isDir ? '' : '<div class="s">' + fmtBytes(e.size) + '</div>') + '</div>' + (!e.isDir && isHtmlName(e.name) ? '<button class="icon-btn" data-pv="' + esc(e.path) + '" aria-label="Preview ' + esc(e.name) + '">' + ICON('eye') + '</button>' : '') + '</div>').join('') : empty);
    if ($('#rfUp')) $('#rfUp').onclick = () => uploadToServer(path);
    if ($('#efFile')) { $('#efFile').onclick = () => newFileDialog(path, here); $('#efDir').onclick = () => newFolderDialog(path, here); }
    if (es.length && canNew) {
      const nb = document.createElement('button'); nb.id = 'sheetNew'; nb.type = 'button'; nb.className = 'sheet-new'; nb.setAttribute('aria-label', 'New file or folder'); nb.setAttribute('aria-haspopup', 'true');
      nb.innerHTML = ICON('plus') + '<span>New</span>'; $('#sheetClose').before(nb);
      nb.onclick = () => popMenu(nb, [{ a: 'nf', label: 'New file', icon: 'file' }, { a: 'nd', label: 'New folder', icon: 'folder' }], (a) => { if (a === 'nf') newFileDialog(path, here); else newFolderDialog(path, here); }, '');
    }
    folderLongPress(body, here);
    $$('[data-p]', body).forEach((r) => r.onclick = async (ev) => {
      const pv = ev.target.closest('[data-pv]'); if (pv) { ev.stopPropagation(); previewFile(pv.dataset.pv); return; }
      if (Date.now() - (S.fmLp || 0) < 700) return; // the press that opened the folder menu must not also open the folder
      if (r.dataset.d === '1') return openFiles(r.dataset.p);
      fileMenu(r, S.folder.remote ? 'server' : 'local', r.dataset.p, r.dataset.s, () => openFiles(path));
    });
  } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message || 'Could not read the folder') + '</div>'; }
}

/** Read-only file viewer: line numbers, syntax colours, copy. Secret files stay hidden. */
/** Opens the code editor for a file. "Back" returns to where it came from (the viewer or the file list), after asking about unsaved changes. */
async function startEdit(p, prevBack, fromViewer) {
  const fo = curF(); if (!fo) return;
  const viewer = () => { const b = sheet(p, { back: prevBack }); openFileView(p, b); };
  const body = sheet(p, { back: async () => { if (S.edGuard && !(await S.edGuard())) return; if (fromViewer) viewer(); else prevBack(); } });
  const tok = {}; S.edTok = tok;
  $('#sheet').classList.add('ed-on');
  await openEditor({
    body, foot: $('#sheetFoot'), path: p, uri: fo.uri, kind: fo.remote ? 'server' : 'local', fs, ICON, esc, toast, choiceBox,
    kv: { get: kvGet, set: kvSet }, stale: () => S.edTok !== tok,
    setGuard: (g, c) => { S.edGuard = g; S.edClean = c; }, setBack: (f) => { S.edBack = f; },
    notEditable: (why) => { $('#sheet').classList.remove('ed-on'); body.innerHTML = '<div class="nofile">' + ICON('file') + '<div class="t">' + esc(baseOf(p)) + '</div><div class="s">' + esc(why) + '</div><div class="s">It can only be opened to read.</div></div>'; },
  });
}
async function openFileView(p, body) {
  body.innerHTML = '<div class="note">Loading...</div>';
  const notText = (size) => { body.innerHTML = '<div class="nofile">' + ICON('file') + '<div class="t">' + esc(baseOf(p)) + '</div><div class="s">' + (size ? fmtBytes(size) + ' \u00b7 ' : '') + 'Not a text or code file</div><div class="s">It cannot be shown here. Open it with another app on your phone.</div></div>'; };
  try {
    if (/\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(p)) {
      let sz = 0; try { sz = ((await fs.stat(curF().uri, p)) || {}).size || 0; } catch (e) { /* ignore */ }
      if (sz > 0 && sz <= 8 * 1048576) {
        const bytes = await fs.readBytes(curF().uri, p);
        const ext = p.split('.').pop().toLowerCase(); const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' }[ext];
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        body.innerHTML = '<div class="imgview"><img alt="' + esc(baseOf(p)) + '" src="' + url + '"><div class="s"><span id="imgDim"></span>' + fmtBytes(sz) + '</div></div>';
        const im = body.querySelector('img'); im.onload = () => { const d = $('#imgDim'); if (d) d.textContent = im.naturalWidth + ' \u00d7 ' + im.naturalHeight + ' \u00b7 '; };
        im.onerror = () => notText(sz);
        return;
      }
    }
    if (BINARY_EXT.test(p)) { let sz = 0; try { sz = ((await fs.stat(curF().uri, p)) || {}).size || 0; } catch (e) { /* ignore */ } notText(sz); return; }
    const t = await fs.readText(curF().uri, p, 200000);
    const head = String(t.text || '').slice(0, 4000);
    if (t.binary || head.indexOf('\u0000') >= 0 || ((head.match(/\uFFFD/g) || []).length > 3)) { notText(t.size); return; }
    const hide = isSecretPath(p) && await protectionOn();
    const text = hide ? (isEnvLike(p) ? maskEnv(t.text) : '<hidden>') : t.text;
    const n = text.replace(/\n$/, '').split('\n').length;
    const gut = Array.from({ length: n }, (_, k) => k + 1).join('\n');
    const lang = langOf(p);
    body.innerHTML = '<div class="fv-bar"><span class="fv-meta">' + fmtBytes(t.size != null ? t.size : text.length) + ' · ' + n + ' line' + (n === 1 ? '' : 's') + (lang ? ' · ' + esc(lang) : '') + '</span>' + (isHtmlName(p) && !hide ? '<button id="fvPrev" class="mini" type="button">' + ICON('eye') + '<span class="lbl">Preview</span></button>' : '') + (!hide && !isGitInternal(p) && (t.size || 0) <= 1048576 ? '<button id="fvEdit" class="mini" type="button">' + ICON('code') + '<span class="lbl">Edit</span></button>' : '') + '<button id="fvCopy" class="mini" type="button"><span class="lbl">Copy</span></button></div>' +
      (hide ? '<div class="note" style="text-align:left">Protected file. Its values are hidden here and from the agent.</div>' : '') +
      '<div class="fv"><pre class="gut" aria-hidden="true">' + gut + '</pre><pre class="src"><code>' + (hide ? esc(text) : highlight(text, p)) + '</code></pre></div>' +
      (t.truncated || t.size > 200000 ? '<div class="note">Showing the first ' + fmtBytes(Math.min(200000, t.size)) + ' of ' + fmtBytes(t.size) + '.</div>' : '');
    if ($('#fvPrev')) $('#fvPrev').onclick = () => previewFile(p);
    if ($('#fvEdit')) { const back = $('#sheetBack').onclick; $('#fvEdit').onclick = () => startEdit(p, back, true); }
    $('#fvCopy').onclick = async () => { const ok = await copyText(text); $('#fvCopy').firstElementChild.textContent = ok ? 'Copied' : 'Failed'; setTimeout(() => { const b = $('#fvCopy'); if (b) b.firstElementChild.textContent = 'Copy'; }, 1400); };
  } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
}

const OPS = { move_file: ['edit', 'Moved', 'Undo'], create: ['plus', 'Created', 'Delete'], edit: ['edit', 'Edited', 'Undo'], overwrite: ['edit', 'Replaced', 'Undo'], delete: ['trash', 'Deleted', 'Restore'] };
/** Everything the agent changed in this chat, with one-tap Undo or Restore. Tap a row to see what changed. */
async function openChanges() {
  if (!S.chat) return;
  const body = sheet('Changes');
  const draw = async () => {
    const all = (await db.byIndex('backups', 'chatId', S.chat.id)).sort((a, b) => b.id - a.id);
    const live = all.filter((b) => !b.undone);
    const row = (b) => {
      const o = OPS[b.op] || OPS.edit;
      return '<div class="hrow' + (b.undone ? ' gone' : '') + '"><span class="hdot ' + (b.op === 'delete' ? 'del' : b.op === 'create' ? 'add' : '') + '">' + ICON(o[0]) + '</span>' +
        '<div class="grow" data-v="' + b.id + '"><div class="t">' + esc(baseOf(b.path)) + '</div><div class="s">' + (dirOf(b.path) ? esc(dirOf(b.path)) + ' \u00b7 ' : '') + (b.undone ? 'Undone' : o[1]) + ' \u00b7 ' + ago(b.at) + '</div></div>' +
        (b.undone ? '' : '<button class="btn sm chgbtn" data-u="' + b.id + '">' + ICON('undo') + '<span class="lbl">' + o[2] + '</span></button>') + '</div>';
    };
    body.innerHTML = (live.length > 1 ? '<button id="undoAll" class="btn danger" style="width:100%;margin-bottom:10px">' + ICON('undo') + '<span class="lbl">Undo all ' + live.length + ' changes</span></button>' : '') +
      (all.length ? all.map(row).join('') : '<div class="note">No changes in this chat yet. Files the agent edits, creates or deletes appear here.</div>') +
      '<div class="safe">' + ICON('lock') + '<span>A backup is saved before every change.</span></div>';
    $$('[data-u]', body).forEach((b) => b.onclick = async () => { await undoOne(Number(b.dataset.u)); draw(); });
    $$('[data-v]', body).forEach((r) => r.onclick = () => openChangeDiff(Number(r.dataset.v)));
    if ($('#undoAll')) $('#undoAll').onclick = async () => {
      if (!await confirmBox('Undo all changes?', 'Every change from this chat is rolled back, newest first.', 'Undo all')) return;
      for (const b of live) await undoOne(b.id); draw();
    };
  };
  draw();
}
/** What one change did: the saved copy from before against the file as it is now. */
async function openChangeDiff(id) {
  const bk = await db.get('backups', id); if (!bk) return;
  const body = sheet(bk.path, { back: openChanges });
  body.innerHTML = '<div class="busy"><span class="spin"></span>Loading...</div>';
  try {
    const f = folderFor(bk.folderId);
    if (isSecretPath(bk.path) && await protectionOn()) { body.innerHTML = '<div class="note" style="text-align:left">Protected file. Its contents are hidden here and from the agent.</div>'; return; }
    let now = ''; try { const r = await fs.readText(f.uri, bk.path, 1048576); now = r.binary ? '' : r.text; } catch (e) { now = ''; }
    body.innerHTML = diffHtml(bk.existed ? bk.content : '', bk.op === 'delete' ? '' : now);
  } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
}
async function undoOne(id) {
  try { const bk = await db.get('backups', id); const bf = bk && folderFor(bk.folderId); if (!bf) throw new Error('The folder of this change is no longer available.'); await A.undoChange(id, bf); toast('Undone'); } catch (e) { toast(e.message || 'Could not undo'); }
  updateChangesChip();
  const msgs = await db.byIndex('messages', 'chatId', S.chat.id);
  msgs.filter((m) => m.backupId === id).forEach((m) => { m.status = 'undone'; m.content += ' (undone by the user)'; db.put('messages', m); renderMsg(m); });
}


// ------------------------------------------------------------ Settings > Cleanup
const KEEP_MS = 30 * 86400000;
/** What takes space on the phone, and what the safe clean-up would free. */
async function storageStats() {
  const now = Date.now(); const chatIds = new Set((await db.all('chats')).map((c) => c.id));
  let backups = 0, oldBackups = []; let pics = 0, picN = 0;
  for (const b of await db.all('backups')) { const n = String(b.content || '').length; backups += n; if (now - (b.at || 0) > KEEP_MS) oldBackups.push({ id: b.id, n }); }
  for (const m of await db.all('messages')) for (const i of (m.images || [])) { pics += Math.round(String(i.data || '').length * 0.75); picN++; }
  let sc = 0; const oldScratch = [];
  for (const u of await scratchUsage()) { sc += u.bytes; if (!chatIds.has(u.chatId) || now - u.newest > KEEP_MS) oldScratch.push(u); }
  const log = JSON.stringify(await D.entries()).length;
  const oldB = oldBackups.reduce((n, x) => n + x.n, 0), oldS = oldScratch.reduce((n, x) => n + x.bytes, 0);
  return { used: backups + pics + sc + log, free: oldB + oldS + log, backups, oldBackups, oldB, pics, picN, sc, oldScratch, oldS, log };
}
function cleanupInit() {
  const fill = async () => {
    const st = await storageStats(); if (!$('#clUsed')) return st;
    $('#clUsed').textContent = fmtBytes(st.used); $('#clFree').textContent = fmtBytes(st.free); return st;
  };
  fill().catch(() => {});
  $('#clFreeBtn').onclick = async () => {
    const st = await storageStats();
    if (!st.free) { toast('Nothing to clear'); return; }
    const lines = []; if (st.oldBackups.length) lines.push('undo backups older than 30 days (' + fmtBytes(st.oldB) + ')'); if (st.log > 2) lines.push('the diagnostics log (' + fmtBytes(st.log) + ')'); if (st.oldScratch.length) lines.push('Scratch files of chats not used for 30 days (' + fmtBytes(st.oldS) + ')');
    if (!await confirmBox('Free up ' + fmtBytes(st.free) + '?', 'This deletes ' + lines.join(', ') + '. Changes older than 30 days can no longer be undone. Chats, keys and settings are not touched.', 'Free up')) return;
    for (const b of st.oldBackups) await db.del('backups', b.id);
    await D.clear();
    for (const u of st.oldScratch) await scratchClear(u.chatId);
    drawScratch(); await fill(); toast('Freed ' + fmtBytes(st.free));
  };
  $('#clPics').onclick = async () => {
    const st = await storageStats();
    if (!st.picN) { toast('No pictures in your chats'); return; }
    if (!await confirmBox('Remove ' + st.picN + ' picture' + (st.picN === 1 ? '' : 's') + '?', 'Frees ' + fmtBytes(st.pics) + '. The text of every message stays, but the pictures are gone for good and the agent can no longer see them.', 'Remove')) return;
    for (const m of await db.all('messages')) if (m.images && m.images.length) { m.imagesRemoved = (m.imagesRemoved || 0) + m.images.length; delete m.images; await db.put('messages', m); }
    if (S.chat) { const id = S.chat.id; S.els.clear(); await openChat(id); openSettings(); }
    toast('Removed ' + st.picN + ' picture' + (st.picN === 1 ? '' : 's'));
  };
}

// ------------------------------------------------------------ settings
function openSettings() {
  const body = sheet('Settings');
  const st = S.settings;
  const seg = (id, opts, cur) => '<div class="seg" id="' + id + '">' + opts.map(([v, l]) => '<button type="button" class="btn sm' + (v === cur ? ' on' : '') + '" data-v="' + v + '"><span class="lbl">' + l + '</span></button>').join('') + '</div>';
  body.innerHTML =
    '<div class="h3">Providers</div>' +
    S.providers.map((p) => '<div class="row-item">' + ICON('key') + '<div class="grow"><div class="t">' + esc(p.name) + '</div><div class="s">' + esc(p.baseUrl) + '</div></div><button class="btn sm" data-key="' + p.id + '"><span class="lbl">Change key</span></button><button class="icon-btn" data-rp="' + p.id + '" aria-label="Remove">' + ICON('trash') + '</button></div>').join('') +
    '<button id="addProv" class="btn" style="width:100%;margin-top:8px">' + ICON('plus') + '<span class="lbl">Add provider</span></button>' +
    '<div class="h3">Models</div>' +
    S.models.map((m) => '<div class="row-item"><div class="grow"><div class="t">' + esc(m.apiModel) + '</div><div class="s">' + esc((S.providers.find((x) => x.id === m.providerId) || {}).name || '') + '</div></div><button class="btn sm" data-rpi="' + esc(m.id) + '"><span class="lbl">Pictures</span></button><button class="btn sm" data-rsm="' + esc(m.id) + '"><span class="lbl">Reasoning</span></button><button class="icon-btn" data-rmm="' + m.id + '" aria-label="Remove ' + esc(m.apiModel) + '">' + ICON('x') + '</button></div>').join('') +
    S.providers.map((p) => '<button class="btn" data-am="' + p.id + '" style="width:100%;margin-top:8px">' + ICON('plus') + '<span class="lbl">Add model to ' + esc(p.name) + '</span></button>').join('') +
    '<div class="h3">Chat</div>' +
    '<label class="field"><span>Default model</span><select id="setModel">' + S.models.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === st.defaultModel ? ' selected' : '') + '>' + esc(modelLabel(m)) + '</option>').join('') + '</select></label>' +
    '<div class="field"><span>Token saving</span>' + seg('setMode', [['off', 'Off'], ['economy', 'Economy'], ['balanced', 'Balanced'], ['full', 'Full']], st.mode) + '<small><b>Off</b> never shortens the chat. <b>Economy</b> keeps the least context and <b>Full</b> the most; older messages are summarised to cut cost.</small></div>' +
    '<div class="field"><span>Default thinking</span>' + seg('setThink', [['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], st.defaultThink) + '</div>' +
    '<label class="field"><span>Max steps per message</span><input id="setSteps" type="number" min="1" max="150" value="' + st.maxSteps + '"><small>Stops runaway tool loops. Raise it for big reviews or builds (try 60 or more); tap Continue if it still stops.</small></label>' +
    '<label class="field"><span>Max reply length</span><input id="setOut" type="number" min="1000" max="64000" step="1000" value="' + (st.maxOut || 32000) + '"><small>Longest single reply, in tokens. You only pay for what the model actually writes. If a model allows less, the app lowers it by itself.</small></label>' +
    '<div class="h3">Thinking</div>' +
    '<div class="field"><span>Show reasoning</span>' + seg('setThinkVis', [['auto', 'Auto'], ['expanded', 'Expanded'], ['always', 'Collapsed'], ['hidden', 'Hidden']], st.thinkVisible || 'auto') + '<small><b>Auto</b> shows thinking while it happens and folds it when the answer starts. <b>Hidden</b> removes the reasoning card only; the model still thinks when the effort setting allows it.</small></div>' +
    '<div class="field"><span>Collapse when the answer starts</span>' + seg('setThinkAC', [['1', 'On'], ['0', 'Off']], st.thinkAutoCollapse !== false ? '1' : '0') + '</div>' +
    '<div class="field"><span>Show thinking time</span>' + seg('setThinkDur', [['1', 'On'], ['0', 'Off']], st.thinkDuration !== false ? '1' : '0') + '<small>Only shown when the provider really reported the time.</small></div>' +
    '<div class="field"><span>Summary speed</span>' + seg('setThinkSpd', [['instant', 'Instant'], ['smooth', 'Smooth'], ['readable', 'Readable']], st.thinkSpeed || 'smooth') + '</div>' +
    '<div class="h3">Read Aloud</div>' +
    '<div class="field"><span>Read Aloud</span>' + seg('setTts', [['0', 'Off'], ['1', 'On']], st.ttsOn ? '1' : '0') + '<small>Speaks answers with the offline voices installed on this phone. No cloud speech service, no microphone, no account.</small></div>' +
    '<div id="ttsBox" class="' + (st.ttsOn ? '' : 'hidden') + '">' +
    '<div class="field"><span>Automatically read new replies</span>' + seg('setTtsAuto', [['0', 'Off'], ['1', 'On']], st.ttsAuto ? '1' : '0') + '<small>Reads a finished answer once, only in the chat you are looking at. Never replays on rotation or when you come back.</small></div>' +
    '<label class="field"><span>Voice</span><select id="setTtsVoice"></select><small id="ttsVoiceHint"></small></label>' +
    '<div class="field"><span>Speed <b id="ttsRateVal">' + (Number(st.ttsRate) || 1).toFixed(1) + '\u00d7</b></span><input id="setTtsRate" type="range" min="0.5" max="2" step="0.1" value="' + (Number(st.ttsRate) || 1) + '"><button id="ttsRateReset" class="btn sm" type="button"><span class="lbl">Reset to 1\u00d7</span></button></div>' +
    '<div class="row2"><button id="ttsPreview" class="btn" type="button"><span class="lbl">Preview voice</span></button><button id="ttsSys" class="btn" type="button"><span class="lbl">Android voice settings</span></button></div>' +
    '<div id="ttsMsg" class="note"></div>' +
    '</div>' +
    '<div class="h3">Response streaming</div>' +
    '<div class="field"><span>Show text as it arrives</span>' + seg('setStream', [['instant', 'Instant'], ['smooth', 'Smooth'], ['readable', 'Readable']], st.streamMode || 'smooth') + '<small>Only the screen is paced; the connection is never slowed. <b>Show full response</b> reveals everything received so far.</small></div>' +
    '<div class="h3">System prompt</div>' +
    '<label class="field"><span>Custom system prompt</span><textarea id="setSysPrompt" placeholder="Persona, extra rules or knowledge for every reply...">' + esc(st.customSystemPrompt) + '</textarea><small>Your own text for the model\'s system prompt. Leave it empty to use the built-in one unchanged.</small></label>' +
    '<div class="field"><span>When text is entered</span>' + seg('setSysMode', [['append', 'Append'], ['override', 'Override']], st.customSystemPromptMode || 'append') + '<small><b>Append</b> keeps K1\'s file-editing, diff and tool instructions and adds your text after them. <b>Override</b> replaces the whole built-in prompt, so project file-editing and diff tools may stop working.</small></div>' +
    '<button id="setSysReset" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Reset to default</span></button>' +
    '<div class="h3">Images</div>' +
    '<label class="field"><span>Image provider</span><select id="setImgProv"><option value="">Off</option>' + S.providers.filter((p) => p.type !== 'anthropic').map((p) => '<option value="' + esc(p.id) + '"' + (p.id === st.imageProvider ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select></label>' +
    '<small id="imgOff" class="' + (st.imageProvider ? 'hidden' : '') + '" style="display:block;margin:-4px 0 8px">Pick a provider to let the agent create pictures.</small>' +
    '<div id="imgMore" class="' + (st.imageProvider ? '' : 'hidden') + '"><label class="field"><span>Image model</span><input id="setImgModel" value="' + esc(st.imageModel || '') + '" placeholder="gpt-image-1" autocapitalize="off" autocomplete="off"><small>Lets the agent create pictures such as thumbnails and backgrounds with your own key. It always asks first, because each picture uses credits. Examples: gpt-image-1 or dall-e-3 (OpenAI), imagen-3.0-generate-002 (Gemini). Anthropic models cannot make pictures.</small></label></div>' +
    '<div class="h3">Files</div>' +
    '<div class="field"><span>Approvals in new chats</span>' + seg('setAutoDef', [['0', 'Ask first'], ['1', 'Auto']], st.autoDefault ? '1' : '0') + '<small>Auto runs file changes, zip, commits and everyday commands without asking. Deleting data, sudo, force push, publishing and similar risky actions still ask. You can switch any chat with the chip above the messages. Backups and Undo always work.</small></div>' +
    '<div class="field"><span>Commands outside the start folder</span>' + seg('setOut', [['server', 'Servers'], ['all', 'Always'], ['off', 'Off']], st.outsideAsk || 'server') + '<small>Servers asks before a command goes outside the start folder, even in Auto. Always does that everywhere. Off never asks. Commands inside the folder are not affected.</small></div>' +
    '<div class="field"><span>Protect secret files</span>' + seg('setProt', [['1', 'On'], ['0', 'Off']], st.protectSecrets !== false ? '1' : '0') + '<small>.env files, keys and credentials stay hidden from the agent and the chat. The agent can still run your project with them. Secret values are removed from terminal output, and new secret files are never committed automatically.</small></div>' +
    '<div class="h3">Appearance</div>' + '<div class="field">' + seg('setTheme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], st.theme) + '</div>' +
    '<div class="field"><span>Notifications</span>' + seg('setQuiet', [['1', 'Quiet'], ['0', 'All']], st.quietToasts !== false ? '1' : '0') + '<small>Quiet shows only errors, warnings and results of long tasks like push, pull, clone and backup. All also shows short confirmations.</small></div>' +
    '<div class="h3">Memory</div><div class="field">' + seg('setLearn', [['1', 'Learn about me'], ['0', 'Off']], st.autoLearn ? '1' : '0') + '<small>Short notes saved on this phone and shared with the model so it knows you.</small></div>' +
    '<button id="memBtn" class="btn" style="width:100%"><span class="lbl">Saved notes</span><span class="lbl" id="memCount" style="color:var(--mut)"></span>' + ICON('right') + '</button>' +
    '<div class="h3">Data</div>' +
    '<button id="usageBtn" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Token usage</span></button>' +
    '<button id="expBtn" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Export this chat as text</span></button>' +
    '<button id="delAll" class="btn danger" style="width:100%;margin-bottom:8px"><span class="lbl">Delete all conversations</span></button>' +
    '<button id="bkOut" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Back up all data to a folder</span></button>' +
    '<button id="bkIn" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Restore from a backup</span></button>' +
    '<div class="h3">Terminal (Termux)</div><div class="field">' + seg('setTerm', [['0', 'Off'], ['1', 'On']], st.termux ? '1' : '0') + '<small>Lets the agent run shell commands in Termux after you approve each one. Advanced.</small></div><div id="termBox"></div>' +
    '<div class="h3">Fast file access</div><div id="afBox"></div>' +
    '<div class="h3">Git</div><button id="gitId" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Identity and access tokens</span></button>' +
    '<div class="h3">Cleanup</div><div class="kv"><span>Used by K1</span><span id="clUsed">...</span></div><div class="kv"><span>Can be cleared</span><span id="clFree">...</span></div><div class="note" style="text-align:left">Old backups, the log and unused scratch files. Chats and keys stay.</div><button id="clFreeBtn" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Free up space</span></button><button id="clPics" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Remove pictures from chats</span></button>' +
    '<div class="h3">Help</div><button id="diagBtn" class="btn" style="width:100%;margin-bottom:8px"><span class="lbl">Diagnostics log</span></button>' +
    '<div class="h3">About</div><div class="kv"><span>Version</span><span>' + APP_VERSION + '</span></div><div class="kv"><span>Storage</span><span>On this phone only</span></div><div class="kv"><span>Developer</span><span>Joyanto Roy Chowdhury</span></div><div class="kv"><span>Updates</span><span id="updState">Not checked</span></div>' +
    '<div class="kv"><span>Android bridge</span><span id="brState">Checking...</span></div>' +
    '<div id="updBox" style="margin-top:10px"></div>' +
    '<a id="srcBtn" class="btn" href="' + REPO_URL + '" target="_blank" rel="noopener" style="width:100%;margin-top:8px;text-decoration:none;justify-content:center"><span class="lbl">Source code on GitHub</span></a>' +
    '<button id="licBtn" class="btn" style="width:100%;margin-top:8px"><span class="lbl">Licenses</span></button>' +
    '<button id="brBtn" class="btn" style="width:100%;margin-top:8px"><span class="lbl">Diagnostics</span></button>';
  drawUpdate(body); $('#licBtn', body).onclick = openLicenses; $('#brBtn', body).onclick = openBridgeDiag;
  bridgeStatus().then((b) => {
    const el = $('#brState', body); if (!el) return;
    el.textContent = b.ok ? 'Ready' : b.native ? 'Unavailable' : 'Not applicable';
    if (!b.ok && b.native) el.className = 'err';
  });
  const bindSeg = (id, fn) => $$('#' + id + ' .btn', body).forEach((b) => b.onclick = () => { $$('#' + id + ' .btn', body).forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v); });
  bindSeg('setMode', (v) => { save({ mode: v }).then(() => drawRing()); }); bindSeg('setThink', (v) => save({ defaultThink: v }));
  const redrawMessages = () => S.msgCache.forEach((m) => { if (S.els.get(m.id)) renderMsg(m); });
  bindSeg('setThinkVis', (v) => { save({ thinkVisible: v }).then(redrawMessages); });
  bindSeg('setThinkAC', (v) => { save({ thinkAutoCollapse: v === '1' }).then(redrawMessages); });
  bindSeg('setThinkDur', (v) => { save({ thinkDuration: v === '1' }).then(redrawMessages); });
  bindSeg('setThinkSpd', (v) => { save({ thinkSpeed: v }).then(redrawMessages); });
  bindSeg('setStream', (v) => { save({ streamMode: v }).then(redrawMessages); });
  bindSeg('setTts', async (v) => { await save({ ttsOn: v === '1' }); $('#ttsBox').classList.toggle('hidden', v !== '1'); applyTts(); });
  bindSeg('setTtsAuto', (v) => save({ ttsAuto: v === '1' }));
  $('#setTtsVoice').onchange = (e) => { save({ ttsVoice: e.target.value }); reader.configure({ voiceId: e.target.value }); };
  $('#setTtsRate').oninput = (e) => { $('#ttsRateVal').textContent = Number(e.target.value).toFixed(1) + '\u00d7'; };
  $('#setTtsRate').onchange = (e) => { const r = Number(e.target.value) || 1; save({ ttsRate: r }); reader.configure({ rate: r }); };
  $('#ttsRateReset').onclick = () => { const el = $('#setTtsRate'); if (el) el.value = '1'; $('#ttsRateVal').textContent = '1.0\u00d7'; save({ ttsRate: 1 }); reader.configure({ rate: 1 }); };
  $('#ttsPreview').onclick = () => reader.play('preview', [{ text: 'This is K1 reading a short sample.' }]);
  $('#ttsSys').onclick = () => Speech.openSettings();
  if (st.ttsOn) fillTtsVoices();
  bindSeg('setProt', (v) => save({ protectSecrets: v === '1' })); bindSeg('setOut', (v) => save({ outsideAsk: v })); bindSeg('setAutoDef', (v) => save({ autoDefault: v === '1' })); bindSeg('setLearn', (v) => save({ autoLearn: v === '1' }));
  const drawAF = async () => {
    const box = $('#afBox'); if (!box) return;
    const st2 = await AllFiles.status();
    box.innerHTML = '<div class="kv"><span>' + (st2.legacy ? 'Storage access' : 'All files access') + '</span><span>' + (st2.web ? 'Android only' : !st2.supported ? 'Not available' : st2.granted ? 'On' : 'Off') + '</span></div><div class="note" style="text-align:left">' + (st2.granted ? 'Files and Git use direct paths, like Termux does.' : st2.legacy ? 'Direct file access makes files and Git much faster. Android asks once; tap Allow.' : 'Direct file access makes files and Git much faster. You turn it on once in Android settings.') + '</div>' + (st2.supported && !st2.granted ? '<button id="afOn" class="btn primary" style="width:100%;margin-bottom:8px"><span class="lbl">Turn on fast access</span></button>' : '');
    if ($('#afOn')) $('#afOn').onclick = () => askAllFiles(drawAF);
  };
  drawAF();
  const rdTerm = () => drawTerm(rdTerm);
  bindSeg('setTerm', async (v) => { await save({ termux: v === '1' }); rdTerm(); updateTermChip(); });
  bindSeg('setTheme', (v) => { save({ theme: v }); applyTheme(); });
  bindSeg('setQuiet', (v) => save({ quietToasts: v === '1' }));
  $('#setModel').onchange = (e) => save({ defaultModel: e.target.value });
  $('#setImgProv').onchange = (e) => { save({ imageProvider: e.target.value }); $('#imgMore').classList.toggle('hidden', !e.target.value); $('#imgOff').classList.toggle('hidden', !!e.target.value); };
  $('#setImgModel').onchange = (e) => save({ imageModel: e.target.value.trim() });
  $('#setSteps').onchange = (e) => save({ maxSteps: Math.max(1, Math.min(150, Number(e.target.value) || 20)) });
  $('#setOut').onchange = (e) => save({ maxOut: Math.max(1000, Math.min(64000, Math.round(Number(e.target.value)) || 32000)) });
  $('#setSysPrompt').onchange = (e) => save({ customSystemPrompt: e.target.value });
  bindSeg('setSysMode', (v) => save({ customSystemPromptMode: v }));
  $('#setSysReset').onclick = () => {
    const t = $('#setSysPrompt'); if (t) t.value = '';
    $$('#setSysMode .btn', body).forEach((x) => x.classList.toggle('on', x.dataset.v === 'append'));
    save({ customSystemPrompt: '', customSystemPromptMode: 'append' }).then(() => toast('System prompt reset'));
  };
  $('#addProv').onclick = () => showSetup(false);
  $$('[data-am]', body).forEach((b) => b.onclick = () => openAddModels(S.providers.find((x) => x.id === b.dataset.am)));
  $$('[data-rsm]', body).forEach((b) => b.onclick = () => {
    const mm = S.models.find((x) => x.id === b.dataset.rsm);
    const pp = mm && S.providers.find((x) => x.id === mm.providerId);
    if (mm && pp) openReasoningSettings(pp, mm);
  });
  $$('[data-rpi]', body).forEach((b) => b.onclick = () => {
    const mm = S.models.find((x) => x.id === b.dataset.rpi);
    const pp = mm && S.providers.find((x) => x.id === mm.providerId);
    if (mm && pp) openImageLimit(mm, pp);
  });
  $$('[data-rmm]', body).forEach((b) => b.onclick = async () => {
    S.models = S.models.filter((m) => m.id !== b.dataset.rmm); await A.saveModels(S.models);
    if (S.settings.defaultModel === b.dataset.rmm) await save({ defaultModel: S.models[0] ? S.models[0].id : '' });
    fillModels(); openSettings();
  });
  $$('[data-key]', body).forEach((b) => b.onclick = async () => {
    const v = await askText('New API key', 'Paste the key'); if (v) { await secure.set(A.keyName(b.dataset.key), v); toast('Key updated'); }
  });
  $$('[data-rp]', body).forEach((b) => b.onclick = async () => {
    if (!await confirmBox('Remove provider?', 'Its key and models are deleted from this phone.', 'Remove')) return;
    await secure.remove(A.keyName(b.dataset.rp));
    S.providers = S.providers.filter((p) => p.id !== b.dataset.rp); S.models = S.models.filter((m) => m.providerId !== b.dataset.rp);
    await A.saveProviders(S.providers); await A.saveModels(S.models); fillModels(); openSettings();
  });
  const mem = async () => { const n = (await A.getMemory()).length; $('#memCount').textContent = n ? String(n) : ''; };
  rdTerm();
  mem();
  $('#memBtn').onclick = openMemory;
  $('#diagBtn').onclick = openDiagnostics; $('#usageBtn').onclick = openUsage; $('#expBtn').onclick = exportChat;
  $('#delAll').onclick = async () => {
    if (!await confirmBox('Delete all conversations?', 'Every chat except pinned ones, with its messages and change backups, is removed from this phone. Your folders, files, settings, memory notes and keys are not touched. This cannot be undone.', 'Delete all')) return;
    if (S.running) { stopRun(); await waitIdle(); }
    const keep = new Set((await db.all('chats')).filter((c) => c.pinned).map((c) => c.id));
    for (const row of await db.all('messages')) if (!keep.has(row.chatId)) await db.del('messages', row.id);
    for (const row of await db.all('backups')) if (!keep.has(row.chatId)) await db.del('backups', row.id);
    for (const row of await db.all('chats')) if (!keep.has(row.id)) await db.del('chats', row.id);
    for (const u of await scratchUsage()) if (!keep.has(u.chatId)) await scratchClear(u.chatId);
    for (const k of await db.all('kv')) if (String(k.key).startsWith('draft:') && !keep.has(String(k.key).slice(6))) await db.del('kv', k.key);
    if (!S.chat || !keep.has(S.chat.id)) { $('#input').value = ''; autoGrow(); }
    closeSheet(); await newChat(null); await loadChats(); toast(keep.size ? 'Conversations deleted (pinned kept)' : 'All conversations deleted');
  };
  $('#bkOut').onclick = () => exportBackup().catch((e) => toast(e.message, { kind: 'err' })); $('#bkIn').onclick = () => importBackup().catch((e) => toast(e.message, { kind: 'err' }));
  $('#gitId').onclick = () => openGitIdentity(openSettings);
  cleanupInit();
}
async function drawTerm(redraw) {
  {
    const box = $('#termBox'); if (!box) return;
    if (!S.settings.termux) { box.innerHTML = ''; return; }
    const stt = await Termux.status().catch(() => ({}));
    const path = S.folder ? await getTermuxPath(S.folder) : null;
    const custom = S.folder ? await hasCustomTermuxPath(S.folder) : false;
    box.innerHTML =
      '<div class="kv"><span>Termux app</span><span>' + (stt.installed ? 'installed' : (stt.web ? 'Android only' : 'not found')) + '</span></div>' +
      '<div class="kv"><span>Permission</span><span>' + (stt.granted ? 'granted' : 'not granted') + '</span></div>' +
      (S.folder ? (path
        ? '<div class="field"><span>Path in Termux</span><pre class="cmd wrap">' + esc(path).replace(/\//g, '/<wbr>') + '</pre><small>' + (custom ? 'Set by you' : 'Detected automatically') + ' \u00b7 <button id="tmPath" class="linkbtn" type="button">Edit</button>' + (custom ? ' \u00b7 <button id="tmReset" class="linkbtn" type="button">Reset</button>' : '') + '</small></div>'
        : '<div class="field"><span>Path in Termux</span><div class="ghint">Path not detected. Termux cannot find this folder on its own.</div><button id="tmPath" class="btn primary sm" type="button"><span class="lbl">Set path</span></button></div>')
        : '<div class="note">Open a project to see its Termux path.</div>') +
      '<div style="display:flex;gap:8px;margin:8px 0;flex-wrap:wrap">' + (stt.granted ? '' : '<button id="tmPerm" class="btn sm"><span class="lbl">Grant permission</span></button>') +
      '<button id="tmTest" class="btn sm"><span class="lbl">Test connection</span></button></div><div id="tmMsg"></div>' +
      '<div id="tmSteps"></div>';
    const SETUP = '<div class="card tmsetup"><div class="t">One-time setup</div>' +
      '<p>1. Install Termux from F-Droid or GitHub (not Google Play).</p>' +
      '<p>2. Open Termux and run these two commands, one after the other:</p>' +
      '<pre class="cmd">mkdir -p ~/.termux</pre>' +
      '<pre class="cmd">echo "allow-external-apps=true" &gt;&gt; ~/.termux/termux.properties</pre>' +
      '<p>Then close Termux completely and open it again.</p>' +
      '<p>3. Tap Grant permission here (Run commands in Termux environment).</p>' +
      '<p>4. Pick your project folder through Termux\'s own storage entry, or run this in Termux and pick a folder in shared storage:</p>' +
      '<pre class="cmd">termux-setup-storage</pre></div>';
    let verified = !!(await kvGet('termuxOk', false)) && !!stt.installed && !!stt.granted;
    const drawSteps = (show) => { $('#tmSteps').innerHTML = show ? SETUP + (verified ? '<button id="tmHide" class="linkbtn" type="button" style="margin:8px 0 0;padding:0">Hide setup steps</button>' : '') : '<button id="tmShow" class="linkbtn" type="button" style="margin:4px 0 0;padding:0">Show setup steps</button>'; if ($('#tmHide')) $('#tmHide').onclick = () => drawSteps(false); if ($('#tmShow')) $('#tmShow').onclick = () => drawSteps(true); };
    drawSteps(!verified);
    const msg = (h) => { $('#tmMsg').innerHTML = h; };
    if ($('#tmPerm')) $('#tmPerm').onclick = async () => { try { await Termux.permission(); } catch (e) { msg('<div class="err">' + esc(e.message) + '</div>'); } redraw(); };
    if ($('#tmTest')) $('#tmTest').onclick = async () => {
      msg('<div class="busy"><span class="spin"></span>Running a test command...</div>');
      try { const r = await Termux.run('echo ok; uname -m', undefined, 20000); await kvSet('termuxOk', true); verified = true; drawSteps(false); msg('<div class="ok">Works (exit ' + r.exitCode + '): ' + esc((r.stdout || '').trim().replace(/\n/g, ', ')) + '</div>'); }
      catch (e) { await kvSet('termuxOk', false); verified = false; drawSteps(true); msg('<div class="err">' + esc(e.message) + '</div>'); }
    };
    if ($('#tmReset')) $('#tmReset').onclick = async () => { await setTermuxPath(S.folder, ''); redraw(); };
    if ($('#tmPath')) $('#tmPath').onclick = async () => { const v = await askText('Path in Termux', '/data/data/com.termux/files/home/project', path || ''); if (v !== null) { await setTermuxPath(S.folder, v); redraw(); } };
  }
}
async function openTerminal() {
  const body = sheet('Terminal');
  const seg = (v) => '<div class="seg" id="tSeg">' + [['0', 'Off'], ['1', 'On']].map(([k, l]) => '<button type="button" class="btn sm' + (k === v ? ' on' : '') + '" data-v="' + k + '"><span class="lbl">' + l + '</span></button>').join('') + '</div>';
  const draw = () => {
    body.innerHTML = '<p class="note" style="text-align:left;margin-top:0">Let the agent run commands in Termux, inside this project, like on a computer. Every command asks for your approval first.</p>' +
      '<div class="field"><span>Terminal for the agent</span>' + seg(S.settings.termux ? '1' : '0') + '</div>' +
      '<div class="field"><span>Use my Git token in Termux</span><div class="seg" id="tTok">' + [['1', 'Allow'], ['0', 'Never']].map(([k, l]) => '<button type="button" class="btn sm' + ((S.settings.gitTokenTermux !== false ? '1' : '0') === k ? ' on' : '') + '" data-v="' + k + '"><span class="lbl">' + l + '</span></button>').join('') +
      '</div><small>Allow: when a git clone, pull, fetch or push runs in Termux, your saved token is lent to that one command. Never: Termux gets no token, so private repositories and pushes will fail. The token is never stored in Termux and the model never sees it.</small></div><div id="savedBox"></div><div id="termBox"></div>';
    $$('#tSeg .btn', body).forEach((b) => b.onclick = async () => { await save({ termux: b.dataset.v === '1' }); updateTermChip(); draw(); });
    $$('#tTok .btn', body).forEach((b) => b.onclick = async () => { await save({ gitTokenTermux: b.dataset.v === '1' }); draw(); });
    drawTerm(draw); drawSaved();
  };
  draw();
}
// Saved commands: your own shortcuts for this project. Run asks first, then runs in Termux without using the model.
const SC_KEY = (f) => 'saved-cmds:' + f.id;
const SECRETISH = /(token|passw(or)?d|secret|api[_-]?key)\s*[=:]\s*\S{6,}|\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{12,})\b/i;
async function drawSaved() {
  const box = $('#savedBox'); if (!box) return;
  if (!S.folder) { box.innerHTML = '<div class="h3">Saved commands</div><div class="note">Open a project to save commands for it.</div>'; return; }
  const list = await kvGet(SC_KEY(S.folder), []);
  box.innerHTML = '<div class="h3">Saved commands</div><p class="note" style="text-align:left;margin-top:0">One-tap shortcuts for this project. Run asks you first and does not use the model or any tokens. Do not put keys or passwords in a command.</p>' +
    (list.length ? list.map((c, i) => '<div class="scrow"><div class="sctx"><div class="scn">' + esc(c.name) + '</div><div class="scc">' + esc(c.cmd) + '</div></div><button class="btn sm" data-sc="run" data-i="' + i + '"><span class="lbl">Run</span></button><button class="icon-btn" data-sc="edit" data-i="' + i + '" aria-label="Edit">' + ICON('edit') + '</button><button class="icon-btn" data-sc="del" data-i="' + i + '" aria-label="Delete">' + ICON('trash') + '</button></div>').join('')
      : '<div class="ghint">Nothing saved yet. Examples: <code>npm test</code>, <code>git status</code>, or a server command like <code>ssh user@host "pm2 restart all"</code> (ssh needs openssh and your key set up in Termux).</div>') +
    '<div style="margin:10px 0"><button id="scAdd" class="btn sm">' + ICON('plus') + '<span class="lbl">Add command</span></button></div><div id="scOut"></div>';
  const save = async (l) => { await kvSet(SC_KEY(S.folder), l); drawSaved(); };
  const ask = async (name, cmd) => {
    const n = await askText('Name', 'Short name, for example Run tests', name || ''); if (n === null || !n.trim()) return null;
    const c = await askText('Command', 'The shell command to run', cmd || '', true); if (c === null || !c.trim()) return null;
    if (SECRETISH.test(c)) { toast('A saved command must not contain a key or password. Use an environment variable instead.', { kind: 'warn' }); return null; }
    return { name: n.trim().slice(0, 40), cmd: c.trim().slice(0, 500) };
  };
  $('#scAdd').onclick = async () => { const v = await ask(); if (v) { if (list.length >= 30) { toast('Up to 30 saved commands', { kind: 'warn' }); return; } list.push(v); await save(list); } };
  $$('[data-sc]', box).forEach((b) => b.onclick = async () => {
    const i = Number(b.dataset.i); const c = list[i]; if (!c) return;
    if (b.dataset.sc === 'del') { if (await confirmBox('Delete "' + c.name + '"?', c.cmd, 'Delete')) { list.splice(i, 1); await save(list); } return; }
    if (b.dataset.sc === 'edit') { const v = await ask(c.name, c.cmd); if (v) { list[i] = v; await save(list); } return; }
    if (!S.settings.termux) { toast('Turn the terminal on first (switch at the top)', { kind: 'warn' }); return; }
    const path = await getTermuxPath(S.folder);
    if (!path) { toast('The Termux path of this project is not set', { kind: 'warn' }); return; }
    const risky = isRiskyCommand(c.cmd);
    if (!await confirmBox('Run "' + c.name + '"?', c.cmd + '\n\nRuns in Termux in ' + path + '.' + (risky ? '\nWarning: this command can delete data, change the system or send data out.' : ''), 'Run')) return;
    const out = $('#scOut'); out.innerHTML = '<div class="busy"><span class="spin"></span>Running ' + esc(c.name) + '...</div>'; out.scrollIntoView({ block: 'nearest' });
    try {
      const r = await runTermux({ command: c.cmd }, S.folder);
      const ok = /Command succeeded\./.test(r); const code = /\[exit code (-?\d+)/.exec(r);
      const text = (await scrub(r, S.folder)).replace(/\n?\[exit code[^\]]*\][^\n]*$/, '').replace(/\n?\[hint\][\s\S]*$/, '').trim();
      out.innerHTML = '<div class="scst ' + (ok ? 'ok' : 'err') + '">' + ICON(ok ? 'check' : 'alert') + '<span class="scm">' + (ok ? 'Done: ' : 'Failed: ') + esc(c.name) + (!ok && code ? ' · exit ' + code[1] : '') + '</span>' + (text ? '<button class="linkbtn" data-sc-out="1" aria-expanded="false"><span class="lbl">Show output</span>' + ICON('chev') + '</button>' : '') + '</div>' +
        (text ? '<pre class="scpre hidden">' + esc(text.slice(-3000)) + '</pre>' : '') + (!ok && /^\s*(ssh|scp|rsync)\b/.test(c.cmd) ? '<div class="ghint">ssh needs openssh installed in Termux (pkg install openssh) and your key added there.</div>' : '');
      const tg = $('[data-sc-out]', out); if (tg) tg.onclick = () => { const p = $('.scpre', out); const open = p.classList.toggle('hidden') === false; tg.setAttribute('aria-expanded', open ? 'true' : 'false'); $('.lbl', tg).textContent = open ? 'Hide output' : 'Show output'; };
    } catch (e) { out.innerHTML = '<div class="err">' + esc(e.message || String(e)) + '</div>'; }
  });
}
function updateTermChip() {
  const l = $('#chipTermLbl'); if (l) l.textContent = S.settings.termux ? 'Terminal on' : 'Terminal';
  const a = $('#chipAuto'); if (a) { const on = !!(S.chat && S.chat.auto); a.classList.toggle('on', on); a.setAttribute('aria-pressed', on ? 'true' : 'false'); const u = a.querySelector('use'); if (u) u.setAttribute('href', on ? '#i-shield-check' : '#i-shield'); a.title = on ? 'Auto on: safe actions run without asking' : 'Auto off: asking before every action'; }
}
async function toggleAuto() {
  if (!S.chat) return;
  S.chat.auto = !S.chat.auto; await db.put('chats', S.chat); updateTermChip();
  if (S.chat.auto) { toast('Auto on: safe actions run without asking. Risky ones still ask.'); for (const [id, tm] of [...S.approvalTm.entries()]) { if (!(tm.plan && tm.plan.risky) && S.approvals.has(id)) decide(id, 'apply'); } }
  else toast('Auto off: asking before every action');
}
let saveChain = Promise.resolve();
/** Applies the change at once (so the UI never lags a tap behind), then writes it to storage in order. */
function save(p) {
  S.settings = { ...S.settings, ...p };
  saveChain = saveChain.then(() => A.saveSettings(p)).catch(() => {});
  return saveChain;
}

/**
 * Settings > Models > Pictures: how many images one message may carry for this model.
 * The number shown is the one actually used, and where it came from is stated, never implied.
 */
function openImageLimit(model, prov) {
  const body = sheet('Pictures \u00b7 ' + model.apiModel, { back: openSettings });
  const lim = imageLimit(model, prov, S.settings);
  const own = (S.settings.imageLimits || {})[model.id] || '';
  body.innerHTML =
    '<div class="think-head"><div class="th-m">' + esc(model.apiModel) + '</div><div class="th-s">' + esc(prov.name) + '</div></div>' +
    '<div class="kv"><span>Pictures per message</span><span>' + lim.max + '</span></div>' +
    '<div class="kv"><span>Where that comes from</span><span>' + esc(lim.source === 'you' ? 'Your setting' : lim.source === 'provider' ? 'Provider limit' : 'K1 default') + '</span></div>' +
    '<div class="note">' + esc(lim.why) + ' Pictures are sent to the provider. Taking a photo keeps it in K1 until you send it.</div>' +
    '<label class="field"><span>Your own limit</span><input id="imgLimit" type="number" min="1" max="60" step="1" value="' + esc(String(own)) + '" placeholder="' + lim.max + '"><small>Leave it empty to use the number above. Raise it if your plan really accepts more; K1 cannot check that for you.</small></label>' +
    '<div class="row2"><button id="imgLimitSave" class="btn primary" type="button"><span class="lbl">Save</span></button><button id="imgLimitReset" class="btn" type="button"><span class="lbl">Use the default</span></button></div>' +
    '<div id="imgLimitMsg" class="note"></div>';
  const write = async (n) => {
    const all = { ...(S.settings.imageLimits || {}) };
    if (n) all[model.id] = n; else delete all[model.id];
    await save({ imageLimits: all });
    drawChips();
    toast(n ? 'Limit set to ' + n + ' pictures' : 'Back to the default limit');
    openImageLimit(model, prov);
  };
  $('#imgLimitSave').onclick = () => {
    const v = Math.floor(Number($('#imgLimit').value));
    if (!Number.isFinite(v) || v < 1 || v > 60) { $('#imgLimitMsg').innerHTML = '<div class="err">Enter a number from 1 to 60.</div>'; return; }
    write(v);
  };
  $('#imgLimitReset').onclick = () => write(0);
}

/** Settings > About > Diagnostics: what the running app can actually reach, without any user data. */
async function openBridgeDiag() {
  const body = sheet('Diagnostics', { back: openSettings });
  body.innerHTML = '<div class="note">Checking the Android side...</div>';
  const b = await bridgeStatus();
  const row = (k, v) => '<div class="kv"><span>' + esc(k) + '</span><span>' + esc(String(v)) + '</span></div>';
  const yes = (x) => (x ? 'Available' : 'Missing');
  body.innerHTML =
    '<div class="h3">Build</div>' +
    row('Version', APP_VERSION) +
    row('Variant', UPDATE_CHANNEL === 'beta' ? 'Test build' : 'Stable') +
    row('Application id', b.package || 'unknown') +
    row('Android', b.sdk ? 'API ' + b.sdk : 'not available') +
    row('Capacitor', b.capacitor || 'unknown') +
    '<div class="h3">Native bridge</div>' +
    row('Runtime', b.native ? 'Android WebView' : 'Browser') +
    row('K1Native', b.ok ? 'Available' : (b.native ? 'Unavailable' : 'Not applicable')) +
    row('K1Git', b.native ? yes(b.git) : 'Not applicable') +
    row('K1Remote', b.native ? yes(b.remote) : 'Not applicable') +
    row('Text to speech', b.native ? yes(b.tts) : 'Not applicable') +
    (b.error ? '<div class="note" style="text-align:left;color:#e5484d">' + esc(b.error) + '</div>' : '') +
    '<div class="note" style="text-align:left">No keys, chats, files or provider addresses are shown here. ' +
    'If K1Native is missing, nothing that talks to the phone can work: reinstall a build that registers it.</div>';
}

/** What the app did and what failed. Tokens and keys are masked, so the text is safe to share. */
async function openDiagnostics() {
  const body = sheet('Diagnostics log', { back: openSettings });
  const list = await D.entries();
  const info = { Version: APP_VERSION, Android: /Android ([\d.]+)/.exec(navigator.userAgent) ? /Android ([\d.]+)/.exec(navigator.userAgent)[1] : 'unknown', 'File access': (await AllFiles.status()).granted ? 'direct' : 'standard' };
  const dt = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  body.innerHTML = '<div class="row" style="display:flex;gap:8px;margin-bottom:12px"><button id="dgCopy" class="btn" style="flex:1"><span class="lbl">Copy log</span></button><button id="dgClear" class="btn danger" style="flex:1"><span class="lbl">Clear</span></button></div>' +
    (list.length ? '<div class="diag">' + list.slice(0, 120).map((e) => '<div class="dg ' + esc(e.k) + '"><span class="dt">' + esc(dt(e.t)) + '</span><span class="dm">' + esc(e.m) + '</span></div>').join('') + '</div>' : '<div class="note">Nothing logged yet. Errors and failed Git actions appear here.</div>') +
    '<div class="note" style="margin-top:12px;text-align:left">Keeps the last 7 days. Stays on this phone. Tokens and keys are masked before they are saved.</div>';
  $('#dgCopy').onclick = async () => { flashCopied($('#dgCopy'), await copyText(D.format(list, info))); };
  $('#dgClear').onclick = async () => { await D.clear(); openDiagnostics(); };
}
async function openMemory() {
  const body = sheet('Saved notes', { back: openSettings });
  body.innerHTML = '<div class="search" style="margin-top:0"><svg class="ic"><use href="#i-search"/></svg><input id="memFind" type="search" placeholder="Search notes" autocomplete="off"></div><div class="note" id="memHow" style="text-align:left;margin:4px 0 8px"></div><div id="memRows"></div>';
  const foot = $('#sheetFoot'); foot.classList.remove('hidden'); foot.innerHTML = '<button id="memAdd" class="btn" style="width:100%">' + ICON('plus') + '<span class="lbl">Add a note</span></button>';
  const draw = async () => {
    const all = await A.getMemory(); const q = $('#memFind').value.trim().toLowerCase();
    const list = q ? all.filter((m) => m.text.toLowerCase().includes(q)) : all;
    $('#memHow').textContent = !all.length ? 'No notes yet.' : q ? list.length + ' of ' + all.length + ' notes' : all.length + (all.length === 1 ? ' note' : ' notes');
    $('#memRows').innerHTML = list.map((m) => '<div class="row-item"><div class="grow s" style="white-space:normal;color:var(--fg)">' + esc(m.text) + '</div><button class="icon-btn" data-dm="' + m.id + '" aria-label="Delete note">' + ICON('x') + '</button></div>').join('') || (all.length ? '<div class="note">No note matches.</div>' : '');
    $$('[data-dm]', body).forEach((b) => b.onclick = async () => { await A.saveMemory((await A.getMemory()).filter((x) => x.id !== b.dataset.dm)); draw(); });
  };
  $('#memFind').oninput = draw;
  $('#memAdd').onclick = async () => { const v = await askText('Add a note', 'One short fact'); if (v && await A.addMemoryNote(v, 'manual')) { $('#memFind').value = ''; draw(); } };
  draw();
}
async function openUsage() {
  const body = sheet('Token usage', { back: openSettings });
  const rows = await db.all('usage'); const days = new Map();
  rows.forEach((r) => { const d = days.get(r.day) || { tin: 0, tout: 0 }; d.tin += r.tin; d.tout += r.tout; days.set(r.day, d); });
  const key = dayKey(); const month = key.slice(0, 7);
  const sum = (f) => [...days.entries()].filter(([d]) => f(d)).reduce((a, [, v]) => ({ tin: a.tin + v.tin, tout: a.tout + v.tout }), { tin: 0, tout: 0 });
  const today = sum((d) => d === key); const mon = sum((d) => d.startsWith(month));
  const list = [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7);
  const line = (l, v) => '<div class="kv"><span>' + l + '</span><span>' + fmtTok(v.tin + v.tout) + ' tokens</span></div>';
  body.innerHTML = line('Today', today) + line('This month', mon) +
    '<div class="h3">Last 7 days</div>' +
    (list.map(([d, v]) => '<div class="kv"><span>' + d + '</span><span>' + fmtTok(v.tin) + ' in · ' + fmtTok(v.tout) + ' out</span></div>').join('') || '<div class="note">No usage yet.</div>') +
    '<div class="note" style="margin-top:12px">Counted from each provider\'s reply. Older days are removed after 14 days.</div>';
  const old = [...days.keys()].filter((d) => d < dayKeyAgo(14));
  if (old.length) rows.filter((r) => old.includes(r.day)).forEach((r) => db.del('usage', r.id).catch(() => {}));
}
async function exportChat() {
  const msgs = (await db.byIndex('messages', 'chatId', S.chat.id)).sort((a, b) => a.id - b.id);
  const t = msgs.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => (m.role === 'user' ? 'You' : 'K1') + ':\n' + (m.text || '')).join('\n\n');
  if (redactPatterns(t) !== t && !await confirmBox('Copy chat?', 'This chat has what looks like a key or token. Its text goes to the clipboard, where other apps can read it.', 'Copy')) return;
  toast(await copyText(t) ? 'Chat copied to clipboard' : 'Could not copy');
}

// ------------------------------------------------------------ git UI
const pct = (p) => (p && p.phase ? p.phase + (p.total ? ' ' + Math.round((p.loaded / p.total) * 100) + '%' : '') : '');
const GS = { tab: 'changes', sel: new Set(), known: new Set(), keepSel: false, hist: 10, reuse: null };

const PHASES = { 'Analyzing workdir': 'Checking files', 'Updating workdir': 'Updating files', 'Counting objects': 'Counting objects', 'Compressing objects': 'Packing', 'Receiving objects': 'Downloading', 'Writing objects': 'Uploading', 'Resolving deltas': 'Finishing', 'Enumerating objects': 'Counting objects', 'Total': 'Finishing' };
const phaseOf = (p) => (p && p.phase ? (PHASES[p.phase] || p.phase) : '');
function busyLine(text, frac, onCancel) {
  const el = $('#gMsg'); if (!el) return;
  if (!text) { el.innerHTML = ''; return; }
  const w = frac == null ? 0 : Math.max(2, Math.min(100, Math.round(frac * 100)));
  el.innerHTML = '<div class="busy2"><div class="bl"><span class="spin"></span><span class="bt">' + esc(text) + '</span>' + (onCancel ? '<button class="linkbtn" id="gCancel">Cancel</button>' : '') + '</div><div class="bar' + (frac == null ? ' ind' : '') + '"><i' + (frac == null ? '' : ' style="width:' + w + '%"') + '></i></div></div>';
  if (onCancel) $('#gCancel').onclick = onCancel;
}
/** Turns a Git error into a title, a plain explanation and, where there is one, a button that fixes it. */
function explainGitError(text) {
  const t = String(text);
  if (/newer commits|Pull first/i.test(t)) return { title: 'Push rejected', body: 'The remote has newer commits. Pull them first, then push again.', fix: 'pull' };
  if (/token was rejected|needs an access token|Access denied/i.test(t)) return { title: /rejected/i.test(t) ? 'Token rejected' : /Access denied/i.test(t) ? 'Access denied' : 'Token needed', body: t, fix: 'token' };
  if (/No connection/i.test(t)) { const h = /No connection to ([\w-]+(?:\.[\w-]+)+)/i.exec(t); return { title: h ? 'No connection to ' + h[1] : 'No connection', body: 'Check the internet, then try again.', fix: 'retry' }; }
  if (/Merge conflict/i.test(t)) return { title: 'Merge conflict', body: t.replace(/^Merge conflict\.?\s*/i, '') || 'Some files changed in both places.' };
  if (/Local changes would be overwritten/i.test(t)) return { title: 'Local changes in the way', body: 'Commit or discard your changes first, then try again.' };
  if (/Push refused|Push was rejected|protected branch|secret/i.test(t)) { const m = /^(.{8,70}?[.:])\s+(.+)$/s.exec(t); return m ? { title: m[1].replace(/[.:]$/, ''), body: m[2] } : { title: 'Push refused', body: t }; }
  const m = /^(.{8,70}?[.!?])\s+(.+)$/s.exec(t);
  if (!m && t.length <= 60) return { title: t.replace(/[.]$/, ''), body: '' };
  return m ? { title: m[1].replace(/[.]$/, ''), body: m[2] } : { title: 'Git could not finish', body: t };
}
function errLine(text, opts = {}) {
  const el = $('#gMsg'); if (!el) return;
  if (!text) { el.innerHTML = ''; return; }
  const x = explainGitError(text);
  const fixBtn = x.fix === 'pull' ? '<button class="btn sm" data-fx="pull">' + ICON('down') + '<span class="lbl">Pull now</span></button>'
    : x.fix === 'retry' && opts.retry ? '<button class="btn sm" data-fx="retry">' + ICON('refresh') + '<span class="lbl">Retry</span></button>' : '';
  const hasBody = !!(x.body && String(x.body).trim());
  el.innerHTML = '<div class="gerr' + (hasBody || fixBtn ? '' : ' one') + '"><span class="gic">' + ICON('alert') + '</span><div class="gtx"><div class="gt1">' + esc(x.title) + '</div>' + (hasBody ? '<div class="gt2">' + esc(midCut(x.body)).replace(/\n/g, '<br>') + '</div>' : '') +
    (fixBtn ? '<div class="erract">' + fixBtn + '</div>' : '') + '</div></div>';
  $$('[data-fx]', el).forEach((b) => b.onclick = () => {
    const f = S.folder; const k = b.dataset.fx;
    if (k === 'pull' && f) gitRun('Pulling', (pr, sg) => G.pull(f, { onProgress: pr, signal: sg }));
    else if (k === 'retry' && opts.retry) opts.retry();
  });
}
const LONG_GIT = new Set(['Pushing', 'Force pushing', 'Pulling', 'Merging']);
const DONE = { Fetching: 'Fetched', Pulling: 'Pulled', Pushing: 'Pushed', 'Force pushing': 'Force pushed', Committing: 'Committed', Discarding: 'Discarded', 'Creating branch': 'Branch created', 'Switching branch': 'Switched branch', Merging: 'Merged', 'Deleting branch': 'Branch deleted', 'Undoing commit': 'Commit undone', 'Saving remote': 'Remote saved', 'Switching to HTTPS': 'Remote switched to HTTPS' };
async function gitRun(label, fn, after, keep) {
  $$('#sheetBody .btn, #sheetBody .linkbtn, #sheetBody .icon-btn, #sheetBody .stg').forEach((b) => { b.disabled = true; });
  const t0 = Date.now(); const ac = new AbortController();
  const cancel = () => { ac.abort(); busyLine('Cancelling...'); };
  busyLine(label + '...', null, cancel);
  try {
    await fn((p) => { const ph = phaseOf(p); busyLine(label + (ph ? ' · ' + ph : '') + (p && p.total ? ' ' + Math.round((p.loaded / p.total) * 100) + '%' : ''), p && p.total ? p.loaded / p.total : null, cancel); }, ac.signal);
    if (ac.signal.aborted) { await openGit(GS.tab); toast('Cancelled'); return; }
    const secs = (Date.now() - t0) / 1000; toast((DONE[label] || 'Done') + (secs >= 2 ? ' · ' + secs.toFixed(1) + 's' : ''), { result: LONG_GIT.has(label) });
    if (keep && S.gitState && !S.gitState.pending) GS.reuse = typeof keep === 'function' ? keep(S.gitState.changes) : S.gitState.changes;
    if (after) await after(); else await openGit();
  } catch (e) {
    const m = (e && e.message) || String(e);
    if (ac.signal.aborted) { await openGit(GS.tab); toast('Cancelled'); return; }
    if (/^Set your Git name/.test(m)) { toast('Add your Git name and email first.'); openGitIdentity(() => openGit(), { repo: S.folder }); return; }
    D.log('git', label + ' failed: ' + m); await openGit(GS.tab, true); errLine(m, { retry: () => gitRun(label, fn, after, keep) });
  }
}

/** The cheap parts first, so the sheet opens fast. File changes and repository details follow. */
async function loadGitQuick(folder) {
  const [branch, branches, history, remote] = await Promise.all([G.currentBranch(folder), G.branches(folder), G.log(folder, GS.hist), G.remoteInfo(folder)]);
  const ab = remote ? await G.aheadBehind(folder) : null;
  const needToken = remote ? !(await G.getToken(remote.host).catch(() => null)) : false;
  return { branch, changes: [], pending: true, branches, history, remote, ab, needToken, repo: null };
}
async function loadGitChanges(folder, st) {
  const changes = await G.status(folder);
  const cur = new Set(changes.map((c) => c.path));
  const prevKnown = GS.keepSel ? GS.known : new Set();
  GS.sel = new Set([...cur].filter((p) => !prevKnown.has(p) || GS.sel.has(p)));
  GS.known = cur; GS.keepSel = true;
  st.changes = changes; st.pending = false;
  st.blocked = await G.blockedSecrets(folder, changes);
}

const skeleton = () => '<div class="skel"><i style="width:60%"></i><i style="width:90%"></i><i style="width:75%"></i></div>';
let gitLoadId = 0;
async function openGit(tab, keepMsg) {
  if (!S.folder) { toast('Open a folder first.'); return; }
  if (await folderMissing(S.folder)) { const g = S.folder; showFolderGone(g, () => openGit(tab, keepMsg)); return; }
  const folder = S.folder; G.resetGitCache(folder); markFolder(folder);
  if (!(await G.isRepo(folder))) return openGitStart(folder);
  if (tab) GS.tab = tab;
  const my = ++gitLoadId;
  const reuse = GS.reuse; GS.reuse = null; // the working tree did not change, so do not scan every file again
  const body = sheet('Git');
  body.innerHTML = skeleton();
  let st;
  try { st = await loadGitQuick(folder); } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message || String(e)) + '</div>'; return; }
  if (my !== gitLoadId) return;
  S.gitState = st;
  if (reuse) { st.changes = reuse; st.pending = false; const cur = new Set(reuse.map((c) => c.path)); GS.sel = new Set([...GS.sel].filter((x) => cur.has(x))); GS.known = cur; }
  const paint = () => {
    const head = gitHead(st);
    const tabs = [['changes', 'Changes' + (st.pending ? '' : st.changes.length ? ' (' + st.changes.length + ')' : '')], ['branches', 'Branches'], ['history', 'History'], ['remote', 'Remote']];
    const tb = $('#sheetTabs'); tb.classList.remove('hidden');
    tb.innerHTML = tabs.map(([k, l]) => '<button class="tab' + (GS.tab === k ? ' on' : '') + '" data-tab="' + k + '">' + l + '</button>').join('');
    $$('[data-tab]', tb).forEach((b) => b.onclick = () => { GS.tab = b.dataset.tab; renderGitTab(folder, st, head, body); $$('[data-tab]', tb).forEach((x) => x.classList.toggle('on', x === b)); });
    renderGitTab(folder, st, head, body);
  };
  paint();
  // heavier work in the background; ignore it if the sheet moved on
  const stillHere = () => my === gitLoadId && S.gitState === st;
  (reuse ? Promise.resolve() : loadGitChanges(folder, st)).then(() => { if (!stillHere()) return; const keep = $('#gMsg') ? $('#gMsg').innerHTML : ''; const msg = $('#gMessage') ? $('#gMessage').value : ''; const top = $('#sheetBody').scrollTop; paint(); if ($('#gMsg')) $('#gMsg').innerHTML = keep; if ($('#gMessage')) $('#gMessage').value = msg; $('#sheetBody').scrollTop = top; updateGitChip(); }).catch((e) => { if (stillHere()) { st.pending = false; paint(); errLine((e && e.message) || String(e)); } });
  G.inspectRepo(folder).then((r) => { if (!stillHere()) return; st.repo = r; if (GS.tab === 'remote') { const top = $('#sheetBody').scrollTop; paint(); $('#sheetBody').scrollTop = top; } }).catch(() => {});
  if (keepMsg) return;
}

/** Shortens a repository link in the middle so the owner and the repository name both stay visible. */
function shortRemote(host, path) {
  const full = host + '/' + path; if (full.length <= 40) return full;
  const parts = String(path).split('/'); const repo = parts[parts.length - 1]; const owner = parts[0];
  const a = host + '/' + owner + '/\u2026/' + repo;
  return a.length <= 44 ? a : host + '/\u2026/' + repo;
}
function gitHead(st) {
  let tags = '';
  if (st.remote && st.ab) {
    if (st.ab.noRemoteBranch) tags = '<span class="ab push">' + ICON('up') + 'Not pushed yet</span>';
    else if (st.ab.ahead != null) {
      if (st.ab.ahead) tags += '<span class="ab push">' + ICON('up') + st.ab.ahead + ' to push</span>';
      if (st.ab.behind) tags += '<span class="ab pull">' + ICON('down') + st.ab.behind + ' to pull</span>';
      if (!st.ab.ahead && !st.ab.behind) tags = '<span class="ab ok">' + ICON('check') + 'Up to date</span>';
    }
  }
  const rm = st.remote ? shortRemote(st.remote.host, st.remote.path) : 'No remote yet';
  return (
    '<div class="gsum"><div class="top2"><span class="btile">' + ICON('branch') + '</span><div class="tx"><div class="nm">' + esc(st.branch || '') + '</div><div class="rm"' + (st.remote ? ' title="' + esc(st.remote.host + '/' + st.remote.path) + '"' : '') + '>' + esc(rm) + '</div></div>' + (tags ? '<span class="abs">' + tags + '</span>' : '') + '</div>' +
    '<div class="seg"><button id="gFetch" class="btn sm">' + ICON('fetch') + '<span class="lbl">Fetch</span></button><button id="gPush" class="btn sm">' + ICON('up') + '<span class="lbl">Push</span></button><button id="gPull" class="btn sm">' + ICON('down') + '<span class="lbl">Pull</span></button></div></div><div id="gMsg"></div>' +
    (st.needToken && st.remote.host ? '<div class="warnbar"><span>No access token saved for ' + esc(st.remote.host) + '. You need one to push or to use a private repository.</span><button id="gTok" class="btn sm"><span class="lbl">Add token</span></button></div>' : ''));
}

function renderGitTab(folder, st, head, body) {
  const foot = $('#sheetFoot'); foot.classList.add('hidden'); foot.innerHTML = '';
  let h = head;
  if (GS.tab === 'changes') {
    if (st.pending) h += '<div style="margin-top:16px">' + skeleton() + '</div>';
    else if (!st.changes.length) h += '<div class="note" style="margin-top:18px">No changes since the last commit.</div>';
    else {
      const staged = st.changes.filter((c) => GS.sel.has(c.path)); const unstaged = st.changes.filter((c) => !GS.sel.has(c.path));
      const row = (c, on) => '<div class="gr"><button class="stg' + (on ? ' on' : '') + '" data-sel="' + esc(c.path) + '" aria-label="' + (on ? 'Unstage ' : 'Stage ') + esc(c.path) + '">' + ICON(on ? 'minus' : 'plus') + '</button><div class="grow" data-gf="' + esc(c.path) + '"><div class="t">' + esc(baseOf(c.path)) + '</div>' + (dirOf(c.path) ? '<div class="s">' + esc(dirOf(c.path)) + '</div>' : '') + '</div><span class="kind ' + c.kind + '">' + c.kind + '</span><button class="icon-btn" data-gd="' + esc(c.path) + '" aria-label="Discard ' + esc(c.path) + '" style="width:34px;height:34px">' + ICON('undo') + '</button></div>';
      const held = (st.blocked || []).filter((p) => GS.sel.has(p));
      if (held.length) h += '<div class="gprot">' + ICON('lock') + '<span class="gpt">' + held.length + ' protected file' + (held.length > 1 ? 's' : '') + '</span><button id="gProtGo" class="btn sm" type="button"><span class="lbl">Commit anyway</span></button></div>';
      h += '<div class="gbar"><span class="h4">Staged (' + staged.length + ')</span>' + (staged.length ? '<button id="gUnstageAll" class="gchip" type="button">' + ICON('minus') + '<span class="lbl">Unstage all</span></button>' : '') + '</div>' +
        (staged.map((c) => row(c, true)).join('') || '<div class="note" style="text-align:left">Nothing staged. Tap + on a file to include it in the next commit.</div>') +
        '<div class="gbar"><span class="h4">Changes (' + unstaged.length + ')</span><span class="gchips">' + (unstaged.length ? '<button id="gStageAll" class="gchip" type="button">' + ICON('plus') + '<span class="lbl">Stage all</span></button>' : '') + '<button id="gDiscardAll" class="gchip danger" type="button">' + ICON('trash') + '<span class="lbl">Discard all</span></button></span></div>' +
        (unstaged.map((c) => row(c, false)).join('') || '<div class="note" style="text-align:left">Everything is staged.</div>');
      foot.classList.remove('hidden');
      foot.innerHTML = '<button id="gReview" class="btn sm' + (S.models.length ? '' : ' dim') + '" type="button">' + ICON('search') + '<span class="lbl">Review my changes</span></button><div class="gbox"><textarea id="gMessage" rows="1" placeholder="Commit message"></textarea><button id="gSuggest" class="sugpill' + (S.models.length ? '' : ' dim') + '" type="button" aria-label="Suggest a message">' + ICON('sparkles') + '<span class="lbl">Suggest</span></button></div><div id="gHint" class="ghint"></div><div class="row"><button id="gCommit" class="btn primary" style="flex:1"><span class="lbl"></span></button></div>';
    }
  } else if (GS.tab === 'branches') {
    h += '<button id="gNew" class="btn" style="width:100%;margin:10px 0 8px">' + ICON('plus') + '<span class="lbl">New branch from here</span></button>' +
      st.branches.map((b) => '<div class="row-item"><div class="grow"><div class="t">' + esc(b) + '</div></div>' + (b === st.branch ? '<span class="badge cur">current</span>' :
        '<button class="btn sm" data-sw="' + esc(b) + '"><span class="lbl">Switch</span></button><button class="btn sm" data-mg="' + esc(b) + '"><span class="lbl">Merge</span></button><button class="icon-btn" data-db="' + esc(b) + '" aria-label="Delete ' + esc(b) + '" style="width:34px;height:34px">' + ICON('trash') + '</button>') + '</div>').join('') +
      '<div class="note" style="text-align:left">Merge brings the chosen branch into <b>' + esc(st.branch || '') + '</b>.</div>';
  } else if (GS.tab === 'history') {
    h += (st.history.length ? '<button id="gUndo" class="btn" style="width:100%;margin:10px 0 4px">' + ICON('undo') + '<span class="lbl">Undo last commit (keep changes)</span></button>' : '') +
      (st.history.map((x) => '<div class="hist"><div class="t">' + esc(x.commit.message.trim().split('\n')[0]) + '</div><div class="s">' + esc(x.commit.author.name) + ' · ' + x.oid.slice(0, 7) + ' · ' + ago(x.commit.author.timestamp * 1000) + '</div></div>').join('') || '<div class="note">No commits yet.</div>') +
      (st.history.length >= GS.hist && GS.hist < 30 ? '<button id="gMore" class="btn" style="width:100%;margin-top:10px"><span class="lbl">Show 10 more</span></button>' : st.history.length ? '<div class="note">' + (st.history.length >= 30 ? 'Showing the latest 30. See older ones on GitHub.' : 'End of history') + '</div>' : '');
  } else {
    h += repoCard(st);
    h += '<div class="h3">Remote</div><div class="card"><div class="t" style="word-break:break-all">' + (st.remote ? esc(st.remote.url) : 'No remote set') + '</div><div style="margin-top:10px;display:flex;gap:8px"><button id="gRemote" class="btn sm"><span class="lbl">' + (st.remote ? 'Change URL' : 'Set remote URL') + '</span></button>' + (st.remote ? '<button id="gCopyUrl" class="btn sm" type="button"><span class="lbl">Copy</span></button>' : '') + '</div></div>';
    if (!st.remote) h += '<div class="h3">Create a new repository</div><div class="card"><p>Create a repository on GitHub or GitLab for these files and upload them.</p><button id="gPublish" class="btn primary" style="width:100%"><span class="lbl">Create and push</span></button></div>';
    h += '<div class="h3">Account</div><div class="card"><div class="kv" style="border:0;padding-bottom:2px"><span>Author</span><span id="gTag" class="badge cur" style="display:none"></span></div><div id="gAuthor" style="line-height:1.5;margin:0 0 12px;word-break:normal;overflow-wrap:anywhere"></div><button id="gIdent" class="btn sm"><span class="lbl">Identity and tokens</span></button></div>' +
      '<div class="h3">Danger zone</div><div class="card danger-zone"><p>Force push replaces the remote branch with yours. Commits only on the remote are lost.</p><button id="gForce" class="btn sm danger"' + (st.remote ? '' : ' disabled') + '><span class="lbl">Force push</span></button>' +
      '<p style="margin-top:14px">Replace all old commits with one new commit of your current files, then force push. Files stay the same.</p><button id="gFresh" class="btn sm danger"' + (st.remote ? '' : ' disabled') + '><span class="lbl">Start fresh history</span></button>' +
      '<p style="margin-top:14px">Remove Git data for this folder from the app. Your files stay untouched.</p><button id="gWipe" class="btn sm danger"><span class="lbl">Remove Git from this folder</span></button></div>';
  }
  body.innerHTML = h;
  bindGit(folder, st, body);
}


function repoCard(st) {
  const r = st.repo;
  if (!r) return '<div class="h3">Repository</div><div class="card">' + skeleton() + '</div>';
  const o = r.remotes.find((x) => x.name === 'origin') || r.remotes[0];
  const kv = (k, v) => {
    if (!v) return '';
    const long = v.replace(/<[^>]*>/g, '').length > 34;
    const val = long ? v.replace(/(^|>)([^<]+)/g, (m, a, t) => a + t.replace(/\//g, '/<wbr>')) : v;
    return '<div class="kv' + (long ? ' long' : '') + '"><span>' + k + '</span><span>' + val + '</span></div>';
  };
  const proto = o ? '<span class="badge ' + (o.protocol === 'https' ? 'cur' : 'warn') + '">' + o.protocol.toUpperCase() + '</span>' : '';
  const when = r.head ? ago(r.head.at) : '';
  let h = '<div class="h3">Repository</div><div class="card repo">' +
    kv('Branch', esc(r.branch || 'none') + (r.detached ? ' (detached)' : '')) +
    kv('Tracking', esc(r.upstream || '')) +
    kv('Remote', o ? esc(o.host + '/' + o.path) + ' ' + proto : 'none') +
    kv('Last commit', r.head ? esc(r.head.message) : '') +
    kv('By', r.head ? esc(r.head.name + ' <' + r.head.email + '>') + (when ? ' · ' + esc(when) : '') : '') +
    kv('Repo author', r.config.name ? esc(r.config.name + ' <' + r.config.email + '>') : '') +
    kv('Data', r.mode === 'native' ? 'In the folder (.git)' : 'Inside the app') +
    '</div>';
  if (r.issues.length) h += r.issues.map((i, n) => '<div class="warnbar ' + i.level + '"><span>' + esc(i.text) + '</span>' + (i.fix ? '<button class="btn sm" data-fix="' + n + '"><span class="lbl">' + esc(i.fix) + '</span></button>' : '') + '</div>').join('');
  return h;
}

function bindGit(folder, st, body) {
  $$('[data-fix]', body).forEach((b) => b.onclick = async () => {
    const i = st.repo.issues[+b.dataset.fix];
    if (i.code === 'ssh') gitRun('Switching to HTTPS', () => G.useHttps(folder, i.remote, i.to), () => openGit('remote'));
    else if (i.code === 'identity') { if (i.cand) { await G.saveGitSettings({ name: i.cand.name, email: i.cand.email }); toast('Git identity saved'); await openGit('remote'); } else openGitIdentity(() => openGit('remote')); }
  });
  const run = (label, fn, keep) => gitRun(label, fn, undefined, keep);
  $('#gFetch').onclick = () => run('Fetching', (pr, sg) => G.fetchRemote(folder, { onProgress: pr, signal: sg }), true);
  $('#gPull').onclick = () => run('Pulling', (pr, sg) => G.pull(folder, { onProgress: pr, signal: sg }));
  $('#gPush').onclick = async () => {
    if (st.changes.length && !await confirmBox('Uncommitted changes', 'Push uploads commits only. Your ' + st.changes.length + ' uncommitted change(s) stay on this phone.', 'Push')) return;
    run('Pushing', (pr, sg) => G.push(folder, { onProgress: pr, signal: sg }), true);
  };
  $$('[data-gf]', body).forEach((r) => r.onclick = () => openGitDiff(folder, r.dataset.gf));
  const redraw = () => { const m = $('#gMessage') ? $('#gMessage').value : ''; const top = $('#sheetBody').scrollTop; renderGitTab(folder, st, gitHead(st), body); if ($('#gMessage')) $('#gMessage').value = m; $('#sheetBody').scrollTop = top; };
  $$('[data-sel]', body).forEach((c) => c.onclick = () => { GS.sel.has(c.dataset.sel) ? GS.sel.delete(c.dataset.sel) : GS.sel.add(c.dataset.sel); redraw(); });
  if ($('#gStageAll')) $('#gStageAll').onclick = () => { st.changes.forEach((x) => GS.sel.add(x.path)); redraw(); };
  if ($('#gUnstageAll')) $('#gUnstageAll').onclick = () => { GS.sel.clear(); redraw(); };
  $$('[data-gd]', body).forEach((b) => b.onclick = async () => {
    if (!await confirmBox('Discard changes?', 'Restore ' + b.dataset.gd + ' to the last commit. A new file is deleted.', 'Discard')) return;
    run('Discarding', () => G.discard(folder, b.dataset.gd));
  });
  if ($('#gDiscardAll')) $('#gDiscardAll').onclick = async () => {
    if (!await confirmBox('Discard all changes?', 'All ' + st.changes.length + ' changed files go back to the last commit. New files are deleted. This cannot be undone.', 'Discard all')) return;
    run('Discarding', () => G.discardAll(folder));
  };
  if ($('#gCommit')) {
    syncCommit(st);
    ['#gSuggest', '#gCommit', '#gReview'].forEach((q) => { const el = $(q); if (el) el.addEventListener('pointerdown', (e) => e.preventDefault()); }); // keep the keyboard open so the first tap is not lost to the layout change
    const ta = $('#gMessage'); ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 96) + 'px'; syncCommit(st); };
    $('#gReview').onclick = () => { if (!S.models.length) { noModelNotice(); return; } closeSheet(); quickSend('Review my uncommitted changes before I commit: call review_changes, check what it spotted, then report_findings.'); };
    $('#gSuggest').onclick = async () => {
      const hint = (m) => { const h = $('#gHint'); if (!h) return; h.textContent = m; clearTimeout(h._t); h._t = setTimeout(() => { h.textContent = ''; }, 5000); };
      if (!S.models.length) { hint('Connect a model first: Settings > Add provider.'); return; }
      const b = $('#gSuggest'); b.disabled = true; const l = b.querySelector('.lbl'); l.textContent = 'Thinking...';
      let text = '', fail = '';
      try { text = await A.suggestCommitMessage(currentModelId(), folder); } catch (e) { fail = e.message || 'Could not suggest a message.'; }
      // The sheet may have been redrawn while the model was working, so find the live box and button again.
      const box = $('#gMessage'); if (box && text) { box.value = text; box.oninput && box.oninput(); }
      if (fail) hint(fail);
      const b2 = $('#gSuggest'); if (b2) { b2.disabled = false; const l2 = b2.querySelector('.lbl'); if (l2) l2.textContent = 'Suggest'; }
    };
    if ($('#gProtGo')) $('#gProtGo').onclick = async () => {
      const held = (st.blocked || []).filter((p) => GS.sel.has(p));
      const n = held.length; const shown = held.slice(0, 3);
      const list = '<div class="pf-list">' + shown.map((f) => '<div class="pf-row">' + esc(f) + '</div>').join('') + (n > 3 ? '<div class="pf-more">+' + (n - 3) + ' more</div>' : '') + '</div>';
      const note = '<div class="pf-note">' + (n > 1 ? 'Look like secrets. On a public repository anyone can read them.' : 'Looks like a secret. On a public repository anyone can read it.') + '</div>';
      if (!await confirmBox(n > 1 ? 'Commit ' + n + ' protected files?' : 'Commit protected file?', '', 'Commit anyway', list + note)) return;
      await G.allowSecrets(folder, held); toast(held.length > 1 ? 'Files allowed' : 'File allowed'); openGit(GS.tab);
    };
    $('#gCommit').onclick = async () => {
      let paths = st.changes.map((c) => c.path).filter((p) => GS.sel.has(p));
      if (!ta.value.trim()) { // no message yet: fill in a plain one to review, do not commit
        ta.value = draftMessage(st.changes.filter((c) => paths.includes(c.path))); ta.oninput();
        return;
      }
      const found = await G.scanSecrets(folder, st.changes.filter((c) => paths.includes(c.path)));
      const unchecked = found.skipped || 0;
      if (unchecked && !found.length) toast('Secret scan checked the first 300 files: ' + unchecked + ' more were not checked. Review them before pushing.', { kind: 'warn' });
      if (found.length) {
        const names = [...new Set(found.map((f) => f.path))];
        const detail = found.slice(0, 4).map((f) => f.path + ' (' + f.kind + ', line ' + f.line + ')').join('\n') + (found.length > 4 ? '\n+' + (found.length - 4) + ' more' : '') + (unchecked ? '\n\n' + unchecked + ' more files were not checked.' : '');
        D.log('git', 'Secret scan flagged ' + found.length + ' place(s) before commit');
        const pick = await choiceBox('Possible secret found', 'These files look like they contain a key or token. Once pushed, it is public.\n\n' + detail, ['Leave them out', 'Commit anyway'], { stack: true });
        if (pick === -1) return;
        if (pick === 0) { paths = paths.filter((p) => !names.includes(p)); if (!paths.length) { toast('Nothing left to commit.'); return; } }
      }
      run('Committing', () => G.commit(folder, ta.value, paths, st.changes), (ch) => ch.filter((c) => !paths.includes(c.path)));
    };
  }
  if ($('#gTok')) $('#gTok').onclick = async () => { const t = await askText('Access token for ' + st.remote.host, 'Paste the token'); if (t) { await G.saveToken(st.remote.host, t); await G.rememberHost(st.remote.host); toast('Token saved'); openGit(GS.tab); } };
  if ($('#gNew')) $('#gNew').onclick = async () => { const n = await askText('New branch', 'Branch name', 'feature/my-change'); if (n) run('Creating branch', () => G.createBranch(folder, n.replace(/\s+/g, '-')), true); };
  $$('[data-sw]', body).forEach((b) => b.onclick = () => run('Switching branch', () => G.checkout(folder, b.dataset.sw)));
  $$('[data-mg]', body).forEach((b) => b.onclick = async () => { if (await confirmBox('Merge branch?', 'Merge "' + b.dataset.mg + '" into "' + st.branch + '"?', 'Merge')) run('Merging', () => G.mergeBranch(folder, b.dataset.mg)); });
  $$('[data-db]', body).forEach((b) => b.onclick = async () => { if (await confirmBox('Delete branch?', 'Delete "' + b.dataset.db + '" from this phone. The remote copy is not touched.', 'Delete')) run('Deleting branch', () => G.deleteBranch(folder, b.dataset.db)); });
  if ($('#gMore')) $('#gMore').onclick = () => { GS.hist = Math.min(GS.hist + 10, 30); openGit('history'); };
  if ($('#gUndo')) $('#gUndo').onclick = async () => { if (await confirmBox('Undo last commit?', 'The commit is removed from this branch. Its changes come back as uncommitted changes. Nothing is lost.', 'Undo commit')) run('Undoing commit', () => G.undoLastCommit(folder)); };
  if ($('#gCopyUrl')) $('#gCopyUrl').onclick = async (e) => { flashCopied(e.currentTarget, await copyText(st.remote.url)); };
  if ($('#gRemote')) $('#gRemote').onclick = async () => { const u = await askText(st.remote ? 'Change remote URL' : 'Set remote URL', 'https://github.com/user/repo.git', st.remote ? st.remote.url : ''); if (u) run('Saving remote', () => G.setRemote(folder, u), true); };
  if ($('#gPublish')) $('#gPublish').onclick = () => openGitStart(folder, 'new');
  if ($('#gIdent')) { G.effectiveAuthor(folder).then((a) => { const el = $('#gAuthor'); if (!el) return; if (a.source === 'none') { el.innerHTML = '<b style="font-weight:600">Not set</b><br><span style="color:var(--muted,#666)">Add your name and email</span>'; return; } const t = $('#gTag'); t.style.display = ''; t.textContent = a.source === 'repo' ? 'this repo' : 'default'; el.innerHTML = '<b style="font-weight:600">' + esc(a.name) + '</b><br><span style="color:var(--muted,#666)">' + esc(a.email).replace('@', '<wbr>@') + '</span>'; }); $('#gIdent').onclick = () => openGitIdentity(() => openGit('remote'), { repo: folder }); }
  if ($('#gForce')) $('#gForce').onclick = async () => {
    if (!await confirmBox('Force push?', 'This overwrites "' + st.branch + '" on the remote with your local version. Anyone else\'s commits there will be lost.', 'Force push')) return;
    run('Force pushing', (pr, sg) => G.push(folder, { force: true, onProgress: pr, signal: sg }), true);
  };
  if ($('#gFresh')) $('#gFresh').onclick = async () => {
    const m = await askText('Start fresh history?', 'Commit message', 'Initial commit');
    if (!m) return;
    let lost = ''; try { const ab = await G.aheadBehind(folder); if (ab && ab.ahead > 0) lost = ' ' + ab.ahead + ' commit' + (ab.ahead === 1 ? '' : 's') + ' not yet pushed will be lost too.'; } catch (e) { /* unknown */ }
    if (!await confirmBox('Delete all old commits?', 'All old commits are deleted and replaced by one commit. Then "' + st.branch + '" is force pushed to the remote. Other remote branches and tags are not touched.' + lost, 'Start fresh')) return;
    run('Starting fresh', (pr, sg) => G.freshHistory(folder, m, { onProgress: pr, signal: sg }), true);
  };
  if ($('#gWipe')) $('#gWipe').onclick = async () => {
    if (!await confirmBox('Remove Git from this folder?', 'The commit history of this project is deleted. Your files are not touched.', 'Remove')) return;
    await G.remove(folder); toast('Git removed'); updateGitChip(); openGit();
  };
}
function syncCommit(st) {
  const n = st.changes.filter((c) => GS.sel.has(c.path)).length; const b = $('#gCommit'); if (!b) return;
  const ta = $('#gMessage'); const empty = !(ta && ta.value.trim());
  b.disabled = !n; b.querySelector('.lbl').textContent = n ? 'Commit ' + n + ' staged' : 'Stage files first';
  b.classList.toggle('idle', !!n && empty); // pale until a message is written
}
/** A plain starting message from the staged files, for when the box is empty. */
function draftMessage(changes) {
  const base = (p) => String(p).split('/').pop();
  const by = { new: [], modified: [], deleted: [] };
  changes.forEach((c) => (by[c.kind] || by.modified).push(base(c.path)));
  const total = changes.length;
  const verbs = [['new', 'Add'], ['modified', 'Update'], ['deleted', 'Remove']].filter(([k]) => by[k].length);
  let msg;
  if (total <= 3) msg = verbs.map(([k, v], i) => (i ? v.toLowerCase() : v) + ' ' + by[k].join(', ')).join(', ');
  else if (verbs.length === 1) msg = verbs[0][1] + ' ' + total + ' files';
  else msg = 'Update ' + total + ' files: ' + verbs.map(([k]) => by[k].length + ' ' + ({ new: 'new', modified: 'changed', deleted: 'removed' })[k]).join(', ');
  return msg.length > 72 ? msg.slice(0, 69).trimEnd() + '...' : msg;
}
/** Private input for a secret value. Resolves with the text, or null on Skip. The value never touches the chat. */
function askSecret(info, signal) {
  return new Promise((res) => {
    $('#dlgTitle').textContent = 'Add ' + info.name + (info.step ? ' (' + info.step + ')' : '');
    $('#dlgText').innerHTML = (info.description ? '<div style="margin-bottom:8px">' + esc(info.description) + '</div>' : '') +
      '<div style="margin-bottom:8px;font-size:12.5px">Saved to <b>' + esc(info.file) + '</b> in this project. The agent never sees the value and it is not shown in the chat.</div>' +
      '<div style="display:flex;gap:6px"><input id="dlgInput" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" style="flex:1;min-width:0;height:42px;border:1px solid var(--line);border-radius:12px;padding:0 12px;background:var(--card);outline:0" placeholder="Value"><button id="dlgEye" type="button" class="icon-btn" aria-label="Show value">' + ICON('eye') + '</button></div>';
    $('#dlgText').classList.add('has-in'); $('#dlgYes').firstElementChild.textContent = 'Save'; $('#dlgNo').firstElementChild.textContent = 'Skip'; $('#dialog').classList.remove('hidden');
    setTimeout(() => { const i = $('#dlgInput'); if (i) i.focus(); }, 60);
    $('#dlgEye').onclick = () => { const i = $('#dlgInput'); const show = i.type === 'password'; i.type = show ? 'text' : 'password'; $('#dlgEye').setAttribute('aria-label', show ? 'Hide value' : 'Show value'); $('#dlgEye').innerHTML = ICON(show ? 'eye-off' : 'eye'); };
    const done = (v) => {
      const t = $('#dlgInput') ? $('#dlgInput').value : '';
      $('#dialog').classList.add('hidden'); $('#dlgText').classList.remove('has-in'); $('#dlgText').textContent = ''; $('#dlgNo').firstElementChild.textContent = 'Cancel'; $('#dlgYes').onclick = $('#dlgNo').onclick = null;
      res(v && t.trim() ? t.trim() : null);
    };
    $('#dlgYes').onclick = () => { if (!$('#dlgInput').value.trim()) { $('#dlgInput').focus(); return; } done(true); };
    $('#dlgNo').onclick = () => done(false);
    if (signal) signal.addEventListener('abort', () => { if (!$('#dialog').classList.contains('hidden')) done(false); }, { once: true });
  });
}
/** A question from the agent with up to four answer buttons. Resolves the chosen text, or null when skipped. */
function askChoice(question, options, signal) {
  return new Promise((res) => {
    $('#dlgTitle').textContent = 'Question'; $('#dlgText').innerHTML = '<div style="margin-bottom:10px">' + esc(question) + '</div><div class="askopts">' + options.map((o, i) => '<button class="btn" data-i="' + i + '">' + esc(o) + '</button>').join('') + '</div>';
    $('#dlgYes').classList.add('hidden'); $('#dlgNo').firstElementChild.textContent = 'Skip'; $('#dialog').classList.remove('hidden');
    const done = (v) => {
      $('#dialog').classList.add('hidden'); $('#dlgText').textContent = ''; $('#dlgYes').classList.remove('hidden'); $('#dlgNo').firstElementChild.textContent = 'Cancel'; $('#dlgNo').onclick = null; res(v);
    };
    $('#dlgText').querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => done(options[+b.dataset.i]); });
    $('#dlgNo').onclick = () => done(null);
    if (signal) signal.addEventListener('abort', () => { if (!$('#dialog').classList.contains('hidden')) done(null); }, { once: true });
  });
}
function askText(title, placeholder, value = '', toEnd = false) {
  return new Promise((res) => {
    $('#dlgTitle').textContent = title; $('#dlgText').innerHTML = '<input id="dlgInput" style="width:100%;height:42px;border:1px solid var(--line);border-radius:12px;padding:0 12px;background:var(--card);outline:0" placeholder="' + esc(placeholder) + '" autocapitalize="off" autocomplete="off">';
    $('#dlgText').classList.add('has-in'); $('#dlgInput').value = value; $('#dlgYes').firstElementChild.textContent = 'OK'; $('#dialog').classList.remove('hidden');
    setTimeout(() => { const i = $('#dlgInput'); if (i) { i.focus(); if (toEnd) { const n = i.value.length; try { i.setSelectionRange(n, n); } catch (e) { /* ignore */ } } } }, 50);
    const done = (v) => { const t = $('#dlgInput') ? $('#dlgInput').value.trim() : ''; $('#dialog').classList.add('hidden'); $('#dlgText').classList.remove('has-in'); $('#dlgText').textContent = ''; $('#dlgYes').onclick = $('#dlgNo').onclick = null; res(v ? t : null); };
    $('#dlgYes').onclick = () => done(true); $('#dlgNo').onclick = () => done(false);
  });
}

/** One line about a file's size change: "120 KB → 85 KB (−35 KB)", "New · 85 KB" or "Deleted · 120 KB". */
function sizeLine(d) {
  if (d.isNew) return 'New \u00b7 ' + fmtBytes(d.size);
  if (d.deleted) return 'Deleted \u00b7 ' + fmtBytes(d.beforeSize);
  const diff = d.size - d.beforeSize;
  if (!diff) return fmtBytes(d.size) + ' \u00b7 same size';
  return fmtBytes(d.beforeSize) + ' \u2192 ' + fmtBytes(d.size) + ' (' + (diff > 0 ? '+' : '\u2212') + fmtBytes(Math.abs(diff)) + ')';
}
/** Diff screen for one changed file. */
async function openGitDiff(folder, path) {
  const body = sheet(path, { back: () => openGit() });
  body.innerHTML = '<div class="busy"><span class="spin"></span>Loading...</div>';
  try {
    const d = await G.diffTexts(folder, path);
    if (d.hidden) { body.innerHTML = '<div class="note" style="text-align:left">Protected file. Its contents are hidden here and from the agent.</div>'; return; }
    const sz = sizeLine(d);
    if (d.binary) { body.innerHTML = '<div class="note" style="text-align:left"><b>' + esc(sz) + '</b><br>Binary file. Line changes are not shown.</div>'; return; }
    body.innerHTML = '<div class="note sizeline">' + esc(sz) + '</div>' + diffHtml(d.before, d.after);
  } catch (e) { body.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
}

/** Start screen for a folder without Git: clone, publish as a new repository, or keep it local. */
async function openGitStart(folder, mode) {
  const body = sheet('Git for ' + folder.name);
  const hosts = await G.listTokenHosts();
  let empty = true; try { empty = !(await fs.list(folder.uri, '')).length; } catch (e) { /* ignore */ }
  let m = mode || (empty ? 'clone' : 'new');
  const draw = () => {
    const tabs = [['clone', 'Clone'], ['new', 'New repo'], ['local', 'Local only']];
    let h = '<div class="seg" style="margin-bottom:14px">' + tabs.map(([k, l]) => '<button class="btn sm' + (m === k ? ' on' : '') + '" data-m="' + k + '"><span class="lbl">' + l + '</span></button>').join('') + '</div><div id="gMsg"></div>';
    if (m === 'clone') {
      h += '<p class="note" style="text-align:left;margin-top:0">Download a repository into a new folder named after it, inside <b>' + esc(folder.name) + '</b>. The new folder opens as its own project.</p>' + cloneFields(hosts) +
        '<button id="cGo" class="btn primary" style="width:100%;margin-top:8px"><span class="lbl">Clone repository</span></button>';
    } else if (m === 'new') {
      h += '<p class="note" style="text-align:left;margin-top:0">Create a repository on GitHub or GitLab for the files in this folder and upload them.</p>' +
        '<div class="field"><span>Service</span><div class="seg" id="nProv"><button class="btn sm on" data-v="github"><span class="lbl">GitHub</span></button><button class="btn sm" data-v="gitlab"><span class="lbl">GitLab</span></button></div></div>' +
        '<label class="field hidden" id="nHostF"><span>GitLab host</span><input id="nHost" value="gitlab.com" autocapitalize="off"></label>' +
        '<label class="field"><span>Repository name</span><input id="nName" value="' + esc(G.repoSlug(folder.name)) + '" autocapitalize="off"></label>' +
        '<div class="field"><span>Visibility</span><div class="seg" id="nVis"><button class="btn sm on" data-v="private"><span class="lbl">Private</span></button><button class="btn sm" data-v="public"><span class="lbl">Public</span></button></div></div>' +
        '<label class="field"><span>Description (optional)</span><input id="nDesc"></label>' +
        '<label class="field"><span>Access token</span><input id="nTok" type="password" autocomplete="off" autocapitalize="off" placeholder="' + (hosts.length ? 'Leave empty to use a saved token' : 'Needs permission to create repositories') + '"></label>' +
        '<label class="gr" style="border:0"><input type="checkbox" class="cb" id="nIgn" checked><span>Add a .gitignore (node_modules, .env, logs) if missing</span></label>' +
        '<button id="nGo" class="btn primary" style="width:100%;margin-top:8px"><span class="lbl">Create and push</span></button>' +
        '<div class="safe">' + ICON('lock') + '<span>Every file in this folder is uploaded. Check for secrets first.</span></div>';
    } else {
      h += '<p class="note" style="text-align:left;margin-top:0">Track changes on this phone only. You can add a remote later.</p><button id="lGo" class="btn primary" style="width:100%"><span class="lbl">Initialize repository</span></button>';
    }
    body.innerHTML = h;
    $$('[data-m]', body).forEach((b) => b.onclick = () => { m = b.dataset.m; draw(); });
    const segVal = (id) => { const on = $('#' + id + ' .on'); return on ? on.dataset.v : ''; };
    ['nProv', 'nVis'].forEach((id) => { $$('#' + id + ' .btn', body).forEach((b) => b.onclick = () => { $$('#' + id + ' .btn', body).forEach((x) => x.classList.toggle('on', x === b)); if (id === 'nProv') $('#nHostF').classList.toggle('hidden', b.dataset.v !== 'gitlab'); }); });
    const lock = (on) => $$('#sheetBody .btn').forEach((b) => b.disabled = on);
    const fail = (e) => { lock(false); const msg = (e && e.message) || String(e); if (/^Set your Git name/.test(msg)) { toast('Add your Git name and email first.'); openGitIdentity(() => openGitStart(folder, m)); } else errLine(msg); };
    if ($('#cGo')) $('#cGo').onclick = async () => {
      const v = readCloneFields(); if (!v.url) { errLine('Enter the repository URL.'); return; }
    await offerAllFiles().catch(() => {});
      lock(true);
      try { await runClone(folder, v, (t) => busyLine(t)); } catch (e) { fail(e); }
    };
    if ($('#nGo')) $('#nGo').onclick = async () => {
      const provider = segVal('nProv'); lock(true); busyLine('Starting...');
      try {
        if ($('#nIgn').checked) { try { await fs.stat(folder.uri, '.gitignore').then(async (s) => { if (!s || !s.exists) await fs.writeText(folder.uri, '.gitignore', 'node_modules/\n.env\n.env.*\n*.log\n.DS_Store\n__pycache__/\n*.pyc\n'); }); } catch (e) { /* optional */ } }
        const r = await G.publishNew(folder, { provider, host: $('#nHost').value.trim(), name: $('#nName').value, isPrivate: segVal('nVis') === 'private', description: $('#nDesc').value.trim(), token: $('#nTok').value.trim(), message: 'Initial commit' }, (t) => busyLine(t + '...'));
        toast('Repository created', { result: true }); GS.keepSel = false; drawCtx(); await openGit('remote'); const el = $('#gMsg'); if (el) el.innerHTML = '<div class="ok">Uploaded to ' + esc(r.webUrl || r.cloneUrl) + '</div>';
      } catch (e) { fail(e); }
    };
    if ($('#lGo')) $('#lGo').onclick = async () => { try { await G.init(folder); toast('Repository created'); GS.keepSel = false; drawCtx(); openGit('changes'); } catch (e) { fail(e); } };
  };
  draw();
}

async function openGitIdentity(back, opts = {}) {
  const body = sheet('Git identity and tokens', { back });
  const repo = opts && opts.repo && (await G.isRepo(opts.repo).catch(() => false)) ? opts.repo : null;
  const own = repo ? await G.repoAuthor(repo) : null;
  const gs = await G.getGitSettings(); const hosts = await G.listTokenHosts();
  const blank = (v) => !v || /^root(@localhost)?$/i.test(v);
  const nm = blank(gs.name) ? '' : gs.name; const em = blank(gs.email) ? '' : gs.email;
  body.innerHTML =
    '<div class="h3">Access tokens</div>' +
    (hosts.map((h) => '<div class="row-item">' + ICON('key') + '<div class="grow"><div class="t">' + esc(h) + '</div><div class="s">Token saved</div></div><button class="icon-btn" data-rh="' + esc(h) + '" aria-label="Remove token for ' + esc(h) + '">' + ICON('trash') + '</button></div>').join('') || '<div class="note" style="text-align:left">No tokens yet. Add one below.</div>') +
    '<div class="h3">Add a token</div><div class="tokcard">' +
    '<label class="field"><span>Host</span><input id="tHost" value="github.com" autocapitalize="off"></label>' +
    '<label class="field"><span id="tTokLbl">Token</span><input id="tTok" type="password" autocomplete="off" autocapitalize="off"><small>GitHub: a token with the repo scope. GitLab: write_repository (api to create projects).</small></label>' +
    '<button id="tSave" class="btn primary" style="width:100%"><span class="lbl">Save token</span></button><div id="tMsg"></div></div>' +
    (repo
      ? '<div class="h3">Default author</div><div id="gDef" class="note" style="text-align:left;line-height:1.5;margin-top:0"></div>' +
        '<div class="h3">This repository: ' + esc(repo.name || 'folder') + '</div>' +
        '<label class="field"><span>Name</span><input id="rName" value="' + esc(own ? own.name : '') + '" placeholder="Your name" autocapitalize="words"></label>' +
        '<label class="field"><span>Email</span><input id="rEmail" type="email" value="' + esc(own ? own.email : '') + '" placeholder="you@example.com" autocapitalize="off"></label>' +
        '<div class="note" style="text-align:left">Only this folder uses this author. Other repositories are not changed. Leave both empty to follow the default.</div>' +
        '<div style="display:flex;gap:10px"><button id="rSave" class="btn primary" style="flex:1"><span class="lbl">Save for this repo</span></button><button id="rDef" class="btn" style="flex:1"><span class="lbl">Use default</span></button></div><div id="rMsg"></div>'
      : '<div class="h3">Default author</div>' +
        '<label class="field"><span>Name</span><input id="gName" value="' + esc(nm) + '" placeholder="Your name"></label>' +
        '<label class="field"><span>Email</span><input id="gEmail" type="email" value="' + esc(em) + '" placeholder="you@example.com" autocapitalize="off"></label>' +
        '<div class="note" style="text-align:left">' + (nm && em ? 'Used for every repository that has no author of its own.' : 'Set your name and email so commits show you.') + '</div>' +
        '<button id="aSave" class="btn" style="width:100%"><span class="lbl">Save author</span></button><div id="aMsg"></div>');
  const say = (id, m) => { $(id).innerHTML = '<div class="ghint">' + esc(m) + '</div>'; };
  const hostIn = () => $('#tHost').value.trim().toLowerCase();
  const syncLbl = () => { $('#tSave').firstElementChild.textContent = hosts.indexOf(hostIn()) >= 0 ? 'Replace token' : 'Save token'; };
  $('#tHost').oninput = syncLbl; syncLbl();
  $('#tSave').onclick = async () => {
    const h = hostIn(); const t = $('#tTok').value.trim();
    if (!h) return say('#tMsg', 'Enter the host, for example github.com.');
    if (!t) return say('#tMsg', 'Paste the token first.');
    if (t.length < 20 || /\s/.test(t)) return say('#tMsg', 'That does not look like an access token. Copy it again from the website.');
    await G.saveToken(h, t); await G.rememberHost(h);
    openGitIdentity(back, opts);
  };
  if (repo) {
    const defA = { name: nm, email: em };
    $('#gDef').innerHTML = defA.name && defA.email ? '<b style="font-weight:600;color:var(--text,#222)">' + esc(defA.name) + '</b><br>' + esc(defA.email).replace('@', '<wbr>@') + '<br>Default for all repositories. Change it in Settings.' : 'Not set. Add it in Settings > Git.';
    $('#rDef').onclick = () => { if (!defA.name || !defA.email) return say('#rMsg', 'No default author is set yet. Add it in Settings > Git.'); $('#rName').value = defA.name; $('#rEmail').value = defA.email; say('#rMsg', 'Default filled in. Tap Save for this repo to keep it.'); };
    $('#rSave').onclick = async () => {
      const n = $('#rName').value.trim(); const e = $('#rEmail').value.trim();
      try {
        if (!n && !e) { await G.clearRepoAuthor(repo); }
        else {
          if (!n || !e) return say('#rMsg', 'Enter both a name and an email, or leave both empty.');
          if (!/^[^@\s]+@[^@\s]+$/.test(e)) return say('#rMsg', 'That email does not look right.');
          await G.setRepoAuthor(repo, n, e);
        }
      } catch (x) { return say('#rMsg', (x && x.message) || 'Could not save.'); }
      if (back) back(); else closeSheet();
    };
  }
  if ($('#aSave')) $('#aSave').onclick = async () => {
    const n = $('#gName').value.trim(); const e = $('#gEmail').value.trim();
    if (!n || !e) return say('#aMsg', 'Enter both your name and your email.');
    if (!/^[^@\s]+@[^@\s]+$/.test(e)) return say('#aMsg', 'That email does not look right.');
    await G.saveGitSettings({ name: n, email: e });
    if (back) back(); else closeSheet();
  };
  $$('[data-rh]', body).forEach((b) => b.onclick = async () => { await G.forgetHost(b.dataset.rh); openGitIdentity(back, opts); });
}

// ------------------------------------------------------------ clone from Projects
function cloneFields(hosts) {
  return '<label class="field"><span>Repository URL</span><input id="cUrl" placeholder="https://github.com/user/repo.git" autocapitalize="off" autocomplete="off"></label>' +
    '<label class="field"><span>Branch (optional)</span><input id="cBr" placeholder="Defaults to the repository\'s main branch" autocapitalize="off" autocomplete="off"></label>' +
    '<label class="field"><span>Access token</span><input id="cTok" type="password" autocomplete="off" autocapitalize="off" placeholder="' + (hosts && hosts.length ? 'Leave empty to use a saved token' : 'Private repos and pushing') + '"><small>Stored encrypted on this phone, once per host.</small></label>' +
    '<label class="field"><span>Folder name (optional)</span><input id="cName" placeholder="Defaults to the repository name" autocapitalize="off" autocomplete="off"></label>' +
    '<label class="gr" style="border:0"><input type="checkbox" class="cb" id="cFull"><span>Download full history (slower)</span></label>';
}
const readCloneFields = () => ({ url: $('#cUrl').value.trim(), token: $('#cTok').value.trim(), name: $('#cName').value.trim(), branch: ($('#cBr') ? $('#cBr').value.trim() : ''), full: $('#cFull').checked });
/** Clone into a new sub-folder of `parent` and open it as a project. */
async function runClone(parent, v, say) {
  say('Cloning...');
  const f = await G.cloneInto(parent, v.url, { token: v.token, name: v.name, branch: v.branch, depth: v.full ? 0 : 1, id: uid(), onProgress: (p) => say('Cloning ' + pct(p)) });
  S.folders.push(f); await A.saveFolders(S.folders);
  GS.keepSel = false; closeSheet(); await applyFolder(f);
  if (S.folder && S.folder.id === f.id) { toast('Cloned into ' + f.name, { result: true }); openGit('changes'); }
}
/** Projects > Clone: ask for the repository, then for the folder it should go into. */
async function cloneFlow() {
  const body = sheet('Clone a repository', { back: openProjects });
  const hosts = await G.listTokenHosts();
  body.innerHTML = '<p class="note" style="text-align:left;margin-top:0">You choose any folder on your phone. A new folder named after the repository is created inside it, so the folder does not need to be empty.</p><div id="gMsg"></div>' + cloneFields(hosts) +
    '<button id="cGo" class="btn primary" style="width:100%;margin-top:8px"><span class="lbl">Choose folder and clone</span></button>';
  $('#cGo').onclick = async () => {
    const v = readCloneFields(); if (!v.url) { errLine('Enter the repository URL.'); return; }
    let r; try { r = await fs.pickFolder(); } catch (e) { if (!/cancel/i.test(e.message || '')) errLine(e.message || 'Could not open the folder'); return; }
    if (!r || !r.uri) return;
    $$('#sheet .btn').forEach((b) => { b.disabled = true; });
    const parent = { id: uid(), name: r.name || 'Folder', uri: r.uri };
    try { await runClone(parent, v, (t) => busyLine(t)); }
    catch (e) { $$('#sheet .btn').forEach((b) => { b.disabled = false; }); const m = (e && e.message) || String(e); if (/^Set your Git name/.test(m)) { toast('Clone does not need a name, but pushing does. Add it in Settings > Git.'); } errLine(m); }
  };
}

// ------------------------------------------------------------ report a reply (store policy for AI apps)
async function reportReply(id) {
  const m = await db.get('messages', id); if (!m) return;
  if (!await confirmBox('Report this reply?', 'Use this if the reply is harmful, offensive or wrong in a dangerous way. The reply text is flagged on this phone' + (SUPPORT_EMAIL ? ' and an email draft opens so you can send it to us.' : '.'), 'Report')) return;
  m.reported = true; await db.put('messages', m);
  if (SUPPORT_EMAIL) location.href = 'mailto:' + SUPPORT_EMAIL + '?subject=' + encodeURIComponent('K1: reported reply') + '&body=' + encodeURIComponent('Reported reply:\n\n' + (m.text || '').slice(0, 3000));
  toast('Reported. Thank you.');
}

// ------------------------------------------------------------ backup export / import (no API keys inside)
// Pictures are left out of a backup (they can be hundreds of MB); the text of every chat is kept.
function stripPictures(rows) {
  return rows.map((m) => {
    if (!m || !m.images || !m.images.length) return m;
    const c = { ...m, imagesOmitted: m.images.length }; delete c.images;
    c.text = (c.text ? c.text + '\n' : '') + '[' + c.imagesOmitted + ' picture' + (c.imagesOmitted > 1 ? 's' : '') + ' not included in the backup]';
    return c;
  });
}
const BACKUP_STORES = ['kv', 'chats', 'messages', 'backups', 'usage'];
async function exportBackup() {
  const r = await fs.pickFolder().catch(() => null); if (!r || !r.uri) return;
  const data = { app: 'k1-agent', version: 2, at: Date.now() };
  for (const st of BACKUP_STORES) data[st] = await db.all(st);
  data.kv = data.kv.filter((x) => x.key !== 'lastChat' && x.key !== 'lastPlace');
  data.messages = stripPictures(data.messages);
  const name = 'k1-agent-backup-' + dayKey() + '.json';
  const text = JSON.stringify(data);
  if (text.length > 60 * 1048576) { toast('This backup would be larger than 60 MB, too big to restore. Delete some old chats first.', { kind: 'warn' }); return; }
  await fs.writeText(r.uri, name, text);
  toast('Saved ' + name + ' (' + fmtBytes(text.length) + ') in ' + (r.name || 'the folder'));
}
/** A backup file is only used when every part has the shape the app expects. Returns an error text or ''. */
function backupProblem(d) {
  if (!d || typeof d !== 'object' || (d.app !== 'k1-agent' && d.app !== 'kdex-agent')) return 'This is not a K1 backup.';
  for (const st of BACKUP_STORES) if (d[st] != null && !Array.isArray(d[st])) return 'The backup file is damaged (' + st + ').';
  if ((d.chats || []).some((c) => !c || typeof c.id !== 'string')) return 'The backup file is damaged (chats).';
  if ((d.messages || []).some((m) => !m || typeof m.chatId !== 'string' || typeof m.role !== 'string')) return 'The backup file is damaged (messages).';
  if ((d.kv || []).some((k) => !k || typeof k.key !== 'string')) return 'The backup file is damaged (settings).';
  return '';
}
async function wipeStores() {
  for (const st of ['chats', 'messages', 'backups', 'usage']) for (const row of await db.all(st)) await db.del(st, row.id);
}
async function importBackup() {
  const r = await fs.pickFolder().catch(() => null); if (!r || !r.uri) return;
  const files = (await fs.list(r.uri, '')).filter((e) => !e.isDir && /^k1-agent-backup-.*\.json$/.test(e.name)).sort((a, b) => b.name.localeCompare(a.name));
  if (!files.length) { toast('No backup file found in that folder.'); return; }
  const f = files[0];
  if (!await confirmBox('Restore backup?', 'Restore ' + f.name + '? Chats, notes and settings in the file replace the current ones. API keys are never in a backup; add them again if needed.', 'Restore')) return;
  let data;
  try { const t = await fs.readText(r.uri, f.path, 64 * 1024 * 1024); if (t.truncated) { toast('The backup file is too large to restore (over 64 MB).', { kind: 'warn' }); return; } data = JSON.parse(t.text); }
  catch (e) { toast('Could not read the backup file: ' + String((e && e.message) || e).slice(0, 80)); return; }
  const bad = backupProblem(data); if (bad) { toast(bad, { kind: 'warn' }); return; }
  // Keep a copy of what is on the phone now; if anything fails halfway, put it back.
  const before = {}; for (const st of BACKUP_STORES) before[st] = await db.all(st);
  try {
    await wipeStores();
    for (const st of BACKUP_STORES) for (const row of data[st] || []) await db.put(st, row);
  } catch (e) {
    try { await wipeStores(); for (const st of BACKUP_STORES) for (const row of before[st]) await db.put(st, row); } catch (e2) { /* best effort */ }
    toast('Restore failed, nothing was changed: ' + String((e && e.message) || e).slice(0, 80)); return;
  }
  // After a reinstall, Android forgets which folders the app may open. Say which ones need to be added again.
  const lost = [];
  for (const fo of (data.kv || []).filter((k) => k.key === 'folders').flatMap((k) => k.value || [])) {
    try { await fs.list(fo.uri, ''); } catch (e) { lost.push(fo.name || fo.path || 'a folder'); }
  }
  if (lost.length) await choiceBox('Add folders again', 'Restored. Android no longer lets this install open ' + lost.length + ' folder' + (lost.length > 1 ? 's' : '') + ': ' + lost.slice(0, 6).join(', ') + (lost.length > 6 ? ' ...' : '') + '. Tap the folder button, then Add folder, and pick each one again. Your chats are kept.', ['OK'], { noCancel: true });
  toast('Restored. Restarting...', { result: true }); setTimeout(() => location.reload(), 700);
}

// ------------------------------------------------------------ wiring
function wire() {
  // After startup, a failed action shows a message instead of covering the app with an error page.
  const oops = (e) => { const r = e && (e.reason || e.error) || e; const msg = String((r && r.message) || r || 'Unknown error').slice(0, 140); console.error(r); toast('Something went wrong: ' + msg); };
  window.addEventListener('unhandledrejection', (e) => { if (window.__stage !== 'ready') return; e.preventDefault(); oops(e); });
  window.addEventListener('error', (e) => { if (window.__stage !== 'ready' || (e.target && (e.target.src || e.target.href))) return; oops(e); });
  $('#menuBtn').onclick = openDrawer; $('#scrim').onclick = closeDrawer;
  $('#dNew').onclick = () => newChat(null);
  $('#dProjects').onclick = () => { closeDrawer(); openProjects(); }; $('#topFolderBtn').onclick = openProjects; $('#chipFolder').onclick = openProjects;
  $('#dSettings').onclick = () => { closeDrawer(); openSettings(); };
  $('#chipScratch').onclick = openScratch; $('#chipFiles').onclick = () => openFiles(''); $('#chipGit').onclick = () => openGit(); $('#chipChanges').onclick = openChanges; $('#chipTerm').onclick = openTerminal; $('#chipAuto').onclick = toggleAuto;
  $('#sheetClose').onclick = closeSheetAsk; sheetDrag(); touchSwipes();
  $('#chatSearch').oninput = drawChatList;
  chatLongPress();
  $('#chatList').onclick = async (e) => {
    if (Date.now() < lpBlockUntil) { e.stopPropagation(); e.preventDefault(); return; } // the click that ends a long press must not open the chat
    const d = e.target.closest('[data-menu]');
    if (d) { e.stopPropagation(); openRowMenu(d, d.dataset.menu); return; }
    const it = e.target.closest('[data-id]'); if (it) openChat(it.dataset.id);
  };
  $('#composer').onsubmit = (e) => { e.preventDefault(); send(false); };
  $('#input').addEventListener('input', () => { autoGrow(); scheduleDraft(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushDraft(); });
  window.addEventListener('pagehide', () => { flushDraft(); });
  $('#attachBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
  // The camera only exists in the app; a browser tab gets the plain file picker instead.
  if (Camera.available) {
    $('#cameraBtn').classList.remove('hidden');
    $('#cameraBtn').onclick = () => takePhoto();
  }
  $('#chips').onclick = (e) => { const b = e.target.closest('[data-rm]'); if (b) removeAttach(Number(b.dataset.rm)); };
  $('#ctxBtn').onclick = showRing;
  $('#planBtn').onclick = () => { if (!S.chat) return; S.chat.plan = !S.chat.plan; drawPlan(); persistChat(); toast(S.chat.plan ? 'Plan mode on: I only read and plan' : 'Plan mode off'); };
  $('#stopBtn').onclick = () => { if (S.running && runHere()) stopRun(); };
  $('#thinkBtn').onclick = (e) => { e.stopPropagation(); openThinkSheet(); };
  const tchip = $('#thinkChip');
  if (tchip) tchip.onclick = (e) => { e.stopPropagation(); openThinkSheet(); };
  const jb = $('#jumpBtn'); if (jb) jb.onclick = () => scrollEnd(true);
  $('#messages').addEventListener('scroll', () => {
  const m = $('#messages');
  if (nearBottom()) { followBottom = true; hideJump(); }
  else if (m.scrollTop < lastScrollTop - 4) { followBottom = false; showJump(); } // the reader scrolled up: stay put
  lastScrollTop = m.scrollTop;
}, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) reader.stop(); });
  $('#modelSelect').onchange = persistChat;
  $('#modelSelect').addEventListener('pointerdown', (e) => { e.preventDefault(); });
  $('#modelSelect').addEventListener('click', (e) => { e.preventDefault(); if (document.querySelector('.mpk-back')) return; if (!S.models.length) showSetup(false, 'Connect a model'); else openModelPicker(); });
  $('#approveAll').onclick = () => [...S.approvals.keys()].forEach((id) => { const tm = S.approvalTm.get(id); if (tm && tm.plan && tm.plan.warn) return; decide(id, 'apply'); }); // a push held back by the pre-push check is never approved in bulk
  $('#messages').addEventListener('click', async (e) => {
    const tc = e.target.closest('[data-tcopy]');
    if (tc) {
      const wrap = tc.closest('.table-wrap'); const t = wrap && tableData(wrap.dataset.tid);
      if (t) flashCopied(tc, await copyText(tc.dataset.tcopy === 'csv' ? tableCsv(t) : tableMarkdown(t)));
      return;
    }
    const tr = e.target.closest('[data-tspeak]');
    if (tr) {
      const t = tableData(tr.dataset.tspeak);
      if (t) reader.play('table', [{ table: t }], { chunks: tableSentences(t).map((x) => ({ text: x })) });
      return;
    }
    const c = e.target.closest('[data-copy]');
    if (c) {
      const box = c.closest('.code'); const code = box && box.querySelector('code');
      const ok = code ? await copyText(code.textContent) : false;
      c.firstElementChild.textContent = ok ? 'Copied' : 'Failed'; setTimeout(() => { c.firstElementChild.textContent = 'Copy'; }, 1400); return;
    }
    const uf = e.target.closest('[data-ufile]');
    if (uf) { const [mid, ix] = uf.dataset.ufile.split(':'); const um = await db.get('messages', Number(mid)); const f = um && um.fileData && um.fileData[Number(ix)]; if (f) await saveOut(f.name, f.text); return; }
    const t = e.target.closest('[data-tool]');
    if (t) {
      if (t.dataset.tool === 'xout') { const tl = t.closest('.tool'); const pre = tl.querySelector('pre.out'); if (pre) { const on = pre.classList.toggle('open'); t.textContent = on ? 'Collapse' : 'Expand'; const fz = tl.querySelector('.fsz'); if (fz) fz.classList.toggle('hidden', !on); } return; }
      if (t.dataset.tool === 'fs-' || t.dataset.tool === 'fs+' || t.dataset.tool === 'fs0') { setOutFs(t.dataset.tool === 'fs0' ? 11 : outFs() + (t.dataset.tool === 'fs+' ? 1 : -1)); return; }
      if (t.dataset.tool === 'prevfile') {
        const fm = await db.get('messages', Number(t.dataset.id)); if (!fm || !fm.file) return;
        openPreview(fm.file.name, bundleText(fm.fileContent), fm.fileContent); return;
      }
      if (t.dataset.tool === 'getfile' || t.dataset.tool === 'copyfile') {
        const fm = await db.get('messages', Number(t.dataset.id)); if (!fm || !fm.file) return;
        if (t.dataset.tool === 'copyfile') { flashCopied(t, await copyText(fm.fileContent)); return; }
        await saveOut(fm.file.name, fm.fileContent); return;
      }
      if (t.dataset.tool === 'undo') { await undoOne(Number(t.dataset.b)); return; }
      if (t.dataset.tool === 'fixfind') {
        const fm = await db.get('messages', Number(t.dataset.id)); const it = fm && fm.findings && fm.findings.items[Number(t.dataset.i)]; if (!it) return;
        quickSend('Fix this review finding: ' + it.title + (it.path ? ' (' + it.path + (it.line ? ':' + it.line : '') + ')' : '') + '.' + (it.fix ? ' ' + it.fix : '') + ' Make the smallest change and tell me what you changed.'); return;
      }
      decide(t.dataset.id, t.dataset.tool === 'apply' ? 'apply' : t.dataset.tool === 'fix' ? 'fix' : t.dataset.tool === 'always' ? 'always' : t.dataset.tool === 'allweb' ? 'allweb' : 'reject'); return;
    }
    const a = e.target.closest('[data-act]');
    if (a) {
      if (a.dataset.act === 'regen') regenerate();
      else if (a.dataset.act === 'cont') { $$('.controw').forEach((x) => x.remove()); if (!S.running) quickSend('continue'); }
      else if (a.dataset.act === 'showall') { const mm = S.msgCache.get(Number(a.closest('.msg').dataset.id)); if (mm) { mm._showAll = true; renderMsg(mm); } }
      else if (a.dataset.act === 'tts-play') { const mm = S.msgCache.get(Number(a.closest('.msg').dataset.id)); if (mm) playMessage(mm); }
      else if (a.dataset.act === 'tts-pause') reader.pause();
      else if (a.dataset.act === 'tts-resume') reader.resume();
      else if (a.dataset.act === 'tts-stop') reader.stop();
      else if (a.dataset.act === 'more') { const mm = S.msgCache.get(Number(a.closest('.msg').dataset.id)); if (mm) openMsgMenu(a, mm); }
      else if (a.dataset.act === 'report') reportReply(Number(a.closest('.msg').dataset.id));
      else { const el = a.closest('.msg'); const m = await db.get('messages', Number(el.dataset.id)); flashCopied(a, await copyText(m.text || '')); }
    }
  });
  $('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(false); } });
  if (App && App.addListener) Promise.resolve(App.addListener('backButton', () => {
    if (!$('#dialog').classList.contains('hidden')) { $('#dlgNo').click(); return; }
    const mpk = document.querySelector('.mpk-back'); if (mpk) { mpk.remove(); return; } // the model list
    if ($('#rowMenu')) { closeRowMenu(); return; } // a long-press menu on a chat or file row
    if ($('#pv')) { closePreview(); return; }
    if (!$('#setup').classList.contains('hidden') && $('#sCancel')) { $('#sCancel').click(); return; }
    if (!$('#sheet').classList.contains('hidden')) { if (S.edBack && S.edBack()) return; const b = $('#sheetBack'); if (!b.classList.contains('hidden')) b.click(); else closeSheetAsk(); return; }
    if ($('#drawer').classList.contains('open')) { closeDrawer(); return; }
    onBackRoot();
  })).catch(() => {});
}

boot().catch((e) => { document.documentElement.classList.add('ready'); const f = document.getElementById('fatal'); f.style.display = 'block'; f.textContent = 'Startup error: ' + (e && (e.stack || e.message)) + '\nstage=' + window.__stage; });
