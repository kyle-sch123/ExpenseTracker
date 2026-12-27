// Everyday wordings that were once misread, as whole conversations.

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

const get = async (path, who = user) => (await app.api(who, 'GET', path)).data;
const balances = async () => Object.fromEntries((await get('/accounts')).accounts.map(a => [a.name, a.current]));
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total]);
const bills = async () => (await get('/bills')).bills.filter(b => b.active !== false).map(b => [b.merchant, b.amount, b.frequency, b.interval]);
const DIDNT_GET = "I didn't get that";

const ymd = date => date.toISOString().slice(0, 10);
const now = () => new Date(Date.now() + 2 * 3_600_000); // the day it is for the people who write
const monthEnd = (year, month) => ymd(new Date(Date.UTC(year, month + 1, 0)));
const ordinal = n => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

const talk = async (...lines) => (await app.talk(user, lines, { single: true }))[0];

test('an expense that says who pays it back is a new expense, and not a change to the one before', async () => {
  await talk(
    ['coffee 45', '✅ *Coffee*: *R 45.00*'],
    ['uber 240 acme will pay me back', '✅ *Uber*: *R 240.00*', '*Acme* pays back all of it'],
    ['taxi 90 my work covers it', '✅ *Taxi*', '*Work* pays back all of it'],
    ['doctor 800 medical aid pays 600 back', '*Medical Aid* pays back *R 600.00* of it'],
    ['acme will pay me back', '*Doctor*', '*Acme* pays back all of it'],
  );
  assert.deepEqual((await entries()).sort(), [['Coffee', 45], ['Doctor', 800], ['Taxi', 90], ['Uber', 240]]);
});

test('typed in a hurry', async () => {
  await talk(
    ['netflix 99 evry month', '🔁 *Netflix*: R 99.00 monthly'], ['gym 450 montly', '🔁 *Gym*: R 450.00 monthly'], ['garden 200 evry week', '🔁 *Garden*: R 200.00 weekly'],
    ['elec 200', '✅ *Elec*: *R 200.00*', 'Utilities'], ["let's budget 5000 for groceries", '*Groceries*', 'R 5,000'],
  );
  assert.deepEqual((await bills()).sort(), [['Garden', 200, 'weekly', 1], ['Gym', 450, 'monthly', 1], ['Netflix', 99, 'monthly', 1]]);
});

test('saving for something new: is it a goal?', async () => {
  await talk(
    ['save for a car 50000', 'You have no goal called "car" yet. Is *R 50,000* what you want to save up?'], ['[🎯 Yes, start it]', '🎯', 'R 50,000'],
    ['save for a bike 8000', 'no goal called "bike" yet'], ['no', 'I left it as it is'], ['saving for a holiday 8000', '🎯 *Goal set*', '*Holiday*: R 0 of R 8,000'],
  );
  assert.deepEqual([(await get('/goals')).goals.map(g => [g.name, g.target]), await entries()], [[['Car', 50_000], ['Holiday', 8000]], []]);
});

test('a question with an amount in it saves nothing', async () => {
  const unknown = "I can't tell yet, because I don't know what comes in"; // see plans.test.js for when I do
  await talk(['can we afford a holiday for 15000', unknown], ['should we buy a tv for 6000', unknown], ['did the plumber charge 850', DIDNT_GET]);
  assert.deepEqual(await entries(), []);
  await talk(['can of coke 15', '✅ *Can of Coke*: *R 15.00*']);
});

test('savings by itself shows the savings, and what follows is a message of its own', async () => {
  await talk(
    ['savings', 'No savings goals yet'],
    ['i have 300 cash', '💵 *Cash*: R 300.00'],
  );
  assert.deepEqual(await entries(), []);
  await talk(['balance savings 3000', '*Savings*: R 3,000.00'], ['savings', '🐷 *Savings*: R 3,000.00']);
});

test('the answer to how much is an amount with at most how and when', async () => {
  const asked = ['expense', 'What did you spend?'];
  await talk(asked, ['lunch', 'How much was the lunch?'], ['about 120 cash yesterday', '✅ *Lunch*: *R 120.00*', 'Yesterday · Cash']);
  await talk(asked, ['lunch', 'How much'], ['R45', '✅ *Lunch*: *R 45.00*']);
  await talk(asked, ['lunch', 'How much'], ['taxi 30', '✅ *Taxi*: *R 30.00*']);
  assert.deepEqual((await entries()).sort(), [['Lunch', 120], ['Lunch', 45], ['Taxi', 30]]);
});

test('a small typo in the name of an account still finds it', async () => {
  await talk(
    ['balance 10000', 'Bank account'],
    ['balance savings 2000', 'Savings'],
    ['moved 500 to savngs', '*R 500.00* from Bank account to Savings'],
    ['moved 300 from savigns to bank', '*R 300.00* from Savings to Bank account'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 9800, Savings: 2200 });
  assert.deepEqual(await entries(), []);
});

