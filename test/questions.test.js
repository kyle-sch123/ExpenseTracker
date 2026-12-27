// Questions about the numbers, as whole conversations: what is counted, and what the answer says it is about.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, slip, startApp } from './helpers/app.js';

const app = await startApp();
const { extractPeriod } = await import('../src/utils/dates.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const ymd = date => date.toISOString().slice(0, 10);
const now = () => new Date(Date.now() + 2 * 3_600_000); // the day it is for the people who write
const talk = async (...lines) => (await app.talk(user, lines, { single: true }))[0];
const spend = (merchant, total, date, data = {}, who = user) => app.prisma.receipt.create({
  data: { userId: who.id, householdId: who.householdId, merchant, total, homeTotal: total, category: 'dining', date: new Date(`${date}T00:00:00Z`), ...data },
});
const household = async () => {
  const { text } = await talk(['create household', 'is ready']);
  const partner = await app.user({ name: 'Thandi' });
  await app.say(partner, `join ${text.match(/join ([A-Z0-9]{8})/)[1]}`);
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  return app.prisma.user.findUnique({ where: { id: partner.id } });
};

test('a weekend is both of its days, and "last weekend" on a weekend is the one before', () => {
  const range = (text, today) => { const p = extractPeriod(text, today); return p && [ymd(p.start), ymd(p.end), p.rest]; };
  // Thursday 12 November 2026
  assert.deepEqual(range('how much did i spend last weekend', '2026-11-12'), ['2026-11-07', '2026-11-09', 'how much did i spend']);
  assert.deepEqual(range('on the weekend', '2026-11-12'), ['2026-11-07', '2026-11-09', '']);
  assert.deepEqual(range('this weekend', '2026-11-14'), ['2026-11-14', '2026-11-16', '']);
  assert.deepEqual(range('last weekend', '2026-11-15'), ['2026-11-07', '2026-11-09', '']);
  assert.deepEqual(range('last weekend', '2026-11-09'), ['2026-11-07', '2026-11-09', '']);
  assert.deepEqual(range('last week', '2026-11-12').slice(0, 2), ['2026-11-02', '2026-11-09'], 'a week is still a week');
});

test('what was spent last weekend counts the Saturday and the Sunday', async () => {
  const sinceSaturday = (now().getUTCDay() + 1) % 7;
  const saturday = new Date(now() - (sinceSaturday + (sinceSaturday < 2 ? 7 : 0)) * 86_400_000);
  await spend('Lunch', 180, ymd(saturday));
  await spend('Braai meat', 820, ymd(new Date(saturday.getTime() + 86_400_000)), { category: 'groceries' });
  await spend('Taxi', 50, ymd(new Date(saturday.getTime() - 86_400_000)));
  await talk(
    ['how much did i spend last weekend', '*R 1,000.00*', '2 expenses'],
    ['last weekend', 'Spent: *R 1,000.00* in 2 expenses'],
  );
});

test('in a household "I" asks about the person and "we" about everybody, and the answer says which', async () => {
  const partner = await household();
  await talk(['groceries 1200', 'Groceries'], ['gift 300 private', 'Private']);
  await app.say(partner, 'petrol 800');
  await talk(
    ['how much did i spend this month', '*R 1,500.00*, yours alone'],
    ['how much did we spend this month', '*R 2,000.00*, the whole household'],
    ['what did we spend on fuel', '*R 800.00*, ⛽ Fuel, the whole household'],
    ['how much on my groceries', '*R 1,200.00*, 🛒 Groceries, yours alone'],
    ['how much this month', '*R 2,300.00*'], // neither word: what they can see, as before
  );
  const [answer] = await app.say(partner, 'how much did i spend');
  assert.match(answer.text, /\*R 800\.00\*, yours alone/);
  assert.match((await app.say(partner, 'how much have we spent'))[0].text, /\*R 2,000\.00\*, the whole household/);
});

test('without a household nothing is said about whose numbers they are', async () => {
  await talk(['coffee 45'], ['how much did i spend this month', /\*R 45\.00\*, (?!yours)/], ['how much did we spend', /\*R 45\.00\*, this month/]);
});

test('a question about one thing counts that thing, and not all of its category', async () => {
  await app.photo(user, slip({ total: 1044.49, items: [{ name: 'Milk 2L', quantity: 1, unit_price: 79, total: 79 }, { name: 'Rump steak', quantity: 1, unit_price: 965.49, total: 965.49 }] }));
  await talk(
    ['how much did i spend on milk', '*R 79.00*, with “milk” in the name or on the slip', 'Milk 2L at Checkers: R 79.00', 'All of 🛒 Groceries: R 1,044.49'],
    ['milk 21', 'Milk'],
    ['how much on milk', '*R 100.00*', '2 expenses'],
    ['how much on groceries', '*R 1,065.49*, 🛒 Groceries'],
    ['electricity 600'], ['water 300'], ['uber 80'], ['taxi 20'], ['taxi fare 15'],
    ['how much on electricity', '*R 600.00*, with “electricity” in the name', 'All of 💡 Utilities: R 900.00'],
    ['how much on taxis', '*R 35.00*', 'All of 🚕 Transport: R 115.00'],
    ['how much on utilities', '*R 900.00*, 💡 Utilities'],
    ['how much on uber', '*R 80.00*, at Uber'],
    // Nothing is called that: the category it belongs to is all there is to say.
    ['how much on diesel', 'Nothing found: with “diesel” in the name or on the slip'],
    ['engen 600'], ['how much on petrol', 'Nothing found', 'All of ⛽ Fuel: R 600.00'],
    ['how much on fuel', '*R 600.00*, ⛽ Fuel'],
  );
});

test('a line on a slip that somebody shares or that is in other money counts for what it cost', async () => {
  await app.photo(user, slip({ currency: 'USD', total: 20, vat: null, items: [{ name: 'Milk', quantity: 1, unit_price: 5, total: 5 }, { name: 'Bread', quantity: 1, unit_price: 15, total: 15 }] }));
  await talk(['how much on milk', '*R 90.00*'], ['split with Lebo', 'Lebo'], ['how much on milk', '*R 45.00*']); // R 18 to the dollar in the tests
});

test('food is two categories: a question adds them up, and a budget asks which one', async () => {
  await talk(
    ['groceries 300'], ['kfc 100'],
    ['how much on food', '*R 400.00*, 🛒 Groceries and 🍽️ Eating out'],
    ['set my food budget to 4000', 'food can be *Groceries* or *Eating out*', 'Which one is the R 4,000 for?'],
    ['budgets', 'No budgets yet'], // nothing is set before the answer
    ['set my food budget to 4000'], ['[Groceries]', '*Budget set*', '*Groceries*: 8% of R 4,000 used'],
    ['budget food 500 a week'], ['[Eating out]', '*Eating out*: 5% of R 2,167 used'],
  );
  assert.deepEqual((await app.prisma.budget.findMany({ orderBy: { amount: 'desc' } })).map(b => [b.category, b.amount]), [['groceries', 4000], ['dining', 2167]]);
  await talk(['food budget', '*Groceries*', '*Eating out*'], ['remove food budget', '*remove budget groceries* or *remove budget eating out*']);
});

test('short ways of asking are answered without the AI', async () => {
  await talk(
    ['kfc 120'], ['checkers 300'], ['lunch 100 #durban'], ['petrol 500 #durban'], ['lent bongani 200'], ['budget groceries 1000'],
    ['kfc this month', '*R 120.00*, at KFC'],
    ['show checkers', '*R 300.00*, at Checkers'],
    ['show groceries', '*R 300.00*, 🛒 Groceries'],
    ['groceries left', '*Groceries*: 30% of R 1,000 used'],
    ['how much is left for groceries', '*Groceries*: 30% of R 1,000 used'],
    ['how much is left of my groceries budget', '*Groceries*: 30% of R 1,000 used'],
    ['groceries?', '*R 300.00*, 🛒 Groceries'],
    ['month so far', 'Spent: *R 1,020.00* in 4 expenses'],
    ['average per day', /\*R [\d.,]+ a day\*, this month\nR 1,020\.00 in 4 expenses/],
    ['tags', '#durban: R 600.00 (2×)'],
    ['how much on #durban', '*R 600.00*, tagged #durban, all time'],
    ['who do i owe', '*Bongani* owes you R 200.00'],
    ['what does bongani owe', '*Bongani* owes you R 200.00'],
    ['top 1', '1. Petrol: R 500.00', /^(?![^]*2\. )/],
    ['top 2 expenses', 'Biggest expenses', /Petrol[^]*Checkers/],
  );
  assert.equal(app.state.aiRequests.length, 0);
  assert.equal(await app.prisma.receipt.count(), 4, 'none of them was logged as an expense');
});

test('what somebody earns is their income, also without "a month"', async () => {
  const income = async () => (await app.prisma.user.findUnique({ where: { id: user.id } })).monthlyIncome;
  await talk(['i earn 25000', 'Monthly income set to *R 25,000*']);
  assert.equal(await income(), 25000);
  await talk(['i make 6000 a week', 'Monthly income set to *R 26,000*', 'R 6,000 a week']);
  await talk(['i get paid 30k a month after tax', '*R 30,000*']);
  assert.equal(await income(), 30000);
  await talk(['i make 200 selling cakes', '*R 200.00*']); // not about a month's income
  assert.deepEqual([await income(), await app.prisma.receipt.count()], [30000, 1]);
});
