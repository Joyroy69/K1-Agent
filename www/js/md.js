// Safe Markdown for chat answers: headings, emphasis, strikethrough, nested and task lists,
// quotes, rules, code, tables (alignment, empty cells, copy as Markdown/CSV) and links.
// Model text is never inserted as HTML: every text run is escaped before inline formatting.
import { esc } from './util.js';
import { highlight } from './highlight.js';

// ---------------------------------------------------------------- inline formatting
const PH = (i) => '\u0000' + i + '\u0000';

function inline(raw) {
  const saved = [];
  const keep = (html) => PH(saved.push(html) - 1);
  let t = String(raw == null ? '' : raw);

  // backslash escapes first, so \* never becomes emphasis
  t = t.replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, (m, ch) => keep(esc(ch)));
  // code spans keep their content verbatim
  t = t.replace(/`([^`\n]+)`/g, (m, c) => keep('<code>' + esc(c) + '</code>'));
  // <https://...> autolinks
  t = t.replace(/<(https?:\/\/[^\s>]+)>/g, (m, u) => keep('<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(u) + '</a>'));
  // images: show the alt text, never load a remote picture from a reply
  t = t.replace(/!\[([^\]\n]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g, (m, alt) => keep('<span class="md-img">' + esc(alt || 'image') + '</span>'));

  t = esc(t);

  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  t = t.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');

  return t.replace(/\u0000(\d+)\u0000/g, (m, i) => saved[Number(i)] || '');
}

/** The same text with formatting removed, for speech and plain-text copies. */
export function plainText(raw) {
  let t = String(raw == null ? '' : raw);
  t = t.replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, '$1');
  t = t.replace(/`([^`\n]+)`/g, '$1');
  t = t.replace(/!\[([^\]\n]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]\n]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/<(https?:\/\/[^\s>]+)>/g, '$1');
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1');
  t = t.replace(/~~([^~\n]+)~~/g, '$1');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1$2');
  t = t.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1$2');
  return t.trim();
}

// ---------------------------------------------------------------- blocks
const isSep = (l) => /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/.test(l || '');

function splitRow(line) {
  let t = String(line || '').trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const out = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '|') { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>/;

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || BULLET.test(line) || QUOTE.test(line);
}

function parseList(lines, start) {
  const first = lines[start].match(BULLET);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(BULLET);
    if (!m) {
      // a continuation line belongs to the item above when it is indented
      if (items.length && line.trim() && /^\s{2,}/.test(line)) { items[items.length - 1].text += ' ' + line.trim(); i++; continue; }
      break;
    }
    const indent = m[1].length;
    if (indent < base) break;
    if (indent > base + 1) {
      const sub = parseList(lines, i);
      if (items.length) items[items.length - 1].children = sub.items;
      i = sub.next;
      continue;
    }
    let text = m[3];
    let checked = null;
    const tm = text.match(/^\[([ xX])\]\s+(.*)$/);
    if (tm) { checked = tm[1].toLowerCase() === 'x'; text = tm[2]; }
    items.push({ text, checked, children: [] });
    i++;
  }
  return { items, next: i, ordered };
}

/** Parse Markdown into blocks. Used for rendering and for speech, so both see the same structure. */
export function parseBlocks(src) {
  const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    let m = line.match(FENCE);
    if (m) {
      const fence = m[2];
      const lang = m[3] || '';
      const code = [];
      i++;
      while (i < lines.length && !new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[i])) { code.push(lines[i]); i++; }
      i++;
      blocks.push({ type: 'code', lang, code: code.join('\n') });
      continue;
    }

    if ((m = line.match(HEADING))) { blocks.push({ type: 'heading', level: m[1].length, text: m[2] }); i++; continue; }
    if (RULE.test(line)) { blocks.push({ type: 'rule' }); i++; continue; }

    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const rows = [];
      let k = i + 2;
      while (k < lines.length && lines[k].trim() && lines[k].includes('|')) { rows.push(splitRow(lines[k])); k++; }
      blocks.push({ type: 'table', head, align, rows });
      i = k;
      continue;
    }

    if (QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && QUOTE.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
      blocks.push({ type: 'quote', lines: buf });
      continue;
    }

    if (BULLET.test(line)) {
      const list = parseList(lines, i);
      blocks.push({ type: 'list', ordered: list.ordered, items: list.items });
      i = list.next;
      continue;
    }

    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]))) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'para', lines: buf });
  }
  return blocks;
}

