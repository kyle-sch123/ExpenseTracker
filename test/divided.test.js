// A slip of which a part belongs elsewhere, and what people say about it afterwards: they mean all of it, or that part.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { addDays, todayIn } = await import('../src/utils/dates.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => { assert.equal(app.state.aiRequests.length, 0); return app.stop(); });

const talk = (...lines) => app.talk(user, lines);
const get = async path => (await app.api(user, 'GET', path)).data;
/** What went to each category. */
const parts = async () => (await get('/receipts?limit=50')).entries.reduce((sums, e) => {
  const key = `${e.category}${e.isBusiness ? ' work' : ''}`;
  return { ...sums, [key]: (sums[key] || 0) + e.total };
}, {});
const owed = async () => (await app.prisma.debt.groupBy({ by: ['person'], where: { userId: user.id }, _sum: { amount: true } })).map(d => [d.person, d._sum.amount]);
const PETROL = [['petrol 650'], ['50 of it was chips', '*Petrol*, R 650.00 divided', 'Fuel: *R 600.00*', 'Eating out: *R 50.00*']];

test('a new price is for all of it, or for the part that it fits', async () => {
  await talk(...PETROL, ['it was 700', 'R 700.00 divided', 'Fuel: *R 650.00*', 'Eating out: *R 50.00*']);
  await talk(['undo', '↩️ *Changed back*', 'R 650.00 divided', 'Fuel: *R 600.00*'], ['it was 40', 'R 650.00 divided', 'Fuel: *R 610.00*', 'Eating out: *R 40.00*'], ['undo', 'Fuel: *R 600.00*']);
  assert.deepEqual(await parts(), { gas: 600, dining: 50 });
  await talk(['it was 650', 'It says that already'], ['it was 100', 'Was *R 100.00* all of it, or one part?'], ['[🍽️ Eating out]', 'R 650.00 divided', 'Fuel: *R 550.00*', 'Eating out: *R 100.00*']);
  await talk(['it was 200', 'all of it, or one part?'], ['[All of it]', 'R 200.00 divided', 'Fuel: *R 100.00*']);
  assert.deepEqual(await parts(), { gas: 100, dining: 100 });
});

test('of three parts, the question names those that it can be', async () => {
  await talk(...PETROL, ['100 of it was airtime', 'R 650.00 divided', 'Fuel: *R 500.00*', 'Eating out: *R 50.00*', 'Airtime & data: *R 100.00*']);
  await talk(['it was 60', 'Was *R 60.00* all of it, or one part?'], ['[📱 Airtime & data]', 'R 650.00 divided', 'Fuel: *R 540.00*', 'Airtime & data: *R 60.00*']);
  assert.deepEqual(await parts(), { gas: 540, dining: 50, airtime: 60 });
});

test('half of it stays half of it, until they say what that part was', async () => {
  await talk(['petrol 650'], ['half was for work', 'Fuel (for work): *R 325.00*'], ['it was 700', 'Fuel: *R 350.00*', 'Fuel (for work): *R 350.00*']);
  await talk(['it was 30', 'R 700.00 divided', 'Fuel: *R 670.00*', 'Fuel (for work): *R 30.00*'], ['undo', 'Fuel (for work): *R 350.00*']);
  assert.deepEqual(await parts(), { gas: 350, 'gas work': 350 });
  await talk(['taxi 200'], ['30% was for work', '(for work): *R 60.00*'], ['it was 1000', 'R 1,000.00 divided', '(for work): *R 300.00*']);
});

test('a price below the other parts, with something else: together again first', async () => {
  await talk(...PETROL, ['it was 40 yesterday', "all of it can't be *R 40.00*"], ['[➕ Put together]', 'Together again'], ['it was 40 yesterday', '*Petrol*: *R 40.00*', 'Yesterday']);
  assert.deepEqual(await parts(), { gas: 40 });
});

