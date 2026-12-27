// "I mean 210", "coffee 50*", "wrong shop, Checkers", "that was a mistake": how people put right
// what they typed a moment ago. The same words can also begin something new.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();

let user;
const newUser = async () => { user = await app.user(); };
beforeEach(async () => {
  await app.reset();
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const all = async () => (await app.api(user, 'GET', '/receipts?limit=50')).data.entries;
const entries = async () => (await all()).map(e => [e.merchant, e.total]).sort();
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

test('another amount for what was just logged, in the words people use for it', async () => {
  for (const text of [
    '210*', '*210', 'i mean 210', 'I meant 210', 'rather 210', '210 rather', '210 instead', 'typo 210', 'my bad 210', '210 sorry', 'sorry, 210', 'oops 210', 'no 210', 'wait 210',
    'actually 210', '210 actually', 'actually it was 210', 'it was 210', 'it was supposed to be 210', 'shouldve been 210', 'should have been 210', 'it should say 210', 'make that 210',
    'update 210', 'change it to 210', 'price 210', 'the price was 210', 'the bill was 210', 'it was 210 in total', '210 not 120', 'not 120 but 210', '120 should be 210',
    'wrong amount, 210', 'wrong, it was 210', 'maak dit 210', 'nee dit was 210',
  ]) {
    await newUser();
    await talk(['lunch 120'], [text, '✏️ *Updated*', '*Lunch*: *R 210.00*']);
    assert.deepEqual(await entries(), [['Lunch', 210]], text);
  }
});

test('another shop, day, category or way of paying', async () => {
  const cases = [
    ['spar 120', 'checkers not spar', ['Checkers', 'groceries']], ['spar 120', 'not spar, checkers', ['Checkers', 'groceries']], ['spar 120', 'not spar checkers', ['Checkers', 'groceries']],
    ['spar 120', 'wrong shop, checkers', ['Checkers', 'groceries']], ['spar 120', 'i mean checkers', ['Checkers', 'groceries']], ['spar 120', 'wrong name: pep', ['Pep', 'shopping']],
    ['lunch 120', 'wrong date, yesterday', ['Lunch', 'dining', day(-1)]], ['lunch 120 yesterday', 'today not yesterday', ['Lunch', 'dining', day(0)]],
    ['lunch 120', 'wrong category, groceries', ['Lunch', 'groceries']],
    ['lunch 120 cash', 'not cash card', ['Lunch', 'dining', day(0), 'Card']], ['lunch 120', 'no cash', ['Lunch', 'dining', day(0), 'Cash']],
  ];
  for (const [first, text, [merchant, category, date = day(0), paymentMethod = null]] of cases) {
    await newUser();
    await talk([first], [text, '✏️ *Updated*']);
    assert.deepEqual((await all()).map(e => [e.merchant, e.category, e.total, e.date, e.paymentMethod]), [[merchant, category, 120, date, paymentMethod]], text);
  }
});

test('what was bought gets another name, and a shop keeps its own', async () => {
  for (const [first, text, name, category] of [
    ['milk 35', 'it was juice', 'Juice', 'groceries'], ['coffee 35', 'tea not coffee', 'Tea', 'dining'], ['coffee 35', 'change coffee to tea', 'Tea', 'dining'],
    ['petrol 35', 'no diesel', 'Diesel', 'gas'], ['cofee 35', 'coffee*', 'Coffee', 'dining'], ['cofee 35', 'it was coffee', 'Coffee', 'dining'],
    ['takies 35', 'takkies*', 'Takkies', 'shopping'], ['takies 35', 'i mean takkies', 'Takkies', 'shopping'],
    ['nandos 35', 'it was lunch', "Nando's", 'dining'], ['pizza 35', 'it was lunch', 'Pizza', 'dining'], ['doll 35', 'it was a present', 'Doll', 'gifts'],
  ]) {
    await newUser();
    await talk([first], [text]);
    assert.deepEqual((await all()).map(e => [e.merchant, e.total, e.category]), [[name, 35, category]], `${first}, ${text}`);
  }
  // "It was juice" is about this milk, and not about all milk from now on.
  assert.equal(await app.prisma.merchantRule.count({ where: { category: 'groceries' } }), 0);
});

test('a name with its amount takes the place of the right one', async () => {
  const fix = async (first, text, ...expected) => {
    await newUser();
    await talk(...first.map(line => [line]), [text, '✏️ *Updated*']);
    assert.deepEqual(await entries(), expected, text);
  };
  await fix(['coffee 45'], 'coffee 50*', ['Coffee', 50]);
  await fix(['coffee 45'], 'sorry coffee 50', ['Coffee', 50]);
  await fix(['takies 900'], 'i meant takkies 950', ['Takkies', 950]);
  await fix(['nandos 120'], 'correction spar 130', ['Spar', 130]);
  await fix(['nandos 120'], 'i mean lunch 130', ["Nando's", 130]);
  await fix(['coffee 45', 'taxi 30'], 'i mean coffee 50', ['Coffee', 50], ['Taxi', 30]);
  await fix(['coffee 45', 'taxi 30'], '50 not 45', ['Coffee', 50], ['Taxi', 30]);
  await fix(['spar 120', 'taxi 30'], 'checkers not spar', ['Checkers', 120], ['Taxi', 30]);
  await fix(['salary 24000'], 'i mean salary 25000', ['Salary', 25000]);
});

test('"sorry, coffee 50" after something else can be either, so it asks', async () => {
  const asked = ['Should this one be *Coffee* for *R 50.00*, or is that something new?', '*Tea*: R 45.00'];
  await talk(['tea 45'], ['sorry coffee 50', ...asked], ['[Change it]', '✏️ *Updated*', '*Coffee*: *R 50.00*'], ['undo', '↩️ *Changed back*', '*Tea*: *R 45.00*']);
  await talk(['sorry coffee 50', ...asked], ['[Something new]', '✅ *Coffee*: *R 50.00*']);
  assert.deepEqual(await entries(), [['Coffee', 50], ['Tea', 45]]);
  await newUser();
  await talk(['tea 45'], ['sorry coffee 50', ...asked], ['yes', '✏️ *Updated*', '*Coffee*: *R 50.00*'], ['actually lunch 80', 'Should this one be *Lunch*'], ['no', '👍 OK, nothing saved.']);
  assert.deepEqual(await entries(), [['Coffee', 50]]);
});

test('the same words before something new', async () => {
  for (const [text, ...expected] of [
    ['wait lunch 80', ['Lunch', 80]], ['oops forgot lunch 80', ['Lunch', 80]], ['i forgot lunch 80', ['Lunch', 80]], ['sorry i forgot to add lunch 80', ['Lunch', 80]],
    ['i also forgot to log lunch 80 and taxi 40', ['Lunch', 80], ['Taxi', 40]], ['i mean salary 25000', ['Salary', 25000]],
    ['oh lunch 80', ['Lunch', 80]], ['ja lunch 80', ['Lunch', 80]], ['ok lunch 80', ['Lunch', 80]], ['hold on, lunch 80', ['Lunch', 80]], ['ok foods 80', ['OK Foods', 80]],
  ]) {
    await newUser();
    await talk(['tea 45'], [text]);
    assert.deepEqual(await entries(), [...expected, ['Tea', 45]].sort(), text);
  }
  // With nothing before it there is nothing to correct.
  for (const text of ['sorry coffee 50', 'actually coffee 50', 'i mean coffee 50']) {
    await newUser();
    await talk([text, '✅ *Coffee*: *R 50.00*']);
  }
  await newUser();
  await talk(['price 210', 'What was the *R 210.00* for?'], ['shoes', '✅ *Shoes*: *R 210.00*'], ['i forgot to pay the rent 5000', "I didn't get that"]);
  assert.deepEqual(await entries(), [['Shoes', 210]]);
});

test('something went wrong, and only they know what', async () => {
  for (const text of ['that was a mistake', 'my mistake', 'logged twice', 'that was double', 'wrong one', 'i sent it twice']) {
    await newUser();
    await talk(['taxi 30'], ['coffee 45'], [text, 'Remove this one?', '*Coffee*: R 45.00'], ['yes', '🗑️ Removed: 🍽️ *Coffee*: R 45.00']);
    assert.deepEqual(await entries(), [['Taxi', 30]], text);
  }
  await talk(['wrong', 'What should change?', '*Taxi*'], ['never mind', '👍']);
  await talk(['budget groceries 2000', 'Budget set'], ['that was a mistake', '↩️ Budget removed.']);
  await talk(['budget food 2000', 'Which one is the R 2,000 for?'], ['mistake', '👍 OK, nothing saved.']);
  assert.deepEqual(await entries(), [['Taxi', 30]]);
});

test('other words for undo, and for delete', async () => {
  const removed = '🗑️ Removed: 🍽️ *Coffee*: R 45.00';
  // Another "undo" is about what came before it.
  for (const text of ['undo please', 'undo the last one', 'undo last expense', 'reverse that', 'take that back', 'sorry undo that']) {
    await newUser();
    await talk(['taxi 30'], ['coffee 45'], [text, removed], ['undo', 'Remove this one?', '*Taxi*']);
  }
  // After "delete that" it brings back what went.
  for (const text of ['ignore that', 'scratch that', 'take it off', 'delete it please']) {
    await newUser();
    await talk(['taxi 30'], ['coffee 45'], [text, removed], ['undo', '↩️ *Back again*', '*Coffee*: *R 45.00*']);
  }
});

test('"never mind" does nothing, and says how to take something back', async () => {
  await talk(['never mind', '👍 OK.'], ['coffee 45'], ['never mind', '👍 OK.', 'Send *undo*'], ['undo', 'Removed: 🍽️ *Coffee*']);
});

test('after a question that was not answered, undo is about what came before it', async () => {
  await talk(['coffee 45'], ['it was 50', '*Coffee*: *R 50.00*'], ['delete coffee', 'Delete this one?'], ['undo', '👍'], ['undo', '↩️ *Changed back*', '*Coffee*: *R 45.00*']);
  await talk(['delete coffee', 'Delete this one?'], ['actually keep it', '👍'], ['delete coffee'], ['oh yes please', '🗑️ Removed: 🍽️ *Coffee*']);
});
