// Run: node --test event-planner/tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTime, parseDay, resolveDate, gridToItems, textToItems } from '../parse.js';

const T = s => { const t = parseTime(s); return t && [t.start / 60, t.end === null ? null : t.end / 60]; };
const L = s => s.split('\n').map(text => ({ text }));
// '' = empty, '<' = merged with the cell to the left, '^' = merged with the cell above
function grid(rows) {
  const cells = [], own = {};
  rows.forEach((row, r) => row.forEach((v, c) => {
    if (v === '<') { const o = own[r + ',' + (c - 1)]; own[r + ',' + c] = o; if (o.r === r) o.cs = c - o.c + 1; }
    else if (v === '^') { const o = own[(r - 1) + ',' + c]; own[r + ',' + c] = o; o.rs = r - o.r + 1; }
    else { const o = { r, c, rs: 1, cs: 1, lines: L(v) }; own[r + ',' + c] = o; cells.push(o); }
  }));
  return { rows: rows.length, cols: rows[0].length, cells };
}

test('times', () => {
  assert.deepEqual(T('7:00 PM-7:45 PM'), [19, 19.75]);
  assert.deepEqual(T('6:45 - 7:00 PM'), [18.75, 19]);
  assert.deepEqual(T('11:00 - 1:00 PM'), [11, 13]);
  assert.deepEqual(T('Masters Party 10-11 pm'), [22, 23]);
  assert.deepEqual(T('8:00 PM - Midnight'), [20, 24]);
  assert.deepEqual(T('11:15 PM - 3AM'), [23.25, 27]);
  assert.deepEqual(T('14:00 – 15:30'), [14, 15.5]);
  assert.deepEqual(T('9:00 - 10:00'), [9, 10]);
  assert.deepEqual(T('11:30 - 12:30'), [11.5, 12.5]);
  assert.deepEqual(T('10 a.m. to 11:30 a.m.'), [10, 11.5]);
  assert.deepEqual(T('3:00 PM'), [15, null]);
  for (const s of ['6 Count Patterns', 'for the 30+ Crowd', 'Level 1-2', '10/30', '2025-10-31', 'Ages 8 - 12']) assert.equal(T(s), null, s);
});

test('days', () => {
  assert.equal(resolveDate(parseDay('FRIDAY, OCTOBER 31st'), null, new Date(2026, 5, 1)), '2025-10-31');
  assert.equal(resolveDate(parseDay('Sat 3/14/2026')), '2026-03-14');
  assert.ok(parseDay('Saturday') && parseDay('Day 2') && parseDay('Friday Night'));
  for (const s of ['CUT OFF: FRIDAY COMPETITIONS', 'Sunrise yoga', 'Social Dancing', 'Maybe', 'Monster Mash', '7']) assert.equal(parseDay(s), null, s);
});

test('merged-cell grid with rooms, banners and after-midnight rows', () => {
  const items = gridToItems(grid([
    ['LEGEND', '<', '<'],
    ['FRIDAY, OCTOBER 31st', '<', '<'],
    ['Time', 'Main', 'Annex'],
    ['9:30 AM REGISTRATION OPENS', '<', '<'],
    ['5:00 PM - 5:45 PM', 'Moves\nLevel 2\nPat Doe', 'OPEN FOR PRIVATE LESSONS'],
    ['5:45 PM - 6:30 PM', 'Long Class\nAll Levels', '^'],
    ['6:30 PM - 7:15 PM', '^', 'WCS INTENSIVE\nHiphop\n7 pm - 9 pm\nAdded Cost'],
    ['12:00 AM - 12:45 AM', 'Late Night Dancing', '<'],
  ]), { hintYear: 2025 });
  const by = s => items.find(i => i.title.includes(s));
  assert.equal(items.length, 6);
  assert.deepEqual([by('REGISTRATION').start, by('REGISTRATION').cat], [570, 'info']);
  assert.deepEqual([by('Moves').room, by('Moves').tags, by('Moves').details, by('Moves').cat], ['Main', ['Level 2'], ['Level 2', 'Pat Doe'], 'workshop']);
  assert.deepEqual([by('Long').start, by('Long').end], [1065, 1155]);
  assert.deepEqual([by('Hiphop').title, by('Hiphop').start, by('Hiphop').end], ['WCS INTENSIVE: Hiphop', 1140, 1260]);
  assert.deepEqual([by('Late').start, by('Late').date, by('Late').room], [1440, '2025-10-31', 'Main + Annex']);
  assert.equal(by('PRIVATE').cat, 'filler');
});