test('money moved to a place nobody knows is asked about', async () => {
  await talk(
    ['balance 10000', 'Bank account'],
    ['moved 500 to the moon fund', "I don't know *Moon fund* as one of your accounts, so I saved nothing"],
  );
  assert.deepEqual(await entries(), []);
  await talk(['moved 500 to the moon fund', 'saved nothing'], ['[I paid it]', /✅ \*Moon Fund\*: \*R 500.00\*/i]);
  await talk(['sent 500 to Thabo', '✅ *Thabo*: *R 500.00*']);
});

test('lay-by and a year in parts become plans of payments', async () => {
  await talk(
    ['tv 6000 on lay-by 6 months', '*Tv*: R 1,000.00 monthly', 'R 6,000.00 in 6 payments'],
    ['school fees 18000 a year in 4 parts', '*School Fees*: R 4,500.00 every 3 months'],
  );
  assert.deepEqual(await bills(), [['Tv', 1000, 'monthly', 1], ['School Fees', 4500, 'monthly', 3]]);
  assert.deepEqual(await entries(), []);
});

test('a debit order on the 1st is a monthly bill', async () => {
  await talk(
    ['bond 8500 debit order on the 1st', '🔁 *Bond*: R 8,500.00 monthly', 'Next due'],
    ['gym 450 goes off every 25th', '🔁 *Gym*: R 450.00 monthly'],
    ['levy 900 went off yesterday', '✅ *Levy*: *R 900.00*', 'Debit order'],
  );
  assert.deepEqual(await entries(), [['Levy', 900]]);
});

test('private after a household budget makes the budget their own', async () => {
  for (const words of ['make it private', 'private']) {
    await app.reset();
    user = await app.user();
    await talk(
      ['create household', 'is ready'],
      ['coffee 45', '✅ *Coffee*'],
      ['budget groceries 6000', '*Budget set for the household*'],
      [words, '*Budget set, only for you*', 'Send *budget groceries 6000* to share it again'],
    );
    const { budgets } = await get('/budgets');
    assert.deepEqual(budgets.map(b => [b.category, b.amount, Boolean(b.shared)]), [['groceries', 6000, false]], words);
    assert.ok((await app.prisma.receipt.findFirst({ where: { merchant: 'Coffee' } })).householdId, 'the coffee before it stays shared');
  }
});

test('join without a code asks for the code', async () => {
  for (const words of ['join', 'join household', 'i want to join the family']) await talk([words, 'I need its code', '*join AB12CD34*']);
});

test('what was added through questions can be undone', async () => {
  await talk(
    ['remind me to buy bread', 'How much is *Bread*?'], ['20', 'When must *Bread* be paid?'], ['tomorrow', '🔔 *Bread*: R 20.00 once'],
    ['undo', 'Bread is no longer tracked'],
  );
  assert.deepEqual(await bills(), []);
  const card = await talk(['credit card limit 40000', 'how much do you owe'], ['8200', '*Credit card*: R 8,200.00 owed']);
  assert.ok(card.buttons.some(b => b.title.includes('Undo')), 'a button to take it back');
  await talk(['undo', 'Removed the account Credit card']);
  assert.deepEqual(await balances(), {});
  await talk(['credit card limit 40000', 'how much do you owe'], ['8200', 'R 8,200.00 owed'], ['[Undo]', 'Removed']);
  assert.deepEqual(await balances(), {});
});

test('a category nobody knows is named without the words around it', async () => {
  await talk(
    ['checkers 850', '✅ *Checkers*'],
    ['150 of that was for the kids', 'I don\'t have a category called "kids"', '*add category kids*'],
    ['budget for the kids 500', 'a category called "kids"'],
  );
});

test('how much do I have is answered with the accounts first', async () => {
  await talk(['balance 4200', 'Bank account']);
  for (const words of ['how much do i have', 'how much do i have left', 'how much money do i have']) {
    await talk([words, '*You have R 4,200.00*', '*Bank account*: R 4,200.00', '*my income is 25000*']);
  }
  await talk(['salary 25000', 'Salary'], ['how much do i have left', '*You have R 29,200.00*', /R 25,000 left to spend/]);
});

test('without accounts, how much do I have is what is left to spend', async () => {
  await talk(['salary 25000', 'Salary'], ['how much do i have left', 'left to spend']);
});

test('cash that is not counted yet says what to send', async () => {
  await talk(
    ['withdrew 200 at atm', 'Taking out cash is not spending'],
    ['how much cash do i have left', '*balance cash 350*', 'I have not been counting your cash yet'],
  );
});

test('the end of a month is the day a reminder is due', async () => {
  await talk(
    ['remind me to pay sars 12000 by end of feb', '🔔 *SARS*: R 12,000.00 once'],
    ['remind me to pay vat 3000 by the end of next month', '🔔 *Vat*: R 3,000.00 once'],
    ['remind me to pay the levy 900 by month end', '🔔 *Levy*: R 900.00 once'],
  );
  const today = now();
  const [year, month] = [today.getUTCFullYear(), today.getUTCMonth()];
  const february = monthEnd(year, 1) >= ymd(today) ? monthEnd(year, 1) : monthEnd(year + 1, 1);
  const due = Object.fromEntries((await get('/bills')).bills.map(b => [b.merchant, String(b.nextDue).slice(0, 10)]));
  assert.deepEqual(due, { SARS: february, Vat: monthEnd(year, month + 1), Levy: monthEnd(year, month) });
});

