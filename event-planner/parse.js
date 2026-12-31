// Turns a grid of cells (from a spreadsheet, web table, PDF or photo) into schedule items.
// Pure functions, no DOM: tested by tests/parse.test.mjs.
//
// Grid: { rows, cols, cells: [{ r, c, rs, cs, lines: [{ text, bold?, wraps? }] }] }
//   bold  - true/false when the source tells us, undefined when unknown
//   wraps - this line looks like a continuation of the one before it (sure: false = only a guess)
// Item: { date, day, start, end, sort, title, details[], room, cat, tags[] }
//   start/end are minutes after midnight of `date`; after-midnight times run past 1440.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY_RE = '(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?)';
const MON_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const TIME = String.raw`(?:(noon|midnight)|(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?(?:\.?m\b\.?)?)`;
const RANGE_RE = new RegExp(String.raw`(?<![\d:/$#])${TIME}\s*(?:-|–|—|~|\bto\b|\buntil\b|\btill?\b)+\s*${TIME}(?![\d:/%])`, 'i');
const SINGLE_RE = new RegExp(String.raw`(?<![\d:\/$#])(?:\b(noon|midnight)\b(?!\s+\p{L})|(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?|(\d{1,2}):(\d{2}))(?!\d)`, 'iu');

const clean = s => String(s ?? '').replace(/[\u00a0\s]+/g, ' ').trim();

function hour(h, mer) {
  if (mer) return (h % 12) + (mer.toLowerCase() === 'p' ? 12 : 0);
  return h;
}

/** First time or time range in the text: { start, end, index, length } or null. */
export function parseTime(text) {
  const s = String(text ?? '');
  const m = RANGE_RE.exec(s);
  if (m) {
    const [, aw, ah, am, ax, bw, bh, bm, bx] = m;
    const explicit = aw || bw || ax || bx || (am && bm);
    const ok = (h, mm, w) => w || (+h <= 24 && +(mm ?? 0) < 60);
    if (explicit && ok(ah, am, aw) && ok(bh, bm, bw)) {
      const word = w => (/noon/i.test(w) ? 720 : 1440);
      let a, b;
      const A = +ah * 60 + +(am ?? 0), B = +bh * 60 + +(bm ?? 0);
      if (aw) a = word(aw); else if (ax) a = hour(+ah, ax) * 60 + +(am ?? 0);
      if (bw) b = word(bw); else if (bx) b = hour(+bh, bx) * 60 + +(bm ?? 0);
      if (a === undefined && b === undefined) {
        const military = +ah > 12 || +bh > 12 || /^0/.test(ah);
        a = military || +ah >= 8 ? A : A + 720;
        b = military ? B : B + (B % 720 === B && B <= a ? 720 : 0);
      } else if (a === undefined) {
        // "10 - 11 pm": the start borrows whichever half of the day puts it just before the end.
        const opts = +ah > 12 ? [A] : [A % 720, (A % 720) + 720];
        const span = o => ((b - o) % 1440 + 1440) % 1440 || 1440;
        a = opts.sort((x, y) => span(x) - span(y))[0];
      } else if (b === undefined) {
        const opts = +bh > 12 ? [B] : [B % 720, (B % 720) + 720];
        const span = o => ((o - a) % 1440 + 1440) % 1440 || 1440;
        b = opts.sort((x, y) => span(x) - span(y))[0];
      }
      if (a >= 1440 && !(aw)) a -= 1440;
      while (b <= a) b += 1440;
      return { start: a, end: b, index: m.index, length: m[0].length };
    }
  }
  const n = SINGLE_RE.exec(s);
  if (!n) return null;
  let start;
  if (n[1]) start = /noon/i.test(n[1]) ? 720 : 1440;
  else if (n[2]) { if (+n[2] > 12 || +(n[3] ?? 0) > 59) return null; start = hour(+n[2], n[4]) * 60 + +(n[3] ?? 0); }
  else {
    if (+n[5] > 23 || +n[6] > 59) return null;
    // No am/pm: 1:00-7:59 is almost always afternoon at an event; "07:30" is 24-hour style.
    const h = +n[5];
    start = (h >= 1 && h < 8 && !n[5].startsWith('0') ? h + 12 : h) * 60 + +n[6];
  }
  return { start, end: null, index: n.index, length: n[0].length };
}

