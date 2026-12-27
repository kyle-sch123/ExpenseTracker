import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalDeadline, parseCorrection, parseNamedChange, readHowPaid, readName, readPeople } from '../src/bot/corrections.js';
import { readDeadline } from '../src/utils/dates.js';

const TODAY = '2026-12-26';
const read = (text, options) => parseCorrection(text, { today: TODAY, ...options });
const patchOf = (text, options) => read(text, options)?.patch;

const UNDO = ['undo', 'Undo.', 'undo that', 'delete last', 'delete the last one', 'remove that', 'scrap that', 'delete'];
for (const text of UNDO) test(`"${text}" undoes`, () => assert.deepEqual(read(text), { action: 'undo' }));

const PATCHES = [
  ['it was 50', { total: 50 }],
  ['It was R50.50', { total: 50.5, currency: 'ZAR' }],
  ['it was $50 not $45', { total: 50, currency: 'USD' }],
  ['no, it was 50', { total: 50 }],
  ['actually 55', { total: 55 }],
  ['sorry 55', { total: 55 }],
  ['should be 1 299,50', { total: 1299.5 }],
  ['make it 60', { total: 60 }],
  ['amount 75', { total: 75 }],
  ['the total was 80', { total: 80 }],
  ['it was yesterday', { date: '2026-12-25' }],
  ['date 20 dec', { date: '2026-12-20' }],
  ['actually 55 at spar yesterday', { total: 55, merchant: 'Spar', isPlace: true, date: '2026-12-25' }],
  ['category fuel', { category: 'gas' }],
  ['category: eating out', { category: 'dining' }],
  ['change to transport', { category: 'transport' }],
  ['move it to groceries', { category: 'groceries' }],
  ['that was groceries', { category: 'groceries' }],
  ["it's groceries", { category: 'groceries' }],
  ['it was at woolies', { merchant: 'Woolworths', isPlace: true }],
  ['shop: Spar', { merchant: 'Spar' }],
  ['at Spar', { merchant: 'Spar', isPlace: true }],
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
  ['it was a refund of 150', { refund: true, total: 150 }],
  ['it was not a refund', { refund: false }],
  ["that wasn't a refund", { refund: false }],
  ["it's not for work", { isBusiness: false }],
  ['it was not income', { type: 'expense' }],
  ['it was a gift', { category: 'gifts' }],
  // The right one comes with it.
  ['it was not 50 but 60', { total: 60 }],
  ["it wasn't groceries, it was gifts", { category: 'gifts' }],
  ['it was gifts, not groceries', { category: 'gifts' }],
  ['not cash but card', { paymentMethod: 'Card' }],
  ['no wait 900', { total: 900 }],
  ['oops 850 not 900', { total: 850 }],
  ['nee 870', { total: 870 }],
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

// What it was instead is still to be said.
const ASKED = {
  amount: ["it wasn't 50", 'it was not 50', 'not 50', 'wrong amount', 'the amount is wrong', "the total wasn't 50", "that's the wrong price", 'change the amount', 'it was not in dollars'],
  category: ['it was not a gift', "it's not groceries", 'not groceries', 'wrong category', 'the category is not right', 'change category', 'fix the category', 'sorry, wrong category', 'it is in the wrong category'],
  payment: ['it was not cash', 'not cash', 'change the payment method'],
  shop: ['it was not at spar', 'wrong shop', 'change the name'],
  date: ['it was not yesterday', 'the date is wrong', 'wrong day', 'update the date'],
  note: ['change the note'],
  any: ["that's wrong", 'wrong', "it isn't right", 'edit', 'change it', 'fix that', 'edit the last one', 'oops, wrong'],
};
for (const [field, texts] of Object.entries(ASKED)) {
  test(`asked what it should be: ${field}`, () => {
    for (const text of texts) assert.deepEqual(read(text), { action: 'ask', field: field === 'any' ? null : field }, text);
  });
}

const REPLIES = [
  ['tip 20', { tip: 20 }],
  ['50', { total: 50 }],
  ['R50', { total: 50, currency: 'ZAR' }],
  ['fuel', { category: 'gas' }],
  ['yesterday', { date: '2026-12-25' }],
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
  // About something with that name, or about nothing they bought.
  'edit petrol', 'change groceries', 'fix the gate 300', 'correct', 'not today', 'not at spar', 'not now', 'it was not me', 'change the oil 900', 'it was not for 50 people',
];
for (const text of NOT_CORRECTIONS) test(`"${text}" is not a correction`, () => assert.equal(read(text), null));

test('splits', () => {
  assert.deepEqual(read('split with sam'), { action: 'split', people: ['sam'] });
  assert.deepEqual(read('split with sam and thandi'), { action: 'split', people: ['sam', 'thandi'] });
  assert.deepEqual(read('split 3 ways with sam'), { action: 'split', people: ['sam'], ways: 3 });
  assert.deepEqual(read('split it with sam, thandi & jo'), { action: 'split', people: ['sam', 'thandi', 'jo'] });
});

test('who it is shared with, and what else they said', () => {
  const cases = {
    'Lerato yesterday': [['Lerato'], 'yesterday'], 'Sam and Thabo last night': [['Sam', 'Thabo'], 'last night'], "Lerato at Nando's": [['Lerato'], "at Nando's"],
    'Sam & Lebo 12 dec #trip': [['Sam', 'Lebo'], '#trip 12 dec'], 'Sam and Alex on my credit card': [['Sam', 'Alex'], 'by Credit card'], 'Lerato, private': [['Lerato'], 'private'],
    'me and Sam': [['Sam'], ''], 'Sam, Thabo and me': [['Sam', 'Thabo'], ''], 'Sam 50/50': [['Sam'], ''], 'Sam equally please': [['Sam'], ''], 'my brother and sister': [['brother', 'sister'], ''],
    June: [['June'], ''], Sunday: [['Sunday'], ''], 'the guys at work': [['the guys at work'], ''],
  };
  for (const [text, [people, about]] of Object.entries(cases)) assert.deepEqual(readPeople(text, TODAY), { people, about }, text);
  assert.deepEqual(readPeople('Sam for the pizza', TODAY), { people: ['Sam'], about: '', what: 'pizza' });
});

test('private, and shared again', () => {
  for (const text of ['private', "that's private", 'it is a secret', 'this was meant to be a surprise', 'make it private', 'keep this private please', "don't tell Sipho", 'hide it', 'hidden', 'just for me']) assert.deepEqual(patchOf(text), { isPrivate: true }, text);
  for (const text of ['not private', "it's not private", 'no longer private', 'make it shared again', 'share it with everyone', 'share this with the household']) assert.deepEqual(patchOf(text), { isPrivate: false }, text);
  assert.equal(read('shared'), null);
  assert.deepEqual(patchOf('shared', { replying: true }), { isPrivate: false });
});

test('who pays it back', () => {
  const claims = {
    'claim from Acme': { person: 'Acme' }, 'claim this back from my medical aid': { person: 'medical aid' }, 'claim it': { person: null },
    'claim 800 from Discovery': { person: 'Discovery', amount: 800 }, 'claim R1 200 back from Acme': { person: 'Acme', amount: 1200, currency: 'ZAR' }, 'claim $50 from Acme': { person: 'Acme', amount: 50, currency: 'USD' },
    'bill to the client': { person: 'client' }, 'charge this to Khanya Consulting': { person: 'Khanya Consulting' }, 'expense this': { person: null },
    'Acme pays this back': { person: 'Acme' }, 'work will refund 300 of it': { person: 'work', amount: 300 }, 'Acme will pay me back 500': { person: 'Acme', amount: 500 },
    'they will reimburse this': { person: null }, billable: { person: null },
    'not a claim': { drop: true }, 'remove the claim': { drop: true }, "don't claim this": { drop: true },
  };
  for (const [text, want] of Object.entries(claims)) assert.deepEqual(read(text), { action: 'claim', ...want }, text);
  for (const text of ['claims', 'claim expert 500', 'Acme will not pay this back', 'who pays this back', 'nobody will cover this', 'i will pay it back', 'insurance claim 500', 'bill gym 500']) {
    assert.notEqual(read(text)?.action, 'claim', text);
  }
});

test('part of it, or one line of the slip', () => {
  const parts = {
    '200 of that was gifts': { amount: 200, category: 'gifts' }, 'R200 of it was for the dogs': { amount: 200, category: 'pets' },
    '1 200 of this is for work': { amount: 1200, isBusiness: true }, 'move 200 to gifts': { amount: 200, category: 'gifts' },
    'the doll was a gift': { item: 'doll', category: 'gifts' }, 'move the wine to gifts': { item: 'wine', category: 'gifts' },
    'the lunch was for work': { item: 'lunch', isBusiness: true },
  };
  for (const [text, want] of Object.entries(parts)) assert.deepEqual(read(text), { action: 'divide', ...want }, text);
  assert.deepEqual(read('200 of that was unicorns'), { action: 'unknown-category', name: 'unicorns' });
  for (const text of ['the category was groceries', 'the weather was nice', 'move it to gifts', '2 of the 3 were free']) assert.notEqual(read(text)?.action, 'divide', text);
});

test('which account it came from', () => {
  const accounts = [{ id: 'a', name: 'FNB' }, { id: 'b', name: 'Savings' }];
  for (const [text, want] of Object.entries({
    'from savings': { accountId: 'b' }, 'that was from my fnb account': { accountId: 'a' }, 'paid with fnb': { accountId: 'a' }, 'it was 300 from fnb': { accountId: 'a', total: 300 },
  })) assert.deepEqual(patchOf(text, { accounts }), want, text);
  assert.deepEqual(patchOf('from savings'), { accountId: null, unkept: 'savings', addNote: 'from savings' }, 'also when they do not keep it here');
  assert.equal(read('paid savings', { accounts }), null, 'that is where it went');
});

test('how it was paid, and nothing else', () => {
  const accounts = [{ id: 'a', name: 'FNB' }, { id: 'b', name: 'Savings' }];
  const how = text => readHowPaid(text, { today: TODAY, accounts });
  for (const [text, want] of Object.entries({
    cash: { paymentMethod: 'Cash' }, card: { paymentMethod: 'Card' }, eft: { paymentMethod: 'EFT' }, 'with card': { paymentMethod: 'Card' }, 'i paid cash': { paymentMethod: 'Cash' }, 'i used my card': { paymentMethod: 'Card' },
    swiped: { paymentMethod: 'Card' }, 'i tapped my phone': { paymentMethod: 'Card' }, 'paid cash yesterday': { paymentMethod: 'Cash', date: '2026-12-25' },
    'on fnb': { accountId: 'a' }, 'put it on fnb': { accountId: 'a' }, 'paid with fnb': { accountId: 'a' }, 'from savings': { accountId: 'b' }, 'paid it out of my savings': { accountId: 'b' },
  })) assert.deepEqual(how(text), want, text);
  for (const text of ['savings', 'paid savings', 'cash 200', 'cash flow', 'card for mom', 'paid', 'yesterday', 'coffee']) assert.equal(how(text), null, text);
  assert.deepEqual(read('cash'), { action: 'patch', patch: { paymentMethod: 'Cash' }, onlyNow: true }); // about what they sent just now, or nothing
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
    'next december 2026-12-26': '2027-12-31',
    'next december 2026-12-02': '2027-12-31',
    'next december 2026-03-02': '2026-12-31',
    'next june 2026-12-26': '2027-06-30',
    'june next year 2026-03-02': '2027-06-30',
    '15 june next year 2026-12-26': '2027-06-15',
    'the end of june 2026-12-26': '2027-06-30',
    'end of next month 2026-12-26': '2027-01-31',
    'month end 2026-12-26': '2026-12-31',
    'month end 2026-12-31': '2027-01-31',
    'the end of the year 2026-10-05': '2026-12-31',
    'the end of the year 2026-12-26': '2027-12-31',
    'year end 2026-10-05': '2026-12-31',
    'next year 2026-10-05': '2027-12-31',
    'the end of next year 2026-10-05': '2027-12-31',
  };
  for (const [key, expected] of Object.entries(cases)) {
    assert.equal(goalDeadline(key.slice(0, -11), key.slice(-10)), expected, key);
  }
});

