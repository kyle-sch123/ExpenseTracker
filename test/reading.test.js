// How a typed expense is read, as whole conversations: amounts, days, direction of the money, several in one line.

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
after(() => app.stop());

const get = async path => (await app.api(user, 'GET', path)).data;
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total]).sort();
const dated = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total, e.date.slice(0, 10)]).sort();
const bills = async () => (await get('/bills')).bills.filter(b => b.active !== false).map(b => [b.merchant, b.amount, b.frequency, b.remaining]).sort();

const ymd = date => date.toISOString().slice(0, 10);
const daysAgo = n => ymd(new Date(Date.now() + 2 * 3_600_000 - n * 86_400_000)); // the day it is for the people who write

const talk = async (...lines) => (await app.talk(user, lines, { single: true }))[0];

test('what must still be paid becomes one reminder, and undo takes it away again', async () => {
  await talk(
    ['pay the plumber 850 on friday', '🔔 *Plumber*: R 850.00 once', 'Due:'],
    ['must pay aunty 500 tomorrow', '🔔 *Aunty*: R 500.00 once', 'Due: tomorrow'],
    ['have to pay the garden guy 300 this saturday', '🔔 *Garden Guy*: R 300.00 once'],
    ['school trip 250 by tomorrow', '🔔 *School Trip*: R 250.00 once', 'Due: tomorrow'],
  );
  assert.deepEqual(await entries(), []);
  assert.deepEqual(await bills(), [['Aunty', 500, 'monthly', 1], ['Garden Guy', 300, 'monthly', 1], ['Plumber', 850, 'monthly', 1], ['School Trip', 250, 'monthly', 1]]);
  await talk(['undo', 'School Trip']);
  assert.deepEqual((await bills()).map(b => b[0]), ['Aunty', 'Garden Guy', 'Plumber']);
  // What was paid is an expense on the last day with that name.
  await talk(['paid the electrician 650 on friday', '✅ *Electrician*: *R 650.00*'], ['lunch 85 friday', '✅ *Lunch*: *R 85.00*']);
  assert.deepEqual(await entries(), [['Electrician', 650], ['Lunch', 85]]);
});

test('money that comes in is not counted as spent', async () => {
  const received = [
    'made 800 from braiding hair', '300 from mom', 'got money from dad 500', 'ewallet from dad 300', 'dad ewallet me 300', 'got my stokvel money 6000',
    'tenant paid 4500 rent', 'tenant rent 4500', 'got rent from tenant 4500', 'kids dad paid 1500 maintenance', 'sold 20 vetkoek for 200',
  ];
  for (const message of received) await talk([message, '💰', 'Other income']);
  await talk(['summary', 'Spent: nothing yet', 'Received: R 23,400.00'], ['bread from spar 20', '✅ *Spar*: *R 20.00*']);
});

test('a part of an amount is never added on top of it', async () => {
  await talk(
    ['checkers 450 including airtime 100', '➗ *Checkers*, R 450.00 divided', 'Groceries: *R 350.00*', 'Airtime & data: *R 100.00*'],
    ['spar 450, of which 100 was for mom', '✅ *Spar*: *R 450.00*', 'of which 100 was for mom'],
    ['pnp 450 with a 100 voucher', 'did you pay *R 350.00*, or was *R 450.00* the price with the voucher already off?'], ['[R 450.00]', '✅ *Pick n Pay*: *R 450.00*'],
  );
  assert.deepEqual(await entries(), [['Checkers', 100], ['Checkers', 350], ['Pick n Pay', 450], ['Spar', 450]]);
});

test('a total behind a list is a check, and a shop with its list is one visit', async () => {
  await talk(
    ['petrol 600, lunch 85, total 685', '2 saved: R 685.00'],
    ['coffee 45 and muffin 30, 75 in total', '2 saved: R 75.00'],
    ['spar: bread 20, milk 35, eggs 48, total 103', '✅ *Spar*: *R 103.00*', '3 items'],
    ['checkers 103, bread 20, milk 35, eggs 48', '✅ *Checkers*: *R 103.00*', '3 items'],
    ['taxi 600/pizza 85/airtime 50', '3 saved: R 735.00'],
  );
  assert.deepEqual(await entries(), [['Airtime', 50], ['Checkers', 103], ['Coffee', 45], ['Lunch', 85], ['Muffin', 30], ['Petrol', 600], ['Pizza', 85], ['Spar', 103], ['Taxi', 600]]);
  // A total that is not the sum is not saved on a guess.
  await talk(['petrol 600, lunch 85, total 700', 'I saved nothing. Did you spend *R 600.00* and *R 85.00*?']);
  assert.equal((await entries()).length, 9);
});

