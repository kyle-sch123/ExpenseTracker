// A slip of which a part belongs elsewhere, and what people say about it afterwards: they mean all of it, or that part.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();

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
