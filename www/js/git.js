// Git for a project folder. The working tree lives in the folder you picked (through Android's folder
// access). New repositories keep a real .git folder inside the project, so Termux and other tools see the same
// repository. Older repositories created by earlier versions keep their data inside the app.
import { fs as safFs, httpRaw, secure, subUri, gitNative } from './native.js';
import { kvGet, kvSet } from './db.js';
import { lineDiff, BINARY_EXT } from './tools.js';
import { netText, connText } from './util.js';
import * as D from './diag.js';
import { isSecretPath, protectionOn } from './secrets.js';

const git = () => window.git;
const EMPTY = new Set();
const DIR = '/w';
const ge = (code, msg) => Object.assign(new Error(msg || code), { code });
let lfs = null;
function lightning() {
  if (!lfs) lfs = new window.LightningFS('kdex-git');
  return lfs.promises;
}

// ---------------------------------------------------------------- file system adapter
function makeFs(folder) {
  const uri = folder.uri;
  const L = lightning();
  const cache = new Map(); // path -> { st, t }
  const mk = (isDir, size, mtime, rel) => ({
    type: isDir ? 'dir' : 'file', mode: isDir ? 0o40000 : (rel && (execSets.get(folder.id) || EMPTY).has(rel) ? 0o100755 : 0o100644), size: size || 0, ino: 0, uid: 1, gid: 1, dev: 1,
    mtimeMs: mtime || 0, ctimeMs: mtime || 0, mtime: new Date(mtime || 0), ctime: new Date(mtime || 0),
    isFile: () => !isDir, isDirectory: () => isDir, isSymbolicLink: () => false,
  });
  const mkLink = (size, mtime) => ({ ...mk(false, size, mtime), mode: 0o120000, isFile: () => false, isSymbolicLink: () => true });
  const saf = (p) => (p === DIR ? '' : p.slice(DIR.length + 1)).split('/').filter((x) => x && x !== '.').join('/');
  const isSaf = (p) => p === DIR || p.startsWith(DIR + '/');
  // Android folders cannot hold symlinks. A link is stored as a small file holding its target and remembered here.
  const linkKey = 'symlinks:' + folder.id; let links = null;
  const loadLinks = async () => { if (!links) links = new Set(await kvGet(linkKey, [])); return links; };
  const saveLinks = () => kvSet(linkKey, [...links]);
  const forget = (rel) => { cache.delete(rel); const i = rel.lastIndexOf('/'); cache.delete(i < 0 ? '' : rel.slice(0, i)); };

  const api = {
    async readFile(p, opts) {
      if (!isSaf(p)) return L.readFile(p, opts);
      let data;
      try { data = await safFs.readBytes(uri, saf(p)); } catch (e) { throw ge('ENOENT', 'ENOENT: ' + p); }
      const enc = typeof opts === 'string' ? opts : opts && opts.encoding;
      return enc ? new TextDecoder().decode(data) : data;
    },
    async writeFile(p, data, opts) {
      if (!isSaf(p)) return L.writeFile(p, data, opts);
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      await safFs.writeBytes(uri, saf(p), bytes); forget(saf(p));
    },
    async unlink(p) {
      if (!isSaf(p)) return L.unlink(p);
      try { await safFs.remove(uri, saf(p)); } catch (e) { throw ge('ENOENT', 'ENOENT: ' + p); }
      if (links && links.delete(saf(p))) saveLinks();
      forget(saf(p));
    },
    async readdir(p) {
      if (!isSaf(p)) return L.readdir(p);
      let list;
      try { list = await safFs.list(uri, saf(p)); } catch (e) { throw ge('ENOENT', 'ENOENT: ' + p); }
      const t = Date.now();
      await loadLinks();
      list.forEach((e) => cache.set(e.path, { st: !e.isDir && links.has(e.path) ? mkLink(e.size, e.modified) : mk(e.isDir, e.size, e.modified, e.path), t }));
      return list.map((e) => e.name);
    },
    async mkdir(p, opts) {
      if (!isSaf(p)) return L.mkdir(p, opts);
      await safFs.mkdir(uri, saf(p)); forget(saf(p));
    },
    async rmdir(p) {
      if (!isSaf(p)) return L.rmdir(p);
      await safFs.remove(uri, saf(p)); forget(saf(p));
    },
    async stat(p) {
      if (!isSaf(p)) return L.stat(p);
      const rel = saf(p);
      if (rel === '') return mk(true, 0, 0);
      const c = cache.get(rel);
      if (c && Date.now() - c.t < 15000) return c.st;
      let r;
      try { r = await safFs.stat(uri, rel); } catch (e) { throw ge('ENOENT', 'ENOENT: ' + p); }
      if (!r || !r.exists) throw ge('ENOENT', 'ENOENT: ' + p);
      await loadLinks();
      const st = !r.isDir && links.has(rel) ? mkLink(r.size, r.modified) : mk(r.isDir, r.size, r.modified, rel);
      cache.set(rel, { st, t: Date.now() });
      return st;
    },
    async readlink(p) {
      if (!isSaf(p)) return L.readlink(p);
      if (!(await loadLinks()).has(saf(p))) throw ge('EINVAL', 'not a link: ' + p);
      return new TextDecoder().decode(await safFs.readBytes(uri, saf(p)));
    },
    async symlink(target, p) {
      if (!isSaf(p)) return L.symlink(target, p);
      const rel = saf(p); await loadLinks(); links.add(rel); await saveLinks();
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      if (dir) { try { await safFs.mkdir(uri, dir); } catch (e) { /* exists */ } }
      await safFs.writeBytes(uri, rel, new TextEncoder().encode(String(target))); forget(rel);
    },
    async chmod() { /* not needed */ },
  };
  api.lstat = api.stat;
  return { promises: api };
}

// ---------------------------------------------------------------- http client
const makeHttp = (outer) => ({
  async request({ url, method, headers, body, signal }) {
    signal = outer || signal;
    let payload = null;
    if (body) {
      const parts = []; let n = 0;
      for await (const c of body) { parts.push(c); n += c.length; }
      payload = new Uint8Array(n); let o = 0;
      parts.forEach((c) => { payload.set(c, o); o += c.length; });
    }
    const r = await httpRaw({ url, method: method || 'GET', headers: headers || {}, body: payload, signal });
    return { url, method, statusCode: r.status, statusMessage: String(r.status), headers: r.headers, body: r.chunks };
  },
});
const http = makeHttp(null);

