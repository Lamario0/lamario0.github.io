// Finds the table in a page image (rendered PDF page, screenshot or photo).
// Looks for long straight colour changes, so it sees ruled lines and coloured blocks alike.

const EDGE = 26;      // brightness step that counts as an edge
const EDGE_DARK = 12; // ...inside dark fills, where a black rule is hard to see
const COVER = 0.6;    // share of a cell side that must be edge to count as a border

export function toGray(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { g, w, h };
}

function edgeMaps({ g, w, h }) {
  const H = new Uint8Array(w * h), V = new Uint8Array(w * h);
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) {
    const i = y * w + x;
    if (Math.abs(g[i] - g[i - w]) > (g[i] < 90 && g[i - w] < 90 ? EDGE_DARK : EDGE)) H[i] = 1;
    if (Math.abs(g[i] - g[i - 1]) > (g[i] < 90 && g[i - 1] < 90 ? EDGE_DARK : EDGE)) V[i] = 1;
  }
  return { H, V };
}

/** Drops short edge runs, so rows of lettering are never mistaken for a border. */
function longRuns(map, w, h, horizontal, min) {
  const out = new Uint8Array(map.length), n = horizontal ? h : w, len = horizontal ? w : h;
  const step = horizontal ? 1 : w;
  for (let p = 0; p < n; p++) {
    const base = horizontal ? p * w : p;
    let from = -1, lastOn = -9;
    for (let q = 0; q <= len; q++) {
      if (q < len && map[base + q * step]) { if (from < 0) from = q; lastOn = q; }
      else if (from >= 0 && (q === len || q - lastOn > 1)) {
        if (lastOn - from + 1 >= min) for (let k = from; k <= lastOn; k++) out[base + k * step] = 1;
        from = -1;
      }
    }
  }
  return out;
}

/** Positions along one axis where long edges run, plus how far those edges extend. */
function findLines(map, w, h, horizontal, minRun, tol) {
  const n = horizontal ? h : w, len = horizontal ? w : h;
  const at = horizontal ? (p, q) => map[p * w + q] : (p, q) => map[q * w + p];
  const score = new Float64Array(n);
  let lo = Infinity, hi = -1;
  for (let p = 1; p < n - 1; p++) {
    let run = 0, gap = 0;
    for (let q = 0; q <= len; q++) {
      const on = q < len && (at(p, q) || at(p - 1, q) || at(p + 1, q));
      if (on) { run += gap + 1; gap = 0; }
      else if (run && q < len && gap < 2) gap++;
      else {
        if (run >= minRun) { score[p] += run; lo = Math.min(lo, q - gap - run); hi = Math.max(hi, q - gap); }
        run = 0; gap = 0;
      }
    }
  }
  const out = [];
  for (let p = 0; p < n; p++) {
    if (!score[p]) continue;
    let e = p, sum = 0, wsum = 0;
    for (let q = p; q < n && q - e <= tol; q++) if (score[q]) { e = q; sum += score[q]; wsum += score[q] * q; }
    out.push(wsum / sum);
    p = e;
  }
  return { pos: out, lo, hi };
}

export function analyse(canvas) {
  const img = toGray(canvas), { w, h } = img;
  const { H, V } = edgeMaps(img);
  const tol = Math.max(3, Math.round(w / 300));
  const solidH = longRuns(H, w, h, true, w * 0.02), solidV = longRuns(V, w, h, false, w * 0.012);
  // Rules between half-hour rows often cross only the narrow time column, so short ones count too.
  const ys = findLines(solidH, w, h, true, w * 0.03, tol);
  const xs = findLines(V, w, h, false, w * 0.04, tol);
  // Cells cut off by a page break have side borders that run on past the last horizontal line.
  if (ys.pos.length && xs.hi > 0) {
    if (xs.lo < ys.pos[0] - tol * 3) ys.pos.unshift(xs.lo);
    if (xs.hi > ys.pos.at(-1) + tol * 3) ys.pos.push(xs.hi);
  }
  const side = (map, horizontal, cover) => (p, a, b) => {
    // share of the span a..b that has an edge within a few px of p
    p = Math.round(p);
    const inset = Math.min(4, (b - a) / 6);
    let hit = 0, tot = 0;
    for (let q = Math.round(a + inset); q < b - inset; q++) {
      tot++;
      for (let k = -tol; k <= tol; k++) {
        const x = horizontal ? q : p + k, y = horizontal ? p + k : q;
        if (x >= 0 && y >= 0 && x < w && y < h && map[y * w + x]) { hit++; break; }
      }
    }
    return tot > 0 && hit / tot >= cover;
  };
  return { w, h, tol, xs: xs.pos, ys: ys.pos, hLine: side(solidH, true, COVER), vLine: side(solidV, false, 0.85) };
}

