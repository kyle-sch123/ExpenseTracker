// What people tell about their money without having bought anything: "my car loan is 200000", "my salary is 25000, my rent is 8500".
// It becomes what it is, or the bot asks. What is saved is compared as a whole.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const today = todayIn('Africa/Johannesburg');
const all = () => stored(app.prisma, today);

/** Sends each message to somebody new, and compares what is stored afterwards. */
async function each(list) {
  for (const [message, ...expected] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await all(), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('what somebody has, owes, earns or wants is no purchase', async () => {
  await each([
    // a balance
    ['my savings are 50000', 'account Savings 50000'],
    ['my savings are R50 000.50', 'account Savings 50000.5'],
    ['my emergency fund is 30000', 'account Emergency fund 30000'],
    ['my credit card is 5000', 'account Credit card -5000'],
    ['i have a loan of 200000', 'account Loan -200000'],
    ['i have a car loan of 200000 left to pay', 'account Car loan -200000'],
    ['i owe 5000 on my overdraft', 'account Bank account -5000'],
    // a limit
    ['my limit is 5000', 'budget total 5000'],
    ['my spending limit is 5000 a month', 'budget total 5000'],
    ['my limit on eating out is 1500', 'budget dining 1500'],
    ['my max for petrol is 1500', 'budget gas 1500'],
    // a goal
    ['my goal for holiday is 10000', 'goal Holiday 10000'],
    ['my goal is 10000 for a holiday', 'goal Holiday 10000'],
    // what they earn
    ['my net salary is 20000', 'earns 20000'],
    ['my net pay is 20000', 'earns 20000'],
    ['my take home pay is 20000', 'earns 20000'],
    ['i take home 20000', 'earns 20000'],
    // what comes back every month
    ['my car loan is 3500 a month', 'bill Car Loan 3500 monthly'],
    ['my gym is 450 on the 1st', 'bill Gym 450 monthly'],
    // nothing to keep
    ['my debt is 5000'], ['i have debt of 15000'], ['i am 15000 in debt'], ['my overdraft is 5000'], ['my net worth is 500000'], ['net worth 500000'],
    ['my car is worth 200000'], ['my unit trusts are 80000'], ['my wife earns 20000'], ["my husband's salary is 30000 a month"], ['sam earns 20000'],
    // something is missing
    ['my goal is 10000'], ['set a goal of 10000'], ['my savings target is 10000'], ['i want to save 2000 a month'],
  ]);
});

test('what was bought stays a purchase, also with "is"', async () => {
  await each([
    ['the plumber is 850', 'Plumber 850 home'],
    ['lunch is 120', 'Lunch 120 dining'],
    ['my uber was 120', 'Uber 120 transport'],
    ['my rent was 8500', 'Rent 8500 home'],
    ['my cap is 120', 'Cap 120 shopping'],
    ['net salary 20000', 'income Net Salary 20000 salary'],
    ['lunch is 120, taxi is 60', 'Lunch 120 dining', 'Taxi 60 transport'],
    ['i pay 200 for parking and 300 for petrol', 'Parking 200 transport', 'Petrol 300 gas'],
  ]);
});

test('a loan that is told: still owed, every month, or paid', async () => {
  const ASKS = 'Is *R 200,000* what you still owe on your car loan, or what you pay?';
  await talk(['my car loan is 200000', ASKS], ['[📄 I still owe it]', '*Car loan*: R 200,000.00 owed']);
  assert.deepEqual(await all(), ['account Car loan -200000']);
  // From then on, about that much is what is left of it now, and a small sum is a payment or not.
  await talk(['my car loan is 195000', 'R 195,000.00 owed', 'R 5,000.00 less'], ['my car loan is 3500', 'Is *R 3,500* what you still owe'], ['paid it', '*R 3,500.00* to Car loan', 'R 191,500.00 owed']);

  for (const [answer, expected] of [['still owe it', 'account Car loan -200000'], ['every month', 'bill Car Loan 200000 monthly'], ['[✅ I paid it]', 'Car Loan 200000 transport']]) {
    await newUser();
    await talk(['my car loan is 200000', ASKS], [answer]);
    assert.deepEqual(await all(), [expected], answer);
  }
  await newUser();
  await talk(['my car loan is $5000', 'Is *$5,000* what you still owe']);
});

test('what costs the same every month is asked about: paid, or a bill', async () => {
  const ASKS = 'Did you pay this, or does it come back every month?';
  await talk(['my rent is 8500', ASKS, 'Rent 8500'], ['paid', '*Rent*: *R 8,500.00*']);
  assert.deepEqual(await all(), ['Rent 8500 home']);
  await newUser();
  await talk(['my medical aid costs 2000', ASKS], ['[🔁 Every month]', '*Medical Aid*: R 2,000.00 monthly']);
  // The bill that is there gets the new price.
  await talk(['my medical aid is 2200', ASKS], ['every month', 'R 2,200.00 monthly (was R 2,000.00 monthly)'], ['my medical aid went up to 2300', 'is now R 2,300.00 monthly']);
  assert.deepEqual(await all(), ['bill Medical Aid 2300 monthly']);
  await newUser();
  await talk(['my pension is 5000', 'Did you get the *R 5,000* now, or does it come every month?'], ['[🔁 Every month]', '*Pension*: R 5,000.00 monthly']);
});

test('somebody who introduces themselves', async () => {
  await talk(
    ['hi, i am thabo. my salary is 25000, my rent is 8500, my car loan is 3500 and my medical aid is 2000', 'Monthly income set to *R 25,000*', 'Did you pay these, or do they come back every month?', '• Rent 8500\n• Car loan 3500\n• Medical aid 2000'],
    ['[🔁 Every month]', '*Rent*: R 8,500.00 monthly', '*Car Loan*: R 3,500.00 monthly', '*Medical Aid*: R 2,000.00 monthly'],
  );
  assert.deepEqual(await all(), ['bill Rent 8500 monthly', 'bill Car Loan 3500 monthly', 'bill Medical Aid 2000 monthly', 'earns 25000']);
  await each([
    ['my salary is 25000 a month. my rent is 8500 a month. my car is 3500 a month', 'bill Rent 8500 monthly', 'bill Car 3500 monthly', 'earns 25000'],
    ['i pay 8500 rent and 2000 medical aid every month', 'bill Rent 8500 monthly', 'bill Medical Aid 2000 monthly'],
    ['every month i pay rent 8500 and medical aid 2000', 'bill Rent 8500 monthly', 'bill Medical Aid 2000 monthly'],
    ['rent 8500 and gym 450 every month', 'bill Rent 8500 monthly', 'bill Gym 450 monthly'],
    ['i pay sam 200 and kim 300 every month', 'bill Sam 200 monthly', 'bill Kim 300 monthly'],
    ['my car loan is 200000 and my bond is 900000', 'account Car loan -200000', 'account Bond -900000'],
    ['my salary is 25000, i have a bond of 900000', 'account Bond -900000', 'earns 25000'],
    ['my salary is 25000 and i owe sam 500', 'Sam -500 open', 'earns 25000'],
    ['my salary is 25000, i want to save 10000 for a car', 'goal Car 10000', 'earns 25000'],
    ['my savings are 50000 and my credit card is 5000', 'account Savings 50000', 'account Credit card -5000'],
    // with something that was bought
    ['coffee 45, my rent is 8500', 'Coffee 45 dining'],
    ['coffee 45, gym 450, my rent is 8500', 'Coffee 45 dining', 'Gym 450 health'],
    ['my rent is 8500 a month and lunch is 120', 'Lunch 120 dining', 'bill Rent 8500 monthly'],
    ['my salary is 25000, coffee 45', 'Coffee 45 dining', 'earns 25000'],
    ['my salary is 25000 and i paid rent 8500', 'Rent 8500 home', 'earns 25000'],
    ['my salary is 25000 and the shoes were 900', 'Shoes 900 shopping', 'earns 25000'],
    ['the plumber is 850 and lunch 120 at 5 pm', 'Plumber 850 home', 'Lunch 120 dining'],
    ['coffee 45 and rent 8500 every month', 'Coffee 45 dining', 'bill Rent 8500 monthly'],
  ]);
});

test('the example in the welcome does what it says', async () => {
  const { welcomeText } = await import('../src/bot/messages.js');
  const [, example] = welcomeText(user).match(/\*left\* shows[^*]*\*([^*]+)\*/);
  await talk([example, 'Monthly income set to *R 25,000*', '*Rent*: R 8,500.00 monthly', '*Gym*: R 450.00 monthly'], ['left', 'left to spend', 'Income: R 25,000']);
});

test('what is not clear among other things is not saved, and the answer says so', async () => {
  await talk(['my wife earns 20000 and i earn 25000', "I didn't get *my wife earns 20000*. Please send that by itself.", 'Monthly income set to *R 25,000*']);
  await talk(['sam owes me 200, my net worth is 500000, coffee 45', 'Sam owes you *R 200.00*', "I didn't get *my net worth is 500000*", '*Coffee*: *R 45.00*']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'Sam 200 open', 'earns 25000']);
  // In plain words it can be clear after all.
  await newUser();
  await talk(['drew R500 cash, bank charged 12', '*Bank Charges*: *R 12.00*'], ['sam owes me 200, we went to the movies and it cost 320', 'Sam owes you *R 200.00*', '*Movies*: *R 320.00*']);
  assert.deepEqual(await all(), ['Bank Charges 12 fees', 'Movies 320 entertainment', 'Sam 200 open']);
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' });
  const [{ text }] = await app.say(user, 'what if my rent is 8500 and my gym is 450?');
  assert.doesNotMatch(text, /Did you pay/);
  assert.deepEqual(await all(), []);
});

test('each bill of an introduction on its own day, or all of them on one', async () => {
  await talk(
    ['my rent is 8500 on the 1st and my gym is 450 on the 5th', /\*Rent\*: R 8,500\.00 monthly\nNext due: [^\n]*\b1 [A-Z]/, /\*Gym\*: R 450\.00 monthly\nNext due: [^\n]*\b5 [A-Z]/],
  );
  await newUser();
  await talk(['rent 8500 and gym 450 every month on the 1st', /\*Rent\*: [^\n]*\nNext due: [^\n]*\b1 [A-Z]/, /\*Gym\*: [^\n]*\nNext due: [^\n]*\b1 [A-Z]/]);
});

test('what somebody usually spends on several things is worth a limit for each', async () => {
  const ASKS = ['Nothing was bought, so I saved nothing', '• Groceries: *R 3,000*\n• Fuel: *R 1,500*'];
  for (const message of ['i spend 3000 on groceries and 1500 on petrol every month', 'i spend 3000 a month on groceries and 1500 on petrol', 'every month i spend 3000 on groceries and 1500 on petrol']) {
    await newUser();
    await talk([message, ...ASKS], ['[🎯 Yes, set them]', '2 budgets set']);
    assert.deepEqual(await all(), ['budget groceries 3000', 'budget gas 1500'], message);
  }
  // One question at a time, and what is left can be sent as it stands.
  await newUser();
  await talk(['i earn 25000, rent 8500, groceries 4000, petrol 1500', '• Rent 8500', 'please send *limits: groceries 4000; petrol 1500* again'], ['limits: groceries 4000; petrol 1500', '• Groceries: *R 4,000*'], ['no', 'OK']);
  assert.deepEqual(await all(), ['earns 25000']);
});

test('money that is put away every month', async () => {
  await talk(['i want to save 2000 a month', 'Shall I remind you every month to put away *R 2,000*?'], ['yes', '*Savings*: R 2,000.00 monthly']);
  assert.deepEqual(await all(), ['bill Savings 2000 monthly']);
});

test('what must still be paid does not take the purchase next to it along', async () => {
  await talk(['coffee 45, rent is due on friday', '*Coffee*: *R 45.00*', 'How much is *Rent*?'], ['8500', '*Rent*: R 8,500.00']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'bill Rent 8500 once']);
});
