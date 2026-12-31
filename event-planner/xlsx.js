// Minimal .xlsx / .csv reader: cell text (with real dates and times), bold runs and merged cells.
import { unzipSync, strFromU8 } from './lib/fflate.mjs';

const colIndex = ref => [...ref.replace(/\d/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const kids = (el, name) => [...el.getElementsByTagNameNS('*', name)];

function fmtDate(serial, code, d1904) {
  const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
  const hasTime = /h|am\/pm/.test(c), hasDate = /[dy]/.test(c) || (/m/.test(c) && !hasTime);
  const total = Math.round(serial * 1440), mins = ((total % 1440) + 1440) % 1440;
  const out = [];
  if (hasDate) {
    const d = new Date(Date.UTC(1899, 11, 30) + (Math.floor(total / 1440) + (d1904 ? 1462 : 0)) * 864e5);
    out.push(d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }));
  }
  if (hasTime) out.push(`${Math.floor(mins / 60) % 12 || 12}:${String(mins % 60).padStart(2, '0')} ${mins < 720 ? 'AM' : 'PM'}`);
  return out.join(' ');
}

export function readXlsx(bytes) {
  let total = 0;
  const files = unzipSync(bytes, { filter: f => {
    if (!/\.(xml|rels)$/.test(f.name)) return false;
    if ((total += f.originalSize) > 150e6) throw new Error('This spreadsheet is too large to open.');
    return true;
  } });
  const xml = p => (files[p] ? new DOMParser().parseFromString(strFromU8(files[p]), 'application/xml') : null);
  const wb = xml('xl/workbook.xml');
  if (!wb) throw new Error('This does not look like an .xlsx spreadsheet.');
  const rels = Object.fromEntries(kids(xml('xl/_rels/workbook.xml.rels'), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const d1904 = ['1', 'true'].includes(kids(wb, 'workbookPr')[0]?.getAttribute('date1904'));

  const styles = xml('xl/styles.xml');
  const fmts = {}, xfs = [], boldFonts = [];
  if (styles) {
    for (const f of kids(styles, 'numFmt')) fmts[f.getAttribute('numFmtId')] = f.getAttribute('formatCode');
    const isBold = f => { const b = kids(f, 'b')[0]; return !!b && !['0', 'false'].includes(b.getAttribute('val')); };
    const fonts = kids(styles, 'fonts')[0];
    if (fonts) boldFonts.push(...kids(fonts, 'font').map(isBold));
    const cx = kids(styles, 'cellXfs')[0];
    if (cx) for (const x of kids(cx, 'xf')) xfs.push({ fmt: +x.getAttribute('numFmtId'), bold: boldFonts[+x.getAttribute('fontId')] ?? false });
  }
  const BUILTIN = { 14: 'm/d/yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm am/pm', 19: 'h:mm am/pm', 20: 'h:mm', 21: 'h:mm', 22: 'm/d/yy h:mm', 45: 'h:mm', 46: 'h:mm', 47: 'h:mm' };
  const dateCode = s => {
    const id = xfs[s]?.fmt, code = fmts[id] ?? BUILTIN[id];
    return code && /[dyhm]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) ? code : null;
  };

  // Rich text -> lines of { text, bold }; bold is decided by the first run on each line.
  const rich = si => {
    const runs = [...si.children].filter(e => e.localName === 'r');
    const get = e => kids(e, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
    if (!runs.length) return { text: get(si) };
    const lines = [{ text: '', bold: undefined }];
    for (const r of runs) {
      const rp = kids(r, 'rPr')[0], b = rp ? kids(rp, 'b')[0] : null;
      const bold = rp ? !!b && b.getAttribute('val') !== '0' : null;
      get(r).split(/\r?\n/).forEach((t, i) => {
        if (i) lines.push({ text: '', bold: undefined });
        const l = lines.at(-1);
        if (t.trim() && l.bold === undefined) l.bold = bold;
        l.text += t;
      });
    }
    return { lines };
  };
  const sst = xml('xl/sharedStrings.xml');
  const strings = sst ? [...sst.documentElement.children].filter(e => e.localName === 'si').map(rich) : [];

  const sheets = [];
  for (const s of kids(wb, 'sheet')) {
    if (s.getAttribute('state') && s.getAttribute('state') !== 'visible') continue;
    const rid = [...s.attributes].find(a => a.localName === 'id' && a.name !== 'sheetId')?.value;
    const target = rels[rid];
    if (!target) continue;
    const doc = xml(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    if (!doc) continue;
    const cells = [], at = new Map();
    let rows = 0, cols = 0, r = -1;
    const hiddenRows = new Set();
    for (const row of kids(doc, 'row')) {
      r = row.hasAttribute('r') ? +row.getAttribute('r') - 1 : r + 1;
      if (['1', 'true'].includes(row.getAttribute('hidden'))) { hiddenRows.add(r); continue; }
      let c = -1;
      for (const cell of kids(row, 'c')) {
        c = cell.hasAttribute('r') ? colIndex(cell.getAttribute('r')) : c + 1;
        const type = cell.getAttribute('t'), v = kids(cell, 'v')[0]?.textContent ?? '';
        const style = +(cell.getAttribute('s') || 0);
        let val;
        if (type === 's') val = strings[+v] ?? { text: '' };
        else if (type === 'inlineStr') val = rich(kids(cell, 'is')[0]);
        else if (type === 'e' || type === 'b') val = { text: '' };
        else if (!type || type === 'n') { const code = v !== '' && dateCode(style); val = { text: code ? fmtDate(+v, code, d1904) : v }; }
        else val = { text: v };
        const whole = xfs[style]?.bold;
        const lines = (val.lines ?? val.text.split(/\r?\n/).map(text => ({ text })))
          .map(l => ({ text: l.text, bold: l.bold ?? whole })).filter(l => l.text.trim());
        if (!lines.length) continue;
        const o = { r, c, rs: 1, cs: 1, lines };
        cells.push(o); at.set(r + ',' + c, o);
        rows = Math.max(rows, r + 1); cols = Math.max(cols, c + 1);
      }
    }
    for (const m of kids(doc, 'mergeCell')) {
      const [a, b] = m.getAttribute('ref').split(':');
      const r0 = parseInt(a.replace(/\D/g, '')) - 1, c0 = colIndex(a), r1 = parseInt(b.replace(/\D/g, '')) - 1, c1 = colIndex(b);
      const o = at.get(r0 + ',' + c0);
      if (o) { o.rs = r1 - r0 + 1; o.cs = c1 - c0 + 1; rows = Math.max(rows, r1 + 1); cols = Math.max(cols, c1 + 1); }
    }
    sheets.push({ name: s.getAttribute('name'), grid: { rows, cols, cells } });
  }
  return sheets;
}

export function readCsv(text) {
  const head = text.slice(0, 2000);
  const sep = ['\t', ';', ','].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows = [[]];
  let cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch !== '"') cur += ch; else if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
    else if (ch === '"' && !cur) q = true;
    else if (ch === sep) { rows.at(-1).push(cur); cur = ''; }
    else if (ch === '\n') { rows.at(-1).push(cur); cur = ''; rows.push([]); }
    else if (ch !== '\r') cur += ch;
  }
  rows.at(-1).push(cur);
  const cells = rows.flatMap((row, r) => row.map((t, c) => ({ r, c, rs: 1, cs: 1, lines: t.split('\n').filter(x => x.trim()).map(text => ({ text })) }))).filter(c => c.lines.length);
  return { rows: rows.length, cols: Math.max(...rows.map(r => r.length)), cells };
}