/** Estimates tilt in degrees by finding the rotation that makes table lines sharpest. */
export function estimateSkew(canvas) {
  const s = Math.min(1, 700 / canvas.width);
  const c = document.createElement('canvas');
  c.width = canvas.width * s; c.height = canvas.height * s;
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  const { g, w, h } = toGray(c);
  const pts = [];
  for (let y = 1; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs(g[y * w + x] - g[(y - 1) * w + x]) > EDGE) pts.push(x - w / 2, y);
  const test = deg => {
    const t = Math.tan(deg * Math.PI / 180), bins = new Float64Array(h * 2);
    for (let i = 0; i < pts.length; i += 2) bins[Math.round(pts[i + 1] - pts[i] * t + h / 2)]++;
    let sum = 0;
    for (const b of bins) if (b) sum += b * b;
    return sum;
  };
  let best = 0, bs = test(0) * 1.02;
  for (let step of [0.5, 0.1]) {
    const c0 = best, r = step === 0.5 ? 6 : 0.5;
    for (let d = c0 - r; d <= c0 + r + 1e-9; d += step) { const v = test(d); if (v > bs) { bs = v; best = d; } }
  }
  return Math.abs(best) < 0.15 ? 0 : best;
}

export function rotate(canvas, deg) {
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.translate(c.width / 2, c.height / 2); x.rotate(-deg * Math.PI / 180);
  x.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return c;
}

/**
 * Joins the pages into one grid. Each cell gets `parts`: the page rectangles it covers.
 * A cell left open at the bottom of one page and the top of the next is treated as one cell.
 */
export function buildGrid(pages) {
  const W = pages[0].w;
  const all = pages.flatMap(p => p.xs.map(x => x * W / p.w)).sort((a, b) => a - b);
  const xs = [];
  for (const x of all) { const l = xs.at(-1); if (l && x - l.v <= pages[0].tol * 2) { l.v = (l.v * l.n + x) / (l.n + 1); l.n++; } else xs.push({ v: x, n: 1 }); }
  const X = xs.map(x => x.v), cols = X.length - 1;
  const rows = [];
  pages.forEach((p, i) => { for (let k = 0; k + 1 < p.ys.length; k++) rows.push({ p, i, a: p.ys[k], b: p.ys[k + 1] }); });
  if (cols < 2 || rows.length < 3) return null;

  const parent = Array.from({ length: rows.length * cols }, (_, i) => i);
  const find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const join = (a, b) => { parent[find(a)] = find(b); };
  rows.forEach((row, r) => {
    const { p } = row, k = p.w / W;
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols && !p.vLine(X[c + 1] * k, row.a, row.b)) join(r * cols + c, r * cols + c + 1);
      const next = rows[r + 1];
      if (!next) continue;
      const x0 = X[c] * k, x1 = X[c + 1] * k;
      const line = next.i === row.i ? p.hLine(row.b, x0, x1)
        : p.hLine(row.b, x0, x1) || next.p.hLine(next.a, X[c] * next.p.w / W, X[c + 1] * next.p.w / W);
      if (!line) join(r * cols + c, (r + 1) * cols + c);
    }
  });
  const groups = new Map();
  for (let r = 0; r < rows.length; r++) for (let c = 0; c < cols; c++) {
    const id = find(r * cols + c);
    const g = groups.get(id) ?? groups.set(id, { r0: r, r1: r, c0: c, c1: c }).get(id);
    g.r0 = Math.min(g.r0, r); g.r1 = Math.max(g.r1, r); g.c0 = Math.min(g.c0, c); g.c1 = Math.max(g.c1, c);
  }
  const cells = [...groups.values()].map(g => {
    const parts = [];
    for (let r = g.r0; r <= g.r1; r++) {
      const { i, a, b, p } = rows[r], l = parts.at(-1);
      if (l && l.page === i) l.y1 = b;
      else parts.push({ page: i, x0: X[g.c0] * p.w / W, x1: X[g.c1 + 1] * p.w / W, y0: a, y1: b });
    }
    return { r: g.r0, c: g.c0, rs: g.r1 - g.r0 + 1, cs: g.c1 - g.c0 + 1, parts, lines: [] };
  });
  return { rows: rows.length, cols, cells, xs: X.map(x => x / W) };
}

