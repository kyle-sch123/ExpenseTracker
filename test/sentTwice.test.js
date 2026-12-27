// The same line once more: the answer took long and it was sent again, or there really was a second coffee.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, todayIn('Africa/Johannesburg'));
/** As if everything until now was sent that many minutes ago. */
const wait = minutes => app.prisma.$executeRaw`UPDATE "Receipt" SET "createdAt" = "createdAt" - make_interval(mins => ${minutes}::int)`;
const asks = 'Is this a duplicate?';
const isAsked = async text => (await app.say(user, text)).some(m => m.text.includes(asks));

test('the same coffee within ten minutes: it is saved, and it asks', async () => {
  await app.talk(user, [['coffee 45', '✅ *Coffee*'], ['coffee 45', '✅ *Coffee*', asks, 'You already have Coffee for R 45.00'], ['[🗑️ Remove this one]', 'Removed the duplicate']]);
  assert.deepEqual(await all(), ['Coffee 45 dining']);
  await newUser();
  await app.talk(user, [['coffee 45', '✅'], ['coffee 45', asks], ['keep both', 'Kept both']]);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'Coffee 45 dining']);
});

test('later that day a second coffee is a second coffee', async () => {
  await app.talk(user, [['coffee 45', '✅']]);
  await wait(9);
  assert.equal(await isAsked('coffee 45'), true);
  await wait(11);
  assert.equal(await isAsked('coffee 45'), false);
});

test('nobody pays the rent twice on one day', async () => {
  await app.talk(user, [['rent 8500', '✅']]);
  await wait(600);
  assert.equal(await isAsked('rent 8500'), true);
  await newUser();
  await app.talk(user, [['shoes 999', '✅']]);
  await wait(600);
  assert.equal(await isAsked('shoes 999'), false);
});

test('something else is something else', async () => {
  await app.talk(user, [['coffee 45', '✅']]);
  for (const text of ['coffee 46', 'tea 45', 'coffee 45 yesterday', 'got 45 from coffee shop']) assert.equal(await isAsked(text), false, text);
  await newUser();
  assert.equal(await isAsked('coffee 45, coffee 45'), false); // two of them, in one message
  assert.deepEqual(await all(), ['Coffee 45 dining', 'Coffee 45 dining']);
  await newUser();
  assert.equal(await isAsked('taxi 18 this morning, 18 now'), false);
  assert.deepEqual(await all(), ['Taxi 18 transport', 'Taxi 18 transport']);
  await newUser();
  await app.say(user, 'taxi 18 this morning and 18 tonight');
  assert.deepEqual(await all(), ['Taxi 18 transport', 'Taxi 18 transport']);
});

test('"split dinner 640 with Sam", right after "dinner 640", is about that dinner', async () => {
  for (const text of ['split dinner 640 with sam', 'dinner 640 split with sam', 'split 640 with sam', 'went halves with sam on dinner 640']) {
    await newUser();
    await app.talk(user, [['dinner 640', '✅ *Dinner*'], [text, 'Sam owes you *R 320.00*']]);
    assert.deepEqual(await all(), ['Dinner 640 dining', 'Sam 320 open'], text);
    await app.talk(user, [['undo', 'No longer split']]);
    assert.deepEqual(await all(), ['Dinner 640 dining'], text);
  }
  await newUser();
  await app.talk(user, [['dinner 640', '✅'], ['split dinner 640', 'Who do you split it with?'], ['sam', 'Sam owes you *R 320.00*'], ['split lunch 640 with sam', '✅ *Lunch*'], ['split dinner 600 with sam', '✅ *Dinner*']]);
  assert.deepEqual((await all()).filter(line => !line.startsWith('Sam')), ['Dinner 640 dining', 'Lunch 640 dining', 'Dinner 600 dining']);
  // A dinner that is shared already is another dinner, or it was sent twice.
  await newUser();
  await app.talk(user, [['dinner 640 split with sam', 'Sam owes you'], ['dinner 640 split with sam', asks]]);
});

test("somebody else's coffee is not mine", async () => {
  await app.talk(user, [['coffee 45', '✅']]);
  const other = await app.user({ phone: '27820000002', name: 'Sipho' });
  const [answer] = await app.say(other, 'coffee 45');
  assert.equal(answer.text.includes(asks), false);
});
