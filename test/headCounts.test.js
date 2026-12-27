// Numbers that are no amounts of money: how many people there were, how many kilometres, and cents.
// And who shares what: "we all share it", "only me and Chris", "Ben pays it".

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');
const { withPeople } = await import('../src/bot/withPeople.js');
const { parseQuickAdd } = await import('../src/bot/quickAdd.js');

const today = todayIn('Africa/Johannesburg');
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Ayesha Khan' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, today);

/** Each one in a chat of its own: [what is said, what is stored afterwards]. */
async function each(cases) {
  for (const [said, expected] of cases) {
    await newUser();
    for (const text of [said].flat()) await app.say(user, text);
    assert.deepEqual(await all(), expected, [said].flat().join(' → '));
  }
}

// ── How many people ──────────────────────────────────────────────────────────

test('how many shared it, in other words', () => {
  for (const [text, plain] of [
    ['there were 4 of us, split it', 'split it 4 ways'],
    ['we were 4 so split it', 'split it 4 ways'],
    ['the 4 of us split it', 'split it 4 ways'],
    ['split it between 4 of us', 'split it 4 ways'],
    ['me and 3 friends split it', 'split it 4 ways'],
    ['3 friends and I split it', 'split it 4 ways'],
    ['pub 480, me and 3 mates split it', 'pub 480, split 4 ways'],
    ['4 of us shared an uber 120', 'split an uber 120 4 ways'],
    ['me and 3 friends split the uber 120', 'split the uber 120 4 ways'],
    ['lunch 240 with sipho and thabo, split 3 ways', 'lunch 240, split 3 ways with sipho and thabo'],
    ['cleaner 300, we all share it', 'cleaner 300, split with everyone'],
    ['cleaner 300 shared by everyone', 'cleaner 300, split with everyone'],
    ['rent 8500 on the 1st every month, we split it', 'rent 8500 on the 1st every month, split with everyone'],
    ['shared an uber with lerato, 90 total', 'shared an uber 90 with lerato'],
    ['it was 4 of us so we split it', 'split it 4 ways'],
    ['it was 50, split it', 'it was 50, split it'],
    ['4 friends 480', '4 friends 480'],
    ['shared an uber with lerato 90', 'shared an uber with lerato 90'],
  ]) assert.equal(withPeople(text).replace(/^split an uber 90/, 'shared an uber 90'), plain, text);
});

test('how many there were, after an expense: what did they pay?', async () => {
  await app.talk(user, [
    ['pub 480', 'Pub', '480.00'],
    ['there were 4 of us', 'R 480.00', 'for 4 is', 'R 120.00 each', 'What did you pay?'],
    ['[🤝 All, they owe me]', 'Who'],
    ['Sam, Kim and Lerato', 'R 120.00'],
  ]);
  assert.deepEqual(await all(), ['Pub 480 dining', 'Sam 120 open', 'Kim 120 open', 'Lerato 120 open']);

  await newUser();
  await app.talk(user, [['pub 480', 'Pub'], ['we were 4', 'R 120.00 each'], ['[💸 Only my part]', '120.00']]);
  assert.deepEqual(await all(), ['Pub 120 dining']);

  await newUser();
  await app.talk(user, [['pub 480', 'Pub'], ['it was 50', 'Updated', 'R 50.00']]);
  assert.deepEqual(await all(), ['Pub 50 dining']);

  await newUser();
  await app.talk(user, [['pub 480', 'Pub'], ['there were 4 of us, split it', 'Who'], ['sam, kim, lee', 'R 120.00']]);
  assert.deepEqual(await all(), ['Pub 480 dining', 'Sam 120 open', 'Kim 120 open', 'Lee 120 open']);
});

test('how many there were, in the same message', async () => {
  await each([
    ['pub 480 for 4 of us', ['Pub 480 dining']],
    ['pub 480 me and 3 mates', ['Pub 480 dining']],
    ['pub 480, we were 4 so i paid 120', ['Pub 120 dining']],
    ['beers 180 only me and chris', ['Beers 180 dining']],
    ['lunch 240 with sipho and thabo, split 3 ways', ['Lunch 240 dining', 'Sipho 80 open', 'Thabo 80 open']],
    ['shared an uber with lerato, 90 total', ['Uber 90 transport', 'Lerato 45 open']],
  ]);
  await newUser();
  const [answer] = await app.say(user, 'pub 480 for 4 of us');
  assert.match(answer.text, /For 4 that is R 120\.00 each/);
});

