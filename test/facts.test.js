// What people tell about their money without having bought anything: "my car loan is 200000", "my salary is 25000, my rent is 8500".
// It becomes what it is, or the bot asks. What is saved is compared as a whole.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, todayIn } = await import('../src/utils/dates.js');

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
    ['my holiday fund is 3000', 'account Holiday fund savings 3000'],
    ['my credit card is 5000', 'account Credit card -5000'],
    ['i have a loan of 200000', 'account Loan -200000'],
    ['i have a car loan of 200000 left to pay', 'account Car loan -200000'],
    ['i owe 5000 on my overdraft', 'account Bank account -5000'],
    // a limit
    ['my limit is 5000', 'budget total 5000'],
    ['my spending limit is 5000 a month', 'budget total 5000'],
    ['my limit on eating out is 1500', 'budget dining 1500'],
    ['my max for petrol is 1500', 'budget gas 1500'],
    ['my target is 3000 for petrol', 'budget gas 3000'],
    ['limit eating out 800', 'budget dining 800'],
    ['limit 800 for eating out', 'budget dining 800'],
    // a goal
    ['my goal for holiday is 10000', 'goal Holiday 10000'],
    ['my goal is 10000 for a holiday', 'goal Holiday 10000'],
    ['im saving for a car, 50000', 'goal Car 50000'],
    ['my holiday goal is 10000', 'goal Holiday 10000'],
    ['my wedding savings goal is 50000', 'goal Wedding 50000'],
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

  for (const [answer, ...expected] of [
    ['still owe it', 'account Car loan -200000'], ['[✅ I paid it]', 'Car Loan 200000 transport'],
    ['4500 a month', 'bill Car Loan 4500 monthly', 'account Car loan -200000'], ['i pay R4 500 every month', 'bill Car Loan 4500 monthly', 'account Car loan -200000'],
  ]) {
    await newUser();
    await talk(['my car loan is 200000', ASKS], [answer]);
    assert.deepEqual(await all(), expected, answer);
  }
  // Nobody pays that much each month, and of a smaller sum it can be.
  await newUser();
  const [{ buttons }] = await app.say(user, 'capitec loan 200000');
  assert.deepEqual(buttons.map(b => b.title), ['📄 I still owe it', '✅ I paid it']);
  await talk(['my car loan is 200000', ASKS], ['every month', 'How much is *Car Loan*'], ['4500', '*Car Loan*: R 4,500.00 monthly']);
  await newUser();
  await talk(['my car loan is $5000', 'Is *$5,000* what you still owe'], ['[🔁 Every month]', '*Car Loan*: $5,000.00 monthly']);
  await each([['i have a loan of 50000 at capitec', 'account Capitec loan -50000'], ['capitec loan 500', 'Capitec Loan 500 fees']]);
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

test('the question whether it was paid can be answered with when, how, or not yet', async () => {
  const yesterday = addDays(today, -1);
  for (const [answer, ...expected] of [
    ['i paid it yesterday', `DStv 899 subscriptions ${yesterday}`], ['paid by card', 'DStv 899 subscriptions Card'], ['i paid it yesterday with my credit card', `DStv 899 subscriptions ${yesterday} Credit card`],
    ["it's a debit order", 'bill DStv 899 monthly'], ['a subscription', 'bill DStv 899 monthly'], ['on the 1st', 'bill DStv 899 monthly'],
    ['not yet'], ["i haven't paid it yet"], ['didnt pay it yet'], ["i didn't pay it"], ['neither'],
  ]) {
    await newUser();
    await talk(['dstv is 899', 'Did you pay this, or does it come back every month?'], [answer, '']);
    assert.deepEqual(await all(), expected, answer);
  }
  await newUser();
  await talk(['dstv is 899 and gym fees are 450', 'Did you pay these'], ['they are debit orders', '*DStv*: R 899.00 monthly', '*Gym Fees*: R 450.00 monthly']);
});

