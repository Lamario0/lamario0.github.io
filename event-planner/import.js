// Gets a schedule from a file, photo, link or pasted content and hands it to the parser.
import { gridToItems, textToItems, parseDay, yearHint } from './parse.js';
import { analyse, buildGrid, wordsToLines, splitByGaps, splitBands, estimateSkew, rotate } from './raster.js';

const lib = f => new URL('./lib/' + f, import.meta.url).href;
export class NeedsRelay extends Error {}

const niceName = f => decodeURIComponent(f).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').replace(/^[0-9a-f]{8} /i, '').replace(/\s+/g, ' ').trim();

export async function importFiles(files, progress = () => {}) {
  const items = [];
  const images = [];
  const name = niceName(files[0].name);
  for (const f of files) {
    const n = f.name.toLowerCase(), ctx = { hintYear: yearHint(f.name) };
    if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic|heif|bmp)$/.test(n)) images.push(f);
    else items.push(...await importBytes(new Uint8Array(await f.arrayBuffer()), n, f.type, ctx, progress));
  }
  if (images.length) {
    const pages = [];
    for (const f of images) pages.push(await loadImage(f));
    items.push(...await readPages(pages, { hintYear: yearHint(files[0].name) }, progress));
  }
  return { name, items };
}

async function importBytes(bytes, name, type, ctx, progress) {
  const sig = String.fromCharCode(...bytes.slice(0, 5));
  if (sig === '%PDF-') return importPdf(bytes, ctx, progress);
  if (sig.startsWith('PK')) {
    const { readXlsx } = await import('./xlsx.js');
    return sheetsToItems(readXlsx(bytes), ctx);
  }
  if (sig.startsWith('\xD0\xCF')) throw new Error('This is an old-style .xls file. Open it in Excel or Google Sheets, save it as .xlsx, and try again.');
  const text = new TextDecoder().decode(bytes);
  if (/html/.test(type) || /\.html?$/.test(name) || /^\s*<(!doctype|html)/i.test(text)) return htmlToItems(text, ctx).items;
  return textOrCsv(text, ctx);
}

async function textOrCsv(text, ctx) {
  const { readCsv } = await import('./xlsx.js');
  const c = { hintYear: yearHint(text), ...ctx };
  const a = gridToItems(readCsv(text), c), b = textToItems(text, c);
  return a.length >= b.length ? a : b;
}

function sheetsToItems(sheets, ctx) {
  return sheets.flatMap(s => {
    const text = s.grid.cells.slice(0, 40).flatMap(c => c.lines.map(l => l.text)).join(' ');
    return gridToItems(s.grid, { ...ctx, hintYear: ctx.hintYear ?? yearHint(text), day: parseDay(s.name) });
  });
}

/* ---------- PDF and images ---------- */

const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(h) });

async function importPdf(bytes, ctx, progress) {
  progress('Opening PDF…');
  const pdfjs = await import('./lib/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = lib('pdf.worker.min.mjs');
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
  const pages = [];
  let text = '';
  for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
    progress(`Reading page ${i} of ${doc.numPages}…`);
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 1500 / base.width });
    const canvas = canvasOf(vp.width, vp.height);
    await page.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport: vp }).promise;
    const words = (await page.getTextContent()).items.filter(t => t.str?.trim()).map(t => {
      const [a, b, , , x, y] = pdfjs.Util.transform(vp.transform, t.transform);
      const h = Math.hypot(a, b) || t.height * vp.scale;
      return { text: t.str, x0: x, x1: x + t.width * vp.scale, y0: y - h * 0.8, y1: y + h * 0.2, font: t.fontName };
    });
    text += words.map(w => w.text).join(' ') + ' ';
    pages.push({ canvas, words });
  }
  if (text.trim().length < 40) pages.forEach(p => { p.words = null; }); // a scan: read it like a photo
  return readPages(pages, { ...ctx, hintYear: ctx.hintYear ?? yearHint(text) }, progress);
}

async function loadImage(blob) {
  let bmp;
  const url = URL.createObjectURL(blob);
  try { bmp = new Image(); bmp.src = url; await bmp.decode(); }
  catch { throw new Error("This phone's browser can't open that picture format. Take a screenshot of it and upload the screenshot instead."); }
  const s = Math.min(2400, Math.max(1500, bmp.naturalWidth)) / bmp.naturalWidth;
  const c = canvasOf(bmp.naturalWidth * s, bmp.naturalHeight * s), x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  const tilt = estimateSkew(c);
  return { canvas: tilt ? rotate(c, tilt) : c, words: null };
}