// ---------------------------------------------------------------- tables
const TABLES = new Map();
let tableSeq = 0;
const tableKey = (t) => {
  const s = JSON.stringify(t);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  const key = 't' + h.toString(36) + '_' + (tableSeq++ % 97);
  TABLES.set(key, t);
  if (TABLES.size > 240) TABLES.delete(TABLES.keys().next().value);
  return key;
};
export const tableData = (key) => TABLES.get(key) || null;

function tableCells(t) {
  const cols = Math.max(t.head.length, ...t.rows.map((r) => r.length));
  const norm = (r) => r.slice(0, cols).concat(Array(Math.max(0, cols - r.length)).fill(''));
  return { cols, head: norm(t.head), rows: t.rows.map(norm) };
}

export function tableMarkdown(t) {
  const { head, rows } = tableCells(t);
  const cell = (c) => String(c).replace(/\|/g, '\\|');
  const line = (r) => '| ' + r.map(cell).join(' | ') + ' |';
  const sep = '| ' + head.map((c, i) => (t.align[i] === 'center' ? ':---:' : t.align[i] === 'right' ? '---:' : t.align[i] === 'left' ? ':---' : '---')).join(' | ') + ' |';
  return [line(head), sep].concat(rows.map(line)).join('\n');
}

export function tableCsv(t) {
  const { head, rows } = tableCells(t);
  const q = (c) => {
    const s = plainText(String(c));
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [head].concat(rows).map((r) => r.map(q).join(',')).join('\r\n');
}

function tableHtml(t) {
  const { head, rows, cols } = tableCells(t);
  const key = tableKey(t);
  const td = (c, tag, i) => '<' + tag + (t.align[i] ? ' style="text-align:' + t.align[i] + '"' : '') + '>' + inline(c) + '</' + tag + '>';
  const body = rows.map((r) => '<tr>' + r.map((c, i) => td(c, 'td', i)).join('') + '</tr>').join('');
  return '<div class="table-wrap" data-tid="' + key + '">' +
    '<div class="tbl-bar"><span class="tbl-n">' + rows.length + ' \u00d7 ' + cols + ' table</span>' +
    '<button type="button" class="mini" data-tcopy="md">Markdown</button>' +
    '<button type="button" class="mini" data-tcopy="csv">CSV</button>' +
    '<button type="button" class="mini tts-only" data-tspeak="' + key + '" aria-label="Read this table aloud">Read</button></div>' +
    '<div class="tbl-scroll"><table><thead><tr>' + head.map((c, i) => td(c, 'th', i)).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
    '</div>';
}

// ---------------------------------------------------------------- rendering
function listHtml(items, ordered) {
  const task = items.some((x) => x.checked !== null);
  const tag = ordered ? 'ol' : 'ul';
  return '<' + tag + (task ? ' class="task"' : '') + '>' + items.map((it) => {
    const box = it.checked === null ? '' : '<span class="cb' + (it.checked ? ' on' : '') + '" aria-hidden="true">' + (it.checked ? '\u2713' : '') + '</span>';
    const kids = it.children && it.children.length ? listHtml(it.children, ordered) : '';
    return '<li>' + box + inline(it.text) + kids + '</li>';
  }).join('') + '</' + tag + '>';
}

export function renderMarkdown(src) {
  const out = [];
  for (const b of parseBlocks(src)) {
    if (b.type === 'heading') {
      const l = Math.min(6, b.level + 1);
      out.push('<h' + l + '>' + inline(b.text) + '</h' + l + '>');
    } else if (b.type === 'para') out.push('<p>' + b.lines.map((l) => inline(l)).join('<br>') + '</p>');
    else if (b.type === 'code') {
      out.push('<div class="code"><div class="code-h"><span class="tag">' + esc(b.lang || 'code') + '</span>' +
        '<button type="button" class="mini" data-copy aria-label="Copy code"><span class="lbl">Copy</span></button></div>' +
        '<pre><code>' + highlight(b.code, b.lang) + '</code></pre></div>');
    } else if (b.type === 'list') out.push(listHtml(b.items, b.ordered));
    else if (b.type === 'quote') out.push('<blockquote>' + b.lines.map((l) => inline(l)).join('<br>') + '</blockquote>');
    else if (b.type === 'rule') out.push('<hr>');
    else if (b.type === 'table') out.push(tableHtml(b));
  }
  return out.join('');
}
