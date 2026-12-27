// What somebody usually spends is no expense and no bill: groceries would count twice, once as a bill and once at the till.
// It can become a limit. What is always the same, like the rent, is a bill. And a price for a day counts for each of the days.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, fromYmd, todayIn, toYmd } = await import('../src/utils/dates.js');
const { monthlyKind, readRate } = await import('../src/bot/monthly.js');
const { inPlainWords } = await import('../src/bot/plainWords.js');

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

/** Sends each message to somebody new: what it says, and what is stored afterwards. */
async function each(list) {
  for (const [message, says, ...expected] of list) {
    await newUser();
    const [answer] = await app.say(user, message);
    assert.ok(answer.text.includes(says), `"${message}" should say ${says}, but said:\n${answer.text}`);
    assert.deepEqual(await all(), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('what is a bill each month, and what is a limit', () => {
  for (const name of ['rent', 'gym', 'veg box', 'train ticket', 'school transport', 'insurance', 'car', 'netflix', 'edgars', 'home loan']) assert.equal(monthlyKind(name), 'bill', name);
  for (const name of ['groceries', 'food', 'petrol', 'eating out', 'takeaways', 'uber', 'taxi']) assert.equal(monthlyKind(name), 'limit', name);
  assert.deepEqual(readRate('groceries 3000 a month'), { what: 'groceries', sum: '3000', per: 'month' });
  assert.deepEqual(readRate('my petrol is about 600 weekly'), { what: 'petrol', sum: '600', per: 'week' });
  for (const said of ['paid groceries 3000 a month', 'budget groceries 3000 a month', 'groceries 3000', 'groceries and petrol 3000 a month', 'netflix subscription 199 a month']) assert.equal(readRate(said), null, said);
});

test('what differs from month to month can have a limit', async () => {
  await each([
    ['groceries 3000 a month', '*R 3,000 a month* your limit for *Groceries*'],
    ['groceries 800 a week', '*R 800 a week* your limit for *Groceries*'],
    ['petrol 600 a week', '*R 600 a week* your limit for *Fuel*'],
    ['food 3500 a month', '*R 3,500 a month* your limit for *Groceries*'],
    ['eating out 500 a month', 'your limit for *Eating out*'],
    ['takeaways 500 monthly', 'your limit for *Eating out*'],
    ['taxi 40 a day, 5 days a week', '*R 200 a week* your limit for *Transport*'],
    ['i use R40 a day for taxi', '*R 40 a day* your limit for *Transport*'],
    ['i pay 40 a day for taxi', '*R 40 a day* your limit for *Transport*'],
    ['i need 50 a day for lunch', '*R 50 a day* your limit for *Eating out*'],
    ['i get 450 airtime a day', '*R 450 a day* your limit for *Airtime & data*'],
    ['gym 450 a month', '*Gym*: R 450.00 monthly', 'bill Gym 450 monthly'],
    ['i pay 450 a month for the gym', '*Gym*: R 450.00 monthly', 'bill Gym 450 monthly'],
    ['veg box 250 a week', '*Veg Box*: R 250.00 weekly', 'bill Veg Box 250 weekly'],
  ]);
  await newUser();
  await talk(['groceries 3000 a month', 'Shall I make'], ['yes', '*Budget set*', 'Groceries'], ['undo', 'Budget removed']);
  await talk(['groceries 3000 a month'], ['[It is a fixed bill]', '*Groceries*: R 3,000.00 monthly']);
  assert.deepEqual(await all(), ['bill Groceries 3000 monthly']);
  // Another sum as the answer, and "lunch 50 a day" that was only today.
  await newUser();
  await talk(['groceries 3000 a month'], ['3500', '*Budget set*', 'R 3,500'], ['lunch 50 a day'], ['[I paid it today]', '✅ *Lunch*: *R 50.00*']);
  assert.deepEqual(await all(), ['Lunch 50 dining', 'budget groceries 3500']);
});

test('in a list, each is what it is by itself', async () => {
  await each([
    ['groceries 3000 a month, rent 8500 a month', '🎯 Groceries: *R 3,000*', 'bill Rent 8500 monthly'],
    ['rent 8500 monthly on the 1st, groceries 3000 monthly, petrol 1500 monthly', 'these your limits for a month', 'bill Rent 8500 monthly'],
    ['rent 8500 a month\ngroceries 3000 a month', '🎯 Groceries: *R 3,000*', 'bill Rent 8500 monthly'],
    ['coffee 45, groceries 3000 a month', '🎯 Groceries: *R 3,000*', 'Coffee 45 dining'],
    ['netflix 199 monthly, spotify 60 monthly', '*Spotify*: R 60.00 monthly', 'bill Netflix 199 monthly', 'bill Spotify 60 monthly'],
    // One by the week and one by the month: both by the month.
    ['groceries 800 a week, petrol 1500 a month', '🎯 Groceries: *R 3,467*\n🎯 Fuel: *R 1,500*'],
  ]);
  await newUser();
  await talk(['groceries 800 a week, petrol 600 a week', 'these your limits for a week'], ['[Yes, set them]', '*2 budgets set*']);
  assert.deepEqual(await all(), ['budget groceries 3467', 'budget gas 2600']);
  await newUser();
  await talk(['rent 8500 monthly, groceries 3000 monthly', '*Rent*: R 8,500.00 monthly', 'this your limit'], ['yes', '*Budget set*'], ['undo', 'Budget removed']);
  assert.deepEqual(await all(), ['bill Rent 8500 monthly']);
});

test('budgets by the week, each with its own period', async () => {
  await each([
    ['budget groceries 800 a week, petrol 600 a week', 'I turned R 800 a week and R 600 a week into this', 'budget groceries 3467', 'budget gas 2600'],
    ['budget groceries 800 a week and petrol 600 a week', '*2 budgets set*', 'budget groceries 3467', 'budget gas 2600'],
    ['budget groceries 800, petrol 600 a week', '*2 budgets set*', 'budget groceries 3467', 'budget gas 2600'],
    ['budget groceries 800 a week, petrol 1500', 'I turned R 800 a week into this', 'budget groceries 3467', 'budget gas 1500'],
    ['budget groceries 100 a day, airtime 200 monthly', 'I turned R 100 a day into this', 'budget groceries 3042', 'budget airtime 200'],
  ]);
  // Three categories in the words of one budget: each button has to be about another one.
  await newUser();
  await talk(['budget food 3000 and petrol', 'Which one is the R 3,000 for?'], ['[Fuel]', '*Budget set*']);
  assert.deepEqual(await all(), ['budget gas 3000']);
});

test('so much a day, for a number of days', async () => {
  for (const [said, plain] of [
    ['taxi 5 days 40 a day', 'taxi 5 x 40'], ['taxi 40 a day for 5 days', 'taxi 5 x 40'], ['tutoring 2 hours at 250 an hour', 'tutoring 2 x 250'],
    ['taxi 40 a day', 'taxi 40 a day'], ['taxi 40 a day 5 days a week', 'taxi 40 a day 5 days a week'],
  ]) assert.equal(inPlainWords(said), plain, said);
  await each([
    ['taxi 5 days 40 a day', '*Taxi*: *R 200.00*', 'Taxi 200 transport "5 x 40"'],
    ['car hire 3 days 450 per day', '*Car Hire*: *R 1,350.00*', 'Car Hire 1350 travel "3 x 450"'],
    ['school lunch 5 days 20 a day', '*School Lunch*: *R 100.00*', 'School Lunch 100 dining "5 x 20"'],
    ['madam paid me 3 days 350 a day', '*Madam*: *R 1,050.00*', 'income Madam 1050 other-income "3 x 350"'],
  ]);
});

test('"lunch 50 every day this week" asks on how many days', async () => {
  const soFar = fromYmd(today()).getUTCDay() || 7;
  await talk(['lunch 50 every day this week', '*Lunch*, R 50 a day: on how many days this week?'], ['[Only today]', '✅ *Lunch*: *R 50.00*']);
  assert.deepEqual(await all(), ['Lunch 50 dining']);
  await newUser();
  await talk(['i spent 40 a day on taxis this week', '*Taxis*, R 40 a day'], ['3 days', '✅ *Taxis*: *R 120.00*']);
  assert.deepEqual(await all(), ['Taxis 120 transport "3 x 40"']);
  // Last week had five working days, and ended on a friday.
  await newUser();
  await talk(['lunch 50 every day last week', 'on how many days last week?'], ['[5 days: R 250]', '✅ *Lunch*: *R 250.00*']);
  const [entry] = await app.prisma.receipt.findMany();
  assert.equal(toYmd(entry.date), addDays(today(), -soFar - 2));
  assert.equal(fromYmd(toYmd(entry.date)).getUTCDay(), 5);
});

test('what they get for each day', async () => {
  await talk(['i get 50 pocket money a day', 'On how many days a week do you get that *R 50.00*?'], ['5', '*Pocket Money*: R 250.00 weekly']);
  assert.deepEqual(await all(), ['expects Pocket Money 250 weekly']);
  await newUser();
  await talk(['i get 50 pocket money a day'], ['[Every day]', '*Pocket Money*: R 350.00 weekly']);
  // Work that was done is no expense, and no income until it is paid.
  await newUser();
  await talk(['i worked 3 days at 350 a day', '*R 1,050.00* (3 x 350): did you get it already, or is it still to come?'], ['[I got it]', '*Work*: *R 1,050.00*']);
  assert.deepEqual(await all(), ['income Work 1050 salary']);
  await newUser();
  await talk(['i worked 3 days at 350 a day'], ['not yet', '*Work*: R 1,050.00 once']);
  assert.deepEqual(await all(), ['expects Work 1050 once']);
  await newUser();
  await talk(['worked on saturday for 350', '*R 350.00*: did you get it already'], ['on friday', '*Work*: R 350.00 once', 'Expected']);
  assert.equal(fromYmd(toYmd((await app.prisma.recurring.findFirst()).nextDue)).getUTCDay(), 5);
});

test('what comes in each month is the income', async () => {
  await each([
    ['my income is 25000 a month', 'Monthly income set to *R 25,000*', 'earns 25000'],
    ['my salary is 22000 a month', 'Monthly income set to *R 22,000*', 'earns 22000'],
    ['my income is 5000 a week', 'Monthly income set to *R 21,667*', 'earns 21667'],
    ['income 25000 a month', 'Monthly income set to *R 25,000*', 'earns 25000'],
    ['salary 15000 monthly on the last day', '*Salary*: R 15,000.00 monthly', 'expects Salary 15000 monthly'],
  ]);
  assert.equal(toYmd(new Date((await app.prisma.recurring.findFirst()).nextDue.getTime() + 86400000)).slice(8), '01'); // the last day of a month
});