const DAY_FULL = new RegExp(
  String.raw`^\W*(?:day\s*\d+\W*)?(${DAY_RE})?\b[\s,.\-–|(]*(?:(${MON_RE})\.?\s*(\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MON_RE})|(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?|(\d{4})-(\d{2})-(\d{2}))?[\s,)]*(20\d\d)?\W*(?:schedule|night|evening|events?|workshops)?\W*$`, 'i');

/** Recognises text that is only a day heading, e.g. "FRIDAY, OCTOBER 31st". */
export function parseDay(text) {
  // "Thursday, December 31st (New Year's Eve)": the note in brackets isn't part of the date.
  const s = clean(text).replace(/(\d(?:st|nd|rd|th)?|day)\s*\([^)]*\)\W*$/i, '$1');
  if (!s || s.length > 48) return null;
  const plain = /^\W*day\s*(\d+)\W*$/i.exec(s);
  if (plain) return { label: s, weekday: null, month: null, dom: null, year: null };
  const m = DAY_FULL.exec(s);
  if (!m || !(m[1] || m[2] || m[5] || m[6] || m[9])) return null;
  const weekday = m[1] ? DAYS.findIndex(d => d.startsWith(m[1].slice(0, 3).toLowerCase())) : null;
  const mon = m[2] || m[5];
  let month = mon ? MONTHS.findIndex(x => x.startsWith(mon.slice(0, 3).toLowerCase())) : null;
  let dom = +(m[3] || m[4] || 0) || null;
  let year = m[12] ? +m[12] : null;
  if (m[6]) { month = +m[6] - 1; dom = +m[7]; if (m[8]) year = +m[8] < 100 ? 2000 + +m[8] : +m[8]; }
  if (m[9]) { year = +m[9]; month = +m[10] - 1; dom = +m[11]; }
  if (month !== null && (month > 11 || dom < 1 || dom > 31)) return null;
  return { label: s, weekday, month, dom, year };
}

const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Works out the full date. A weekday pins down the year when the schedule leaves it off. */
export function resolveDate(day, hintYear, today = new Date()) {
  if (!day || day.month === null || !day.dom) return null;
  if (day.year) return iso(day.year, day.month, day.dom);
  const y0 = today.getFullYear();
  const fits = y => day.weekday === null || new Date(y, day.month, day.dom).getDay() === day.weekday;
  if (hintYear && fits(hintYear)) return iso(hintYear, day.month, day.dom);
  const dist = y => Math.abs(new Date(y, day.month, day.dom) - today);
  const years = [y0 - 2, y0 - 1, y0, y0 + 1, y0 + 2].filter(fits).sort((a, b) => dist(a) - dist(b));
  return iso(years[0] ?? hintYear ?? y0, day.month, day.dom);
}

const LEVEL_RE = /\b(all levels?|level\s*\d(?:\s*(?:[-&+/]|and|to)\s*\d)?\+?|beginners?|newcomers?|novice|intermediate|advanced|all[- ]?stars?|champions?|masters)\b/gi;
const FILLER_RE = /\bopen for\s+private|\bprivate lessons?\b|^\W*(?:ballroom|room)?\s*closed\W*$/i;

// A level in brackets after a class name: "Whips (WCS Level 1)", "Styling (All Levels)".
const CLASS_LEVEL_RE = /\(((?:(?:wcs|cs)\b[\s,\-–]*)+[^)]*|all levels?|level\s[^)]*)\)/i;

const COMP_RE = /\bjack\s*(&|and|n|'n')\s*jill|\bstrictly\b|\bprelims?\b|\b(semi-?)?finals?\b|\bsemis\b|\broutines?\b(?! intensive)|\bcompetitions?\b|\bcompetitors\b|\bawards?\b|\brising star\b|\btournament\b|\binvitational\b/i;

