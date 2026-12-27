// The bot asks something, or says what one could send, and the answer is short: "3000" after "no budgets yet", "18750 this time"
// after "how much came in?", "just Thabo" after "who do you split it with?". A short answer is read in the light of that.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, todayIn } = await import('../src/utils/dates.js');
const { sumSaid } = await import('../src/bot/answers.js');
const { readInvited } = await import('../src/bot/invited.js');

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

/** After the first messages, each answer is sent to somebody new, and what is stored then is compared. */
async function answers(before, list) {
  for (const [answer, ...expected] of list) {
    await newUser();
    for (const message of [].concat(before)) await app.say(user, message);
    await app.say(user, answer);
    assert.deepEqual(await all(), expected, `${before} → ${answer}`);
    assert.equal(app.state.aiRequests.length, 0, `${answer} went to the AI`);
  }
}

// ── After "send it like this" ────────────────────────────────────────────────

test('a short form is read as what was invited', () => {
  for (const [about, said, plain] of [
    [{ kind: 'budget' }, 'groceries 4000 a month', 'budget groceries 4000 a month'],
    // It may have been bought as well, so that is asked.
    [{ kind: 'budget' }, 'groceries 4000', 'per month? groceries 4000'],
    [{ kind: 'budget', name: 'groceries' }, '4000', 'budget groceries 4000'],
    [{ kind: 'goal', name: 'holiday' }, '10000', 'goal holiday 10000'],
    [{ kind: 'income' }, '25000', 'my income is 25000'],
    // Bought after all, or something else.
    [{ kind: 'budget' }, 'lunch 85', null], [{ kind: 'budget' }, 'bought groceries 400', null], [{ kind: 'budget' }, 'help', null], [{ kind: 'bill' }, 'coffee 45', null],
    [{ kind: 'budget' }, 'set my food budget to 4000', null], [{ kind: 'goal' }, 'change holiday to 20000', null],
  ]) assert.equal(readInvited(about, said), plain, `${about.kind}: ${said}`);
});

test('after an empty list, the short form is enough', async () => {
  await answers('budgets', [
    ['groceries 4000 a month', 'budget groceries 4000'],
    ['groceries 4000 a month, petrol 1500 a month', 'budget groceries 4000', 'budget gas 1500'],
    ['set my groceries budget to 4000', 'budget groceries 4000'],
    ['lunch 85', 'Lunch 85 dining'],
  ]);
  await newUser();
  await talk(['budgets', 'No budgets yet'], ['groceries 4000', 'Do you pay this every month, or did you pay it just now?'], ['every month', '*Budget set*']);
  assert.deepEqual(await all(), ['budget groceries 4000']);
  await answers('budget groceries', [['4000', 'budget groceries 4000']]);
  await answers('bills', [['netflix 199 on the 5th', 'bill Netflix 199 monthly'], ['must pay the plumber 850 on friday', 'bill Plumber 850 once'], ['coffee 45', 'Coffee 45 dining']]);
  await answers('goals', [['holiday 10000 by december', 'goal Holiday 10000'], ['coffee 45', 'Coffee 45 dining']]);
  await newUser();
  await talk(['goals', 'No savings goals yet'], ['holiday 10000', '?'], ['yes', '*Goal set*']); // it may have been paid as well
  assert.deepEqual(await all(), ['goal Holiday 10000']);
  await answers('goal holiday', [['10000', 'goal Holiday 10000']]);
  await answers('left', [['25000', 'earns 25000'], ['25000 a month', 'earns 25000'], ['coffee 45', 'Coffee 45 dining']]);
});

test('an invitation keeps what "undo" is about', async () => {
  await talk(['coffee 45', '✅ *Coffee*'], ['budgets', 'No budgets yet'], ['undo', 'Removed: 🍽️ *Coffee*']);
  assert.deepEqual(await all(), []);
});

// ── After "how much was it?" ─────────────────────────────────────────────────

test('a sum, and what people say around it', () => {
  for (const [text, said, note] of [
    ['18750 this time', '18750'], ['only 18750', '18750'], ['18750 after tax', '18750'], ['r18750 this month', 'r18750'], ['they paid me 18750', '18750'], ['it was 5500 like always', '5500'],
    ['5500 for november', '5500', 'for november'], ['5500 incl water', '5500', 'incl water'], ['about 450 i think', '450'], ['120', '120'], ['5500 yesterday', '5500 yesterday'],
  ]) {
    const read = sumSaid(text);
    assert.equal(read.said, said, text);
    assert.equal(read.note || undefined, note, text);
  }
});

test('"how much was it?" takes an answer with more words', async () => {
  await answers('salary came in', [
    ['18750 this time', 'income Salary 18750 salary'], ['only 18750', 'income Salary 18750 salary'], ['18750 after tax', 'income Salary 18750 salary'], ['1200 for shoes', 'Shoes 1200 shopping'],
    ['they paid me 18750 incl overtime', 'income Salary 18750 salary "incl overtime"'],
  ]);
  await answers('paid the rent', [
    ['5500 this month', 'Rent 5500 home'], ['5500 like always', 'Rent 5500 home'], ['5500 for my room', 'Rent 5500 home'], ['5500 incl water', 'Rent 5500 home "incl water"'],
    [`it was 5500 yesterday`, `Rent 5500 home ${addDays(today(), -1)}`],
    // That is something else.
    ['120 for lunch', 'Lunch 120 dining'], ['coffee 45', 'Coffee 45 dining'],
  ]);
  await answers('rent is due on the 1st', [['5500 like always', 'bill Rent 5500 monthly']]);
});

