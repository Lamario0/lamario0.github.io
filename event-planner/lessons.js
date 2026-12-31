// Teacher look-ups for private lessons. Pure functions, tested by tests/lessons.test.mjs.
const keyOf = i => i.date || i.day || '';
const slim = s => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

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