async function readPages(pages, ctx, progress) {
  progress('Finding the table…');
  const found = pages.map(p => ({ ...p, a: analyse(p.canvas) }));
  const withTable = found.filter(p => p.a.xs.length > 2 && p.a.ys.length > 2);
  const grid = withTable.length ? buildGrid(withTable.map(p => p.a)) : null;
  const needOcr = found.some(p => !p.words);
  const ocr = needOcr ? await startOcr(progress) : null;
  try {
    if (grid) {
      let done = 0;
      const jobs = [...grid.cells];
      for (const cell of jobs) {
        const parts = [];
        let split = null;
        for (const part of cell.parts) {
          const pg = withTable[part.page];
          const words = pg.words
            ? pg.words.filter(w => { const x = (w.x0 + w.x1) / 2, y = (w.y0 + w.y1) / 2; return x > part.x0 && x < part.x1 && y > part.y0 && y < part.y1; })
            : await ocr.cell(pg.canvas, part);
          split = splitByGaps(cell, words, grid.xs, pg.a.w);
          parts.push(...wordsToLines(words, part));
        }
        // Text at a page break is sometimes printed on both pages.
        const seen = new Set();
        cell.lines = parts.filter(l => { const k = l.text.toLowerCase(); return !seen.has(k) && seen.add(k); });
        if (split) grid.cells.splice(grid.cells.indexOf(cell), 1, ...split);
        if (needOcr && ++done % 5 === 0) progress(`Reading text… ${Math.round(done / jobs.length * 100)}%`);
      }
      splitBands(grid, i => withTable[i].a.w, t => !!parseDay(t));
      const all = grid.cells.map(c => c.lines.map(l => l.text).join(' ')).join(' ');
      const items = gridToItems(grid, { ...ctx, ocr: needOcr, hintYear: ctx.hintYear ?? yearHint(all) });
      if (items.length) return items;
    }
    let text = '';
    for (const p of found) {
      const words = p.words ?? await ocr.cell(p.canvas, { x0: 0, y0: 0, x1: p.a.w, y1: p.a.h }, true);
      text += wordsToLines(words).map(l => l.text).join('\n') + '\n';
    }
    return textToItems(text, { ...ctx, hintYear: ctx.hintYear ?? yearHint(text) });
  } finally { await ocr?.stop(); }
}

