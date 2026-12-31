// Works out when private lessons could fit. Pure functions, tested by tests/lessons.test.mjs.
const keyOf = i => i.date || i.day || '';
const slim = s => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
const isOpenSlot = i => i.cat === 'filler' && /private/i.test([i.title, ...i.details].join(' ')) && i.start !== null;

/** Times on one day when the schedule sets a room aside for private lessons: [{ start, end, room }] */
export function openSlots(items, day) {
  const today = items.filter(i => keyOf(i) === day);
  const last = Math.max(0, ...today.map(i => i.end ?? i.start ?? 0));
  return today.filter(isOpenSlot).flatMap(i => {
    const end = i.end ?? Math.max(last, i.start + 60);
    return (i.room ? i.room.split(' + ') : ['']).map(room => ({ start: i.start, end, room }));
  });
}

/** Those times with `busy` items taken out, as stretches of at least `min` minutes. */
export function freeWindows(items, day, busy, min = 30) {
  const slots = openSlots(items, day).sort((a, b) => a.start - b.start);
  let free = [];
  for (const s of slots) {
    const l = free.at(-1);
    if (l && s.start <= l.end) l.end = Math.max(l.end, s.end); else free.push({ start: s.start, end: s.end });
  }
  for (const b of busy) {
    if (keyOf(b) !== day || b.start === null) continue;
    const end = b.end ?? b.start + 30;
    free = free.flatMap(f => (end <= f.start || b.start >= f.end ? [f] : [{ start: f.start, end: b.start }, { start: end, end: f.end }].filter(x => x.end > x.start)));
  }
  return free.filter(f => f.end - f.start >= min)
    .map(f => ({ ...f, rooms: [...new Set(slots.filter(s => s.start < f.end && s.end > f.start).map(s => s.room))].filter(Boolean) }));
}

/** Rooms open for lessons for the whole of start-end (a room's back-to-back slots count as one). */
export function roomsFor(items, day, start, end) {
  const slots = openSlots(items, day).sort((a, b) => a.start - b.start), reach = new Map();
  for (const s of slots) {
    const at = reach.get(s.room) ?? start;
    if (s.start <= at && s.end > at) reach.set(s.room, s.end);
  }
  return [...reach].filter(([room, to]) => room && to >= end).map(([room]) => room);
}

const NOT_NAME = /\b(levels?|cost|free|only|exclusive|staff|panel|room|party|dancing|dance|swing|techniques?|timing|styles?|advanced|novice|intermediate|newcomers?|masters|stars?|ams|wsdc|wcs|team|and|for|the|in|to|with)\b/i;
/** Teacher names found in class details, for suggestions. */
export function teachersIn(items) {
  const names = new Set();
  for (const i of items) {
    if (i.cat !== 'workshop' && i.cat !== 'other') continue;
    for (const line of i.details) {
      const parts = line.split(/\s*(?:&|,|\band\b)\s*/i).filter(Boolean);
      // "Matt & Julie Auclair" is one couple; "Ann Lee and Bob Ray" is two people.
      for (const n of parts.every(p => p.includes(' ')) ? parts : [line]) {
        const rest = n.replace(/\s+(?:&|and)\s+/i, ' ');
        if (/^\p{Lu}[\p{L}'’.-]+(?: \p{Lu}[\p{L}'’.-]*){1,3}$/u.test(rest) && !NOT_NAME.test(rest)) names.add(n);
      }
    }
  }
  return [...names].sort();
}

/** Things on the schedule naming this teacher that overlap start-end. */
export function teacherBusy(items, teacher, day, start, end) {
  const t = slim(teacher);
  if (t.length < 4) return [];
  return items.filter(i => keyOf(i) === day && i.start !== null && i.start < end && (i.end ?? i.start + 30) > start
    && slim([i.title, ...i.details].join(' ')).includes(t));
}