export function categorize(title, details) {
  const all = [title, ...details].join(' ');
  if (/^\W*(?:ballroom|room)?\s*(?:closed|cleaning)\W*$/i.test(title)) return 'filler';
  if (FILLER_RE.test(all)) return 'filler';
  if (/\bregistration\b|\bcut ?-?off\b|\bmeeting\b|\bdoors open\b|\bcheck-?in\b/i.test(all)) return 'info';
  if (CLASS_LEVEL_RE.test(title)) return 'workshop';
  if (COMP_RE.test(title)) return 'comp';
  if (/\b(workshops?|intensive|master ?class|class|seminar|lesson|panel|lecture|bootcamp|training|keynote|session)\b/i.test(all)) return 'workshop';
  if (details.some(d => /^\W*(all levels?|level\s*\d.*|beginners?|intermediate|advanced)\W*$/i.test(d) || /\b(only|exclusive)\W*$/i.test(d))) return 'workshop';
  if (COMP_RE.test(all)) return 'comp';
  if (/\bsocial\b|\bparty\b|\breception\b|\bdancing\b|\bwarm-?\s?up\b|\bmeet-?up\b|\bmixer\b|\bceremon(y|ies)\b|\bhikers?\b|\bdinner\b|\blunch\b|\bbreakfast\b/i.test(all)) return 'social';
  return 'other';
}

function tagsFor(title, details) {
  const tags = new Set();
  // A line like "Level 3" is the class level; a competition's list of divisions is not.
  for (const d of details) {
    const found = d.match(LEVEL_RE);
    if (!found || clean(d.replace(LEVEL_RE, '').replace(/\b(wsdc|only|exclusive|and|for|to)\b|\W/gi, '')).length > 0) continue;
    if (/\bwsdc\b/i.test(d) || found.length === 1) tags.add(niceLevel(d));
  }
  const inTitle = CLASS_LEVEL_RE.exec(title);
  if (inTitle) {
    const lv = clean(inTitle[1].replace(/\b(wcs|cs)\b[\s,\-–]*/gi, '').replace(/^level (?!\d)/i, ''));
    if (lv) tags.add(/^all levels?$/i.test(lv) ? 'All Levels' : lv);
  }
  const all = [title, ...details].join(' ');
  if (/\badded cost\b|\bextra (cost|fee)\b/i.test(all)) tags.add('Added cost');
  if (/\bfree\b/i.test(all)) tags.add('Free');
  return [...tags];
}
const niceLevel = s => clean(s).replace(/\s*-\s*/g, ' - ').replace(/^\W+|\W+$/g, '').toLowerCase()
  .replace(/\b[a-z]/g, x => x.toUpperCase()).replace(/Wsdc/, 'WSDC').replace(/^All Level$/, 'All Levels');

const GENERIC_RE = /^\W*(?:wcs |dance )?(?:workshop|intensive|class|seminar|panel|session)\W*$/i;
const tidy = s => clean(s).replace(/\*{2,}/g, '').replace(/\s+([,:;])/g, '$1').replace(/^[\s\-–—:|,!]+|[\s\-–—:|,]+$/g, '').trim();

/** Splits a cell's lines into a title and detail lines. */
export function splitTitle(lines) {
  // Bold marks the title in most designed schedules, when it only covers part of the cell.
  const mixed = lines.some(l => l.bold === true) && lines.some(l => l.bold === false);
  const useBold = mixed && lines[0].bold === true;
  let title = lines[0].text, i = 1;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.wraps) title += ' ' + l.text;
    else if (useBold && l.bold && !GENERIC_RE.test(title)) title += ' · ' + l.text;
    else break;
  }
  if (GENERIC_RE.test(title) && i < lines.length) {
    title = tidy(title) + ': ' + lines[i++].text;
    while (i < lines.length && lines[i].wraps) title += ' ' + lines[i++].text;
  }
  const details = [];
  for (; i < lines.length; i++) {
    if (lines[i].wraps && lines[i].sure !== false && details.length) details[details.length - 1] += ' ' + lines[i].text;
    else details.push(lines[i].text);
  }
  return { title: tidy(title), details: details.map(tidy).filter(Boolean) };
}