test('a discount, a tip and money back are about all of it', async () => {
  await talk(...PETROL, ['20 off', 'R 630.00 divided', 'Fuel: *R 580.00*', 'Eating out: *R 50.00*'], ['undo', 'R 650.00 divided']);
  await talk(['dinner 650'], ['50 of it was airtime'], ['tip 50', '*Dinner*, R 700.00 divided', 'Eating out: *R 650.00*', 'Airtime & data: *R 50.00*']);
});

test('what others pay back of a slip stays the same when its parts change, and undo puts it back to the cent', async () => {
  const open = async () => (await app.prisma.debt.findMany({ where: { userId: user.id }, orderBy: [{ amount: 'asc' }, { person: 'asc' }] })).map(d => `${d.person} ${d.amount}`);
  const total = list => Math.round(list.reduce((sum, line) => sum + Number(line.split(' ').at(-1)) * 100, 0)) / 100;
  for (const [first, division, corrections] of [
    // [what they say, what is paid back then]
    [[['checkers 350'], ['claim 300 from Acme']], 'groceries 100, pets 250', [['it was 400', 300], ['change checkers to 280; [All of it]', 280], ['50 off', 300], ['change pets to 200', 300]]],
    [[['checkers 350'], ['split it with Sam']], 'groceries 200, pets 150', [['it was 100', 175], ['it was 400', 200]]],
    [[['dinner 100'], ['split it with Sam and Kim']], 'eating out 70, groceries 30', [['it was 20', 66.66], ['it was 131', 87.34], ['tip 20', 80]]],
    [[['checkers 350'], ['claim it from Acme']], 'groceries 200, pets 150', [['it was 100', 350], ['it was 500', 500]]],
  ]) {
    await talk(...first, [`divide it: ${division}`, 'divided']);
    const before = await open();
    for (const [text, back] of corrections) {
      await talk(...text.split('; ').map(line => [line, 'divided']));
      assert.equal(total(await open()), back, `${first.flat().join('; ')}; ${division}; ${text}`);
      await talk(['undo', 'Changed back']);
      assert.deepEqual(await open(), before, `undo after "${text}"`);
    }
    await app.prisma.receipt.deleteMany();
    await app.prisma.debt.deleteMany();
  }
});

test('less than what went elsewhere: together again, or only one part', async () => {
  await talk(['checkers 350'], ['claim 300 from Acme'], ['divide it: groceries 100, pets 250']);
  await talk(['change checkers to 200', 'Was *R 200.00* all of it, or one part?'], ['[All of it]', 'R 250.00 of *Checkers* went somewhere else', 'Make it one expense of R 200.00 again?'], ['[Put together]', 'R 200.00']);
  assert.deepEqual([await parts(), await owed()], [{ groceries: 200 }, [['Acme', 200]]]);
});

test('split, claimed and for work: every part', async () => {
  await talk(...PETROL, ['split with sam', 'R 650.00 divided', 'Sam owes you *R 325.00*']);
  assert.deepEqual(await owed(), [['Sam', 325]]);
  await talk(['undo', '↩️ *Changed back*', 'No longer split']);
  assert.deepEqual(await owed(), []);
  await talk(['split with sam and lebo', 'Sam and Lebo each owe you *R 216.67*'], ['undo'], ['claim from acme', '*Acme* pays all of it back'], ['undo', 'No longer claimed']);
  await talk(['for work', 'Fuel (for work): *R 600.00*', 'Eating out (for work): *R 50.00*'], ['undo', 'Fuel: *R 600.00*\n🍽️ Eating out: *R 50.00*']);
  assert.deepEqual(await parts(), { gas: 600, dining: 50 });
});

