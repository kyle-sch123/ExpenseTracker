// Sums, counts, totals and several days in one message: how people write what something cost.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, slip, startApp } from './helpers/app.js';

const app = await startApp();
const { plainNumbers, sumsIn } = await import('../src/bot/plainNumbers.js');
const { inPlainWords } = await import('../src/bot/plainWords.js');
const { amountsIn, parseQuickAdd } = await import('../src/bot/quickAdd.js');

const TODAY = '2026-11-14';
let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const get = async path => (await app.api(user, 'GET', path)).data;
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total]).sort();
const talk = async (...lines) => (await app.talk(user, lines, { single: true }))[0];
/** "Coffee 45, Lunch 120", with "?" behind what we would ask about first. */
const read = text => (parseQuickAdd(inPlainWords(text), { today: TODAY, custom: [], accounts: [] }) || [])
  .map(e => `${e.type === 'income' ? '+' : ''}${e.merchant || ''} ${e.amount}${e.recurring ? ` ${e.recurring.frequency}` : ''}${e.unsure || e.isOdd ? '?' : ''}`.trim()).join(', ');

const SAID = [
  // What they left for us to add up
  ['groceries 350 + 120', 'Groceries 470'], ['350 + 120 groceries', 'Groceries 470'], ['groceries R350 + R120 card', 'Groceries 470'], ['groceries 350 plus 120 yesterday', 'Groceries 470'],
  ['groceries 350 and 120', 'Groceries 470'], ['groceries 350 and 120 card', 'Groceries 470'], ['taxi 18 + 18', 'Taxi 36'], ['tithe 10% of 25000', 'Tithe 2500'], ['groceries 470 (350 + 120)', 'Groceries 470'], ['groceries 350 + 120 (470)', 'Groceries 470'], ['groceries 350 + 120 = 470', 'Groceries 470'],
  ['dinner 640 + 60 tip', 'Dinner 700'], ['dinner 640 + 10% tip', 'Dinner 704'], ['coffee 45 + muffin 30', 'Coffee 45, Muffin 30'], ['coffee 45 + 120 taxi', 'Coffee 45, Taxi 120'],
  ['airtime 50 +27821234567', 'Airtime 50'], ['school fees grade 1 and 2 950', 'School Fees Grade 1 and 2 950'],
  // The price of one, and how many
  ['lunch 85 each for 4', 'Lunch 340'], ['lunch 4 people 85 each', 'Lunch 340'], ['tyres 800 each x4', 'Tyres 3200'], ['airbnb 800 pn 3 nights', 'Airbnb 2400'], ['taxi 18 twice', 'Taxi 36'],
  ['taxi 18 each way', 'Taxi 36'], ['taxi 18 3 times this week', 'Taxi 54'], ['mince 1.5kg at 89.99/kg', 'Mince 1.5kg 134.98'], ['petrol 25 litres @ 23.45', 'Petrol 25l 586.25'],
  ['petrol 600 for 25 litres at 23.45 per litre', 'Petrol 600'], ['beef 240 at 120 per kg', 'Beef 240'], ['vetkoek 5 for 25', 'Vetkoek 25'], ['burgers 2 for 120', 'Burgers 120'], ['donuts 6 for 60 at spar', 'Spar 60'], ['sold 20 vetkoek for 200', '+Sold 20 Vetkoek 200'],
  // How many there were, or which one it was, and no amount
  ['hotel 3 nights 2400', 'Hotel 3 Nights 2400'], ['wine 3 bottles 270', 'Wine 3 Bottles 270'], ['zoo 2 adults and 3 kids 320', 'Zoo 2 Adults and 3 Kids 320'], ['school fees term 4 4500', 'School Fees Term 4 4500'],
  ['block b 12 electricity 300', 'Block B 12 Electricity 300'], ['stand 1234 rates 900', 'Stand 1234 Rates 900'], ['policy 123456 premium 450', 'Policy 123456 Premium 450'], ['house 2 levy 900', 'House 2 Levy 900'],
  ['parking 20 until 5', 'Parking 20'], ['parking 30 from 8 to 5', 'Parking 30'], ['meeting from 8 to 5 cost 300', 'Meeting 300'], ['groceries 850 incl vat 110.87', 'Groceries 850'], ['checkers 450 less 50 xtra savings', 'Checkers 400'],
  ['studio 88 450', 'Studio 88 450'], ['microsoft 365 129', 'Microsoft 365 129'], ['perfect 10 350', 'Perfect 10 350'], ['shoes 450 at studio 88', 'Studio 88 450'],
  // Lists, with what they add up to and without
  ['petrol 600 lunch 85 = 685', 'Petrol 600, Lunch 85'], ['coffee 45 and muffin 30 so 75 altogether', 'Coffee 45, Muffin 30'], ['paid 685 for petrol 600 and lunch 85', 'Petrol 600, Lunch 85'],
  ['spar 103 (bread 20, milk 35, eggs 48)', 'Spar 103'], ['pizza 180 + 20 tip = 200', 'Pizza 200'], ['tickets 3 x 25 = 75', 'Tickets 75'], ['petrol (600) lunch (85)', 'Petrol 600, Lunch 85'],
  ['lunch 205 (burger 120, coke 85)', 'Lunch 205'], ['car service 2400: parts 1500, labour 900', 'Car Service 2400'], ['braai 500 (meat 300, charcoal 200) yesterday', 'Braai 500'],
  ['salary 25000 (basic 20000, bonus 5000)', '+Salary 25000'],
  ['1. coffee 45 2. lunch 120', 'Coffee 45, Lunch 120'], ['45 coffee 30 taxi 120 lunch', 'Coffee 45, Taxi 30, Lunch 120'], ['coffee 45. Lunch 120', 'Coffee 45, Lunch 120'], ['coffee 45,lunch 120', 'Coffee 45, Lunch 120'],
  // Every month, until a day
  ['car payment 3100 until december 2028', 'Car Payment 3100 monthly'], ['monthly shopping 3500', 'Monthly Shopping 3500'], ['monthly rent 8500', 'Rent 8500 monthly'],
  ['fridge 6000 in 12 payments of 550', 'Fridge 550 monthly'], ['spent 500 of my salary', '500'], ['used 300 from my salary for petrol', 'Petrol 300'],
  // What they say around it
  ['dress 450ish', 'Dress 450'], ['kfc 120, i think, and uber 60ish', 'KFC 120, Uber 60'], ['200 odd for lunch', 'Lunch 200'], ['coffee 45 now', 'Coffee 45'], ['rent 8500 this month', 'Rent 8500'],
  ['bread 20 and milk 30 makes 50', 'Bread 20, Milk 30'], ['bread 18, milk 32, my total is 50', 'Bread 18, Milk 32'], ['coffee 45, that makes 45', 'Coffee 45'],
  ['salary 25k. spent 300 at woolies today', '+Salary 25000, Woolworths 300'], ["my son's school fees are 3200 a term", "Son's School Fees 3200 monthly"], // every three of them

  // Not clear: asked about first
  ['eggs 30 tray 85', 'Eggs 30 Tray 85?'], ['tyres 4 3200', 'Tyres 4 3200?'], ['3 for 100', '3 100?'],
];
for (const [text, expected] of SAID) test(`"${text}" is ${expected}`, () => assert.equal(read(text), expected));