test('a reminder for something that costs nothing is turned down kindly', async () => {
  for (const words of ['its not a payment', 'no amount', 'nothing to pay', 'free', "it's just a reminder"]) {
    await talk(['remind me to buy bread', 'How much is *Bread*?'], [words, 'I can only remind you of things to pay']);
  }
  assert.deepEqual(await bills(), []);
  assert.deepEqual(await entries(), []);
});

test('a bill paid from savings they do not keep here leaves the bank account alone', async () => {
  await talk(
    ['balance 20000', 'Bank account'],
    ['remind me to pay sars 12000 on friday', '🔔 *SARS*'],
    ['paid sars 12000 from savings', '✅ *SARS*: *R 12,000.00*', 'SARS is off your list', '*balance savings 5000*'],
    ['coffee 45 from my credit card', '✅ *Coffee*', 'Credit card', '*balance credit card 3500*'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 20000 });
  assert.deepEqual(await bills(), []);
});

test('a bill paid from savings they keep here comes off the savings', async () => {
  await talk(
    ['balance 20000', 'Bank account'], ['balance savings 30000', 'Savings'],
    ['remind me to pay sars 12000 on friday', '🔔 *SARS*'],
    ['paid sars 12000 from savings', '✅ *SARS*', '*Savings*: R 18,000.00'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 20000, Savings: 18000 });
});

test('an invoice that was sent is not income yet', async () => {
  for (const words of ['invoice 15000 to Acme', 'invoiced acme 15000', 'sent acme an invoice for 15000']) {
    await talk([words, '*Acme*: R 15,000.00 once', 'no income yet', '*acme paid me 15000*'], ['undo', 'no longer tracked']);
  }
  assert.deepEqual(await entries(), []);
  await talk(['invoice 1500 from the plumber', '✅ *Plumber*: *R 1,500.00*'], ['paid invoice 1500 plumber', '✅ *Plumber*: *R 1,500.00*']);
  await talk(['Acme paid me 15000', '💰 *Acme*: *R 15,000.00*']);
});

test('a credit card paid in full says which amount was taken', async () => {
  await talk(
    ['balance credit card 9000', 'R 9,000.00 owed'],
    // closed ten days ago, so that what is bought today is for the next statement
    [`credit card statement on the ${ordinal(Math.min(28, new Date(now() - 10 * 86_400_000).getUTCDate()))}`, 'statement'],
    ['coffee 45 credit card', 'R 9,045.00 owed'],
    ['paid my credit card in full', '*R 9,000.00* to Credit card', 'left on your last statement', '*paid 45 on credit card*'],
  );
  assert.deepEqual(await balances(), { 'Credit card': -45 });
});

test('what comes off, and what bills cost in a month, is answered from the bills', async () => {
  await talk(
    ['netflix 199 monthly on the 1st', '*Netflix*'],
    ['bond 8500 debit order on the 1st', '*Bond*'],
    ['gym 450 comes off on the 28th', '*Gym*'],
    ['whats coming off on the 1st', /\*R 8,699\.00 comes off on .* 1 /, '*Netflix* R 199.00', '*Bond* R 8,500.00, debit order'],
    ['what comes off this week', /comes off for the rest of this week/],
    ['what is coming off next month', '*R 9,149.00 comes off next month*'],
    ['how much are my debit orders', '*Your debit orders: R 8,950.00 a month*', '*Gym*', '*Bond*'],
    ['how much are my subscriptions', '*Your subscriptions: R 199.00 a month*', '*Netflix*'],
  );
});

test('what somebody in the household spent is answered per person', async () => {
  const text = (await talk(['create household', 'is ready'])).text;
  const partner = await app.user({ name: 'Thandi' });
  await app.say(partner, `join ${text.match(/join ([A-Z0-9]{8})/)[1]}`);
  await app.say(partner, 'checkers 850');
  await talk(
    ['coffee 45', '✅ *Coffee*'],
    ['how much did my partner spend', '*Thandi spent R 850.00*', 'Sam (you): R 45.00'],
    ['what did thandi spend this month', '*Thandi spent R 850.00*'],
    ['who spent what', 'Thandi: R 850.00', 'Sam (you): R 45.00'],
  );
});

test('a long list that is saved shows the first ten and what the rest comes to', async () => {
  const list = Array.from({ length: 30 }, (_, i) => `coffee at Kiosk X${String.fromCharCode(65 + i % 26)}${i > 25 ? 'B' : 'A'} ${10 + i}`).join('\n');
  const { text } = await talk([list, '*30 saved: R 735.00*', '… and 20 more, R 590.00']);
  assert.equal(text.split('\n').filter(line => /Kiosk/.test(line)).length, 10);
  const twelve = await talk([list.split('\n').slice(0, 12).join('\n'), '*12 saved'], );
  assert.doesNotMatch(twelve.text, /more/);
});