test('what is the same for all of it shows the whole slip', async () => {
  await talk(...PETROL, ['paid cash', '*Petrol*: *R 650.00*', '⛽ Fuel R 600.00 + 🍽️ Eating out R 50.00', 'Cash'], ['it was yesterday', '*Petrol*: *R 650.00*', 'Yesterday'], ['undo', '*Changed back*', '*Petrol*: *R 650.00*', 'Today']);
  // By its name, also when that is a day back.
  await talk(['it was yesterday'], ['petrol was 700', 'You have this one already', '*Petrol*: R 650.00 (Yesterday)', 'Should it be *R 700.00*'], ['[Change it]', 'R 700.00 (Yesterday) divided', 'Fuel: *R 650.00*']);
  await talk(['petrol was 700', 'You have this one already', 'Was there another one?'], ['no', 'left it as it is']);
  await talk(['change petrol to 800', 'R 800.00 (Yesterday) divided', 'Fuel: *R 750.00*']);
  assert.deepEqual(await parts(), { gas: 750, dining: 50 });
});

test('to delete it, all of it is meant, or one part', async () => {
  await talk(...PETROL, ['delete petrol', 'Delete all of this slip?', 'R 600.00 (Today)', 'R 50.00 (Today)'], ['[Only]', 'Removed: 🍽️ *Petrol*: R 50.00']);
  assert.deepEqual(await parts(), { gas: 600 });
  await talk(['undo', '*Back again*'], ['delete petrol', 'Delete all of this slip?'], ['yes', 'Removed 2 entries, R 650.00 in total'], ['undo', '*Back again*: 2 entries']);
  await talk(['it was 700'], ['delete that', 'all of this slip?'], ['[all of it]', 'Removed 2 entries, R 700.00']);
  assert.deepEqual(await parts(), {});
  // In a list with others it is one purchase.
  await talk(...PETROL, ['coffee 45'], ['undo last two', 'Remove these 2?', '*Petrol*: R 650.00', '*Coffee*: R 45.00'], ['[🗑️ Remove both]', 'Removed 3 entries, R 695.00'], ['undo', '*Back again*: 3 entries']);
  assert.deepEqual(await parts(), { gas: 600, dining: 95 });
});

test('the edit menu is about all of it', async () => {
  await talk(...PETROL, ['[✏️ Edit]', '*Petrol*: R 650.00'], ['[Amount]', '*Petrol*: R 650.00'], ['700', 'R 700.00 divided', 'Fuel: *R 650.00*'], ['[✏️ Edit]'], ['[Delete]', 'all of this slip?']);
});

test('a whole slip is divided in one message, in many words', async () => {
  const words = [
    'divide it: groceries 200, pets 150', 'divide it: 200 groceries, 150 pets', 'divide\ngroceries 200\npets 150', 'divide it:\n- groceries 200\n- pets 150', 'split into groceries 200 and pets 150',
    'it was groceries 200 and pets 150', 'divide it: groceries, pets 150', 'divide it 200 groceries and the rest pets', 'divide it: pets 150, the rest groceries', 'divide it: groceries 200, dog food 150',
  ];
  for (const text of words) {
    await app.reset();
    user = await app.user();
    await talk(['checkers 350'], [text, '*Checkers*, R 350.00 divided', 'Groceries: *R 200.00*', 'Pets: *R 150.00*'], ['undo', 'Together again', '*Checkers*: R 350.00']);
    assert.deepEqual(await parts(), { groceries: 350 }, `undo ${text}`);
    assert.equal((await get('/receipts?limit=5')).entries[0].note, null, `the note after undo of ${text}`);
  }
});

test('shares, percentages and what is for work', async () => {
  const said = {
    'half work, half private': { 'groceries work': 175, groceries: 175 },
    'it was half groceries and half pets': { groceries: 175, pets: 175 },
    '60% groceries, 40% pets': { groceries: 210, pets: 140 },
    'divide it: work 200, personal 150': { 'groceries work': 200, groceries: 150 },
    'divide it: pets 150, the rest is for work': { 'groceries work': 200, pets: 150 },
    'it was 200 groceries, 100 gifts and 50 for work': { groceries: 200, gifts: 100, 'groceries work': 50 },
    'divide it: pets 200, gifts 150': { pets: 200, gifts: 150 },
    'divide it: groceries 200, dog food 100': { groceries: 250, pets: 100 },
  };
  for (const [text, expected] of Object.entries(said)) {
    await app.reset();
    user = await app.user();
    await talk(['checkers 350'], [text, 'R 350.00 divided']);
    assert.deepEqual(await parts(), expected, text);
    await talk(['undo', 'Together again']);
    assert.deepEqual(await parts(), { groceries: 350 }, `undo ${text}`);
  }
});