test('spreadsheet that puts title, level and teacher on separate rows', () => {
  const items = gridToItems(grid([
    ['Saturday', '', ''], ['', 'Room A', 'Room B'],
    ['1:00 PM', 'Turns', 'Footwork'], ['', 'Level 1', 'Level 3'], ['', 'Ann', 'Bob'],
    ['2:00 PM', 'Styling', ''],
  ]));
  assert.deepEqual(items.map(i => [i.title, i.details.join('|'), i.room, i.start, i.end]),
    [['Turns', 'Level 1|Ann', 'Room A', 780, 840], ['Footwork', 'Level 3|Bob', 'Room B', 780, 840], ['Styling', '', 'Room A', 840, null]]);
});

test('list table, day columns, and times across the top', () => {
  const list = gridToItems(grid([['Date', 'Start', 'End', 'Session', 'Room', 'Speaker'], ['3/14/2026', '9:00 AM', '10:00 AM', 'Opening', 'Hall 1', 'Kim'], ['', '11:00 PM', '1:00 AM', 'Party', 'Bar', '']]));
  assert.deepEqual(list.map(i => [i.date, i.start, i.end, i.title, i.room]), [['2026-03-14', 540, 600, 'Opening', 'Hall 1'], ['2026-03-14', 1380, 1500, 'Party', 'Bar']]);
  const week = gridToItems(grid([['Time', 'Friday', 'Saturday'], ['9:00 AM - 10:00 AM', 'Yoga', 'Run']]));
  assert.deepEqual(week.map(i => [i.day, i.title, i.room]), [['Friday', 'Yoga', ''], ['Saturday', 'Run', '']]);
  const side = gridToItems(grid([['Stage', '1:00 PM', '2:00 PM', '3:00 PM'], ['North', 'Band A', '<', 'Band B'], ['South', '', 'Band C', '']]));
  assert.deepEqual(side.map(i => [i.title, i.room, i.start, i.end]).sort(), [['Band A', 'North', 780, 900], ['Band B', 'North', 900, null], ['Band C', 'South', 840, 900]]);
});

test('plain text', () => {
  const items = textToItems('Friday, October 31\n\n7:00 PM - 8:00 PM  Welcome Class\nPat Doe\n9pm Dance\n');
  assert.deepEqual(items.map(i => [i.title, i.details, i.start]), [['Welcome Class', ['Pat Doe'], 1140], ['Dance', [], 1260]]);
});

test('an unreadable time keeps its events and flags them', () => {
  const items = gridToItems(grid([['Time', 'A'], ['1:00 PM - 2:00 PM', 'One'], ['Z:OO PN', 'Two'], ['3:00 PM - 4:00 PM', 'Three']]));
  assert.deepEqual(items.map(i => [i.title, i.start, !!i.unsure]), [['One', 780, false], ['Two', 840, true], ['Three', 900, false]]);
});

test('start-time rows, bracketed levels and holiday names', () => {
  assert.equal(resolveDate(parseDay("Thursday, December 31st (New Year's Eve)"), 2026), '2026-12-31');
  assert.equal(resolveDate(parseDay("Friday, January 1st (New Year's Day)"), 2026, new Date(2026, 11, 31)), '2027-01-01');
  assert.equal(T('Midnight Moves & Champagne Grooves'), null);
  const items = gridToItems(grid([
    ['Time', 'A', 'B'], ["Thursday, December 31st (New Year's Eve)", '<', '<'],
    ['10:00 PM', 'Midnight Moves (WCS Level 1)\nPat', 'Ballroom Closed\nEvent Setup'], ['10:30 PM', '^', '^'],
    ['11:00 PM', 'Ballroom Closed\nBand Rehearsal (11:00 PM - 11:15 PM)', 'Open Dancing'], ['11:30 PM', '^', '^'], ['12:00 AM', '^', '^'],
  ]), { hintYear: 2026 });
  assert.equal(gridToItems(grid([['Time', 'A'], ['11:00 PM', 'Open Dancing till 4 AM'], ['11:30 PM', 'X']]))[0].end, 1680);
  assert.deepEqual(items.map(i => [i.title, i.room, i.start, i.end, i.cat, i.date]), [
    ['Midnight Moves (WCS Level 1)', 'A', 1320, 1380, 'workshop', '2026-12-31'], ['Ballroom Closed', 'B', 1320, 1380, 'filler', '2026-12-31'],
    ['Ballroom Closed', 'A', 1380, 1470, 'filler', '2026-12-31'], ['Open Dancing', 'B', 1380, 1470, 'social', '2026-12-31']]);
  assert.deepEqual(items[0].tags, ['Level 1']);
});