function makeItem(lines, ctx) {
  lines = lines.map(l => ({ ...l, text: clean(l.text) })).filter(l => l.text);
  if (!lines.length) return null;
  let { start = null, end = null } = ctx;
  // A time range written inside the cell is more precise than the row it sits in.
  for (let i = 0; i < lines.length; i++) {
    const t = parseTime(lines[i].text);
    if (!t || (t.end === null && !(i === 0 && t.index < 3) && start !== null)) continue;
    // "Rehearsal (5:30 PM - 6:00 PM)" further down times one part of the slot, not all of it.
    if (i > 0 && start !== null && lines[i].text[t.index - 1] === '(') continue;
    start = t.start; end = t.end;
    const rest = tidy(lines[i].text.slice(0, t.index) + ' ' + lines[i].text.slice(t.index + t.length));
    if (rest) lines[i] = { ...lines[i], text: rest };
    else if (lines.length > 1) lines.splice(i, 1);
    break;
  }
  // "Open Dancing (till 4 AM)" says when it really ends.
  const till = start !== null && /\b(?:un)?till?\s+(.*)$/i.exec(lines[0].text);
  const stop = till && parseTime(till[1]);
  if (stop && stop.index === 0 && stop.end === null) { end = stop.start; while (end <= start) end += 1440; if (end - start > 720) end = ctx.end ?? null; }
  let { title, details } = splitTitle(lines);
  let cat = categorize(title, details);
  if (cat === 'filler' && !/\b(closed|cleaning)\W*$/i.test(title)) { title = [title, ...details].join(' '); details = []; }
  if (cat === 'other' && start === null) cat = 'info';
  if (!/[\p{L}\p{N}]{2}/u.test(title) || /^[ap]\.?m\.?$/i.test(title)) return null;
  return { start, end, title, details, room: ctx.room || '', cat, tags: tagsFor(title, details) };
}

const cellText = c => clean(c.lines.map(l => l.text).join(' '));

function transpose(g) {
  return { rows: g.cols, cols: g.rows, cells: g.cells.map(x => ({ ...x, r: x.c, c: x.r, rs: x.cs, cs: x.rs })) };
}

/** Is this cell essentially just a time ("7:00 PM - 7:45 PM", "6:00 PM- Doors Open")? */
function timeCell(text) {
  text = text.replace(/\b(\d{1,2})([0-5]\d)\s*([ap]m)\b/gi, '$1:$2 $3'); // "515PM", a dropped colon
  const t = parseTime(text);
  if (!t || t.index > 3) return null;
  const rest = tidy(text.slice(t.index + t.length));
  return rest.length > 24 ? null : { ...t, rest };
}

/** Main entry: grid -> items. ctx = { hintYear, today, day } (day = heading that came before the grid). */
export function gridToItems(grid, ctx = {}) {
  let cells = grid.cells.filter(c => cellText(c));
  if (!cells.length) return [];
  const g = { ...grid, cells };
  return listToItems(g, ctx) ?? matrixToItems(g, ctx);
}

const COLS = {
  day: /^(day|date|when)$/i, time: /^(time|times|start( time)?|starts?|begins?|when|hours?)$/i, end: /^(end( time)?|ends?|finish)$/i,
  title: /^(event|title|event (name|title)|session( (name|title))?|activity|workshop( (name|title))?|class( name)?|name|what|topic|program(me)?)$/i,
  room: /^(room|location|where|venue|place|stage|track|ballroom)$/i,
};

