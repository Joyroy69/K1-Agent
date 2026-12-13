// Picture preparation shared by the attach button and the agent's view_image tool.
import * as D from './diag.js';
import { fs } from './native.js';

// Read a File as base64 (no canvas involved).
function fileB64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = () => rej(new Error('Could not read ' + file.name));
    r.readAsDataURL(file);
  });
}
export const SEND_AS_IS = /^image\/(png|jpe?g|webp|gif)$/;
/**
 * Pixel size straight from the file header, so a picture is only passed through untouched when it
 * is both small in bytes and already within the edge cap. A flat-colour PNG can be 3000x2000 and
 * still compress to a few hundred KB; sending that as-is would break the provider's edge limit.
 * Returns {w, h} or null when the header is not one of the formats read here.
 */
export function imageSize(bytes) {
  if (!bytes || bytes.length < 24) return null;
  const be16 = (i) => (bytes[i] << 8) | bytes[i + 1];
  const be32 = (i) => ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
  // PNG: IHDR is always the first chunk.
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return { w: be32(16), h: be32(20) };
  // GIF: logical screen descriptor, little endian.
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return { w: bytes[6] | (bytes[7] << 8), h: bytes[8] | (bytes[9] << 8) };
  // WebP: VP8X carries 24-bit canvas minus one; VP8/VP8L store their own frame size.
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    const kind = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const u24 = (i) => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
    if (kind === 'VP8X') return { w: u24(24) + 1, h: u24(27) + 1 };
    if (kind === 'VP8 ') return { w: (bytes[26] | (bytes[27] << 8)) & 0x3FFF, h: (bytes[28] | (bytes[29] << 8)) & 0x3FFF };
    if (kind === 'VP8L') {
      const b = be32(21);
      return { w: (b & 0x3FFF) + 1, h: ((b >> 14) & 0x3FFF) + 1 };
    }
    return null;
  }
  // JPEG: walk the marker segments to the frame header.
  if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xFF) { i++; continue; }
      const m = bytes[i + 1];
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
      const len = be16(i + 2);
      // SOF0-SOF15 except the DHT/JPG/DAC markers that share the range.
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { w: be16(i + 7), h: be16(i + 5) };
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}
/**
 * Reads the EXIF orientation of a JPEG. Phones write the sensor image sideways and record the
 * rotation here; without applying it, a portrait photo is sent lying on its side.
 * Returns 1 for anything that is not a JPEG or carries no usable orientation tag.
 */