// ---------------------------------------------------------------- settings, tokens
export async function getGitSettings() { return { name: '', email: '', ...(await kvGet('git', {})) }; }
export async function saveGitSettings(p) { const v = { ...(await getGitSettings()), ...p }; await kvSet('git', v); return v; }
const hostOf = (url) => { try { return new URL(url).host; } catch (e) { return ''; } };
export const tokenKey = (host) => 'git-token:' + host;
export async function saveToken(host, token) { if (token) await secure.set(tokenKey(host), token); else await secure.remove(tokenKey(host)); }
export async function getToken(host) { return secure.get(tokenKey(host)); }
export async function listTokenHosts() { return kvGet('git-hosts', []); }
export async function rememberHost(host) { const l = await listTokenHosts(); if (!l.includes(host)) { l.push(host); await kvSet('git-hosts', l); } }
export async function forgetHost(host) { await saveToken(host, null); await kvSet('git-hosts', (await listTokenHosts()).filter((h) => h !== host)); }
function userFor(host) { return /gitlab/.test(host) ? 'oauth2' : /bitbucket/.test(host) ? 'x-token-auth' : 'git'; }
function authFor(token) {
  return (url) => { const h = hostOf(url); return token ? { username: userFor(h), password: token } : undefined; };
}
const blankId = (v) => !v || /^root(@localhost)?$/i.test(String(v).trim());
/** The author set for this repository only (kept in its own Git config), or null. */
export async function repoAuthor(folder) {
  const name = (await cfg(folder, 'user.name')).trim(); const email = (await cfg(folder, 'user.email')).trim();
  return !blankId(name) && !blankId(email) ? { name, email } : null;
}
/** Who the next commit is made as: this repository's own author, else the default one. source is 'repo', 'default' or 'none'. */
export async function effectiveAuthor(folder) {
  const own = folder ? await repoAuthor(folder) : null;
  if (own) return { ...own, source: 'repo' };
  const s = await getGitSettings();
  if (!blankId(s.name) && !blankId(s.email)) return { name: s.name, email: s.email, source: 'default' };
  return { name: '', email: '', source: 'none' };
}
export async function setRepoAuthor(folder, name, email) {
  const c = ctx(folder);
  await git().setConfig({ ...c, path: 'user.name', value: name });
  await git().setConfig({ ...c, path: 'user.email', value: email });
}
export async function clearRepoAuthor(folder) {
  const c = ctx(folder);
  await git().setConfig({ ...c, path: 'user.name', value: undefined });
  await git().setConfig({ ...c, path: 'user.email', value: undefined });
}
async function author(folder) {
  const a = await effectiveAuthor(folder);
  if (a.source === 'none') throw new Error('Set your Git name and email first (Git > Identity).');
  return { name: a.name, email: a.email };
}

// ---------------------------------------------------------------- context
const modes = new Map(); // folder id -> 'native' (.git inside the project) | 'app' (kept inside the app)
const execSets = new Map(); // folder id -> Set of paths that are executable in HEAD (Android folders do not carry the executable bit)
const caches = new Map(); // folder id -> isomorphic-git object cache (packfiles are read once, not on every call)
/** Forget cached Git objects, for example after Termux ran git in the same folder. */
export function resetGitCache(folder) { if (folder) { caches.delete(folder.id); execSets.delete(folder.id); } else { caches.clear(); execSets.clear(); } }
const ctx = (folder) => {
  if (!caches.has(folder.id)) caches.set(folder.id, {});
  return { fs: makeFs(folder), dir: DIR, cache: caches.get(folder.id), gitdir: modes.get(folder.id) === 'native' ? DIR + '/.git' : '/g-' + folder.id };
};
/** True when the folder is a Git repository. Detects a .git folder made by Termux or any other tool. */
export async function isRepo(folder) {
  try { const st = await safFs.stat(folder.uri, '.git/HEAD'); if (st && st.exists) { modes.set(folder.id, 'native'); return true; } } catch (e) { /* no .git */ }
  try { await lightning().stat('/g-' + folder.id + '/HEAD'); modes.set(folder.id, 'app'); return true; } catch (e) { /* none */ }
  modes.delete(folder.id); return false;
}
const gitdirExists = isRepo;