test('numbers next to the amount: which one it was, how many, and the price of one', async () => {
  await talk(
    ['petrol 95 600', '✅ *Petrol 95*: *R 600.00*'],
    ['shoes size 7 899', '✅ *Shoes Size 7*: *R 899.00*'],
    ['lobola 45 thousand', '✅ *Lobola*: *R 45,000.00*'],
    ['hotel 800 a night for 3 nights', '✅ *Hotel*: *R 2,400.00*', '📝 3 x 800'],
    ['coffee 35 x3', '✅ *Coffee*: *R 105.00*', '📝 35 x 3'],
    ['3 muffins 35 each', '✅ *3 Muffins*: *R 105.00*', '📝 3 x 35'],
    ['tyres 4 at 800', '✅ *Tyres*: *R 3,200.00*', '📝 4 x 800'],
    ['electricity 65 units R200', '✅ *Electricity*: *R 200.00*', '📝 65 units'],
    ['steam 9.99$', '✅ *Steam*: *$9.99'],
    ['home loan interest 11.5', "I didn't get that"],
  );
  assert.deepEqual((await entries()).map(e => e[0]), ['3 Muffins', 'Coffee', 'Electricity', 'Hotel', 'Lobola', 'Petrol 95', 'Shoes Size 7', 'Steam', 'Tyres']);
});

test('a week ago is when it was paid, and not how often', async () => {
  await talk(['lunch 85 a week ago', '✅ *Lunch*: *R 85.00*'], ['yesterdays taxi 30', '✅ *Taxi*: *R 30.00*', 'Yesterday'], ['last nights dinner 340', '✅ *Dinner*', 'Yesterday']);
  assert.deepEqual(await dated(), [['Dinner', 340, daysAgo(1)], ['Lunch', 85, daysAgo(7)], ['Taxi', 30, daysAgo(1)]]);
  assert.deepEqual(await bills(), []);
});

test('two days a week are two bills, a lay-by with a deposit is the deposit and the rest in parts', async () => {
  await talk(
    ['domestic worker 350 every tuesday and friday', '🔁 *Domestic Worker Tuesday*: R 350.00 weekly', '🔁 *Domestic Worker Friday*: R 350.00 weekly'],
    ['gardener 300 twice a week', '🔁 *Gardener twice a week*: R 600.00 weekly'],
    ['huur 8500 elke maand op die 1ste', '🔁 *Huur*: R 8,500.00 monthly'],
    ['laybuy bicycle 1800 in 6 months, deposit 300', '✅ *Bicycle deposit*: *R 300.00*', '🔁 *Bicycle*: R 250.00 monthly', 'R 1,500.00 in 6 payments'],
  );
  assert.deepEqual(await entries(), [['Bicycle deposit', 300]]);
  assert.deepEqual(await bills(), [
    ['Bicycle', 250, 'monthly', 6], ['Domestic Worker Friday', 350, 'weekly', null], ['Domestic Worker Tuesday', 350, 'weekly', null],
    ['Gardener twice a week', 600, 'weekly', null], ['Huur', 8500, 'monthly', null],
  ]);
  await talk(['undo', /Bicycle/]);
  assert.deepEqual(await entries(), []);
  assert.equal((await bills()).length, 4);
});

test('who pays it back, greetings and what the car said stay out of the name', async () => {
  await talk(
    ['doctor 650, discovery will refund', '✅ *Doctor*: *R 650.00*', '*Discovery* pays back all of it'],
    ['hi, coffee 45', '✅ *Coffee*: *R 45.00*'],
    ['please add muffin 30 thanks', '✅ *Muffin*: *R 30.00*'],
    ['petrol 600 at 45210km', '✅ *Petrol*: *R 600.00*', '📝 45210km'],
    ['diesel 500 and pie 35 at engen', '2 saved: R 535.00', '*Engen* (diesel): R 500.00', '*Engen* (pie): R 35.00'],
    ['cofee 45', '✅ *Cofee*: *R 45.00*', 'Eating out'],
  );
});