// ── Changes that name the expense ────────────────────────────────────────────

const NAMED = [
  // text, name, amount and day it had, what is said about it, how certain it is that this is a change
  ['change coffee to 50', 'coffee', null, null, '50', 'sure'],
  ['edit spar to 310', 'spar', null, null, '310', 'sure'],
  ['change lunch from 120 to 90', 'lunch', 120, null, '90', 'sure'],
  ['change lunch to yesterday', 'lunch', null, null, 'yesterday', 'sure'],
  ['change lunch category to groceries', 'lunch', null, null, 'category groceries', 'sure'],
  ['move uber to groceries', 'uber', null, null, 'category groceries', 'sure'],
  ['rename coffee to cappuccino', 'coffee', null, null, 'shop: cappuccino', 'sure'],
  ['the spar one was 320', 'spar', null, null, '320', 'sure'],
  ['the 120 one was for work', '', 120, null, 'for work', 'sure'],
  ['the last one was 50', '', null, null, '50', 'sure'],
  ['lunch should be 95', 'lunch', null, null, '95', 'sure'],
  ['lunch 95 not 90', 'lunch', 90, null, '95', 'likely'],
  ["yesterday's lunch should be 95", 'lunch', null, '2026-12-25', '95', 'sure'],
  ['split lunch with Sam', 'lunch', null, null, 'split with Sam', 'sure'],
  ['claim the uber from Acme', 'uber', null, null, 'claim from Acme', 'sure'],
  ['warranty on the kettle is until 3 march 2028', 'kettle', null, null, 'warranty 3 march 2028', 'sure'],
  ['return the kettle by 15 jan', 'kettle', null, null, 'return by 15 jan', 'likely'],
  ['uber was for work', 'uber', null, null, 'for work', 'likely'],
  ['lunch was 90', 'lunch', null, null, '90', 'maybe'],
  ['update lunch 90', 'lunch', null, null, '90', 'maybe'],
];
for (const [text, name, amount, date, said, certainty] of NAMED) {
  test(`"${text}" is about "${name || 'the last one'}"`, () => {
    const change = parseNamedChange(text, { today: TODAY });
    assert.deepEqual(change && [change.name, change.amount, change.date, change.said, change.certainty], [name, amount, date, said, certainty]);
  });
}