test('the question whether it was paid can be answered in many words', async () => {
  const paid = 'DStv 899 subscriptions';
  for (const [answer, ...expected] of [
    ['yes paid', paid], ['i paid it', paid], ['ja i just paid it now', paid], ['it comes back every month', 'bill DStv 899 monthly'], ['yes monthly', 'bill DStv 899 monthly'],
    ['both', paid, 'bill DStv 899 monthly'], ['it is monthly please', 'bill DStv 899 monthly'],
  ]) {
    await newUser();
    await talk(['dstv is 899', 'Did you pay this, or does it come back every month?'], [answer]);
    assert.deepEqual(await all(), expected, answer);
  }
  await newUser();
  await talk(
    ['dstv is 899', 'Did you pay this'], ['yes', 'Which one? Tap a button, or type *i paid it* or *every month*.'], ['yes please', 'Which one?'],
    ['every month on the 1st', /\*DStv\*: R 899\.00 monthly\nNext due: [^\n]*\b1 [A-Z]/],
    // The same next to something that was saved: "undo" still takes that back.
    ['my gym is 450, coffee 45', '*Coffee*: *R 45.00*', 'Did you pay this'], ['yes', 'Which one?'], ['undo', 'left it as it is'], ['undo', 'Removed: 🍽️ *Coffee*'],
  );
  assert.deepEqual(await all(), ['bill DStv 899 monthly']);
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

test('what was bought is a purchase, whatever they tell next to it', async () => {
  await each([
    ['my salary is 22000 and today i bought petrol 800', 'Petrol 800 gas', 'earns 22000'],
    ['my salary is 22000, i paid rent 8500 and bought groceries 1200', 'Rent 8500 home', 'Groceries 1200 groceries', 'earns 22000'],
    ['my salary is 22000. bought petrol 800 and groceries 1200 today', 'Petrol 800 gas', 'Groceries 1200 groceries', 'earns 22000'],
    ['my salary is 22000 paid rent 8500 today', 'Rent 8500 home', 'earns 22000'],
    ['i earn 15000 a month and paid doctor 650', 'Doctor 650 health', 'earns 15000'],
    ['i earn 22000. spent 800 on petrol and 1200 at pnp', 'Petrol 800 gas', 'Pick n Pay 1200 groceries', 'earns 22000'],
    ['my rent is 8500 paid gym 450', 'Gym 450 health'],
    ['my medical aid is 2000 and my doctor was 450 today', 'Doctor 450 health'],
    ['insurance is 1250, petrol 900, pnp 600', 'Petrol 900 gas', 'Pick n Pay 600 groceries'],
    ['my salary is 22000 and 1200 at spar', 'Spar 1200 groceries', 'earns 22000'],
    ['my salary is 22000 and i bought petrol 800, groceries 1200', 'Petrol 800 gas', 'Groceries 1200 groceries', 'earns 22000'],
    ['my salary is 22000, gogo 1500', 'Gogo 1500 other', 'earns 22000'],
    ['i pay 450 every month and spent 200 on petrol', 'Petrol 200 gas'], // and "spent" is no part of what the 450 is for
    ['i get paid 2300 weekly and today i bought petrol 800', 'Petrol 800 gas', 'earns 9967'],
    // said once for all of them
    ['paid: rent 8500, dstv is 899, wifi 699', 'Rent 8500 home', 'DStv 899 subscriptions', 'Wifi 699 airtime'],
    ['paid today: rent is 8500, lights is 900', 'Rent 8500 home', 'Lights 900 utilities'],
    ['rent is 8500 and electricity 900 paid today', 'Rent 8500 home', 'Electricity 900 utilities'],
    ['rent is 8500, lights 400, all paid', 'Rent 8500 home', 'Lights 400 utilities'],
    // the price of one thing, and not of a month
    ['water is 15, chips 12', 'Water 15 utilities', 'Chips 12 dining'],
    ['car maintenance is 1200', 'Car Maintenance 1200 home'],
    ['the taxi is 18 now', 'Taxi 18 transport'],
    ['the rent was 8500 this month', 'Rent 8500 home'],
  ]);
});

test('what others earn is no money of theirs', async () => {
  await each([
    ['my husband earns 30000 and i earn 12000', 'earns 12000'], ["my mother's pension is 2100"], ["my son's bursary is 5000 a month and i earn 12000", 'earns 12000'], ['that makes 450 at spar', 'Spar 450 groceries'],
  ]);
  await talk(["my mother's pension is 2100", 'no money of yours', 'got 5000 from my mother']);
});

test('told in Afrikaans', async () => {
  await each([
    ['ek verdien 22000 per maand', 'earns 22000'], ['my salaris is 28000', 'earns 28000'],
    ['petrol R800 en my huur is R7500', 'Petrol 800 gas'],
    ['ons betaal 8500 vir huur elke maand', 'bill Rent 8500 monthly'],
    ['huur 6500', 'Huur 6500 home'],
  ]);
  await talk(['my huur is 6500', 'Did you pay this, or does it come back every month?', 'Rent 6500'], ['every month', '*Rent*: R 6,500.00 monthly']);
});

test('the example in the welcome does what it says', async () => {
  const { welcomeText } = await import('../src/bot/messages.js');
  const [, example] = welcomeText(user).match(/\*left\* shows[^*]*\*([^*]+)\*/);
  await talk([example, 'Monthly income set to *R 25,000*', '*Rent*: R 8,500.00 monthly', '*Gym*: R 450.00 monthly'], ['left', 'left to spend', 'Income: R 25,000']);
});

test('what is not clear among other things is not saved, and the answer says so', async () => {
  await talk(['sam owes me 200, my net worth is 500000, coffee 45', 'Sam owes you *R 200.00*', 'Good to know. Nothing was bought', '*Coffee*: *R 45.00*']);
  await talk(['kim owes me 200, my shoe size went to 7, coffee 45', 'Kim owes you *R 200.00*', "I didn't get *my shoe size went to 7*. Please send that by itself.", '*Coffee*: *R 45.00*']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'Coffee 45 dining', 'Sam 200 open', 'Kim 200 open']);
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
  // The same day is said once.
  await talk(['rent 8500 and gym 450 every month on the 1st', /^🔁 \*Rent\*: R 8,500\.00 monthly\n🔁 \*Gym\*: R 450\.00 monthly\nNext due: [^\n]*\b1 [A-Z][^\n]*$/]);
});

test('what somebody usually spends on several things is worth a limit for each', async () => {
  const ASKS = ['Nothing was bought, so I saved nothing', '🎯 Groceries: *R 3,000*\n🎯 Fuel: *R 1,500*'];
  for (const message of ['i spend 3000 on groceries and 1500 on petrol every month', 'i spend 3000 a month on groceries and 1500 on petrol', 'every month i spend 3000 on groceries and 1500 on petrol']) {
    await newUser();
    await talk([message, ...ASKS], ['[🎯 Yes, set them]', '2 budgets set']);
    assert.deepEqual(await all(), ['budget groceries 3000', 'budget gas 1500'], message);
  }
});

test('a list of somebody who tells what they earn: every month, or just paid', async () => {
  const LIST = 'i earn 25000, rent 8500, food 4000, petrol 1500, eating out 900, takeaways 300';
  const ASKS = ['Do you pay these every month, or did you pay them just now?', '🔁 Rent: *R 8,500*\n🎯 Groceries: *R 4,000*\n🎯 Fuel: *R 1,500*\n🎯 Eating out: *R 1,200*'];
  const LIMITS = ['budget groceries 4000', 'budget gas 1500', 'budget dining 1200'];
  await talk([LIST, 'Monthly income set to *R 25,000*', ...ASKS], ['[🔁 Every month]', '*Rent*: R 8,500.00 monthly', '3 budgets set']);
  assert.deepEqual(await all(), ['bill Rent 8500 monthly', ...LIMITS, 'earns 25000']);
  await newUser();
  await talk([LIST, ...ASKS], ['every month on the 1st', '*Rent*: R 8,500.00 monthly', /Next due: [^\n]*\b1 [A-Z]/, '3 budgets set']);
  assert.deepEqual(await all(), ['bill Rent 8500 monthly', ...LIMITS, 'earns 25000']);
  await newUser();
  await talk([LIST, ...ASKS], ['i paid them', '5 saved: R 15,200.00'], ['undo', 'Removed 5 entries']);
  assert.deepEqual(await all(), ['earns 25000']);
  // A name that says nothing goes with the others, and alone it was bought.
  await newUser();
  await talk(['my salary is 22000, rent 8500, gogo 1500, taxi 1200', '🔁 Rent: *R 8,500*\n🔁 Gogo: *R 1,500*\n🎯 Transport: *R 1,200*']);
  await each([['my salary is 22000, coffee 45', 'Coffee 45 dining', 'earns 22000'], ['every month i pay rent 8500, gym 450 and groceries 4000', 'bill Rent 8500 monthly', 'bill Gym 450 monthly']]);
});

test('what does not fit behind a button waits until it is tapped', async () => {
  const names = ['rent 8500', 'car payment 4800', 'medical aid 2100', 'school fees 3200', 'gym 450', 'netflix 199', 'dstv 899', 'wifi 699', 'airtime 300', 'domestic 1600', 'insurance 950', 'bond 12000'];
  const LIST = `my salary is 60000. my ${names.join(', ')}, groceries 5000, petrol 1800`;
  await talk([LIST, 'Do you pay these every month'], ['yes', 'Which one?'], ['[🔁 Every month]', '*Rent*: R 8,500.00 monthly', '*Bond*: R 12,000.00 monthly', '2 budgets set'], ['undo', 'Rent is no longer tracked', 'Bond is no longer tracked', 'as they were before']);
  assert.deepEqual(await all(), ['earns 60000']);
  await talk([LIST, 'Do you pay these every month'], ['i paid them', '14 saved: R 42,497.00']);
  assert.equal((await all()).length, 15);
  // Once it was answered, the button in the older message is about nothing.
  await newUser();
  const [{ buttons: [monthly, paid] }] = await app.say(user, LIST);
  assert.ok([monthly, paid].every(b => b.id.length <= 256), 'what WhatsApp takes');
  await app.say(user, 'coffee 45');
  assert.match((await app.tap(user, monthly.id))[0].text, /no longer open/);
  assert.match((await app.say(user, 'undo'))[0].text, /Removed: 🍽️ \*Coffee\*/);
  assert.deepEqual(await all(), ['earns 60000']);
});

test('what somebody usually spends, or what others need, is no purchase', async () => {
  await talk(['i usually spend 900 on groceries', '*R 900 a month* your limit for *Groceries*'], ['yes', 'Budget set'], ['i usually spend 300 on airtime', 'Did you pay this, or does it come back every month?'], ['every month', '*Airtime*: R 300.00 monthly']);
  assert.deepEqual(await all(), ['bill Airtime 300 monthly', 'budget groceries 900']);
  for (const message of ['my mom needs 500', 'groceries 1200 and my daughter needs 300 for school']) {
    await newUser();
    await talk([message, 'I saved nothing']); // also when the AI can't be reached
    assert.deepEqual(await all(), [], message);
  }
});

test('what they want to save for is asked, and a word is an answer', async () => {
  await talk(['my goal is 10000', 'What are you saving the *R 10,000* for?'], ['holiday', '*Holiday*']);
  assert.deepEqual(await all(), ['goal Holiday 10000']);
});

test('what their expenses are: of a month when they are that large, and else what was bought', async () => {
  const LIST = 'my expenses are rent 8500, food 3500, petrol 1500';
  await talk([LIST, 'Do you pay these every month, or did you pay them just now?'], ['every month', '*Rent*: R 8,500.00 monthly', '2 budgets set']);
  assert.deepEqual(await all(), ['bill Rent 8500 monthly', 'budget groceries 3500', 'budget gas 1500']);
  await newUser();
  await talk([LIST, 'Do you pay these every month'], ['i paid them yesterday', '3 saved: R 13,500.00', '(Yesterday)']);
  await each([['my expenses are coffee 45 and lunch 120', 'Coffee 45 dining', 'Lunch 120 dining'], ['my monthly expenses are rent 8500, food 3500 and petrol 1500', 'bill Rent 8500 monthly', 'budget groceries 3500', 'budget gas 1500']]);
});

test('money that is put away every month', async () => {
  await talk(['i want to save 2000 a month', 'Shall I remind you every month to put away *R 2,000*?'], ['yes', '*Savings*: R 2,000.00 monthly']);
  assert.deepEqual(await all(), ['bill Savings 2000 monthly']);
  // For somebody, and next to a limit
  await newUser();
  await talk(['i want to save 2000 a month for my daughter', 'put away *R 2,000* for your daughter?'], ['yes', 'R 2,000.00 monthly']);
  await newUser();
  await talk(['i want to save 1000 a month and my budget for groceries is 2500', 'put away *R 1,000*?', 'Budget set']);
  assert.deepEqual(await all(), ['budget groceries 2500']);
});

test('sums without a comma between them are read apart', async () => {
  await each([
    ['my salary is 21000 my rent is 7000', 'earns 21000'],
    ['i have 3 debit orders, gym 450, netflix 199 and insurance 1340', 'bill Gym 450 monthly', 'bill Netflix 199 monthly', 'bill Insurance 1340 monthly'],
  ]);
  await newUser();
  await talk(['i earn 8500 pm rent 2500 food 2000', 'Monthly income set to *R 8,500*', '🔁 Rent: *R 2,500*\n🎯 Groceries: *R 2,000*'], ['every month']);
  assert.deepEqual(await all(), ['bill Rent 2500 monthly', 'budget groceries 2000', 'earns 8500']);
  await newUser();
  await talk(['i pay 4500 rent 350 water 1100 electricity', '• Rent 4500\n• Water 350\n• Electricity 1100'], ['[✅ I paid them]', '3 saved: R 5,950.00']);
  await newUser();
  await talk(['my bills are rent 5500 gym 450 netflix 199', '• Rent 5500\n• Gym 450\n• Netflix 199'], ['every month on the 1st']);
  assert.deepEqual(await all(), ['bill Rent 5500 monthly', 'bill Gym 450 monthly', 'bill Netflix 199 monthly']);
});

test('what comes in: by the month, by the week, on a day, or on the side', async () => {
  await each([
    ['i get paid 14500 on the 25th', 'expects Salary 14500 monthly'], ['my salary is 14500, payday is the 25th', 'expects Salary 14500 monthly'],
    ['hi, im new here. i get paid 14500 on the 25th, coffee 45', 'Coffee 45 dining', 'expects Salary 14500 monthly'],
    ['i get paid 2300 every friday', 'expects Salary 2300 weekly'], ['i get paid weekly 2300 on fridays', 'expects Salary 2300 weekly'], ["i'm paid 2300 weekly", 'earns 9967'],
    ['i earn every month 23000', 'earns 23000'], ['i earn 23000 a month at the moment', 'earns 23000'], ['i make 6000 to 8000 a month', 'earns 6000'],
    ['i got a raise, my salary is now 27500', 'earns 27500'], ['my salary went up to 27500', 'earns 27500'], ['salary 32000 after tax', 'income Salary 32000 salary'],
    // on the side
    ['i earn 23000 a month and 3000 from tutoring', 'expects Tutoring 3000 monthly', 'earns 23000'], ['i make 3000 a month from tutoring', 'expects Tutoring 3000 monthly'],
    ['we earn 800 a week selling clothes', 'expects Selling Clothes 800 weekly'], ['i earn an extra 500 a week', 'expects Extra Work 500 weekly'],
    ['i get R2000 pocket money every month', 'expects Pocket Money 2000 monthly'], ['i get 450 airtime a month', 'bill Airtime 450 monthly'],
    // from somebody, and to somebody
    ['my boyfriend gives me 2000 every month for groceries', 'expects Boyfriend groceries money 2000 monthly'], ['i get 200 petrol money from sam a month', 'expects Sam petrol money 200 monthly'],
    ['sam gives me 200', 'income Sam 200 other-income'], ['gave my wife 5000 from my salary', 'Wife 5000 other'],
  ]);
  await newUser();
  await talk(['payday is the 25th', 'How much do you get then?'], ['14500', /\*Salary\*: R 14,500\.00 monthly\nNext expected: [^\n]*\b25 [A-Z]/]);
  assert.deepEqual(await all(), ['expects Salary 14500 monthly']);
  // The next raise is about that one.
  await talk(['my salary is 15500'], ['bills', 'R 15,500.00']);
});

test('change that they got back was not spent', async () => {
  await each([
    ['paid 500 at pnp, got 50 change', 'Pick n Pay 450 groceries "change 50"'], ['pnp 450, my change is 50', 'Pick n Pay 450 groceries "change 50"'],
    ['gave 200 for bread and milk, got 135 change', 'Bread and Milk 65 groceries "change 135"'], ['my target was 300 but i spent 450 at woolies', 'Woolworths 450 groceries'],
  ]);
  await newUser();
  await talk(['paid with 200, change 35', '165'], ['lunch', '*Lunch*: *R 165.00*']);
});

test('what the family needs was bought for them, and a large wish may be a plan', async () => {
  await each([
    ['baby needs nappies 289 at clicks', 'Clicks 289 groceries "for baby"'], ['my wife wanted pizza 189', 'Pizza 189 dining "for my wife"'],
    ['my son needs school shoes 450', 'School Shoes 450 education "for my son"'], ['my son wants sweets 20', 'Sweets 20 dining "for my son"'],
  ]);
  for (const message of ['my daughter wants a phone 5000', 'my son wants a bike R2 500', 'the car needs tyres 4500']) {
    await newUser();
    await talk([message, 'I saved nothing. Did you spend']);
    assert.deepEqual(await all(), [], message);
  }
});

test('what is in the bank, what is owed, and what only sounds like a limit or a goal', async () => {
  await each([
    ['i have a balance of 3200 in my account', 'account Bank account 3200'], ['my credit card is maxed out at 15000', 'account Credit card -15000'], ['i have 3200 left till payday'],
    ['goal posts 350', 'Goal Posts 350 other'], ['limitless data 299', 'Limitless Data 299 airtime'], ['donated 200 to save the rhino', 'Save the Rhino 200 other'],
    ['income tax 3200', 'Income Tax 3200 fees'], ['salary advance fee 150', 'Salary Advance Fee 150 fees'], ['tax on my bonus 1200', 'Tax on my Bonus 1200 fees'],
    ['income protection 350', 'Income Protection 350 insurance'],
  ]);
});

test('what the rent "is" and the groceries "are" is for a month, or was just paid', async () => {
  for (const message of ['my rent is 6800 and my groceries about 3500', 'my rent is 6800 and my groceries are 3500', 'we are 2 people, rent is 6800, my groceries are 3500', 'i am a nurse, my rent is 6800, groceries 3500']) {
    await newUser();
    await talk([message, 'Do you pay these every month, or did you pay them just now?', '🔁 Rent: *R 6,800*\n🎯 Groceries: *R 3,500*'], ['every month']);
    assert.deepEqual(await all(), ['bill Rent 6800 monthly', 'budget groceries 3500'], message);
  }
  // What is small was bought, also behind who or how they are.
  await each([
    ["i'm late, my uber was 120 and coffee 45", 'Uber 120 transport', 'Coffee 45 dining'], ['hi im thabo, rent is 6800, coffee 45', 'Coffee 45 dining'], ['im hungry, lunch is 120 and coffee is 45', 'Lunch 120 dining', 'Coffee 45 dining'],
    ['im new here, my rent is 7000 and coffee is 45', 'Coffee 45 dining'], ['my salary is 25000, coffee is 45', 'Coffee 45 dining', 'earns 25000'],
  ]);
});

test('what all bills come to together: which ones, or one for all', async () => {
  const ASKS = 'Nothing was paid now, so I saved nothing.\nWhich ones are they?';
  for (const [answer, ...expected] of [
    ['rent 5000, gym 450', 'bill Rent 5000 monthly', 'bill Gym 450 monthly'], ['rent 5000 and gym 450 on the 1st', 'bill Rent 5000 monthly', 'bill Gym 450 monthly'], ['gym 450\nnetflix 199', 'bill Gym 450 monthly', 'bill Netflix 199 monthly'],
    ['rent is 5000 and gym is 450', 'bill Rent 5000 monthly', 'bill Gym 450 monthly'], ['netflix 199 spotify 65', 'bill Netflix 199 monthly', 'bill Spotify 65 monthly'],
    ['rent 5000, food 3000', 'bill Rent 5000 monthly', 'budget groceries 3000'], // bought day by day, so a bill would count it twice
    ['[🔁 Keep it as one]', 'bill Bills 8000 monthly'], ['no'],
    ['coffee 45', 'Coffee 45 dining'], ['paid rent 5000', 'Rent 5000 home'], // no answer to it
  ]) {
    await newUser();
    await talk(['my bills are 8000 a month', ASKS], [answer]);
    assert.deepEqual(await all(), expected, answer);
  }
  await newUser();
  await talk(['my debit orders come to 3200 a month', ASKS], ['rent 5000, gym 450'], ['undo', 'Rent is no longer tracked', 'Gym is no longer tracked']);
  assert.deepEqual(await all(), []);
});

test('something without an amount gets asked how much it was', async () => {
  for (const [message, answer, ...expected] of [
    ['bought shoes at mr price', '450', 'Mr Price 450 shopping "shoes"'], ['had lunch at nandos', '120', 'Nando\'s 120 dining "lunch"'], ['lunch at nandos', 'it was about 120', 'Nando\'s 120 dining "lunch"'],
    ['went to spar', '350 cash', 'Spar 350 groceries Cash'], ['uber to work', '80', 'Uber 80 transport'], ['nandos', '300 split with sam', "Nando's 300 dining", 'Sam 150 open'],
    ['new shoes', 'coffee 45', 'Coffee 45 dining'], // no answer to it
  ]) {
    await newUser();
    await talk([message, 'How much was it?'], [answer]);
    assert.deepEqual(await all(), expected, `${message}; ${answer}`);
  }
  // What is still to come has no price yet.
  for (const message of ['lunch at nandos tomorrow', 'new shoes next month', 'uber when i land']) assert.doesNotMatch((await app.say(user, message))[0].text, /How much was it/, message);
});

test('what must still be paid does not take the purchase next to it along', async () => {
  await talk(['coffee 45, rent is due on friday', '*Coffee*: *R 45.00*', 'How much is *Rent*?'], ['8500', '*Rent*: R 8,500.00']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'bill Rent 8500 once']);
});