test('several days in one message: each has its own', () => {
  const dated = text => parseQuickAdd(inPlainWords(text), { today: TODAY, custom: [], accounts: [] }).map(e => [e.merchant, e.amount, e.date]);
  const week = [['Taxi', 18, '2026-11-09'], ['Taxi', 20, '2026-11-10'], ['Taxi', 25, '2026-11-11']];
  for (const text of ['taxi 18 monday, 20 tuesday and 25 wednesday', 'taxi monday 18, tuesday 20, wednesday 25', 'taxi 18 on monday, 20 on tuesday and 25 on wednesday']) assert.deepEqual(dated(text), week, text);
  assert.deepEqual(dated('petrol 600 1 nov, 550 on 8 nov'), [['Petrol', 600, '2026-11-01'], ['Petrol', 550, '2026-11-08']]);
  assert.deepEqual(dated('petrol 600 on 1 nov'), [['Petrol', 600, '2026-11-01']]);
});

test('the last letter of a word is no rand sign', () => {
  // Without a comma or a word between them, "r 85" is not how "dinner 85" ends.
  for (const [thing, sum] of [['dinner 85 each for 4', 340], ['beer 45 each x 3', 135], ['gardener 80 an hour 3 hours', 240], ['uber 45 each way', 90], ['supper 350 + 120', 470]]) {
    assert.equal(parseQuickAdd(inPlainWords(thing), { today: TODAY, custom: [], accounts: [] })[0].amount, sum, thing);
  }
  assert.deepEqual(sumsIn('dinner r 350 + r 120').map(s => [s.value, s.mark.toLowerCase()]), [[470, 'r']]);
});