/** Trims a cell to its lettering and picks the zoom at which the text reads best. */
function inkBox(canvas, sx, sy, sw, sh) {
  sx = Math.round(sx); sy = Math.round(sy); sw = Math.floor(sw); sh = Math.floor(sh);
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(sx, sy, sw, sh).data;
  const lum = new Uint8Array(sw * sh), hist = new Array(256).fill(0);
  for (let i = 0; i < lum.length; i++) hist[lum[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8]++;
  let bg = 0, n = 0;
  while ((n += hist[bg]) < lum.length / 2) bg++;
  const rows = new Array(sh).fill(0);
  let x0 = sw, x1 = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (Math.abs(lum[y * sw + x] - bg) > 50) { rows[y]++; if (x < x0) x0 = x; if (x > x1) x1 = x; }
  const runs = [];
  for (let y = 0, from = -1; y <= sh; y++) {
    if (y < sh && rows[y]) { if (from < 0) from = y; } else if (from >= 0) { runs.push([from, y]); from = -1; }
  }
  if (!runs.length || x1 - x0 < 5) return null;
  const hs = runs.map(r => r[1] - r[0]).filter(v => v >= 7).sort((a, b) => a - b);
  if (!hs.length) return null;
  const m = 3, k = Math.min(3, Math.max(0.6, 34 / hs[hs.length >> 1]));
  const ax = Math.max(0, x0 - m), ay = Math.max(0, runs[0][0] - m);
  return { x: sx + ax, y: sy + ay, w: Math.min(sw, x1 + m + 1) - ax, h: Math.min(sh, runs.at(-1)[1] + m) - ay, k, lines: hs.length };
}

async function startOcr(progress) {
  progress('Loading the text reader (first time only takes longer)…');
  const T = (await import('./lib/tesseract.mjs')).default;
  const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  const worker = await T.createWorker('eng', 1, {
    workerPath: lib('tesseract-worker.js'), corePath: lib(simd ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
    langPath: lib('').replace(/\/$/, ''), workerBlobURL: false, errorHandler: () => {},
  });
  await worker.setParameters({ user_defined_dpi: '200' });
  let mode = null;
  return {
    stop: () => worker.terminate(),
    async cell(canvas, part, page = false) {
            const inset = page ? 0 : Math.max(3, canvas.width / 450);
      const sx = part.x0 + inset, sy = part.y0 + inset, sw = part.x1 - part.x0 - 2 * inset, sh = part.y1 - part.y0 - 2 * inset;
      if (sw < 12 || sh < 9) return [];
      const fit = page ? { x: sx, y: sy, w: sw, h: sh, k: 1 } : inkBox(canvas, sx, sy, sw, sh);
      if (!fit) return [];
      const m = page ? '4' : fit.lines === 1 ? '7' : '6';
      if (m !== mode) { await worker.setParameters({ tessedit_pageseg_mode: m }); mode = m; }
      const { k } = fit, pad = page ? 0 : 20;
      const c = canvasOf(fit.w * k + pad * 2, fit.h * k + pad * 2), x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      x.drawImage(canvas, fit.x, fit.y, fit.w, fit.h, pad, pad, c.width - pad * 2, c.height - pad * 2);
      // Black text on white, whatever the cell colours were; skip cells with nothing in them.
      const img = x.getImageData(pad, pad, c.width - 2 * pad, c.height - 2 * pad), d = img.data, hist = new Array(256).fill(0);
      const lum = new Uint8Array(d.length / 4);
      for (let i = 0; i < lum.length; i++) hist[lum[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8]++;
      const pct = q => { let n = 0; for (let v = 0; v < 256; v++) if ((n += hist[v]) >= lum.length * q) return v; return 255; };
      const bg = pct(0.5), lo = pct(0.005), hi = pct(0.995);
      if (hi - lo < 45) return [];
      const dark = hi - bg > bg - lo, far = dark ? hi : lo;
      for (let i = 0; i < lum.length; i++) {
        const v = Math.max(0, Math.min(255, 255 * (lum[i] - far) / ((bg - far) || 1) * 1.05));
        d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      }
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.putImageData(img, pad, pad);
      const { data } = await worker.recognize(c, {}, { blocks: true, text: false });
      return (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words.filter(w => w.confidence > 25 && !/^[|_\-—=~.'‘’"]+$/.test(w.text) || /^[-–—]$/.test(w.text)).map(w => ({
        // One shared height per line keeps words with and without tails together.
        text: w.text, x0: fit.x + (w.bbox.x0 - pad) / k, x1: fit.x + (w.bbox.x1 - pad) / k, y0: fit.y + (l.bbox.y0 - pad) / k, y1: fit.y + (l.bbox.y1 - pad) / k,
      })))));
    },
  };
}

/* ---------- Web pages ---------- */

const BLOCK = /^(P|DIV|LI|H[1-6]|BR|TR|SECTION|ARTICLE|HEADER|UL|OL|DT|DD|BLOCKQUOTE)$/;

function linesOf(el) {
  const lines = [{ text: '', bold: undefined }];
  const walk = (n, bold) => {
    if (n.nodeType === 3) {
      const t = n.textContent.replace(/\s+/g, ' '), l = lines.at(-1);
      if (t.trim() && l.bold === undefined) l.bold = bold;
      l.text += t;
    } else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.tagName)) {
      const br = BLOCK.test(n.tagName);
      if (br) lines.push({ text: '', bold: undefined });
      const w = n.style?.fontWeight;
      const b = /^(B|STRONG|TH|H[1-6])$/.test(n.tagName) || w === 'bold' || +w >= 600 || (bold && !w);
      n.childNodes.forEach(k => walk(k, b));
      if (br && n.tagName !== 'BR') lines.push({ text: '', bold: undefined });
    }
  };
  walk(el, false);
  return lines.map(l => ({ ...l, text: l.text.trim() })).filter(l => l.text);
}

function tableToGrid(table) {
  const cells = [], taken = new Set();
  let cols = 0;
  const rows = [...table.rows];
  rows.forEach((tr, r) => {
    let c = 0;
    for (const td of tr.cells) {
      while (taken.has(r + ',' + c)) c++;
      const cs = Math.min(td.colSpan || 1, 60), rs = Math.min(td.rowSpan || rows.length - r, rows.length - r);
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) taken.add((r + i) + ',' + (c + j));
      cells.push({ r, c, rs, cs, lines: linesOf(td) });
      c += cs; cols = Math.max(cols, c);
    }
  });
  return { rows: rows.length, cols, cells };
}