async function remoteUrl(folder) {
  try { return await git().getConfig({ ...ctx(folder), path: 'remote.origin.url' }); } catch (e) { return null; }
}
async function tokenFor(folder, url) {
  return getToken(hostOf(url || (await remoteUrl(folder)) || ''));
}
const isGithubHost = (h) => { h = String(h || '').toLowerCase(); return !h || h === 'github.com' || h.endsWith('.github.com'); };
/** What token to make, for the host the failing request went to. "create" = making a repository, otherwise clone, push, pull, fetch. */
export function tokenHelp(host, action) {
  const add = 'Add one in Settings > Git > Identity and access tokens. ';
  const h = String(host || '').toLowerCase(); const create = action === 'create';
  if (isGithubHost(h)) return add + (create ? 'On GitHub use a classic token with the "repo" scope, or a fine-grained token with Administration: Read and write and Contents: Read and write.' : 'On GitHub use a classic token with the "repo" scope, or a fine-grained token with Contents: Read and write.');
  if (/gitlab/.test(h)) return add + 'On ' + h + ' use a token with the ' + (create ? '"api" scope (it is needed to create projects)' : '"write_repository" scope (or "read_repository" to only clone and pull)') + '.';
  return add + 'On ' + h + ' use a token from that site that can read and write repositories.';
}
/** Turns Git and network failures into a message that says what is wrong and what to do. */
/** Collects the lines a Git server prints while pushing ("remote: ..."), which hold the real reason for a refusal. */
function collect() {
  const lines = [];
  return { lines, onMessage: (m) => { String(m == null ? '' : m).split(/\r?\n/).forEach((l) => { l = l.replace(/^remote:\s?/, '').trim(); if (l) lines.push(l); }); } };
}
/** Turns a server refusal (GitHub rule violations, secret scanning, protected branch) into plain steps. */
export function explainRefusal(m, lines) {
  const text = lines.join('\n');
  const url = (text.match(/https?:\/\/\S+/g) || []).find((u) => /unblock|secret-scanning|rules|settings/.test(u)) || (text.match(/https?:\/\/\S+/) || [])[0] || '';
  if (/push cannot contain secrets|secret.?scanning|push protection/i.test(text + m)) {
    const kind = (/——+\s*(.+?)\s*——+/.exec(text) || [])[1] || 'a secret (key or token)';
    const where = [...text.matchAll(/path:\s*(\S+)/g)].map((x) => x[1]).slice(0, 4).join(', ');
    return 'GitHub blocked the push: it found ' + kind + ' inside a commit' + (where ? ' (' + where + ')' : '') + '. Remove it from the file, then fix the commit with Undo last commit and commit again. If it is only a test or fake value, you can allow it once with the link GitHub gives' + (url ? ': ' + url : '.');
  }
  if (/pull request|status check|signed|verified signature|merge queue|rulesets?|protected (branch|ref)|cannot update this protected|GH013|GH006|rule violations?/i.test(text + m)) {
    const why = lines.filter((l) => /^-|must|require|cannot|blocked|declined/i.test(l)).slice(0, 4).join(' ');
    return 'The repository rules blocked this push' + (why ? ': ' + why.slice(0, 260) : ' (for example: changes must go through a pull request, checks must pass, or commits must be signed)') + '. Push to another branch (Branches > New branch from here, then Push) and open a pull request on the website.' + (url ? ' Details: ' + url : '');
  }
  return '';
}
function nice(e, { host = '', hasToken = false, action = '', remote = [], branch = '' } = {}) {
  let m = String((e && e.message) || e);
  if (action === 'clone' && branch && /could not find|not found in upstream|remote (branch|ref)|couldn.t find remote ref|NotFoundError/i.test(m) && !/repository not found/i.test(m)) return new Error('Branch \'' + branch + '\' was not found in this repository. Check the name, or leave the branch empty to use the default.');
  if (!/aborted|cancel/i.test(m)) { try { D.log('git', (action || 'git') + (host ? ' ' + host : '') + ': ' + m.slice(0, 600)); } catch (x) { /* log is optional */ } }
  const refusal = explainRefusal(m, remote);
  if (refusal) return new Error(refusal);
  if (netText(e) || netText(m)) return new Error('No connection' + (host ? ' to ' + host : '') + '. Check your internet and try again.');
  { const ct = connText(m, host ? 'https://' + host : ''); if (ct) return new Error(ct); }
  const sub = e && Array.isArray(e.errors) ? e.errors.map((x) => String((x && x.message) || x)).join('; ') : '';
  if (sub) m = sub;
  const status = (e && e.data && e.data.statusCode) || (/\b(401|403|404|429|5\d\d)\b/.exec(m) || [])[1];
  const st = Number(status) || (/not authorized|authentication is required|authentication not supported/i.test(m) ? 401 : /forbidden|not permitted|access denied|not allowed to push/i.test(m) ? 403 : 0);
  const where = host ? ' on ' + host : ''; const TOKEN_HELP = tokenHelp(host, action);
  if (/aborted|cancel/i.test(m)) return new Error('Cancelled.');
  if (st === 401 || /Authentication|HTTP Error: 401|could not read Username|not authorized|CredentialsProvider/i.test(m)) {
    return new Error(hasToken ? 'The token was rejected' + where + ': it is wrong, expired or revoked. Make a new token and save it. ' + TOKEN_HELP
      : 'This needs an access token' + where + ' (the repository is private or the action needs login). ' + TOKEN_HELP);
  }
  if (st === 403) {
    return new Error(hasToken ? 'Access denied' + where + '. The token has no permission for this' + (action === 'push' ? ' (it cannot write; ' + (isGithubHost(host) ? 'give it the "repo" scope or Contents: Read and write' : /gitlab/i.test(host) ? 'give it the "write_repository" scope' : 'give it write access to repositories') + ')' : ' repository') + ', or the branch is protected. If the repository belongs to an organization, authorize the token for it.'
      : 'Access denied' + where + '. ' + TOKEN_HELP);
  }
  if (st === 404) return new Error('Repository not found' + where + '. Check the URL. If it is private, save a token that can see it. ' + TOKEN_HELP);
  if (st === 429) return new Error('Too many requests' + where + '. Wait a minute and try again.');
  if (st >= 500) return new Error('The server' + where + ' had a problem (HTTP ' + st + '). Try again later.');
  if (/exceeds.*file size limit|GH001|large files detected|too large/i.test(m)) return new Error('Push refused: a file is larger than the host allows (GitHub: 100 MB). Remove it from the commit or use Git LFS on a computer. ' + m.slice(0, 200));
  if (/protected branch|GH006|pre-receive hook declined|hook declined/i.test(m)) return new Error('Push refused by the server: the branch is protected or a rule blocked it. Push to another branch and open a pull request. ' + m.slice(0, 200));
  if (/Failed to fetch|NetworkError|network (is )?(unreachable|error)|ENOTFOUND|ETIMEDOUT|timed? ?out|offline|Load failed|UnknownHost|SocketTimeout|connect timed out|Unable to resolve|Software caused connection abort/i.test(m)) return new Error('No connection to ' + (host || 'the server') + '. Check the internet and try again.');
  if (/ENOSPC|quota|no space/i.test(m)) return new Error('The phone is out of storage space.');
  if (/permission|EACCES|SecurityException/i.test(m)) return new Error('Android denied access to the folder. Open the folder again from the folder chip to grant access.');
  if (/TransportException|JGitInternalException|SSLHandshake|SSLException|SSLPeer|CertPath|cannot open git-/i.test(m)) {
    const why = m.replace(/^\w*Exception:\s*/, '').replace(/\s*\|\s*caused by /g, ' / ').slice(0, 240);
    return new Error('Git could not finish' + (host ? ' with ' + host : '') + '. ' + why);
  }
  return e instanceof Error && !sub ? e : new Error(m);
}
/** The saved token for a remote. A missing token is reported by nice() when the server answers 401 or 403. */
async function needToken(url) { const host = hostOf(url); return { host, token: await getToken(host) }; }

// ---------------------------------------------------------------- native Git (JGit), used when the folder has direct file access
let nativeDisabled = false;
const fin = (msg) => { const e = new Error(msg); e.final = true; return e; };
/** Returns the native result, or undefined when native Git cannot be used here (the JavaScript Git then does the work). */
async function viaNative(folder, op, args, opts) {
  if (nativeDisabled || modes.get(folder.id) === 'app') return undefined;
  try { return await gitNative(folder.uri, op, args, opts); }
  catch (e) {
    const m = String((e && e.message) || e);
    if (/native-git-unavailable/.test(m)) { if (!/direct file access is off/.test(m)) nativeDisabled = true; return undefined; }
    throw e;
  }
}

