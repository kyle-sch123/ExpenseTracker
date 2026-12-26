import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalDeadline, parseCorrection, readDeadline } from '../src/bot/corrections.js';

const TODAY = '2026-12-26';
const read = (text, options) => parseCorrection(text, { today: TODAY, ...options });
const patchOf = (text, options) => read(text, options)?.patch;

const UNDO = ['undo', 'Undo.', 'undo that', 'delete last', 'delete the last one', 'remove that', 'scrap that', 'delete'];
for (const text of UNDO) test(`"${text}" undoes`, () => assert.deepEqual(read(text), { action: 'undo' }));

const PATCHES = [
  ['it was 50', { total: 50 }],
  ['It was R50.50', { total: 50.5, currency: 'ZAR' }],
  ['no, it was 50', { total: 50 }],
  ['actually 55', { total: 55 }],
  ['sorry 55', { total: 55 }],
  ['should be 1 299,50', { total: 1299.5 }],
  ['make it 60', { total: 60 }],
  ['amount 75', { total: 75 }],
  ['the total was 80', { total: 80 }],
  ['it was yesterday', { date: '2026-12-25' }],
  ['date 20 dec', { date: '2026-12-20' }],
  ['actually 55 at spar yesterday', { total: 55, merchant: 'Spar', date: '2026-12-25' }],
  ['category fuel', { category: 'gas' }],
  ['category: eating out', { category: 'dining' }],
  ['change to transport', { category: 'transport' }],
  ['move it to groceries', { category: 'groceries' }],
  ['that was groceries', { category: 'groceries' }],
  ["it's groceries", { category: 'groceries' }],
  ['it was at woolies', { merchant: 'Woolworths' }],
  ['shop: Spar', { merchant: 'Spar' }],
  ['at Spar', { merchant: 'Spar' }],
  ['merchant is Jabu Tyres', { merchant: 'Jabu Tyres' }],
  ['paid cash', { paymentMethod: 'Cash' }],
  ['paid with card', { paymentMethod: 'Card' }],
  ['payment snapscan', { paymentMethod: 'SnapScan' }],
  ['note: birthday party', { note: 'birthday party' }],
  ['note birthday party', { note: 'birthday party' }],
  ['#holiday #durban', { addTags: ['#holiday', '#durban'] }],
  ['tag holiday', { addTags: ['holiday'] }],
  ['business', { isBusiness: true }],
  ['for work', { isBusiness: true }],
  ['that was for work', { isBusiness: true }],
  ['not business', { isBusiness: false }],
  ['private', { isPrivate: true }],
  ['tax medical', { taxCategory: 'medical' }],
  ['tax home office', { taxCategory: 'home-office' }],
  ['warranty 2 years', { warrantyUntil: '2028-12-26' }],
  ['warranty until 3 march 2028', { warrantyUntil: '2028-03-03' }],
  ['return by 15 jan', { returnBy: '2027-01-15' }],
  ['return within 30 days', { returnBy: '2027-01-25' }],
  ['that was a refund', { refund: true }],
  ['it was income', { type: 'income' }],
  ['tip was 20', { tip: 20 }],
  // A field name with a cue is a correction; without one it is something bought (below).
  ['total was 800', { total: 800 }],
  ['shop: Spar', { merchant: 'Spar' }],
  ['shop is Spar', { merchant: 'Spar' }],
  ['category fuel', { category: 'gas' }],
  ['amount 75', { total: 75 }],
  // Both numbers said: the right one wins.
  ['was 50 not 45', { total: 50 }],
  ['45 should be 54', { total: 54 }],
  ['not 45, 54', { total: 54 }],
  ['i meant 54', { total: 54 }],
  ['nee dit was 50', { total: 50 }],
  ['ag sorry it was 54', { total: 54 }],
  ['it was 50 rand not dollars', { total: 50, currency: 'ZAR' }],
  ['it was 60 for 2', { total: 60 }],
];
for (const [text, want] of PATCHES) test(`"${text}" changes the last entry`, () => assert.deepEqual(patchOf(text), want));

const REPLIES = [
  ['tip 20', { tip: 20 }],
  ['50', { total: 50 }],
  ['R50', { total: 50, currency: 'ZAR' }],
  ['fuel', { category: 'gas' }],
  ['yesterday', { date: '2026-12-25' }],
  ['cash', { paymentMethod: 'Cash' }],
  ['checkers', { merchant: 'Checkers' }],
  ['usd', { currency: 'USD' }],
];
for (const [text, want] of REPLIES) {
  test(`"${text}" counts only as a reply`, () => {
    assert.deepEqual(patchOf(text, { replying: true }), want);
    assert.equal(read(text), null);
  });
}

const NOT_CORRECTIONS = [
  'coffee 45', 'lunch 120 at Spar', 'summary', 'help', 'how much did I spend on fuel?', 'petrol 500 card',
  'budget groceries 3000', 'netflix 199 monthly', 'split the atom', 'was it 50 or 60 at spar that day',
  // New expenses that start like the name of a field.
  'total 800', 'shop 450', 'store 200', 'name tag 30', 'place mats 150', 'note book 45', 'tip 20', 'cat food 120',
  'wait lunch 80', 'no sugar 12', 'actually lunch 80', 'date night 600',
];
for (const text of NOT_CORRECTIONS) test(`"${text}" is not a correction`, () => assert.equal(read(text), null));

test('splits', () => {
  assert.deepEqual(read('split with sam'), { action: 'split', people: ['sam'] });
  assert.deepEqual(read('split with sam and thandi'), { action: 'split', people: ['sam', 'thandi'] });
  assert.deepEqual(read('split 3 ways with sam'), { action: 'split', people: ['sam'], ways: 3 });
  assert.deepEqual(read('split it with sam, thandi & jo'), { action: 'split', people: ['sam', 'thandi', 'jo'] });
});

test('repeats', () => {
  assert.deepEqual(read('monthly'), { action: 'repeat', recurring: { frequency: 'monthly', day: null } });
  assert.deepEqual(read('every month on the 5th').recurring, { frequency: 'monthly', day: 5 });
  assert.deepEqual(read('make it weekly').recurring, { frequency: 'weekly' });
});

test('unknown category is reported, not guessed', () => {
  assert.deepEqual(read('category flurbo'), { action: 'unknown-category', name: 'flurbo' });
});

test('custom categories work in corrections', () => {
  assert.deepEqual(patchOf('category kids', { custom: [{ name: 'kids' }] }), { category: 'kids' });
});

test('deadlines count from the purchase', () => {
  assert.equal(readDeadline('1 year', TODAY, '2026-01-31'), '2027-01-31');
  assert.equal(readDeadline('6 months', TODAY, '2026-08-31'), '2027-02-28');
  assert.equal(readDeadline('no idea', TODAY), null);
});

test('a month as the deadline of a goal means its last day', () => {
  const cases = {
    'december 2026-12-10': '2026-12-31',
    'december 2026-12-26': '2027-12-31', // five days left: the next one
    'december 2026 2026-12-26': '2026-12-31',
    'march 2026-12-26': '2027-03-31',
    'june 2028 2026-12-26': '2028-06-30',
    '15 march 2026-12-26': '2027-03-15',
    '6 months 2026-12-26': '2027-06-26',
  };
  for (const [key, expected] of Object.entries(cases)) {
    assert.equal(goalDeadline(key.slice(0, -11), key.slice(-10)), expected, key);
  }
});
