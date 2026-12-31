import test from 'node:test';
import assert from 'node:assert/strict';
import { teachersIn, teacherBusy } from '../lessons.js';

const it = (start, end, title, room = '', details = [], cat = 'workshop') => ({ date: '2025-10-31', start, end, title, room, details, cat });
const D = '2025-10-31';
const items = [
  it(610, 655, 'Turns', 'C', ['Level 2', 'Matt & Julie Auclair']), it(700, 760, 'Spins', 'C', ['Added Cost', 'Ann Lee and Bob Ray']),
];
test('teachers', () => {
  assert.deepEqual(teachersIn(items), ['Ann Lee', 'Bob Ray', 'Matt & Julie Auclair']);
  assert.deepEqual(teacherBusy(items, 'bob ray', D, 740, 800).map(i => i.title), ['Spins']);
  assert.deepEqual(teacherBusy(items, 'Bob Ray', D, 760, 800), []);
});