test('without amounts it asks for them, and the last one may be left out', async () => {
  for (const [answer, expected] of [['200 and 150', [200, 150]], ['200', [200, 150]], ['pets 150 and the rest groceries', [200, 150]], ['the same', [175, 175]], ['[The same for each]', [175, 175]]]) {
    await app.reset();
    user = await app.user();
    await talk(['checkers 350'], ['divide it over groceries and pets', 'How much of the *R 350.00* goes to Groceries and Pets?'], [answer, 'R 350.00 divided']);
    assert.deepEqual(await parts(), { groceries: expected[0], pets: expected[1] }, answer);
  }
  await talk(['undo'], ['divide it: groceries, pets, gifts', 'How much of the'], ['100, 100', 'Gifts & giving: *R 150.00*']);
});

test('all of it can be something else', async () => {
  const [card] = await talk(['checkers 200 of which 200 gifts', '*Checkers*: *R 200.00*', 'Gifts & giving']);
  assert.doesNotMatch(card.text, /Groceries|divided/);
  assert.deepEqual(await parts(), { gifts: 200 });
});

test('nothing is divided when the parts are too much, unknown, or there is nothing to divide', async () => {
  await talk(['divide it: groceries 200, pets 150', 'There is no recent expense']);
  await talk(['checkers 350'], ['divide it: groceries 200, pets 250', 'That comes to *R 450.00*'], ['divide it: pets 350, the rest groceries', 'nothing is left for Groceries'], ['divide it: groceries 200, kids 150', 'category called "kids"']);
  await talk(['divide it', '*divide it: groceries 200, pets 150* puts each part in its own category'], ['divide it: groceries 350', 'is under Groceries already']);
  assert.deepEqual(await parts(), { groceries: 350 });
  await talk(['divide it: pets 150', 'divided'], ['divide it: gifts 50, groceries 300', 'is divided already'], ['[Put together]', 'Together again'], ['divide it: gifts 50, groceries 300', 'Gifts & giving: *R 50.00*']);
  assert.deepEqual(await parts(), { groceries: 300, gifts: 50 });
});

test('people instead of categories pay a part of it each, and "split" above a list is about people', async () => {
  await talk(['dinner 640'], ['divide it: sam 200, kim 150', 'Sam owes you *R 200.00* and Kim *R 150.00*']);
  assert.deepEqual(await owed(), [['Kim', 150], ['Sam', 200]]);
  await talk(['split\ntaxi 80', '*Taxi*: *R 80.00*', 'Who do you split it with?']);
});

test('an expense and what it was, in one message', async () => {
  const words = [
    'checkers 350 (groceries 200, pets 150)', 'checkers 350: groceries 200, pets 150', 'checkers 350, 200 groceries and 150 pets', 'checkers 350 of which 150 was pets',
    'checkers 350, divide it: groceries 200, pets 150', 'checkers 350 split into groceries 200 and pets 150', 'checkers 350\ngroceries 200\npets 150', 'checkers\ngroceries 200\npets 150',
  ];
  for (const text of words) {
    await app.reset();
    user = await app.user();
    await talk([text, '*Checkers*, R 350.00 divided', 'Groceries: *R 200.00*', 'Pets: *R 150.00*'], ['undo', 'Removed 2 entries, R 350.00 in total']);
    assert.deepEqual(await parts(), {}, `undo ${text}`);
  }
  // How and when it was paid goes for every part.
  await talk(['checkers 350 split into groceries 200 and pets 150 yesterday on card', '*Checkers*, R 350.00 (Yesterday) divided']);
  const yesterday = addDays(todayIn('Africa/Johannesburg'), -1);
  assert.deepEqual((await get('/receipts')).entries.map(e => [e.paymentMethod, e.date.slice(0, 10)]), Array(2).fill(['Card', yesterday]));
});