// ---------------------------------------------------------------- operations
export async function clone(folder, url, { token, depth = 1, branch, onProgress, signal } = {}) {
  branch = String(branch || '').trim().replace(/^refs\/heads\//, '');
  const host = hostOf(url);
  if (!host) throw new Error('Enter a valid https:// repository URL.');
  const entries = await safFs.list(folder.uri, '');
  if (entries.length) throw new Error('The folder is not empty. Pick an empty folder to clone into.');
  if (token) { await saveToken(host, token); await rememberHost(host); }
  const t = token || await getToken(host);
  modes.set(folder.id, 'native');
  try {
    if (!depth) {
      const nat = await viaNative(folder, 'clone', { url, token: t || '', user: userFor(host), branch: branch || '' }, { onProgress, signal });
      if (nat) { resetGitCache(folder); return; }
    }
    await git().clone({
      ...ctx(folder), http: makeHttp(signal), url, singleBranch: true, ...(depth ? { depth } : {}), ...(branch ? { ref: branch } : {}),
      onAuth: authFor(t), onProgress: (p) => onProgress && onProgress(p),
    });
  } catch (e) {
    try { await safFs.remove(folder.uri, '.git'); } catch (x) { /* ignore */ }
    modes.delete(folder.id); resetGitCache(folder);
    throw nice(e, { host, hasToken: !!t, action: 'clone', branch });
  }
}
/** Clone into a new sub-folder named after the repository. Returns the new project folder. */
export async function cloneInto(parent, url, opts = {}) {
  const raw = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const base = slug(opts.name || raw.split('/').pop() || 'repo') || 'repo';
  let name = base; let n = 2;
  const exists = async (nm) => { try { const st = await safFs.stat(parent.uri, nm); return !!(st && st.exists); } catch (e) { return false; } };
  while (await exists(name)) { name = base + '-' + n; n++; if (n > 50) throw new Error('Too many folders named ' + base + '.'); }
  await safFs.mkdir(parent.uri, name);
  const folder = { id: opts.id || Math.random().toString(36).slice(2, 10), name, uri: subUri(parent.uri, name) };
  try { await clone(folder, url, opts); }
  catch (e) { try { await safFs.remove(parent.uri, name); } catch (x) { /* ignore */ } throw e; }
  return folder;
}
export async function init(folder, url, branch = 'main') {
  modes.set(folder.id, 'native');
  await git().init({ ...ctx(folder), defaultBranch: branch });
  if (url) await git().addRemote({ ...ctx(folder), remote: 'origin', url, force: true });
}
export async function setRemote(folder, url) { await git().addRemote({ ...ctx(folder), remote: 'origin', url, force: true }); }
export async function currentBranch(folder) {
  try { return (await git().currentBranch({ ...ctx(folder), fullname: false })) || 'HEAD (detached)'; } catch (e) { return null; }
}
export async function branches(folder) { return git().listBranches({ ...ctx(folder) }); }

/** Working-tree changes: [{ path, kind: 'new'|'modified'|'deleted' }] */
export async function status(folder) {
  const nat = await viaNative(folder, 'status', {});
  if (nat) return nat.changes.map((c) => ({ path: c.path, kind: c.kind })).sort((a, b) => a.path.localeCompare(b.path));
  const rows = await git().statusMatrix({ ...ctx(folder) });
  const out = [];
  for (const [path, head, work, stage] of rows) {
    if (head === 1 && work === 1 && stage === 1) continue;
    if (head === 0 && work === 0) continue;
    out.push({ path, kind: head === 0 ? 'new' : work === 0 ? 'deleted' : 'modified' });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function headBlob(folder, path) {
  try {
    const oid = await git().resolveRef({ ...ctx(folder), ref: 'HEAD' });
    const { blob } = await git().readBlob({ ...ctx(folder), oid, filepath: path });
    return blob;
  } catch (e) { return null; }
}
const looksBinary = (b) => { if (!b) return false; const n = Math.min(b.length, 8000); for (let i = 0; i < n; i++) if (b[i] === 0) return true; return false; };
async function headText(folder, path) {
  const b = await headBlob(folder, path);
  return b ? new TextDecoder().decode(b) : null;
}
export async function diffFile(folder, path) {
  if (isSecretPath(path) && await protectionOn()) return { lines: [{ t: 'ctx', text: 'Protected file: contents are hidden.' }], added: 0, removed: 0, more: 0 };
  const before = await headText(folder, path);
  let after = null;
  try { const r = await safFs.readText(folder.uri, path, 1048576); after = r.binary ? null : r.text; } catch (e) { after = null; }
  return lineDiff(before == null ? '' : before, after == null ? '' : after);
}
/** The text of a file in the last commit and now, for the diff screen. Binary files only report sizes. */
export async function diffTexts(folder, path) {
  if (isSecretPath(path) && await protectionOn()) return { hidden: true };
  const blob = await headBlob(folder, path);
  const beforeSize = blob ? blob.length : 0;
  let st = null; try { st = await safFs.stat(folder.uri, path); } catch (e) { st = null; }
  const exists = !!(st && st.exists !== false);
  const size = exists ? (st.size || 0) : 0;
  const isNew = !blob; const deleted = !exists && !!blob;
  const binExt = BINARY_EXT.test(path);
  let binary = binExt || looksBinary(blob);
  let after = '';
  if (!binary && exists) {
    try { const r = await safFs.readText(folder.uri, path, 1048576); if (r.binary) binary = true; else after = r.text; } catch (e) { after = ''; }
  }
  if (binary) return { binary: true, size, beforeSize, isNew, deleted, before: '', after: '' };
  return { before: blob ? new TextDecoder().decode(blob) : '', after, binary: false, size, beforeSize, isNew, deleted };
}
export async function discard(folder, path) {
  const before = await headBlob(folder, path);
  if (!before) { await safFs.remove(folder.uri, path); return; }
  await safFs.writeBytes(folder.uri, path, before); // exact bytes, so images and archives are restored intact
}

/** Remember which files are executable in HEAD so editing them does not silently drop the executable bit. */
async function loadExecs(folder) {
  if (execSets.has(folder.id)) return;
  const set = new Set();
  try {
    const c = ctx(folder);
    await git().resolveRef({ ...c, ref: 'HEAD' });
    const found = await git().walk({ ...c, trees: [git().TREE({ ref: 'HEAD' })], map: async (fp, [e]) => ((e && fp !== '.' && (await e.type()) === 'blob' && (await e.mode()) === 0o100755) ? fp : undefined) });
    (function flat(x) { if (Array.isArray(x)) x.forEach(flat); else if (typeof x === 'string') set.add(x); })(found);
  } catch (e) { /* no commits yet */ }
  execSets.set(folder.id, set);
}
// ---------------------------------------------------------------- secret scan before commit
const SECRET_PATTERNS = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{16,}\b/],
  ['Private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----(?:\\r|\\n)+[A-Za-z0-9+\/=]{16,}/], // a real key has its text right after the header; a hint like '-----BEGIN ... KEY-----' in a form is not one
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe live key', /\b[sr]k_live_[0-9A-Za-z]{16,}\b/],
  ['Slack token', /\bxox[abprs]-[0-9A-Za-z-]{20,}\b/],
  ['API key', /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{32,}\b/],
  ['Password in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]{4,}@[^/\s]+/i],
];
/** Looks for keys and tokens in the files about to be committed. Returns [{ path, kind, line }]; the secret itself is never returned. */
export async function scanSecrets(folder, changes) {
  const out = [];
  const all = changes.filter((c) => c.kind !== 'deleted');
  const list = all.slice(0, 300);
  out.skipped = Math.max(0, all.length - list.length);
  for (const c of list) {
    try {
      const r = await safFs.readText(folder.uri, c.path, 400000);
      if (!r || r.binary || typeof r.text !== 'string') continue;
      const lines = r.text.split('\n');
      for (let i = 0; i < lines.length && out.length < 60; i++) {
        let l = lines[i]; if (l.length > 4000) continue;
        if (/PRIVATE KEY-----\s*$/.test(l) && i + 1 < lines.length) l = l.trimEnd() + '\\n' + lines[i + 1].slice(0, 200).trim(); // header alone on its line: look at the next line
        const hit = SECRET_PATTERNS.find(([, re]) => re.test(l));
        if (hit) { out.push({ path: c.path, kind: hit[0], line: i + 1 }); break; }
      }
    } catch (e) { /* unreadable files are skipped */ }
  }
  return out;
}
/** Files the user chose to commit even though their name looks secret. Kept per folder; this never lets the AI read them. */
export async function allowedSecrets(folder) { const m = await kvGet('secretAllow', {}); return new Set((m && m[folder.id]) || []); }
export async function allowSecrets(folder, paths) { const m = await kvGet('secretAllow', {}) || {}; m[folder.id] = [...new Set([...(m[folder.id] || []), ...paths])]; await kvSet('secretAllow', m); }
/** The new files in `changes` that are held back because their name looks secret and the user has not allowed them. */
export async function blockedSecrets(folder, changes) {
  if (!(await protectionOn())) return [];
  const ok = await allowedSecrets(folder);
  return changes.filter((x) => x.kind === 'new' && isSecretPath(x.path) && !ok.has(x.path)).map((x) => x.path);
}
export async function commit(folder, message, paths, known) {
  await loadExecs(folder);
  const c = ctx(folder); const au = await author(folder);
  if (!message || !message.trim()) throw new Error('Write a commit message.');
  const ch = known || await status(folder); // the screen already scanned; do not read every file again
  const prot = await protectionOn();
  let list = paths ? ch.filter((x) => paths.includes(x.path)) : ch;
  // New secret files are never added to a commit by accident (they would be published on push).
  const okSecrets = await allowedSecrets(folder);
  const skipped = prot ? list.filter((x) => x.kind === 'new' && isSecretPath(x.path) && !okSecrets.has(x.path)).map((x) => x.path) : [];
  if (skipped.length) list = list.filter((x) => !skipped.includes(x.path));
  if (!list.length) throw new Error(skipped.length ? 'Only secret files changed (' + skipped.join(', ') + '). They are never committed automatically. Add them to .gitignore.' : 'Nothing to commit.');
  const nat = await viaNative(folder, 'commit', { message: message.trim(), name: au.name, email: au.email, adds: list.filter((f) => f.kind !== 'deleted').map((f) => f.path).join('\n'), removes: list.filter((f) => f.kind === 'deleted').map((f) => f.path).join('\n') });
  if (nat) { resetGitCache(folder); return { oid: nat.oid, count: list.length, skipped }; }
  for (const f of list) if (f.kind === 'deleted') await git().remove({ ...c, filepath: f.path });
  const adds = list.filter((f) => f.kind !== 'deleted').map((f) => f.path);
  if (adds.length) await git().add({ ...c, filepath: adds, parallel: true }); // one index write for all files
  const oid = await git().commit({ ...c, message: message.trim(), author: au });
  execSets.delete(folder.id);
  return { oid, count: list.length, skipped };
}
export async function push(folder, { force = false, onProgress, signal } = {}) {
  const c = ctx(folder);
  const url = await remoteUrl(folder);
  if (!url) throw new Error('No remote set. Add a remote URL in Git > Remote.');
  const { host, token } = await needToken(url);
  const branch = await currentBranch(folder);
  if (!branch || /detached/.test(branch)) throw new Error('HEAD is detached, so there is no branch to push. Switch to a branch in the Branches tab first.');
  const mc = collect();
  try {
    const nat = await viaNative(folder, 'push', { token: token || '', user: userFor(host), branch, force: force ? '1' : '0' }, { onProgress, signal });
    if (nat) {
      resetGitCache(folder);
      if (!nat.ok) {
        const lines = (nat.messages || []).map((l) => String(l).replace(/^remote:\s*/, ''));
        if (/NONFASTFORWARD|REMOTE_CHANGED/.test(nat.status)) throw fin('Push rejected: the remote has newer commits. Pull first.');
        const why = explainRefusal(nat.detail || nat.status, lines);
        if (why) throw fin(why);
        throw fin('Push was rejected' + (nat.detail ? ': ' + nat.detail : '') + (lines.length ? '. ' + lines.slice(0, 4).join(' ') : '.'));
      }
      return nat;
    }
    const r = await git().push({ ...c, http: makeHttp(signal), remote: 'origin', ref: branch, remoteRef: branch, force, onAuth: authFor(token), onProgress: (p) => onProgress && onProgress(p), onMessage: mc.onMessage });
    if (r && r.ok === false) {
      const refErr = r.refs && Object.values(r.refs).map((x) => x && x.error).filter(Boolean).join('; ');
      throw new Error(refErr || r.error || 'Push was rejected.');
    }
    return r;
  } catch (e) {
    if (e && e.final) throw e;
    if (/not a simple fast-forward|non-fast-forward|fetch first|stale info/i.test(String(e.message))) throw new Error('Push rejected: the remote has newer commits. Pull first.');
    throw nice(e, { host, hasToken: !!token, action: 'push', remote: mc.lines });
  }
}
export async function pull(folder, { onProgress, signal } = {}) {
  const c = ctx(folder); const au = await author(folder);
  const url = await remoteUrl(folder);
  if (!url) throw new Error('No remote set. Add a remote URL in Git > Remote.');
  const branch = await currentBranch(folder);
  if (!branch || /detached/.test(branch)) throw new Error('HEAD is detached, so there is no branch to pull into. Switch to a branch in the Branches tab first.');
  try {
    const nat = await viaNative(folder, 'pull', { token: (await tokenFor(folder, url)) || '', user: userFor(hostOf(url)), name: au.name, email: au.email }, { onProgress, signal });
    if (nat) {
      resetGitCache(folder);
      if (!nat.ok) {
        if (/CONFLICTING/.test(nat.status) || (nat.conflicts && nat.conflicts.length)) throw fin('Merge conflict' + (nat.conflicts && nat.conflicts.length ? ' in ' + nat.conflicts.slice(0, 4).join(', ') : '') + '. Ask the agent to fix the conflicting files, or discard your local change and pull again.');
        throw fin('Local changes would be overwritten. Commit or discard them first.');
      }
      return;
    }
    await git().pull({ ...c, http: makeHttp(signal), remote: 'origin', ref: branch, singleBranch: true, author: au, committer: au, onAuth: authFor(await tokenFor(folder, url)), onProgress: (p) => onProgress && onProgress(p) });
  } catch (e) {
    if (e && e.final) throw e;
    const n = (e && e.code) || '';
    if (/MergeConflict|MergeNotSupported/i.test(n) || /conflict/i.test(String(e.message))) throw new Error('Merge conflict. Resolve it by asking the agent to fix the conflicting files, or discard your local change and pull again.');
    if (/CheckoutConflict/i.test(n)) throw new Error('Local changes would be overwritten. Commit or discard them first.');
    throw nice(e, { host: hostOf(url), hasToken: !!(await tokenFor(folder, url)), action: 'pull' });
  }
}
export async function checkout(folder, ref) { await git().checkout({ ...ctx(folder), ref }); }
export async function createBranch(folder, name) {
  await git().branch({ ...ctx(folder), ref: name, checkout: true });
}
export async function log(folder, depth = 25) {
  try {
    const nat = await viaNative(folder, 'log', { max: String(depth) });
    if (nat) return nat.commits.map((c) => ({ oid: c.oid, commit: { message: c.message, author: { name: c.name, email: c.email, timestamp: c.time } } }));
    return await git().log({ ...ctx(folder), depth });
  } catch (e) { return []; }
}
export async function remove(folder) {
  if (modes.get(folder.id) === 'native') { await safFs.remove(folder.uri, '.git'); modes.delete(folder.id); return; }
  const id = '/g-' + folder.id;
  const L = lightning();
  const rm = async (p) => {
    let names = []; try { names = await L.readdir(p); } catch (e) { return; }
    for (const n of names) { const q = p + '/' + n; const st = await L.stat(q); if (st.isDirectory()) await rm(q); else await L.unlink(q); }
    await L.rmdir(p);
  };
  await rm(id);
}

// ---------------------------------------------------------------- more operations
export async function remoteInfo(folder) {
  const url = await remoteUrl(folder);
  if (!url) return null;
  let host = hostOf(url); let path = '';
  try { path = new URL(url).pathname.replace(/^\/|\.git$/g, ''); } catch (e) { /* ignore */ }
  return { url, host, path };
}
export async function fetchRemote(folder, { onProgress, signal } = {}) {
  const url = await remoteUrl(folder);
  if (!url) throw new Error('No remote set. Add one in the Remote tab.');
  const branch = await currentBranch(folder);
  try {
    const nat = await viaNative(folder, 'fetch', { token: (await tokenFor(folder, url)) || '', user: userFor(hostOf(url)) }, { onProgress, signal });
    if (nat) { resetGitCache(folder); return; }
    await git().fetch({ ...ctx(folder), http: makeHttp(signal), remote: 'origin', ref: branch, singleBranch: true, tags: false, onAuth: authFor(await tokenFor(folder, url)), onProgress: (p) => onProgress && onProgress(p) });
  } catch (e) { throw nice(e, { host: hostOf(url), hasToken: !!(await tokenFor(folder, url)), action: 'fetch' }); }
}
/** { ahead, behind } against origin/<branch> as of the last fetch, or null when unknown. */
export async function aheadBehind(folder) {
  try {
    const c = ctx(folder); const b = await currentBranch(folder);
    const local = await git().resolveRef({ ...c, ref: 'refs/heads/' + b });
    let remote; try { remote = await git().resolveRef({ ...c, ref: 'refs/remotes/origin/' + b }); } catch (e) { return { ahead: null, behind: 0, noRemoteBranch: true }; }
    if (local === remote) return { ahead: 0, behind: 0 };
    const walk = async (tip) => new Set((await git().log({ ...c, ref: tip, depth: 200 })).map((x) => x.oid));
    const L = await walk(local); const R = await walk(remote);
    return { ahead: [...L].filter((x) => !R.has(x)).length, behind: [...R].filter((x) => !L.has(x)).length };
  } catch (e) { return null; }
}
export async function deleteBranch(folder, name) {
  if (name === (await currentBranch(folder))) throw new Error('Switch to another branch before deleting this one.');
  await git().deleteBranch({ ...ctx(folder), ref: name });
}
export async function mergeBranch(folder, theirs) {
  const au = await author(folder); const c = ctx(folder);
  const ours = await currentBranch(folder);
  if (ours === theirs) throw new Error('Pick a different branch to merge.');
  try { return await git().merge({ ...c, ours, theirs, author: au, committer: au, abortOnConflict: true }); }
  catch (e) {
    if (/Conflict/i.test((e && e.code) || '') || /conflict/i.test(String(e.message))) throw new Error('Merge conflict. Nothing was changed. Merge on a computer, or ask the agent to align the branches first.');
    throw e;
  }
}
/** Undo the last commit but keep all its changes in the working tree. */
export async function undoLastCommit(folder) {
  const c = ctx(folder); const b = await currentBranch(folder);
  const oid = await git().resolveRef({ ...c, ref: 'HEAD' });
  const { commit } = await git().readCommit({ ...c, oid });
  if (!commit.parent.length) throw new Error('This is the first commit, there is nothing before it.');
  await git().writeRef({ ...c, ref: 'refs/heads/' + b, value: commit.parent[0], force: true });
  return oid;
}
// Replace the whole history with one commit of the current files, then force push it.
export async function freshHistory(folder, message, { onProgress, signal, step = () => {} } = {}) {
  const url = await remoteUrl(folder);
  if (!url) throw new Error('No remote set. Add a remote URL in Git > Remote first.');
  const { token } = await needToken(url);
  if (!token) throw new Error('No token for ' + hostOf(url) + '. Add one in Identity and tokens first.');
  let branch = await currentBranch(folder);
  if (!branch || /detached/.test(branch)) branch = 'main';
  step('Checking the remote');
  try { await fetchRemote(folder, { signal }); } // proves the network and the token work before anything is deleted
  catch (e) { if (netText(e) || /auth|token|401|403|permission|denied/i.test(String((e && e.message) || e))) throw new Error('Could not reach the remote, so nothing was changed. ' + ((e && e.message) || e)); }
  step('Removing old history');
  await remove(folder); resetGitCache(folder);
  step('Saving files');
  await init(folder, url, branch);
  resetGitCache(folder);
  await commit(folder, message || 'Initial commit');
  step('Uploading');
  try { return await push(folder, { force: true, onProgress, signal }); }
  catch (e) { throw new Error(((e && e.message) || String(e)) + ' The remote still has its old history. Local commits that were never pushed are gone; Try Start fresh history again, or clone the remote to get its old history.'); }
}
export async function discardAll(folder) {
  const ch = await status(folder);
  for (const f of ch) await discard(folder, f.path);
  return ch.length;
}

// ---------------------------------------------------------------- create a new repository on GitHub or GitLab
const slug = (s) => String(s || '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
export const repoSlug = slug;
async function jsonRequest(url, method, headers, payload) {
  const r = await httpRaw({ url, method, headers: { 'content-type': 'application/json', 'user-agent': 'K1', ...headers }, body: JSON.stringify(payload) });
  let text = ''; const dec = new TextDecoder();
  for await (const c of r.chunks) text += dec.decode(c, { stream: true });
  let j = {}; try { j = JSON.parse(text); } catch (e) { /* not json */ }
  return { status: r.status, json: j, text };
}
export async function createRemoteRepo({ provider, host, token, name, isPrivate, description }) {
  if (!token) throw new Error('A token is needed to create a repository. Add one in Identity and tokens.');
  const n = slug(name); if (!n) throw new Error('Enter a repository name.');
  let override = ''; try { override = localStorage.getItem('k1ApiBase') || localStorage.getItem('kdexApiBase') || ''; } catch (e) { /* ignore */ }
  let res;
  if (provider === 'gitlab') {
    const base = override || 'https://' + (host || 'gitlab.com');
    res = await jsonRequest(base + '/api/v4/projects', 'POST', { 'PRIVATE-TOKEN': token }, { name: n, path: n, visibility: isPrivate ? 'private' : 'public', description: description || '' });
    if (res.status === 201 || res.status === 200) return { cloneUrl: res.json.http_url_to_repo, webUrl: res.json.web_url, host: hostOf(res.json.http_url_to_repo) };
  } else {
    const base = override || 'https://api.github.com';
    res = await jsonRequest(base + '/user/repos', 'POST', { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json' }, { name: n, private: !!isPrivate, description: description || '', auto_init: false });
    if (res.status === 201 || res.status === 200) return { cloneUrl: res.json.clone_url, webUrl: res.json.html_url, host: hostOf(res.json.clone_url) };
  }
  const who = provider === 'gitlab' ? 'GitLab' + (host && host !== 'gitlab.com' ? ' (' + host + ')' : '') : 'GitHub';
  const need = provider === 'gitlab' ? 'the "api" scope' : 'the "repo" scope (classic token) or Administration: Read and write (fine-grained token)';
  const jm = res.json && res.json.message; // GitLab answers with a string or { field: [problems] }
  const why = String(typeof jm === 'string' ? jm : jm && typeof jm === 'object' ? Object.keys(jm).map((k) => k + ' ' + [].concat(jm[k]).join(', ')).join('; ') : '').slice(0, 160);
  if (res.status === 401) throw new Error(who + ' did not accept the token: it is wrong, expired or revoked. Make a new token with ' + need + ' and save it.');
  if (res.status === 403) throw new Error(who + ' refused: this token cannot create repositories. It needs ' + need + '.' + (why ? ' (' + why + ')' : ''));
  if (res.status === 422 || res.status === 400) throw new Error('Could not create it on ' + who + '. A repository named "' + n + '" may already exist' + (why ? ' (' + why + ')' : '') + '.');
  throw new Error('Could not create the repository on ' + who + ' (HTTP ' + res.status + ').');
}

/** New project flow: init if needed, first commit, create the remote repo, push. */
export async function publishNew(folder, opts, step = () => {}) {
  const host = opts.provider === 'gitlab' ? (opts.host || 'gitlab.com') : 'github.com';
  if (opts.token) { await saveToken(host, opts.token); await rememberHost(host); }
  const token = opts.token || await getToken(host);
  if (!(await gitdirExists(folder))) { step('Preparing repository'); await init(folder); }
  let hasCommit = true; try { await git().resolveRef({ ...ctx(folder), ref: 'HEAD' }); } catch (e) { hasCommit = false; }
  if (!hasCommit || (await status(folder)).length) { step('Saving files'); await commit(folder, opts.message || (hasCommit ? 'Update' : 'Initial commit')); }
  step('Creating repository');
  const r = await createRemoteRepo({ provider: opts.provider, host, token, name: opts.name, isPrivate: opts.isPrivate, description: opts.description });
  await git().addRemote({ ...ctx(folder), remote: 'origin', url: r.cloneUrl, force: true });
  await saveToken(r.host, token); await rememberHost(r.host);
  step('Uploading');
  await push(folder, { onProgress: (p) => step('Uploading ' + (p && p.phase ? p.phase : '')) });
  return r;
}

export const hostFromUrl = hostOf;

// ---------------------------------------------------------------- detect an existing repository (for example one made in Termux)
export function parseRemote(url) {
  const u = String(url || '').trim();
  let m;
  if ((m = /^https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(u))) return { protocol: 'https', host: m[1].toLowerCase(), path: m[2], https: u.replace(/^(https?:\/\/)[^@/]+@/i, '$1') };
  if ((m = /^(?:ssh:\/\/)?(?:[\w.-]+@)([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(u))) return { protocol: 'ssh', host: m[1].toLowerCase(), path: m[2], https: 'https://' + m[1].toLowerCase() + '/' + m[2] + '.git' };
  if (/^git:\/\//i.test(u)) { m = /^git:\/\/([^/]+)\/(.+?)(?:\.git)?$/.exec(u); return { protocol: 'git', host: m ? m[1] : '', path: m ? m[2] : '', https: m ? 'https://' + m[1] + '/' + m[2] + '.git' : '' }; }
  return { protocol: u ? 'local' : '', host: '', path: u, https: '' };
}
const cfg = async (folder, path) => { try { return (await git().getConfig({ ...ctx(folder), path })) || ''; } catch (e) { return ''; } };
const exists = async (folder, p) => { try { const st = await safFs.stat(folder.uri, p); return !!(st && st.exists); } catch (e) { return false; } };

/** Everything worth knowing about a repository, read without changing anything. */
export async function inspectRepo(folder) {
  if (!(await isRepo(folder))) return null;
  const g = git(); const c = ctx(folder);
  const info = { mode: modes.get(folder.id) || 'native', remotes: [], issues: [], branch: '', detached: false, head: null, config: { name: '', email: '' } };
  try { info.branch = (await g.currentBranch({ ...c })) || ''; } catch (e) { /* detached */ }
  if (!info.branch) { info.detached = true; try { info.branch = (await g.resolveRef({ ...c, ref: 'HEAD' })).slice(0, 7); } catch (e) { /* empty repository */ } }
  try { (await g.listRemotes({ ...c })).forEach((r) => info.remotes.push({ name: r.remote, url: r.url, ...parseRemote(r.url) })); } catch (e) { /* none */ }
  try { const l = await g.log({ ...c, depth: 1 }); if (l[0]) info.head = { oid: l[0].oid.slice(0, 7), message: l[0].commit.message.trim().split('\n')[0], name: l[0].commit.author.name, email: l[0].commit.author.email, at: l[0].commit.author.timestamp * 1000 }; } catch (e) { /* no commits */ }
  info.config = { name: await cfg(folder, 'user.name'), email: await cfg(folder, 'user.email') };
  if (info.branch && !info.detached) info.upstream = (await cfg(folder, 'branch.' + info.branch + '.remote')) ? (await cfg(folder, 'branch.' + info.branch + '.remote')) + '/' + String(await cfg(folder, 'branch.' + info.branch + '.merge')).replace(/^refs\/heads\//, '') : '';
  info.shallow = info.mode === 'native' && await exists(folder, '.git/shallow');
  info.submodules = await exists(folder, '.gitmodules');
  try { if (await exists(folder, '.gitattributes')) info.lfs = /filter=lfs/.test((await safFs.readText(folder.uri, '.gitattributes', 20000)).text); } catch (e) { /* ignore */ }

  const app = await getGitSettings();
  const cand = !blankId(info.config.name) && !blankId(info.config.email) ? { name: info.config.name, email: info.config.email, from: 'the repository settings' } : (info.head && !blankId(info.head.name) && !blankId(info.head.email) ? { name: info.head.name, email: info.head.email, from: 'the last commit' } : null);
  const origin = info.remotes.find((r) => r.name === 'origin') || info.remotes[0];
  if (origin && origin.protocol === 'ssh') info.issues.push({ code: 'ssh', level: 'warn', text: 'The remote "' + origin.name + '" uses SSH (' + origin.url + '). The built-in Git works over HTTPS, so push and pull would fail.', fix: 'Switch to HTTPS', remote: origin.name, to: origin.https });
  else if (origin && origin.protocol === 'git') info.issues.push({ code: 'ssh', level: 'warn', text: 'The remote uses the git:// protocol, which is read-only. Use HTTPS to push.', fix: 'Switch to HTTPS', remote: origin.name, to: origin.https });
  if (!info.remotes.length) info.issues.push({ code: 'noremote', level: 'info', text: 'No remote yet. Add a URL in the Remote tab to push this project to GitHub or GitLab.' });
  const repoHas = !blankId(info.config.name) && !blankId(info.config.email);
  if ((blankId(app.name) || blankId(app.email)) && !repoHas) info.issues.push({ code: 'identity', level: cand ? 'info' : 'warn', text: cand ? 'Your Git name and email are not saved in the app. This repository was last used by ' + cand.name + ' <' + cand.email + '> (from ' + cand.from + ').' : 'Your Git name and email are not saved in the app. You need them to commit.', fix: cand ? 'Use ' + cand.name : 'Set identity', cand });
  if (info.detached) info.issues.push({ code: 'detached', level: 'warn', text: 'HEAD is detached, so new commits are not on a branch. Switch to a branch in the Branches tab first.' });
  if (info.lfs) info.issues.push({ code: 'lfs', level: 'info', text: 'This repository uses Git LFS. Large files appear as small pointer files here; fetch them with git in the terminal.' });
  if (info.submodules) info.issues.push({ code: 'sub', level: 'info', text: 'This repository has submodules. The built-in Git does not fetch them; use the terminal for those.' });
  if (info.shallow) info.issues.push({ code: 'shallow', level: 'info', text: 'This is a shallow clone, so older history is not available.' });
  if (info.mode === 'app') info.issues.push({ code: 'appmode', level: 'info', text: 'The Git data of this folder is kept inside the app, not in a .git folder, so other tools such as Termux cannot see it.' });
  return info;
}
/** Switch an SSH remote to its HTTPS address. */
export async function useHttps(folder, name, to) {
  if (!to || !/^https:\/\//.test(to)) throw new Error('Could not work out an HTTPS address for this remote.');
  await git().addRemote({ ...ctx(folder), remote: name || 'origin', url: to, force: true });
}