/** "One row per event" tables with labelled columns. */
function listToItems(g, ctx) {
  const at = new Map(g.cells.map(c => [c.r + ',' + c.c, c]));
  const headers = {};
  let headerRow = -1;
  for (let r = 0; r < Math.min(g.rows, 15) && headerRow < 0; r++) {
    const found = {};
    for (let c = 0; c < g.cols; c++) {
      const cell = at.get(r + ',' + c);
      if (!cell) continue;
      const key = Object.keys(COLS).find(k => !(k in found) && COLS[k].test(cellText(cell)));
      if (key) found[key] = c;
    }
    if ('title' in found && ('time' in found || 'day' in found)) { Object.assign(headers, found); headerRow = r; }
  }
  if (headerRow < 0) return null;
  const covering = (r, c) => g.cells.find(x => r >= x.r && r < x.r + x.rs && c >= x.c && c < x.c + x.cs);
  const items = [];
  let day = ctx.day ?? null, prev = null;
  for (let r = headerRow + 1; r < g.rows; r++) {
    const row = g.cells.filter(x => x.r === r);
    if (row.length === 1 && parseDay(cellText(row[0]))) { day = parseDay(cellText(row[0])); prev = null; continue; }
    const get = k => (k in headers ? covering(r, headers[k]) : null);
    const own = get('title');
    if (!own || own.r !== r) continue;
    const dayCell = get('day');
    if (dayCell) { const d = parseDay(cellText(dayCell)); if (d) { if (d.label !== day?.label) prev = null; day = d; } }
    let t = get('time') && parseTime(cellText(get('time')));
    if (!t && dayCell) t = parseTime(cellText(dayCell));
    let start = t?.start ?? null, end = t?.end ?? null;
    if (get('end')) { const e = parseTime(cellText(get('end'))); if (e) { end = e.start; if (start !== null && end <= start) end += 1440; } }
    const used = new Set(Object.values(headers));
    const details = row.filter(x => !used.has(x.c) && x.c !== own.c).flatMap(x => x.lines.map(l => ({ text: l.text, bold: false })));
    const item = makeItem([...own.lines.map(l => ({ ...l, bold: undefined })), ...details], { start, end, room: get('room') ? cellText(get('room')) : '' });
    if (item) { prev = finish(item, day, prev, ctx); items.push(item); }
  }
  return items;
}

function finish(item, day, prevStart, ctx) {
  item.day = day?.label ?? '';
  item.date = resolveDate(day, ctx.hintYear, ctx.today);
  // 12:00 AM - 4:59 AM belongs to the night before.
  if (item.start !== null && item.start < 300) { item.start += 1440; if (item.end !== null) item.end += 1440; }
  item.sort = item.start ?? prevStart ?? 0;
  return item.start ?? prevStart;
}

/** Photos: rows run in time order, so a time that breaks the order was misread. Fix from neighbours and flag. */
function repairTimes(timeRows, rowTime, rowDay) {
  const late = m => (m < 300 ? m + 1440 : m);
  const ranged = timeRows.filter(r => rowTime[r].end !== null).length > timeRows.length * 0.6;
  timeRows.forEach((r, i) => {
    const near = k => (timeRows[k] !== undefined && rowDay[timeRows[k]] === rowDay[r] ? rowTime[timeRows[k]] : null);
    const t = rowTime[r], p = near(i - 1), n = near(i + 1);
    const ns = n && (!p || late(n.start) >= late(p.start)) ? n.start : null;
    if ((p && late(t.start) < late(p.start)) || (ns !== null && late(t.start) >= late(ns))) {
      t.unsure = true;
      if (p) { t.start = p.end !== null ? p.end % 1440 : p.start; t.end = null; }
    }
    if (!p && ns !== null && t.end !== null && t.end - t.start > 300) {
      t.unsure = true;
      t.start = t.end % 1440 - 60; t.end %= 1440; // an implausibly long first slot: trust its end
    }
    if (ranged && t.end === null) {
      t.unsure = true;
      if (ns !== null) { t.end = ns; while (t.end <= t.start) t.end += 1440; if (t.end - t.start > 300) t.end = null; }
    }
  });
}