/** words: [{ text, x0, x1, y0, y1, font }] in page pixels -> lines, spotting wrapped text. */
export function wordsToLines(words, part) {
  const lines = [];
  for (const w of [...words].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1))) {
    const mid = (w.y0 + w.y1) / 2;
    const l = lines.find(l => Math.abs(l.mid - mid) < (w.y1 - w.y0) * 0.5);
    if (l) l.words.push(w); else lines.push({ mid, words: [w] });
  }
  const out = lines.map(l => {
    const ws = l.words.sort((a, b) => a.x0 - b.x0), h = ws[0].y1 - ws[0].y0;
    let text = '';
    ws.forEach((w, i) => { text += (i && w.x0 - ws[i - 1].x1 > h * 0.15 && !/\s$/.test(text) ? ' ' : '') + w.text; });
    text = text.replace(/\s+/g, ' ').trim();
    const x0 = ws[0].x0, x1 = Math.max(...ws.map(w => w.x1));
    return { text, x0, x1, h, font: ws[0].font, words: ws };
  }).filter(l => l.text);
  const first = out[0]?.font;
  return out.map((l, i) => {
    const r = { text: l.text, words: l.words };
    if (first !== undefined) r.bold = l.font === first;
    const p = out[i - 1];
    if (p && part && l.font === p.font) {
      // If the first word would have fit on the line above, the break was deliberate.
      const word = l.text.split(' ')[0].length / l.text.length * (l.x1 - l.x0);
      r.sure = l.font !== undefined;
      r.wraps = p.x1 - p.x0 + word + l.h * 0.5 > (part.x1 - part.x0) * 0.97;
    }
    return r;
  });
}

/**
 * Faint dividers (black on dark grey headers) can be missed. When a one-line cell spans several
 * columns and its words sit in clearly separate columns, split it. Returns the replacement cells.
 */
export function splitByGaps(cell, words, xs, pageWidth) {
  const part = cell.parts[0];
  if (cell.cs < 2 || cell.rs > 1 || cell.parts.length > 1 || words.length < 2) return null;
  const ws = [...words].sort((a, b) => a.x0 - b.x0), h = ws[0].y1 - ws[0].y0;
  if (ws.some(w => Math.abs(w.y0 - ws[0].y0) > h * 0.5)) return null;
  const cuts = [];
  for (let c = cell.c + 1; c < cell.c + cell.cs; c++) {
    const x = xs[c] * pageWidth, i = ws.findIndex(w => w.x0 > x);
    if (i > 0 && ws[i - 1].x1 < x && ws[i].x0 - ws[i - 1].x1 > h * 2) cuts.push({ c, x });
  }
  if (!cuts.length) return null;
  const edges = [{ c: cell.c, x: part.x0 }, ...cuts, { c: cell.c + cell.cs, x: part.x1 }];
  return edges.slice(1).map((e, i) => {
    const p = { ...part, x0: edges[i].x, x1: e.x };
    return { ...cell, c: edges[i].c, cs: e.c - edges[i].c, parts: [p], lines: wordsToLines(ws.filter(w => w.x0 >= p.x0 && w.x0 < p.x1), p) };
  });
}

/**
 * Room names and the day can share one solid band with no rule between them. Gives each line of such
 * a full-width cell its own row, so the day is recognised and the rooms are split into columns.
 */
export function splitBands(grid, pageWidthOf, isDay) {
  for (const cell of [...grid.cells].sort((a, b) => b.r - a.r)) {
    if (cell.cs < grid.cols || cell.parts.length > 1 || cell.lines.length < 2 || !cell.lines.some(l => isDay(l.text))) continue;
    const n = cell.lines.length, extra = Math.max(0, n - cell.rs);
    for (const c of grid.cells) if (c.r > cell.r) c.r += extra;
    const rows = cell.lines.flatMap((l, i) => {
      const one = { ...cell, r: cell.r + i, rs: i === n - 1 ? cell.rs + extra - i : 1, lines: [l] };
      return (!isDay(l.text) && splitByGaps(one, l.words, grid.xs, pageWidthOf(cell.parts[0].page))) || [one];
    });
    grid.cells.splice(grid.cells.indexOf(cell), 1, ...rows);
    grid.rows += extra;
  }
}