export function exifOrientation(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return 1;
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xFF) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
    if (marker === 0xDA) break; // start of scan: no metadata beyond this point
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xE1) {
      // "Exif\0\0" then a TIFF header, little or big endian.
      const tiff = i + 10;
      if (tiff + 8 > bytes.length) return 1;
      const le = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
      const rd16 = (p) => (le ? bytes[p] | (bytes[p + 1] << 8) : (bytes[p] << 8) | bytes[p + 1]);
      const rd32 = (p) => (le
        ? bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)
        : (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]);
      const ifd = tiff + rd32(tiff + 4);
      if (ifd + 2 > bytes.length) return 1;
      const count = rd16(ifd);
      for (let e = 0; e < count; e++) {
        const entry = ifd + 2 + e * 12;
        if (entry + 12 > bytes.length) return 1;
        if (rd16(entry) === 0x0112) {
          const v = rd16(entry + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/** Applies an EXIF orientation to a canvas: returns the canvas and the swapped dimensions. */
function orient(canvas, o) {
  if (o === 1) return canvas;
  const w = canvas.width, h = canvas.height;
  const swap = o >= 5 && o <= 8;
  const out = document.createElement('canvas');
  out.width = swap ? h : w;
  out.height = swap ? w : h;
  const g = out.getContext('2d');
  switch (o) {
    case 2: g.transform(-1, 0, 0, 1, w, 0); break;              // mirrored
    case 3: g.transform(-1, 0, 0, -1, w, h); break;             // 180
    case 4: g.transform(1, 0, 0, -1, 0, h); break;              // mirrored vertical
    case 5: g.transform(0, 1, 1, 0, 0, 0); break;               // transpose
    case 6: g.transform(0, 1, -1, 0, h, 0); break;              // 90 clockwise
    case 7: g.transform(0, -1, -1, 0, h, w); break;             // transverse
    case 8: g.transform(0, -1, 1, 0, 0, w); break;              // 90 counter-clockwise
  }
  g.drawImage(canvas, 0, 0);
  return out;
}
// Small images are sent exactly as they are. Large ones are scaled down on a white canvas; if the result
// looks blank (some phone WebViews return a black canvas), the original goes instead of a black picture.
// `edge` is the longest side to keep, which differs per provider; the aspect ratio is always preserved.
export async function prepareImage(file, edge = 1568) {
  const mime = SEND_AS_IS.test(file.type) ? file.type.replace('image/jpg', 'image/jpeg') : 'image/jpeg';
  // A camera photo can be rotated only by its EXIF tag, so it always goes through the canvas.
  let o = 1;
  try {
    if (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name || '')) {
      o = exifOrientation(new Uint8Array(await file.slice(0, 65536).arrayBuffer()));
    }
  } catch (e) { o = 1; }
  if (o === 1 && SEND_AS_IS.test(file.type) && file.size <= 1.5 * 1048576 && Math.max(file.size, 0) > 0) {
    // Bytes alone are not enough: a flat PNG can be huge in pixels and still small on disk.
    let dim = null;
    try { dim = imageSize(new Uint8Array(await file.slice(0, 4096).arrayBuffer())); } catch (e) { dim = null; }
    if (!dim || Math.max(dim.w, dim.h) <= edge) return { mime, data: await fileB64(file) };
  }
  let out = null;
  try {
    const bmp = window.createImageBitmap ? await createImageBitmap(file) : await new Promise((res, rej) => {
      const url = URL.createObjectURL(file); const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); res(im); };
      im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decode')); };
      im.src = url;
    });
    const w = bmp.width || bmp.naturalWidth; const h = bmp.height || bmp.naturalHeight;
    const k = Math.min(1, edge / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    // Rotate to the orientation the camera recorded, after the scale so the cap applies to the real sides.
    const c2 = orient(c, o);
    // blank check on a 24x24 sample
    const t = document.createElement('canvas'); t.width = 24; t.height = 24; const tg = t.getContext('2d'); tg.drawImage(c2, 0, 0, 24, 24);
    const px = tg.getImageData(0, 0, 24, 24).data; let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 12 || px[i + 1] > 12 || px[i + 2] > 12) lit++;
    const url = c2.toDataURL('image/jpeg', 0.85);
    // Only the sampled pixels decide whether the result is blank. Judging it by the encoded
    // length would reject real pictures that compress well (flat colours, diagrams, screenshots).
    if (lit > 6 && url.startsWith('data:image/jpeg')) out = { mime: 'image/jpeg', data: url.split(',')[1] };
    else D.log('image', 'Resized picture looked blank (' + file.type + ', ' + file.size + ' bytes); using the original file.');
  } catch (e) { D.log('image', 'Could not resize picture: ' + e.message); }
  if (out) return out;
  if (SEND_AS_IS.test(file.type) && file.size <= 5 * 1048576) return { mime, data: await fileB64(file) };
  throw new Error('Could not prepare ' + file.name + '. Try a smaller picture or a screenshot instead.');
}

const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export const VIEW_TOOL = {
  name: 'view_image',
  description: 'Look at a picture file (png, jpg, webp, gif) inside the project folder. The picture is shown to you in the next message so you can describe it, read text in it or check a design. Only use it when you need to see the picture; it costs tokens. Other binary files (pdf, zip, etc.) cannot be viewed this way.',
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'Relative path of the image file' } }, required: ['path'] },
};

/** Reads an image from the project folder and returns { mime, data, note } ready to attach to a tool result. */
export async function loadFolderImage(folder, path) {
  const rel = String(path || '').replace(/^\/+/, '');
  const ext = (rel.split('.').pop() || '').toLowerCase();
  if (!EXT_MIME[ext]) throw new Error('view_image supports png, jpg, webp and gif files only.');
  const st = await fs.stat(folder.uri, rel);
  if (!st.exists || st.isDir) throw new Error('Not found: ' + rel);
  if (st.size > 12 * 1048576) throw new Error('This picture is larger than 12 MB. Resize it first, for example with a terminal command.');
  const bytes = await fs.readBytes(folder.uri, rel);
  const file = new File([bytes], rel.split('/').pop(), { type: EXT_MIME[ext] });
  const im = await prepareImage(file);
  return { mime: im.mime, data: im.data, note: 'Picture ' + rel + ' (' + Math.round(file.size / 1024) + ' KB) is attached below.' };
}