test('what names an expense, and what does not', () => {
  for (const text of ['coffee 45', 'tv 8000 at Makro', 'how much was lunch', 'what was lunch?', 'i was at spar 300', 'who pays the rent']) {
    assert.equal(parseNamedChange(text, { today: TODAY }), null, text);
  }
  const name = text => { const said = readName(text, TODAY); return said && [said.name, said.amount, said.date]; };
  assert.deepEqual(name('the spar one'), ['spar', null, null]);
  assert.deepEqual(name("yesterday's lunch"), ['lunch', null, '2026-12-25']);
  assert.deepEqual(name('tv 8000'), ['tv', 8000, null]);
  assert.deepEqual(name('the 45 one'), ['', 45, null]);
  assert.deepEqual(name('the last one'), ['', null, null]);
});

test('tags, bills and tax in other words', () => {
  const says = (text, expected) => assert.deepEqual(read(text), expected, text);
  for (const text of ['tag it durban', 'tag as durban', 'tag it with durban', 'tag durban', 'tag: durban']) says(text, { action: 'patch', patch: { addTags: ['durban'] } });
  for (const text of ['make it a monthly bill', 'monthly bill', "it's a monthly payment", 'that is monthly']) says(text, { action: 'repeat', recurring: { frequency: 'monthly', day: null } });
  for (const text of ['make it a bill', "it's a debit order", 'make it recurring']) says(text, { action: 'repeat', recurring: { frequency: 'monthly' } });
  says("it's an annual payment", { action: 'repeat', recurring: { frequency: 'yearly' } });
  for (const text of ['for tax', 'for my taxes', 'keep it for tax', 'tax deductible', 'claim from sars', 'claim it from tax']) says(text, { action: 'tax' });
  says('claim from Acme', { action: 'claim', person: 'Acme' });
  says('tax medical', { action: 'patch', patch: { taxCategory: 'medical' } });
});

