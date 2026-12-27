// What stands between brackets behind an expense, and what it cost to go there and to come back.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { plainNumbers } = await import('../src/bot/plainNumbers.js');
const { outOfBrackets } = await import('../src/bot/quickAdd.js');
const { addDays, todayIn } = await import('../src/utils/dates.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const today = todayIn('Africa/Johannesburg');
const yesterday = addDays(today, -1);

/** Sends each message to somebody new, and compares what is stored afterwards. */
async function each(list) {
  for (const [message, ...expected] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await stored(app.prisma, today), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('when, how and what for can stand between brackets', async () => {
  await each([
    ['coffee 45 (yesterday)', `Coffee 45 dining ${yesterday}`],
    ['coffee 45 (gister, kontant)', `Coffee 45 dining ${yesterday} Cash`],
    ['coffee 45 (cash)', 'Coffee 45 dining Cash'],
    ['coffee 45 (paid by credit card)', 'Coffee 45 dining Credit card'],
    ['petrol 600 (work, yesterday)', `Petrol 600 gas ${yesterday} for work`],
    ['petrol (work) 600', 'Petrol 600 gas for work'],
    ['shoes 450 (refund)', 'Shoes -450 shopping "refund"'],
    ['sam 500 (received)', 'income Sam 500 other-income'],
    ['500 (from sam)', 'income Sam 500 other-income'],
    ['rent 8500 (paid)', 'Rent 8500 home'],
    ['gym 450 (monthly)', 'bill Gym 450 monthly'],
    ['bill gym 450 (monthly, on the 1st)', 'bill Gym 450 monthly'],
    ['plumber 800 (due friday)', 'bill Plumber 800 once'],
    ['coffee 45 (starbucks)', 'Starbucks 45 dining "coffee"'],
    ['lunch 120 (at nandos)', "Nando's 120 dining \"lunch\""],
    ['woolworths 450, lunch 120 (nandos)', 'Woolworths 450 groceries', "Nando's 120 dining \"lunch\""],
    ['woolworths 450 (clothes)', 'Woolworths 450 shopping "clothes"'],
    ['goal holiday 10000 (by december)', 'goal Holiday 10000'],
  ]);
  await newUser();
  const [asked] = await app.say(user, 'plumber 800 (not paid yet)');
  assert.match(asked.text, /saved nothing/);
  assert.equal(await app.prisma.receipt.count(), 0);
  // In a long list too, which is read without the shorter forms.
  const long = Array.from({ length: 24 }, (_, i) => `coffee ${40 + i} (yesterday)`).join('\n');
  assert.ok(long.length > 300);
  await app.say(user, long);
  assert.deepEqual((await stored(app.prisma, today)).filter(e => !e.endsWith(yesterday)), []);
  assert.equal(await app.prisma.receipt.count(), 24);
});

test('who pays a part of it, or pays it back, can stand between brackets', async () => {
  await each([
    ['dinner 640 (split with sam)', 'Dinner 640 dining', 'Sam 320 open'],
    ['dinner 640 (sam owes me half)', 'Dinner 640 dining', 'Sam 320 open'],
    ['dinner 640 (sam owes me 200)', 'Dinner 640 dining', 'Sam 200 open'],
    ['hotel 1200 (work will pay me back)', 'Hotel 1200 travel', 'Work 1200 open'],
    ['lunch 120 (split with sam), coffee 45', 'Lunch 120 dining', 'Coffee 45 dining', 'Sam 60 open'],
  ]);
});

test('anything else between brackets is a note, and is not cut in two', async () => {
  await each([
    ['groceries 450 (milk and bread), petrol 600', 'Groceries 450 groceries "milk and bread"', 'Petrol 600 gas'],
    ['lunch 45 (me and sam), coffee 30', 'Lunch 45 dining "me and sam"', 'Coffee 30 dining'],
    ['groceries 35 (milk 20, bread 15), petrol 600', 'Groceries 35 groceries "milk 20, bread 15"', 'Petrol 600 gas'],
    ['uber 120 (lunch with client)', 'Uber 120 transport "lunch with client"'],
    ['uber 120 (gym)', 'Uber 120 transport "gym"'], // still a ride
    ['takealot 450 (arrives monday)', 'Takealot 450 shopping "arrives monday"'], // bought today
    ['groceries 35 (milk 20 and bread 15), lent kim 200', 'Groceries 35 groceries "milk 20 and bread 15"', 'Kim 200 open'], // not counted twice
    ['coffee 45 (by the beach)', 'Coffee 45 dining "by the beach"'],
    ['coffee 45 (x2)', 'Coffee 45 dining "x2"'],
    ['rent 8500 (november)', 'Rent 8500 home "november"'],
  ]);
  for (const same of ['coffee 45 (', 'coffee 45 )', 'coffee (45', 'coffee 45 ()', 'coffee 45 (cash, not card)', 'coffee 45\n(\ncash)']) assert.equal(outOfBrackets(same), same);
});

test('what it cost there and back is one expense', async () => {
  await each([
    ['taxi 15 there and 18 back', 'Taxi 33 transport "there and back"'],
    ['taxi 15 there 18 back', 'Taxi 33 transport "there and back"'],
    ['taxi R15 there, R18 back home', 'Taxi 33 transport "there and back"'],
    ['taxi there 15, back 18', 'Taxi 33 transport "there and back"'],
    ['taxi 15 going and 15 coming back', 'Taxi 30 transport "there and back"'],
    ['taxi 15 one way and 18 back', 'Taxi 33 transport "there and back"'],
    ['uber 120 there and 95 back', 'Uber 215 transport "there and back"'], // the r of "uber" is no rand
    ['uber 120 to town and 95 back', 'Uber 215 transport "to town and back"'],
    ['uber to work 80 and 95 back', 'Uber 175 transport "there and back"'],
    ['uber to work 80, home 95', 'Uber 175 transport "there and back"'],
    ['paid 15 for the taxi there and 15 back', 'Taxi 30 transport "there and back"'],
    ['taxi 15 to and 15 from work', 'Taxi 30 transport "to and from work"'],
    ['taxi there and back 30', 'Taxi 30 transport "there and back"'],
    ['flight to cape town 1300 and 1400 back', 'Flight to Cape Town 2700 travel "there and back"'],
    ['bus 22 there and 22 back yesterday', `Bus 44 transport ${yesterday} "there and back"`],
    ['taxi 15 there and 15 back, lunch 45', 'Taxi 30 transport "there and back"', 'Lunch 45 dining'],
    // Something else that begins with "home", and money that came back
    ['uber to mall 80, home depot 95', 'Uber 80 transport "mall"', 'Home Depot 95 home'],
    ['uber to work 80, home insurance 450', 'Uber 80 transport', 'Home Insurance 450 insurance'],
    ['lent 200 to sam and 100 back', 'Sam 100 open'],
  ]);
  assert.equal(plainNumbers('uber $15 there and $18.50 back'), 'uber $33.5 (there and back)');
});