/** Times down one side, rooms (or days) across the top, with merged cells. */
function matrixToItems(g, ctx) {
  const timesIn = (cells, key) => {
    const n = {};
    for (const c of cells) if (c.cs * c.rs < g.cols * g.rows && timeCell(cellText(c))) n[c[key]] = (n[c[key]] || 0) + 1;
    return n;
  };
  let byCol = timesIn(g.cells, 'c'), byRow = timesIn(g.cells, 'r');
  const max = o => Math.max(0, ...Object.values(o));
  if (max(byRow) >= 3 && max(byRow) > max(byCol) * 1.5) { g = transpose(g); byCol = timesIn(g.cells, 'c'); }
  if (!max(byCol)) return [];
  // Leftmost column holding a good share of the times; further such columns are repeats (or an end time).
  const timeCols = Object.keys(byCol).map(Number).filter(c => byCol[c] >= max(byCol) * 0.6).sort((a, b) => a - b);
  const tc = timeCols[0];
  const endCol = timeCols.includes(tc + 1) ? tc + 1 : -1;
  const skip = new Set(timeCols);

  const rowsCells = Array.from({ length: g.rows }, () => []);
  for (const c of g.cells) rowsCells[c.r]?.push(c);
  const rowTime = new Array(g.rows).fill(null);   // {start,end,id}
  const isBanner = new Set();
  const rowDay = new Array(g.rows).fill(null);
  const headerCells = [];                         // {r, c, cs, text, day}
  const timeRows = [];
  let day = ctx.day ?? null, awaitingHeader = true, last = null;
  const extra = [];

  for (let r = 0; r < g.rows; r++) {
    const row = rowsCells[r];
    const time = row.find(c => c.c === tc && c.cs === 1 && timeCell(cellText(c)));
    const wide = row.find(c => c.c <= tc && c.cs > 1 && c.c + c.cs > tc + 1) || (row.length === 1 && !time && (row[0].c <= tc || parseDay(cellText(row[0]))) ? row[0] : null);
    const coveredByTime = g.cells.some(c => c.c === tc && c.r < r && c.r + c.rs > r);
    if (wide && !coveredByTime) {
      const d = parseDay(cellText(wide));
      if (d) { day = d; awaitingHeader = true; last = null; }
      else isBanner.add(wide);
      rowDay[r] = day;
      if (d) isBanner.add(wide), wide.isDay = true;
      if (row.length === 1) continue;
    }
    rowDay[r] = day;
    if (time) {
      const t = timeCell(cellText(time));
      if (endCol >= 0) {
        const e = row.find(c => c.c === endCol && timeCell(cellText(c)));
        if (e) { t.end = timeCell(cellText(e)).start; if (t.end <= t.start) t.end += 1440; }
      }
      awaitingHeader = false;
      last = null;
      for (let k = r; k < r + time.rs; k++) rowTime[k] = { start: t.start, end: t.end, row: r, merged: true };
      rowTime[r].merged = time.rs > 1;
      timeRows.push(r);
      if (t.rest) extra.push({ r, item: makeItem([{ text: t.rest }], { start: t.start, end: t.end }) });
      last = rowTime[r];
      continue;
    }
    if (rowTime[r]) continue; // inside a merged time cell
    const label = row.find(c => c.c === tc);
    const others = row.filter(c => c.c !== tc && !skip.has(c.c));
    if ((label && COLS.time.test(cellText(label))) || (awaitingHeader && others.length >= 2)) {
      for (const c of others) headerCells.push({ r, c: c.c, cs: c.cs, text: cellText(c), day: parseDay(cellText(c)), cell: c });
      awaitingHeader = false; last = null;
      continue;
    }
    // A row with nothing in the time column continues the time above it.
    if (last && !label) rowTime[r] = { ...last, loose: true };
    else if (label && others.length && timeRows.length) {
      // A time we can't read: keep the events, and place them right after the row above.
      const p = rowTime[timeRows.at(-1)];
      last = null;
      for (let k = r; k < r + label.rs; k++) rowTime[k] = { start: p.end ?? p.start, end: null, row: r, merged: true, unsure: true };
    }
  }

  if (ctx.ocr) repairTimes(timeRows, rowTime, rowDay);

  // Schedules that list only start times: each slot runs until the next one.
  const openEnded = timeRows.filter(r => rowTime[r].end === null).length > timeRows.length * 0.7;
  const nextStart = r => {
    const n = timeRows.find(x => x > r);
    if (n === undefined || rowDay[n] !== rowDay[r]) {
      // Last slot of the day: when the rows run at a steady pace, assume it keeps that pace.
      const last = timeRows.filter(x => x <= r && rowDay[x] === rowDay[r]).slice(-4).map(x => rowTime[x].start);
      const steps = last.slice(1).map((v, i) => (v - last[i] + 1440) % 1440);
      return steps.length === 3 && steps[0] <= 60 && steps.every(v => v === steps[0]) ? rowTime[r].start + steps[0] : null;
    }
    let s = rowTime[n].start;
    if (s <= rowTime[r].start) s += 1440;
    return s - rowTime[r].start < 360 ? s : null;
  };

  const headerSet = new Set(headerCells.map(h => h.cell));
  const headerFor = (c, r) => {
    for (let i = headerCells.length - 1; i >= 0; i--) {
      const h = headerCells[i];
      if (h.r < r && c >= h.c && c < h.c + h.cs) return h;
    }
    return null;
  };

  const items = [];
  const open = new Map(); // column -> block being built from loose rows
  const blocks = [];
  const sorted = [...g.cells].sort((a, b) => a.r - b.r || a.c - b.c);
  for (const c of sorted) {
    if (headerSet.has(c) || c.isDay) continue;
    const banner = isBanner.has(c);
    if (!banner && (c.c === tc || skip.has(c.c))) continue;
    if (!banner && !rowTime[c.r]) continue;
    if (banner && !rowDay[c.r]) continue; // legends and titles above the first day
    if (banner) { blocks.push({ c, r: c.r, endRow: c.r + c.rs - 1, lines: [...c.lines], banner }); continue; }
    const prev = open.get(c.c);
    if (rowTime[c.r].loose && c.rs === 1 && prev && prev.c.cs === c.cs && prev.endRow === c.r - 1 && rowTime[prev.r].row === rowTime[c.r].row && !parseTime(cellText(c))) {
      prev.lines.push(...c.lines); prev.endRow = c.r;
      continue;
    }
    const b = { c, r: c.r, endRow: c.r + c.rs - 1, lines: [...c.lines] };
    blocks.push(b); open.set(c.c, b);
  }

  const seen = {};
  const push = (item, d, order) => {
    if (!item) return;
    const key = d?.label ?? '';
    seen[key] = finish(item, d, seen[key], ctx) ?? seen[key];
    item.order = order;
    items.push(item);
  };
  const queue = [...blocks.map(b => ({ b, r: b.r })), ...extra].sort((a, b) => a.r - b.r);
  for (const q of queue) {
    if (q.item !== undefined) { push(q.item, rowDay[q.r], items.length); continue; }
    const { b } = q;
    let start = null, end = null, room = '', d = rowDay[b.r];
    if (!b.banner) {
      const t = rowTime[b.r];
      start = t.start;
      let lastRow = b.endRow;
      while (lastRow > b.r && !rowTime[lastRow]) lastRow--;
      const e = rowTime[lastRow] ?? t;
      end = e.end ?? (openEnded ? nextStart(e.row) : null);
      if (end !== null) while (end <= start) end += 1440;
      const hs = [];
      for (let k = b.c.c; k < b.c.c + b.c.cs; k++) { const h = headerFor(k, b.r); if (h && !hs.includes(h)) hs.push(h); }
      if (hs.length && hs.every(h => h.day)) { for (const h of hs) push(makeItem(b.lines, { start, end }), h.day, items.length); continue; }
      room = hs.filter(h => !h.day).map(h => h.text).join(' + ');
    }
    const item = makeItem(b.lines, { start, end, room, banner: b.banner });
    if (item && !b.banner && rowTime[b.r].unsure) item.unsure = true;
    push(item, d, items.length);
  }
  return items;
}

/** Fallback for plain text: day headings followed by "time  event" lines. */
export function textToItems(text, ctx = {}) {
  const items = [];
  let day = ctx.day ?? null, prev = null, cur = null;
  const flush = () => {
    if (cur?.lines.length) {
      const it = makeItem(cur.lines, { start: cur.start, end: cur.end });
      if (it) { prev = finish(it, cur.day, prev, ctx); items.push(it); }
    }
    cur = null;
  };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = clean(raw);
    if (!line) { if (cur?.lines.length) flush(); continue; }
    const d = parseDay(line);
    if (d) { flush(); day = d; prev = null; continue; }
    const t = parseTime(line);
    if (t && (t.index < 4 || t.index + t.length > line.length - 2)) {
      flush();
      const rest = tidy(line.slice(0, t.index) + ' ' + line.slice(t.index + t.length));
      cur = { start: t.start, end: t.end, day, lines: rest ? [{ text: rest }] : [] };
    } else if (cur && cur.lines.length < 5) cur.lines.push({ text: line });
  }
  flush();
  return items;
}

export const yearHint = s => { const m = /(?<!\d)(20[2-4]\d)(?!\d)/.exec(s || ''); return m ? +m[1] : null; };