test('sharing is splitting with somebody, or showing it to the household again', () => {
  assert.deepEqual(read('share it'), { action: 'split', people: [], isShare: true });
  assert.deepEqual(read('share it with sam'), { action: 'split', people: ['sam'], isShare: true });
  assert.deepEqual(read('shared with sam and kim'), { action: 'split', people: ['sam', 'kim'], isShare: true });
  for (const text of ['share it with everyone', 'share it with the household', 'not private', 'no longer private']) assert.deepEqual(patchOf(text), { isPrivate: false }, text);
  const named = text => { const { name, said, certainty } = parseNamedChange(text, { today: TODAY }) || {}; return [name, said, certainty]; };
  assert.deepEqual(named('make the gift not private'), ['gift', 'not private', 'sure']);
  assert.deepEqual(named('unhide the gift'), ['gift', 'not private', 'sure']);
  assert.deepEqual(named('show the gift to everyone'), ['gift', 'not private', 'sure']);
  assert.deepEqual(named('share the lunch with sam'), ['lunch', 'share with sam', 'likely']);
});

test('a token or a meter number is a note', () => {
  assert.deepEqual(read('token 1234 5678 9012 3456 7890'), { action: 'patch', patch: { note: 'token 1234 5678 9012 3456 7890' }, onlyNow: true });
  assert.deepEqual(patchOf('meter: 04123456789'), { note: 'meter 04123456789' });
  assert.equal(read('0821234567'), null, 'whose number is that?');
});