// ── Everyone at home ─────────────────────────────────────────────────────────

test('who "everyone" is, is asked when nobody lives with them', async () => {
  await app.talk(user, [
    ['dinner 640', 'Dinner'], ['we all share it', 'Who are you splitting Dinner with?'], ['sam, kim', 'R 213.33'],
  ]);
  assert.deepEqual(await all(), ['Dinner 640 dining', 'Sam 213.33 open', 'Kim 213.33 open']);
  await newUser();
  await app.talk(user, [['cleaner 300 we all share it', 'Cleaner', 'Who do you split it with?'], ['sam', 'R 150.00']], { single: false });
  assert.deepEqual(await all(), ['Cleaner 300 home', 'Sam 150 open']);
});

test('everyone at home', async () => {
  await app.say(user, 'household create Home');
  const { inviteCode } = await app.prisma.household.findFirst();
  const ben = await app.user({ name: 'Ben Dlamini' });
  await app.say(ben, `join ${inviteCode}`);
  const [answer] = await app.say(user, 'cleaner 300 we all share it');
  assert.match(answer.text, /Ben Dlamini owes you \*R 150\.00\*/);
  await app.talk(user, [['dinner 640', 'Dinner'], ['split with everyone', 'Ben Dlamini owes you *R 320.00*']]);
  const [bill] = await app.say(user, 'cleaner 350 every second friday, we all share it');
  assert.match(bill.text, /\*Cleaner\*: R 350\.00/);
  assert.match(bill.text, /can't be split before it is paid/);
});

test('a bill that somebody else pays is not put on the list unasked', async () => {
  for (const text of ['we pay rent 8500 on the 1st, ben pays it', 'ben pays the rent 8500 on the 1st', 'my husband pays the bond 12000 every month']) {
    await newUser();
    const [answer, ...more] = await app.say(user, text);
    assert.equal(more.length, 0);
    assert.match(answer.text, /belongs on their own list/, text);
    assert.deepEqual(await all(), [], text);
  }
  await newUser();
  await app.talk(user, [['we pay rent 8500 on the 1st, ben pays it', 'on their own list'], ['[🔁 Yes, remind me]', 'Rent', 'R 8,500.00 monthly']]);
  assert.deepEqual(await all(), ['bill Rent 8500 monthly']);
  await newUser();
  await app.talk(user, [['we pay rent 8500 on the 1st, ben pays it', 'on their own list'], ['no', 'left it as it is']]);
  assert.deepEqual(await all(), []);
  await each([['dinner 640, ben pays it', ['Dinner 640 dining', 'Ben 640 open']], ['ben pays me 500 every month', ['expects Ben 500 monthly']]]);
});

// ── Whole trips, and cents ───────────────────────────────────────────────────

test('there and back is one trip', async () => {
  await each([
    ['drove to client in stellenbosch, 52km there and 52 back', ['trip 104 client in stellenbosch and back']],
    ['client visit 45km', ['trip 45']],
  ]);
  for (const text of ['drove to paarl 60 km each way', 'drove 60km each way to paarl', 'drove to paarl, 60km there and 60km back']) {
    await newUser();
    await app.talk(user, [[text, '*120 km* to paarl and back', 'business, or private?'], ['[💼 Business]', '120 km']]);
    assert.deepEqual(await all(), ['trip 120 paarl and back'], text);
  }
});

test('cents', () => {
  const read = text => parseQuickAdd(text, { today, custom: [] })?.map(e => [e.merchant, e.amount]);
  assert.deepEqual(read('sweets R0.50'), [['Sweets', 0.5]]);
});

test('cents, as they are said', async () => {
  await each([
    ['sweets 50 cents', ['Sweets 0.5 dining']],
    ['bread 18 rand and 50 cents', ['Bread 18.5 groceries']],
    ['copies 3 at 50c', ['Copies 1.5 other "3 x 0.5"']],
    ['copies 3 at 50 each', ['Copies 150 other "3 x 50"']],
  ]);
  const [answer] = await app.say(user, '50 cent concert 800');
  assert.doesNotMatch(answer.text, /R 0\.50/);
});