test('who does not know what it was for can say so', async () => {
  await answers('45', ['leave it', 'skip it', 'i forgot', "i don't remember", 'ill tell you later', 'whatever', 'nvm'].map(answer => [answer]));
  await answers('45', [['lunch', 'Lunch 45 dining'], ['i think it was bread', 'Bread 45 groceries'], ['maybe bread', 'Bread 45 groceries'], ['bread i think', 'Bread 45 groceries']]);
});

// ── Money back and shared ────────────────────────────────────────────────────

test('after "did you get your money back?" a sum is what they got', async () => {
  await answers(['shoes 1500 at edgars', 'returned the shoes'], [
    ['they gave me 1500', 'Edgars 1500 shopping "shoes"', 'Edgars -1500 shopping'],
    ['750', 'Edgars 1500 shopping "shoes"', 'Edgars -750 shopping'],
    ['not yet', 'Edgars 1500 shopping "shoes"'],
    ['coffee 45', 'Edgars 1500 shopping "shoes"', 'Coffee 45 dining'],
  ]);
});

test('what is paid back on top can be a gift', async () => {
  await answers(['lent lerato 300', 'lerato paid me 500'], [
    ['its a gift', 'income Lerato 200 other-income', 'Lerato 300 settled'],
    ['a tip', 'income Lerato 200 other-income', 'Lerato 300 settled'],
    ['i owe it back', 'Lerato 300 settled', 'Lerato -200 open'],
  ]);
});

test('names after "who do you split it with?" can have a word in front', async () => {
  await answers('lunch 120 split', [
    ['just lerato', 'Lunch 120 dining', 'Lerato 60 open'], ['its with lerato', 'Lunch 120 dining', 'Lerato 60 open'],
    ['only sam and lerato', 'Lunch 120 dining', 'Sam 40 open', 'Lerato 40 open'],
  ]);
});

test('"Ben paid his half": there, to them, or not yet', async () => {
  const paid = async () => (await app.prisma.receipt.findFirst()).paidBack;
  await talk(['rent 12000'], ['ben paid his half', 'Did Ben pay R 6,000.00 of that there, or to you? Or do you still get it?'], ['[I got it back]', 'so it cost you *R 6,000.00*']);
  assert.deepEqual(await all(), ['Rent 12000 home', 'Ben 6000 settled']);
  assert.equal(await paid(), 6000);
  await talk(['undo', '↩️ No longer split'], ['owed', 'Nobody owes anybody']);
  assert.deepEqual(await all(), ['Rent 12000 home']);
  assert.equal(await paid(), 0);
  await answers(['rent 12000', 'ben paid his half'], [
    ['he gave it to me', 'Rent 12000 home', 'Ben 6000 settled'], ['he paid it there', 'Rent 6000 home'], ['not yet', 'Rent 12000 home', 'Ben 6000 open'],
  ]);
});

// ── Where it was ─────────────────────────────────────────────────────────────

test('"it was at Spar": the shop is the name, and what was bought goes behind it', async () => {
  await talk(['milk 17'], ['it was at spar', '*Spar*: *R 17.00*', '📝 milk'], ['undo', '*Changed back*\n*Milk*']);
  assert.deepEqual(await all(), ['Milk 17 groceries']);
  await answers('shoes 900', [['at edgars', 'Edgars 900 shopping "shoes"'], ['at checkers', 'Checkers 900 shopping "shoes"']]);
  // It says nothing about what is bought at that shop from now on.
  await newUser();
  await talk(['shoes 900'], ['at checkers'], ['checkers 340', 'Groceries']);
});

test('"all at Spar" is said of each of them', async () => {
  const three = ['Spar 17 groceries "milk"', 'Spar 18 groceries "bread"', 'Spar 45 groceries "eggs"'];
  await answers('milk 17, bread 18, eggs 45', [['all at spar', ...three], ['all of it was at spar', ...three], ['it was all at spar', ...three], ['they were all at spar', ...three]]);
  await newUser();
  await talk(
    ['milk 17, bread 18, eggs 45'],
    ['all at spar', '*Updated all 3*', '🛒 *Spar* (milk): R 17.00'],
    ['recent', '🛒 *Spar* (eggs): R 45.00 (Today)\n🛒 *Spar* (bread): R 18.00 (Today)'],
    ['search spar', '*Spar* (bread)'],
  );
  await newUser();
  await talk(['milk 17, bread 18'], ['it was both cash', '*Updated both*: Cash'], ['undo', '↩️']);
  assert.deepEqual(await all(), ['Milk 17 groceries', 'Bread 18 groceries']);
});
