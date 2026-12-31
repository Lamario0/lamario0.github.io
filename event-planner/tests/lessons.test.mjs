import test from 'node:test';
import assert from 'node:assert/strict';
import { freeWindows, roomsFor, teachersIn, teacherBusy } from '../lessons.js';

const it = (start, end, title, room = '', details = [], cat = 'workshop') => ({ date: '2025-10-31', start, end, title, room, details, cat });
const D = '2025-10-31';
const items = [
  it(600, 720, 'OPEN FOR PRIVATE LESSONS', 'A', [], 'filler'), it(720, 800, 'OPEN FOR PRIVATE LESSONS', 'A + B', [], 'filler'),
  it(600, 900, 'BALLROOM CLOSED', 'C', [], 'filler'),
  it(610, 655, 'Turns', 'C', ['Level 2', 'Matt & Julie Auclair']), it(700, 760, 'Spins', 'C', ['Added Cost', 'Ann Lee and Bob Ray']),
];
test('free windows leave out busy times and closed rooms', () => {
  assert.deepEqual(freeWindows(items, D, []), [{ start: 600, end: 800, rooms: ['A', 'B'] }]);
  assert.deepEqual(freeWindows(items, D, [items[3]]), [{ start: 655, end: 800, rooms: ['A', 'B'] }]);
  assert.deepEqual(freeWindows(items, '2025-11-01', []), []);
});
test('rooms must be open for the whole lesson', () => {
  assert.deepEqual(roomsFor(items, D, 700, 745), ['A']);
  assert.deepEqual(roomsFor(items, D, 730, 775), ['A', 'B']);
  assert.deepEqual(roomsFor(items, D, 780, 825), []);
});
test('teachers', () => {
  assert.deepEqual(teachersIn(items), ['Ann Lee', 'Bob Ray', 'Matt & Julie Auclair']);
  assert.deepEqual(teacherBusy(items, 'bob ray', D, 740, 800).map(i => i.title), ['Spins']);
  assert.deepEqual(teacherBusy(items, 'Bob Ray', D, 760, 800), []);
});