test('only what is meant to be added up is added up', () => {
  assert.deepEqual(sumsIn('groceries 350 + 120'), [{ said: '350 + 120', how: '350 + 120', value: 470, mark: '' }]);
  assert.deepEqual(sumsIn('groceries R470 (350 + 120)'), [{ said: 'R470 (350 + 120)', how: '350 + 120', value: 470, mark: 'R' }]);
  assert.deepEqual(sumsIn('groceries 470 (350 + 100)'), []);
  assert.deepEqual(sumsIn('groceries R350 and R120').map(s => [s.value, s.mark]), [[470, 'R']]);
  for (const text of ['sam and lerato owe me 200 and 300', 'delete 45 and 120', 'between 100 and 200', 'class of 2001 and 2003', 'kids aged 5 and 7', 'spar 850 and 200 cash back', 'airtime 50 +27821234567', 'dinner 640 + 60 tip',
    'coffee 45 and lunch 120', 'petrol 600']) assert.deepEqual(sumsIn(text), [], text);
  for (const text of ['how much is 350 + 120', 'what is 10% of 25000', 'coffee 45', 'budget groceries 3000', 'what did i spend on 3 nov']) assert.equal(plainNumbers(text), text);
});

test('a sum says how it was made, and is one amount everywhere', async () => {
  await talk(
    ['groceries 350 + 120', '✅ *Groceries*: *R 470.00*', '📝 350 + 120'], ['it was 350 + 150', '*R 500.00*'], ['no, 520 (350 + 170)', '*R 520.00*'], ['budget groceries 3000 + 500', 'R 3,500'], ['sam owes me 200 + 100', 'Sam owes you *R 300.00*'],
    ['lunch 85 each for 4', '*R 340.00*', '📝 4 x 85'], ['burgers 2 for 120', '✅ *Burgers*: *R 120.00*', '📝 2 for 120'], ['internet 900, half for work', '(for work): *R 450.00*'],
    ['taxi 30. how much did i spend today', '✅ *Taxi*: *R 30.00*', '💸 *R 1,910.00*, today'],
  );
  assert.equal(app.state.aiRequests.length, 0);
});

test('when we are not sure they choose from the amounts that they wrote', async () => {
  const choices = async text => {
    const { buttons, rows } = await talk([text, 'I saved nothing. What did you spend?']);
    return [...buttons, ...rows].map(b => b.title);
  };
  assert.deepEqual(await choices('fnb 12000 capitec 3000'), ['✅ Both', 'Fnb R 12,000.00', 'Capitec R 3,000.00', 'Nothing']);
  await talk(['both', '2 saved: R 15,000.00']);
  assert.deepEqual(await choices('dinner 640 split with sam he paid 100 already'), ['Dinner R 640.00', 'R 100.00', 'Nothing']);
  await talk(
    ['640', '✅ *Dinner*: *R 640.00*'],
    ['eggs 30 tray 85', 'Did you spend *R 85.00*?'], ['85', '✅ *Eggs 30 Tray*: *R 85.00*'],
    ['tyres 4 3200', 'Did you spend *R 3,200.00*?'], ['no', 'OK, I left it as it is'],
  );
  assert.deepEqual(await entries(), [['Capitec', 3000], ['Dinner', 640], ['Eggs 30 Tray', 85], ['Fnb', 12000]]);
});

