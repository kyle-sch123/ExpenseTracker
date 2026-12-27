// Who shares a bill, in all the ways that people say it: after the expense, in one message with it, and with a photo.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, slip, startApp } from './helpers/app.js';

const app = await startApp();
const { addDays, todayIn, toYmd } = await import('../src/utils/dates.js');
const today = todayIn('Africa/Johannesburg');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
/** Who owes what in all, and what was bought: { Sam: 200 }, ['Dinner 640'] */
const owed = async () => (await app.prisma.debt.findMany({ orderBy: { createdAt: 'asc' } })).reduce((all, d) => ({ ...all, [d.person]: (all[d.person] || 0) + d.amount }), {});
const bought = async () => (await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } })).map(e => [e.merchant, e.total, e.note, toYmd(e.date) !== today && toYmd(e.date)].filter(Boolean).join(' '));

/** Sends each message to somebody new. */
async function each(list) {
  for (const [message, debts, entries = ['Dinner 640']] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await owed(), debts, message);
    assert.deepEqual(await bought(), entries, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('the same amount for each of them', async () => {
  await each([
    'dinner 640 split with sam and kim 200 each', 'dinner 640 split with sam and kim, R200 each', 'dinner 640 split with sam and kim each 200', 'dinner 640 split with sam and kim at 200 each',
    'dinner 640 split 200 each with sam and kim', 'split dinner 640 with sam and kim 200 each', 'dinner 640 with sam and kim 200 each', 'dinner 640, sam and kim pay 200 each', 'dinner 640 split with sam and kim (R200 each)',
    'dinner 640 split between me, sam and kim 200 pp',
  ].map(message => [message, { Sam: 200, Kim: 200 }]));
  await each([
    ['dinner 640 split with sam, kim and lerato 160 each', { Sam: 160, Kim: 160, Lerato: 160 }],
    ['dinner 640 split with sam and kim 200 each, taxi 80', { Sam: 200, Kim: 200 }, ['Dinner 640', 'Taxi 80']],
    ['dinner 640 split with sam and kim 200 each yesterday', { Sam: 200, Kim: 200 }, [`Dinner 640 ${addDays(today, -1)}`]],
    ['dinner $64 split with sam and kim $20 each', { Sam: 360, Kim: 360 }, ['Dinner 64']], // at R 18 for a dollar
  ]);
});

test('an amount for each of three people is what they owe, and never an expense', async () => {
  await each([
    ['dinner 640 split with sam 200, kim 150 and lerato 100', { Sam: 200, Kim: 150, Lerato: 100 }],
    ['dinner 640 split with sam (200), kim (150) and lerato (100)', { Sam: 200, Kim: 150, Lerato: 100 }],
    ['dinner 640 split between me, sam 200 and kim 150', { Sam: 200, Kim: 150 }],
    ['dinner 640 split with sam 200, kim 150 and lerato 100, taxi 80', { Sam: 200, Kim: 150, Lerato: 100 }, ['Dinner 640', 'Taxi 80']],
    ['hotel 4640 split with sam R1,200 and kim 150', { Sam: 1200, Kim: 150 }, ['Hotel 4640']],
  ]);
});

test('"Sam and I split it", also straight after the expense', async () => {
  await each([
    'dinner 640, sam and i split it', 'dinner 640. me and sam split it', 'dinner 640 card, sam and i split it', 'dinner 640, sam and i went halves', 'dinner 640 half sam half me', 'sam and i split dinner 640',
  ].map(message => [message, { Sam: 320 }]));
  for (const text of ['sam and i split it', 'me and sam split it', 'i split it with sam', 'we split it, sam and i', 'sam and i shared it equally']) {
    await newUser();
    await talk(['dinner 640', '✅'], [text, 'Split: Sam owes you *R 320.00*']);
  }
  for (const text of ['split with sam and kim 200 each', 'share it with sam and kim, they each pay 200', 'split between sam 200 and kim 200']) {
    await newUser();
    await talk(['dinner 640', '✅'], [text, 'Split: Sam and Kim each owe you *R 200.00*']);
  }
  await newUser();
  await talk(['dinner 600', '✅'], ['split between sam and kim', 'Split: Sam and Kim each owe you *R 200.00*']);
});

test('what stands between the amount and the names is about the expense, and is nobody', async () => {
  await each([
    ['uber 200 home, sam and i split it', { Sam: 100 }, ['Uber 200 home']],
    ['dinner 640 yesterday, sam and i split it', { Sam: 320 }, [`Dinner 640 ${addDays(today, -1)}`]],
    ['dinner 640, tip 60, sam and i split it', { Sam: 350 }, ['Dinner 700']],
    ['drinks 200 for me and sam, split it', { Sam: 100 }, ['Drinks 200']],
    ['lunch with sam 200, we split it', { Sam: 100 }, ['Lunch 200']],
    ['i split a pizza 120 with sam', { Sam: 60 }, ['Pizza 120']],
    ['sam split dinner 640 with me', { Sam: 320 }],
    ['sam and i split the uber 200 and dinner 640', { Sam: 420 }, ['Uber 200', 'Dinner 640']],
    ['pizza 120 half cheese half pepperoni', {}, ['Pizza Half Cheese Half Pepperoni 120']],
    ['45 banana split', {}, ['Banana Split 45']],
  ]);
});

test('without a name it asks who, and a bill can only be split once it is paid', async () => {
  for (const text of ['dinner 640, split it', 'dinner 640 split', 'dinner 640 shared', 'dinner 640 card, we split it']) {
    await newUser();
    await talk([text, '*Dinner*: *R 640.00*', 'Who do you split it with?'], ['sam', 'Split: Sam owes you *R 320.00*']);
  }
  await newUser();
  await talk(['dinner 640, we split it 3 ways', 'so R 213.33 each'], ['sam and kim', 'Sam and Kim each owe you *R 213.33*']);
  await newUser();
  await talk(['rent 9000 monthly, sam and i split it', '*Rent*: R 9,000.00 monthly', "A bill can't be split before it is paid"]);
  assert.deepEqual([await owed(), await bought()], [{}, []]);
});

test('what stands in brackets behind somebody is a remark about the expense, and not a part of the name', async () => {
  await each([
    ['dinner 640 split with sam (birthday)', { Sam: 320 }, ['Dinner 640 birthday']],
    ['dinner 640 split with sam (birthday) yesterday', { Sam: 320 }, [`Dinner 640 birthday ${addDays(today, -1)}`]],
    ['dinner 640 split with sam (tip 40)', { Sam: 320 }, ['Dinner 640 tip 40']],
    ['lent sam 200 (for petrol)', { Sam: 200 }, []],
  ]);
  await newUser();
  await talk(['lent kim 150 (lunch)', 'Noted: lunch. Kim owes you *R 150.00*']);
});

test('with the photo of a slip', async () => {
  for (const [caption, debts] of [['split with sam and kim 200 each', { Sam: 200, Kim: 200 }], ['sam and i split it', { Sam: 425 }]]) {
    await newUser();
    await app.photo(user, slip({ merchant: 'Checkers', total: 850 }), { caption });
    assert.deepEqual(await owed(), debts, caption);
  }
});

test('others can split something too', async () => {
  await talk(['dinner 640', '✅'], ['the waiter was rude and i split it', '']);
  assert.deepEqual(await owed(), {});
});
