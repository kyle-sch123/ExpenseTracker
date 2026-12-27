// What is said about several expenses at once: "both were for work", "undo the last two", "delete all".

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { readAboutAll } = await import('../src/bot/allOfThem.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => { assert.equal(app.state.aiRequests.length, 0); return app.stop(); });

const talk = (...lines) => app.talk(user, lines);
const get = async path => (await app.api(user, 'GET', path)).data;
const all = async () => (await get('/receipts?limit=50')).entries;
const names = async () => (await all()).map(e => e.merchant).sort();
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

test('which words are about all of them', () => {
  for (const [text, said, count = null] of [
    ['both were for work', 'it was for work', 2], ['they were yesterday', 'it was yesterday'], ['make them private', 'make it private'], ['tag both durban', 'tag it durban', 2],
    ['split them with sam', 'split it with sam'], ['all cash', 'cash'], ['cash for both', 'cash', 2], ['the last three were yesterday', 'it was yesterday', 3], ['paid for both with card', 'paid with card', 2],
    ['undo both', null, 2], ['delete the last 2', null, 2], ['undo the last two entries', null, 2], ['remove them', null], ['delete all of them', null], ['undo everything', null],
  ]) assert.deepEqual(readAboutAll(text), { said, count, isLast: / last /.test(text) || text.startsWith('last') }, text);
  for (const text of ['coffee 45', 'undo', 'delete coffee', 'cancel all subscriptions', 'the last one was 130', 'last month', 'delete the last one']) {
    assert.ok(!readAboutAll(text)?.count, text);
  }
});

test('what is said about both is changed in both, and undone in both', async () => {
  await talk(['coffee 45, lunch 120'], ['both were for work', '✏️ *Updated both*: 💼 Business', '*Coffee*', '*Lunch*']);
  assert.ok((await all()).every(e => e.isBusiness));
  await talk(['they were yesterday', '*Updated both*: Yesterday'], ['undo', '↩️ 🍽️ *Coffee*: R 45.00 (Today)\n↩️ 🍽️ *Lunch*: R 120.00 (Today)']);
  assert.deepEqual((await all()).map(e => [e.date, e.isBusiness]), [[day(0), true], [day(0), true]]);
  await talk(['all cash', '*Updated both*: Cash'], ['tag them durban', '*Updated both*: #durban'], ['make them private', 'Only you see']);
  // Sent one by one it is the same.
  user = await app.user();
  await talk(['coffee 45'], ['lunch 120'], ['taxi 30'], ['the last three were yesterday', '*Updated all 3*: Yesterday'], ['undo', '*Taxi*: R 30.00 (Today)'], ['the last two were for work', '*Updated both*', '*Lunch*', '*Taxi*']);
  assert.deepEqual((await all()).filter(e => e.isBusiness).map(e => e.merchant).sort(), ['Lunch', 'Taxi']);
});

test('shared or claimed, each of them', async () => {
  await talk(['coffee 45, lunch 120, taxi 30'], ['split them with sam', '*Updated all 3*', '*Coffee*', 'Sam owes you *R 22.50*', 'Sam owes you *R 60.00*', 'Sam owes you *R 15.00*'], ['owed', '*Sam* owes you R 97.50'], ['undo', 'No longer split'], ['owed', 'Nobody owes anybody']);
  user = await app.user();
  await talk(['coffee 45, lunch 120'], ['claim both from acme', '*Acme* pays it back'], ['owed', '*Acme* owes you R 165.00'], ['undo', 'No longer claimed']);
});

test('one amount cannot be for two, and "both" of three is asked about', async () => {
  await talk(['coffee 45, lunch 120'], ['both were 50', 'Which one do you mean?'], ['[Coffee]', '*Coffee*: *R 50.00*']);
  await talk(['takkies 900'], ['they were 800', '*Takkies*: *R 800.00*']);
  user = await app.user();
  await talk(['coffee 45, lunch 120, taxi 30'], ['both were yesterday', 'which one do you mean?'], ['[Coffee]', '*Coffee*', 'Yesterday']);
  assert.deepEqual((await all()).filter(e => e.date === day(-1)).map(e => e.merchant), ['Coffee']);
  user = await app.user();
  await talk(['they were 50', 'There is no recent expense to change'], ['coffee 45'], ['both were for work', '*Coffee*', '💼 Business']);
});

test('several are removed after a look at which ones, and come back together', async () => {
  await talk(['coffee 45, lunch 120'], ['undo both', 'Removed 2 entries, R 165.00'], ['undo', '*Back again*: 2 entries']);
  await talk(['taxi 30'], ['delete the last 2', 'Remove these 2?', '*Taxi*'], ['no', 'left it as it is']);
  assert.equal((await all()).length, 3);
  user = await app.user();
  await talk(['coffee 45'], ['lunch 120'], ['undo last two', 'Remove these 2?', '*Coffee*: R 45.00', '*Lunch*: R 120.00'], ['yes', 'Removed 2 entries'], ['undo', '*Back again*: 2 entries']);
  await talk(['undo last two', 'Remove these 2?'], ['only the last one', 'Removed: 🍽️ *Lunch*']);
  assert.deepEqual(await names(), ['Coffee']);
  await talk(['undo last two', 'Remove this one?', '*Coffee*']);
});

test('"delete all" shows what that would be', async () => {
  await talk(['coffee 45'], ['delete all', 'Remove this one?', '*Coffee*'], ['lunch 120'], ['delete everything', 'Remove these 2?', '*Coffee*', '*Lunch*', '*delete my data*'], ['keep them', 'left it as it is']);
  await talk(['taxi 30'], ['delete them', 'Remove these 3?'], ['[🗑️ Remove all 3]', 'Removed 3 entries']);
  user = await app.user();
  await talk(['undo all', 'Which ones? Send *delete last 3*'], ['budget groceries 3000', '*Budget set*'], ['undo all', '↩️']);
  assert.deepEqual((await get('/budgets')).budgets, []);
});