test('the amounts in an unclear sentence, without what counts, dates and what they add up to', () => {
  const found = text => amountsIn(text, TODAY).map(a => `${a.name} ${a.amount}${a.isTotal ? ' in all' : ''}`.trim());
  assert.deepEqual(found('fnb 12000 capitec 3000'), ['Fnb 12000', 'Capitec 3000']);
  assert.deepEqual(found('petrol 600 lunch 85 = 700'), ['Petrol 600', 'Lunch 85', '700 in all']);
  assert.deepEqual(found('petrol 600, lunch 85, total 700'), ['Petrol 600', 'Lunch 85', '700 in all']);
  assert.deepEqual(found('groceries 350, 120 cash'), ['Groceries 350', '120']);
  assert.deepEqual(found('hotel 3 nights 2400 on 3 nov and lunch 120'), ['Hotel 3 Nights 2400', 'Lunch 120']);
});

test('a vague day is asked, and the day alone is an answer', async () => {
  await talk(
    ['a few days ago petrol 600', '✅ *Petrol*: *R 600.00*', 'Which day was it?'], ['yesterday', '*Petrol*', 'Yesterday'],
    ['few days ago lunch 90, coffee 45', 'Which day was that?'], ['yesterday', '*Updated both*'],
    ['coffee 30'], ['yesterday', '📊 *Yesterday*'], // nothing was asked: it is the overview
  );
  assert.equal(app.state.aiRequests.length, 0);
});

test('"split it", "in total" and what was bought are understood', async () => {
  await talk(
    ['dinner 640'], ['split the bill with sam', 'Sam owes you *R 320.00*'], ['undo', 'No longer split'], ['we split it', 'Who are you splitting Dinner with?'], ['sam', 'Sam owes you *R 320.00*'],
    ['lunch 90'], ['100 in total', '*Lunch*: *R 100.00*'], ['110 with tip', '*Lunch*: *R 110.00*'],
    ['which things did i buy today', '🧾 *2 expenses'], ['when did i last buy lunch', '🕐 The last time', 'Lunch: R 110.00'], ['how long since my last dinner', '🕐 The last time', 'Dinner: R 320.00'], ['how long since i last had sushi', 'Nothing found'],
    ['i earn 25000', '*R 25,000*'], ['we make 45000 together', '*R 45,000*'],
  );
  assert.equal(app.state.aiRequests.length, 0);
});

test('a message made to be slow is still read in no time', async () => {
  for (const words of ['half ', 'and ', 'even ', '45 + ', '45 and ', '(45) ', 'split it ', '1. a 2 ', 'x 4 ', 'monday 18, ']) {
    const text = `coffee 45 ${words.repeat(60)}`.slice(0, 290);
    const started = performance.now();
    await app.say(user, text);
    assert.ok(performance.now() - started < 1500, `${words}: ${Math.round(performance.now() - started)} ms`);
  }
  const zeros = `${'0'.repeat(1360)}${','.repeat(1360)}among\n0`;
  for (const text of [`taxi monday 12 jan 1${'22 jan 1'.repeat(34)}2x`, `taxi 2 sat${' & 20 fri'.repeat(30)} & 0n`, zeros, zeros.replace(/among.*$/s, ' split it with'), `coffee 45 ${zeros}`, `coffee 45 REMINDER${', '.repeat(1500)}${' CREATE REMINDER'.repeat(60)}`]) {
    for (const send of [() => app.say(user, text), () => app.photo(user, slip(), { caption: text })]) {
      const started = performance.now();
      await send();
      assert.ok(performance.now() - started < 1500, `${text.slice(0, 30)}: ${Math.round(performance.now() - started)} ms`);
    }
  }
});

test('a purchase with its parts in brackets is one entry with those lines', async () => {
  await talk(['lunch 205 (burger 120, coke 85) card', '✅ *Lunch*: *R 205.00*', 'Card', '2 items'], ['petrol 600 lunch 85 = 700', 'What did you spend?'], ['nothing', 'OK, I left it as it is']);
  const [entry] = (await get('/receipts')).entries;
  assert.deepEqual((await get(`/receipts/${entry.id}`)).items.map(i => [i.name, i.total]), [['Burger', 120], ['Coke', 85]]);
});
