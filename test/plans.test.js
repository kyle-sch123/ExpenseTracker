// What was not paid, although there is an amount in it: a wish, a quote, something that is cancelled or goes back, and
// "can I afford it?". None of these is an expense, and what must be paid later becomes a reminder.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, todayIn, toYmd } = await import('../src/utils/dates.js');
const { priced, readPlan, toBePaid } = await import('../src/bot/plans.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const today = () => todayIn('Africa/Johannesburg');
const talk = (...lines) => app.talk(user, lines);
const all = () => stored(app.prisma, today());

/** Sends each message to somebody new, and compares what is stored afterwards. The first pattern is what they must read. */
async function each(list) {
  for (const [message, says, ...expected] of list) {
    await newUser();
    await talk([message, says]);
    assert.deepEqual(await all(), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

// ── What is a plan ───────────────────────────────────────────────────────────

test('what must still be paid, and what is being paid now', () => {
  const day = '2026-11-11'; // a Wednesday
  for (const [text, said] of [
    ['will pay rent 5200 on friday', 'must pay rent 5200 on friday'],
    ["i'll pay the plumber 850 tomorrow", 'must pay the plumber 850 tomorrow'],
    ['going to pay school fees 4000', 'must pay school fees 4000'],
    ['paying the plumber 850 on friday', 'must pay the plumber 850 on friday'],
    ['about to pay off my car 4500 on friday', 'must pay off my car 4500 on friday'],
    ['paying rent 8500', null], ['paying rent 8500 now', null], ['paying rent 8500 today', null], ["i'll pay 400", null],
    ['will pay it on friday', null], ['will pay me 500 on friday', null], ['sam will pay 400', null], ['paid rent 8500', null],
  ]) assert.equal(toBePaid(text, day), said, text);
});

test('the kinds of plans, and what only looks like one', () => {
  const ctx = { today: '2026-11-11', custom: [] };
  const read = text => { const plan = readPlan(text, ctx); return plan && [plan.kind, plan.name, ...(plan.amount ? [plan.amount.amount] : [])]; };
  for (const [text, ...expected] of [
    ['want to buy a tv for 5000', 'wish', 'tv', 5000],
    ['i want a new phone 5000', 'wish', 'new phone', 5000],
    ['need new tyres 3000', 'wish', 'new tyres', 3000],
    ['might get new shoes 800', 'wish', 'new shoes', 800],
    ['thinking of buying a car for 150000', 'wish', 'car', 150000],
    ['looking at a laptop for 12000', 'wish', 'laptop', 12000],
    ['must buy school shoes 450', 'wish', 'school shoes', 450],
    ['maybe buy shoes 800', 'wish', 'shoes', 800],
    ['saw shoes for 800', 'wish', 'shoes', 800],
    ['saw a dress at zara for 799', 'wish', 'dress at zara', 799],
    ['the tyres will cost 3000', 'wish', 'tyres', 3000],
    ['need milk 30, bread 20', 'wish', 'Milk and Bread', 50],
    ['plumber quoted 850', 'quote', 'plumber', 850],
    ['the plumber quoted me 850 for the geyser', 'quote', 'plumber (geyser)', 850],
    ['they quoted 850 for the geyser', 'quote', 'geyser', 850],
    ['got a quote of 850 from the plumber', 'quote', 'plumber', 850],
    ["plumber's quote 850", 'quote', 'plumber', 850],
    ['quoted Thandi 850 for braids', 'offer', 'Thandi', 850],
    ['sent a quote of 8500 to Karoo Coffee', 'offer', 'Karoo Coffee', 8500],
    ['cancelled netflix 199', 'gone', 'netflix', 199],
    ['cancelled my order of 450 at takealot', 'gone', 'takealot', 450],
    ['i have cancelled my DStv subscription of R449', 'gone', 'DStv', 449],
    ['netflix is cancelled', 'gone', 'netflix'],
    ['returning the shoes 800', 'back', 'shoes', 800],
    ['taking the shoes back', 'back', 'shoes'],
    ["didn't buy the shoes 800", 'none', 'shoes', 800],
    ["i'm not going to buy the shoes", 'none', 'shoes'],
  ]) assert.deepEqual(read(text), expected, text);
  for (const text of [
    'bought shoes 800', 'shoes 800', 'buy bread 20', 'buying shoes 800', 'order pizza 120', 'saw the dentist for 800', 'saw a movie for 120', 'saw 450', 'saw blade 120', 'found parking for 20',
    'need petrol', 'want to get 500 from sam', 'will get paid 5000 on friday', 'the budget will be 5000', 'my share will be 200', 'my salary will be 25000', 'it will be 500',
    'cancelled it', 'cancellation fee 300', 'cancelled gym because it was 500', 'returned the money 500', 'returned the library books 50 fine', "didn't pay the rent 8500", "didn't get paid 5000",
  ]) assert.equal(read(text), null, text);
  assert.deepEqual([priced('shoes for 800')?.name, priced('800'), priced('shoes 800 and 900')], ['shoes', null, null]);
});

// ── A wish or a quote ────────────────────────────────────────────────────────

test('a wish or a quote is no expense', async () => {
  await each([
    ['want to buy a tv for 5000', "That isn't bought yet, so I saved nothing.\n*Tv*: R 5,000"],
    ['saw shoes for 799.99', '*Shoes*: R 799.99'],
    ['plumber quoted 850', "A quote isn't paid yet, so I saved nothing.\n*Plumber*: R 850"],
    ['quoted Thandi 850 for braids', 'When they say yes, send *invoiced Thandi 850*'],
    ['wil skoene koop vir 800', "isn't bought yet"],
    ['het nuwe bande nodig 3000', '*Nuwe bande*: R 3,000'],
    ['moet melk 30 en brood 20 koop', '*Melk and Brood*: R 50'],
    ["didn't buy the shoes 800", 'OK, then I saved nothing'],
  ]);
});

test('the buttons under a wish, tapped or typed', async () => {
  const wish = ['want to buy a tv for 5000', "isn't bought yet"];
  assert.deepEqual((await talk(wish))[0].buttons.map(b => b.title), ['🎯 Save up for it', '✅ I paid it', 'No thanks']);
  await talk(wish, ['[Save up for it]', 'Goal set', '*Tv*: R 0 of R 5,000']);
  assert.deepEqual(await all(), ['goal Tv 5000']);
  for (const [typed, ...expected] of [
    ['save up for it', 'goal Tv 5000'], ['i bought it', 'Tv 5000 shopping'], ['yes', 'Tv 5000 shopping'], ['no'], ['no thanks'],
  ]) {
    await newUser();
    await talk(wish, [typed]);
    assert.deepEqual(await all(), expected, typed);
  }
  // What is small or must be paid anyway is no goal. A reminder needs its day.
  await newUser();
  const quote = ['plumber quoted 850'];
  assert.deepEqual((await talk(quote))[0].buttons.map(b => b.title), ['🔔 Remind me', '✅ I paid it', 'No thanks']);
  await talk(quote, ['[Remind me]', 'When must *Plumber* be paid?'], ['friday', '🔔 *Plumber*: R 850.00 once']);
  assert.deepEqual(await all(), ['bill Plumber 850 once']);
  await newUser();
  assert.ok((await talk(['want a coffee 45']))[0].buttons.some(b => b.title === '🔔 Remind me'));
});

test('a plan with its day is a reminder', async () => {
  await each([
    ['will pay the plumber 850 on friday', '🔔 *Plumber*: R 850.00 once', 'bill Plumber 850 once'],
    ['paying rent 5200 tomorrow', '🔔 *Rent*: R 5,200.00 once', 'bill Rent 5200 once'],
    ['paying off my car 4500 tomorrow', '🔔 *Car*: R 4,500.00 once', 'bill Car 4500 once'],
    ['will buy groceries 500 tomorrow', '🔔 *Groceries*: R 500.00 once', 'bill Groceries 500 once'],
    ['moet die huur 5200 môre betaal', '🔔 *Huur*: R 5,200.00 once', 'bill Huur 5200 once'],
    ['paying rent 8500', '*Rent*: *R 8,500.00*', 'Rent 8500 home'],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('plans between things that were paid', async () => {
  await each([
    ['coffee 45, want to buy shoes for 800', "isn't bought yet, so I left it out", 'Coffee 45 dining'],
    ['coffee 45, need milk 30 and bread 20', '*Milk and Bread*: R 50', 'Coffee 45 dining'],
    ['need milk 30, bought bread 20', '*Milk*: R 30', 'Bread 20 groceries'],
    ['petrol 600, will pay the plumber 850 tomorrow', '🔔 *Plumber*: R 850.00 once', 'Petrol 600 gas', 'bill Plumber 850 once'],
    ['koffie 45, moet die huur 5200 môre betaal', '🔔 *Huur*', 'Koffie 45 dining', 'bill Huur 5200 once'],
    ['petrol 600, cancelled netflix 199', "I don't have *Netflix* on your list of bills", 'Petrol 600 gas'],
    ['cancelled gym, paid 300 cancellation fee', "I don't have *Gym*", 'Cancellation Fee 300 fees'],
  ]);
  // There is one question at a time, so several plans get one answer that asks nothing.
  await newUser();
  const [answer] = await app.talk(user, [['plumber quoted 850 and electrician quoted 1200', "That isn't paid yet, so I left it out: *Plumber* (R 850) and *Electrician* (R 1,200)."]], { single: true });
  assert.equal(answer.buttons.length, 0);
  assert.deepEqual(await all(), []);
});

test('a deposit now and the rest on a day', async () => {
  await each([
    ['paid deposit for the car 5000, will pay the rest 20000 tomorrow', '🔔 *Car*: R 20,000.00 once', 'Car 5000 other "5000 of 25000"', 'bill Car 20000 once'],
    ['paid 5000 deposit for the car, must still pay the rest 20000 tomorrow', '🔔 *Car*: R 20,000.00 once', 'Car 5000 other "5000 of 25000"', 'bill Car 20000 once'],
  ]);
});

// ── Cancelled, returned, not bought after all ────────────────────────────────

test('what is cancelled stops, and is never an expense', async () => {
  await each([
    ['cancelled netflix 199', '*netflix fee 199*'],
    ['netflix is cancelled', "I don't have *Netflix* on your list of bills"],
    ['cancelled my flight 2400', 'Did you get money back? Send *refund 2400 flight*'],
    ['het netflix gekanselleer', "I don't have *Netflix*"],
  ]);
  await newUser();
  await talk(['netflix 199 on the 1st of every month', '🔁 *Netflix*'], ['cancelled netflix 199', 'Stop tracking *Netflix*'], ['yes']);
  assert.deepEqual(await all(), [], 'the bill on their list is stopped');
  // What they paid may come back.
  await newUser();
  await talk(['takealot 450', '*Takealot*'], ['cancelled my order of 450 at takealot', 'Did you get your money back for *Takealot*']);
  assert.deepEqual(await all(), ['Takealot 450 shopping']);
});

test('what goes back to the shop', async () => {
  await talk(['shoes 800', '*Shoes*'], ['taking the shoes back', 'Did you get your money back for *Shoes*']);
  assert.deepEqual(await all(), ['Shoes 800 shopping']);
  await each([
    ['returning the shoes 800', 'Once you have your money back, send *refund 800 shoes*'],
    ['returned the shoes 800', '-R 800.00', 'Shoes -800 shopping'],
    ['returned the library books 50 fine', 'R 50.00', 'Returned the Library Books Fine 50 shopping'],
  ]);
});

test('"didn\'t buy it" takes away what was logged for it', async () => {
  for (const said of ["didn't buy the shoes", "didn't buy the shoes 800", "didn't buy it", 'ended up not buying the shoes', 'not buying the shoes anymore', 'did not get them after all']) {
    await newUser();
    await talk(['shoes 800', '*Shoes*'], [said, 'Remove this one?', '*Shoes*: R 800.00'], ['yes', 'Removed']);
    assert.deepEqual(await all(), [], said);
  }
  await newUser();
  await talk(['shoes 800', '*Shoes*'], ["didn't buy the dress", 'OK, then I saved nothing']);
  assert.deepEqual(await all(), ['Shoes 800 shopping']);
});

// ── A payday on another day ──────────────────────────────────────────────────

test('a salary that comes on another day than usual', async () => {
  const [tomorrow, next] = [addDays(today(), 1), addDays(today(), 3)];
  for (const said of ['i get my salary tomorrow', 'getting paid tomorrow', 'payday is tomorrow', 'my salary comes in early this month, tomorrow']) {
    await newUser();
    await talk([`salary 24500 monthly on the ${Number(next.slice(8))}`, '🔁 *Salary*'], [said, '📅 *Salary*: R 24,500.00 monthly']);
    assert.equal(toYmd((await app.prisma.recurring.findFirst()).nextDue), tomorrow, said);
  }
  await newUser();
  await talk(['getting paid tomorrow', 'How much do you get then?'], ['24500', '🔔 *Salary*: R 24,500.00 once']);
  assert.deepEqual(await all(), ['expects Salary 24500 once']);
  await each([['my salary 24500 comes tomorrow', '🔔 *Salary*: R 24,500.00 once', 'expects Salary 24500 once'], ['my salary is 24500', 'Monthly income set', 'earns 24500']]);
});

// ── Can I afford it? ─────────────────────────────────────────────────────────

test('"can I afford it?" counts bills, goals and budgets', async () => {
  const income = ['my income is 25000', 'Monthly income set'];
  for (const [before, asked, ...expected] of [
    [[], 'can i afford shoes for 800?', '🟢 *Yes.* After that you have R 24,200 left'],
    [[], 'can i spend 800?', '🟢 *Yes.*'],
    [[], 'do i have enough for shoes 800', '🟢 *Yes.*'],
    [['rent 8500'], 'can i afford a tv of 15000', '🟠 *Yes, but then it gets tight.* After that you have R 1,500 left'],
    [['rent 8500'], 'should i buy a tv for 20000', '🔴 *Not this month.* You have R 16,500 left to spend, so that is R 3,500 too much.'],
    [['rent 26000'], 'can i afford shoes for 800', '🔴 *Not this month.* Nothing is left to spend'],
    [['budget shopping 1000'], 'can i buy shoes for 1200?', 'it goes over your budget', 'Your *Shopping* budget has R 1,000 left, R 200 less than that.'],
    [['budget shopping 1000'], 'can i buy shoes for 800?', '🟢 *Yes.*', 'Your *Shopping* budget has R 1,000 left.'],
    [['budget 5000'], 'can i afford a tv for 6000', 'Your total budget has R 5,000 left, R 1,000 less than that.'],
  ]) {
    await newUser();
    await talk(income, ...before.map(text => [text]), [asked, ...expected]);
    assert.equal(app.state.aiRequests.length, 0, asked);
  }
});

test('without an income it asks for one, or looks at the accounts', async () => {
  await talk(['can i afford shoes for 800?', "I don't know what comes in", '*my income is 25000*']);
  await newUser();
  await talk(['balance 12000', 'R 12,000.00'], ['can i afford shoes for 800?', 'You have R 12,000.00 in your accounts, so that leaves R 11,200.00.']);
  assert.deepEqual(await all(), ['account Bank account 12000']);
});

test('what they do after "can I afford it?"', async () => {
  const asked = ['can i afford shoes 800', '🟢 *Yes.*'];
  await talk(['my income is 25000'], asked, ['[I bought it]', '*Shoes*: *R 800.00*']);
  assert.deepEqual(await all(), ['Shoes 800 shopping', 'earns 25000']);
  for (const [typed, ...expected] of [['bought them', 'Shoes 800 shopping'], ['save up for it', 'goal Shoes 800'], ['no'], ['never mind']]) {
    await newUser();
    await talk(['my income is 25000'], asked, [typed]);
    assert.deepEqual(await all(), [...expected, 'earns 25000'], typed);
  }
  // It is a look-up: "undo" is about what was done before it.
  await newUser();
  await talk(['my income is 25000'], ['coffee 45', '*Coffee*'], asked, ['undo', 'Removed', '*Coffee*']);
  assert.deepEqual(await all(), ['earns 25000']);
  await newUser();
  await talk(['my income is 25000'], ['coffee 45, can i afford shoes for 800?', '*Coffee*: *R 45.00*', '🟢 *Yes.* After that you have R 24,155 left']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'earns 25000']);
});

test('a salary on the list counts, also when its day is over', async () => {
  const yesterday = Number(addDays(today(), -1).slice(8));
  await talk([`my salary is 25000 on the ${yesterday}`, '*Salary*: R 25,000.00 monthly'], ['left', '*R 25,000 left to spend*'], ['can i afford shoes for 800', '🟢 *Yes.* After that you have R 24,200 left']);
});