export function htmlToItems(html, ctx = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const text = linesOf(doc.body).map(l => l.text).join('\n');
  const c = { hintYear: yearHint(doc.title) ?? yearHint(text), ...ctx };
  const items = [];
  let day = null;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    const el = walker.currentNode;
    if (el.tagName === 'TABLE' && !el.querySelector('table')) items.push(...gridToItems(tableToGrid(el), { ...c, day }));
    else if (!el.closest('table') && el.children.length < 3 && el.textContent.length < 60) day = parseDay(el.textContent) ?? day;
  }
  const plain = textToItems(text, c);
  return { name: doc.title.split(/[|–—]/)[0].trim(), items: items.length >= Math.min(3, plain.length) ? items : plain, doc };
}

export async function importPaste(html, text) {
  let items = html ? htmlToItems(html).items : [];
  if (!items.length && text) items = await textOrCsv(text, {});
  return { name: '', items };
}

function sheetExport(url) {
  let m = /docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/e\/([\w-]+)/.exec(url);
  if (m) return `https://docs.google.com/spreadsheets/d/e/${m[1]}/pub?output=xlsx`;
  m = /docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(url);
  return m ? `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=xlsx` : null;
}

async function get(url, relay) {
  const wrap = relay ? 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url) : url;
  let res;
  try { res = await fetch(wrap, { signal: AbortSignal.timeout(30000), credentials: 'omit', referrerPolicy: 'no-referrer' }); }
  catch (e) {
    if (relay) throw new Error("The page couldn't be fetched, even through the relay. Open it in your browser and use a screenshot or copy and paste instead.");
    throw new NeedsRelay(url);
  }
  if (!res.ok) {
    if (!relay) throw new NeedsRelay(url);
    throw new Error(`The page answered with an error (${res.status}). Open it in your browser and use a screenshot or copy and paste instead.`);
  }
  return { bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') ?? '' };
}

/** Returns { name, items } or { name, links } when the page only points at schedule files. */
export async function importLink(input, { relay = false, progress = () => {} } = {}) {
  let url;
  try { url = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input); } catch { throw new Error("That doesn't look like a web address."); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) throw new Error("That doesn't look like a web address.");
  progress('Fetching…');
  const sheet = sheetExport(url.href);
  const { bytes, type } = await get(sheet ?? url.href, relay);
  const name = niceName(url.pathname.split('/').filter(Boolean).pop() ?? url.hostname);
  if (sheet && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error("That Google Sheet isn't public, so it can't be read. Download it as .xlsx and upload the file instead.");
  if (/^image\//.test(type)) return importFiles([new File([bytes], name + '.img', { type })], progress);
  if (sheet || !/html/.test(type) && !/^\s*<(!doctype|html)/i.test(new TextDecoder().decode(bytes.slice(0, 200)))) {
    return { name: sheet ? '' : name, items: await importBytes(bytes, url.pathname.toLowerCase(), type, { hintYear: yearHint(url.pathname) }, progress) };
  }
  const { name: title, items, doc } = htmlToItems(new TextDecoder().decode(bytes));
  // Many event sites just link to, or show a picture of, the schedule.
  const links = [];
  const add = (href, label) => {
    try {
      const u = new URL(href, url).href;
      if (/^https?:/.test(u) && !links.some(l => l.url === u)) links.push({ url: u, label: (label || '').trim().slice(0, 80) || niceName(new URL(u).pathname.split('/').pop()) || u });
    } catch { /* not a usable link */ }
  };
  doc.querySelectorAll('iframe[src*="docs.google.com/spreadsheets"], a[href*="docs.google.com/spreadsheets"]').forEach(e => add(e.getAttribute('src') ?? e.getAttribute('href'), e.textContent || 'Embedded Google Sheet'));
  doc.querySelectorAll('a[href]').forEach(a => { if (/\.(pdf|xlsx|csv|png|jpe?g|webp)(\?|$)/i.test(a.getAttribute('href')) || /schedule|agenda|timetable/i.test(a.textContent)) add(a.getAttribute('href'), a.textContent); });
  doc.querySelectorAll('img[src]').forEach(i => { if (/schedule|agenda|timetable/i.test(i.alt + i.getAttribute('src'))) add(i.getAttribute('src'), i.alt || 'Schedule picture'); });
  return { name: title || name, items, links: items.length < 3 ? links.filter(l => l.url !== url.href).slice(0, 12) : [] };
}
