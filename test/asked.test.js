// Questions typed without a question mark: "did mpho pay the rent", "is netflix cancelled", "has sam paid me back yet".
// A question never changes what is stored. The common ones are answered without the AI.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');
const { asQuestion, isAsked } = await import('../src/bot/asked.js');

let user;
const newUser = async (name = 'Thabo Nkosi', more = {}) => { await app.reset(); user = await app.user({ name, ...more }); };
beforeEach(async () => { await newUser(); });
after(() => app.stop());

const all = () => stored(app.prisma, todayIn('Africa/Johannesburg'));

// ── What is a question ───────────────────────────────────────────────────────

test('what is asked, and what somebody did', () => {
  for (const text of [
    'did mpho pay the rent', 'has sam paid me back yet', 'did the rent go off', 'has the gym debit order gone off yet', 'is netflix cancelled',
    'is netflix still on', 'was the rent paid', 'are the school fees due', 'does netflix cost 199', 'did takealot refund the shoes',
    'has takealot refunded me 250', 'is coffee 45', 'is 500 a lot for groceries', 'will sam pay me back on friday', 'should sam pay half',
    'did my salary come in', 'has my salary arrived', 'did i pay the rent', 'have we paid the plumber', 'can i change it to 50',
    'how much did i spend', "what's left", 'who paid', 'where did my money go', 'coffee 45?', 'did ben and i split the rent 8500', 'did sipho’s mom pay',
  ]) assert.equal(isAsked(text), true, text);
  for (const text of [
    'did my nails 450', 'did the groceries 500', 'did my hair 350 at the salon', 'did shopping 500', 'did a course 850', 'was at spar 340',
    'was groceries 500', 'had coffee with sam 45', 'had the car serviced 2300', 'will pay rent 5200 on friday', 'will smith concert 800',
    'lent will 200', 'will owes me 200', 'will gave me 200', 'may got 200 from me', 'can of coke 15', 'can opener 80', 'must pay the plumber 850',
    'has to be 45', 'must be 50', 'is for work', 'was for sam', 'was yesterday', 'was 45', 'is private', 'do groceries 500', 'coffee 45', 'paid sam back',
    'should be 50', 'should have been 45', 'could not find the slip, 200', 'would rather split it',
  ]) assert.equal(isAsked(text), false, text);
});

test('the question mark that nobody typed', () => {
  for (const [text, asked] of [
    ['did sam pay me back', 'did sam pay me back?'], ['has the rent gone off yet ', 'has the rent gone off yet?'], ['is netflix cancelled.', 'is netflix cancelled?'],
    ['is netflix cancelled?', 'is netflix cancelled?'], ['did my nails 450', 'did my nails 450'], ['coffee 45', 'coffee 45'], ['', ''],
    ['did sam pay\nme back', 'did sam pay\nme back'], [`did sam pay ${'x'.repeat(200)}`, `did sam pay ${'x'.repeat(200)}`],
  ]) assert.equal(asQuestion(text), asked);
});

test('"how much i have", without "do"', async () => {
  for (const [text, asked] of [
    ['how much money i have', 'how much money do i have'], ['how much i still owe sam', 'how much do i still owe sam'], ['how much i spent on food', 'how much did i spend on food'],
    ['what i bought yesterday', 'what did i buy yesterday'], ['how much we paid for rent', 'how much did we pay for rent'], ['how many coffees i bought', 'how many coffees did i buy'],
    ['how much money do i have', 'how much money do i have'], ['how much did i spend', 'how much did i spend'], ['what i want', 'what i want'], ['coffee 45', 'coffee 45'],
  ]) assert.equal(asQuestion(text).replace(/\?$/, ''), asked);
  await app.talk(user, [
    ['balance 12000', '🏦'], ['how much money i have', '🏦', 'R 12,000'], ['groceries 500', '✅'], ['how much i spent on groceries', 'R 500'],
    ['lent sam 200', '🤝'], ['i owe kim 150', '🤝'], ['how much i owe kim', 'R 150'], ['how much i have left', 'R 11,'],
  ]);
});

// ── Nothing changes ──────────────────────────────────────────────────────────

test('a question changes nothing', async () => {
  app.state.answerAi = () => heard({ intent: 'other' });
  await app.talk(user, [
    ['rent 12000 split with ben', /Ben owes you/], ['lent sam 200', /Sam owes you/], ['i owe kim 150', /You owe Kim/],
    ['netflix 199 monthly on the 1st', /Netflix/], ['shoes 800', /Shoes/],
  ]);
  const before = await all();
  for (const text of [
    'did mpho pay the rent', 'did ben pay his half', 'has ben paid', 'did sam pay me 200', 'did sam send the 200', 'will sam pay me back 200 on friday',
    'must sam pay me back', 'can sam pay me back on friday', 'should sam pay half', 'did i pay kim back', 'have i paid kim 150', 'must i pay kim', 'does sam owe me 200',
    'did takealot refund the shoes', 'has takealot refunded me 250', 'did i return the shoes', 'should i return the shoes', 'did i cancel netflix',
    'is netflix cancelled', 'is netflix still on', 'does netflix cost 199', 'is netflix 199', 'was the coffee 45', 'did the plumber charge 850', 'is 500 a lot for groceries',
    'is rent 8500 due on friday', 'should i pay rent 8500 on friday', 'do we split rent 8500', 'did my salary come in', 'did i get paid', 'should i split it with sam',
    'can i change it to 50', 'was that private', 'did i pay cash', 'is it for work',
  ]) {
    await app.say(user, text);
    assert.deepEqual(await all(), before, text);
  }
});

// ── The answers ──────────────────────────────────────────────────────────────

test('whether somebody paid back', async () => {
  await app.talk(user, [
    ['lent sam 200 for petrol', /Sam owes you \*R 200\.00\*/],
    ...['did sam pay me back', 'has sam paid me back yet', 'sam paid?', 'is sam paying me back', 'when is sam paying me back', 'does sam owe me anything', 'am i square with sam', 'are sam and i even',
      'did i lend sam 200', 'did sam pay his half'].map(text => [text, /Sam owes you \*R 200\.00\* \(Petrol\)\. I haven't heard/i]),
    ['has he paid me back', /Sam owes you/], ['[✅ They paid me]', /All settled with Sam/],
    ['did sam pay me back', /Nothing is open with Sam\. The last of it was settled today/],
    ['i owe kim 150', /You owe Kim/], ['did i pay kim back', /You owe Kim \*R 150\.00\*/], ['[✅ I paid them]', /All settled with Kim/],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
  await app.say(user, 'did zanele pay me back'); // nobody they know
  assert.ok(app.state.aiRequests.length);
});

test('two people with that name', async () => {
  await app.talk(user, [['lent sam nkosi 200', /owes you/], ['lent sam botha 300', /owes you/], ['did sam pay me back', /Which Sam\?|Who do you mean/i]]);
});

test('whether a bill is paid, has gone off, or is still on the list', async () => {
  await app.talk(user, [
    ['netflix 199 monthly on the 1st', /Netflix/],
    ['is netflix cancelled', /\*Netflix\* is still on your list: R 199\.00/], ['did i cancel netflix', /still on your list/],
    ['has the netflix debit order gone off yet', /Nothing is logged as paid/], ['is netflix due', /Next due/],
    ['paid netflix', /Netflix/], ['did netflix go off', /Last paid: today/], ['is netflix paid', /Last paid: today/], ['who paid netflix', /Last paid: today/],
    ['is netflix still on', /still on your list/], ['[🛑 Stop it]', /Netflix/], ['is netflix cancelled', /not on your list of bills/],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('whether the salary came in', async () => {
  await app.talk(user, [
    ['did my salary come in', /no salary from the last months/], ['salary 24500', /Salary/],
    ['has my salary come in yet', /\*Salary\*: R 24,500\.00 \(Today\)/], ['did i get paid', /24,500\.00/], ['have i been paid yet', /24,500\.00/],
  ]);
  await newUser();
  await app.talk(user, [['salary 24500 monthly on the 25th', /Next expected/], ['did my salary come in', /Nothing is logged as received for it yet\.\nNext expected/]]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('what was logged for it, when it is no bill', async () => {
  await app.talk(user, [
    ['coffee 45', /Coffee/], ['was the coffee 45', /\*Coffee\*: R 45\.00 \(Today\)/], ['did i pay 45 for coffee', /R 45\.00/], ['did i log coffee', /R 45\.00/],
    ['dstv 449', /DStv/], ['has the dstv gone off', /\*DStv\*: R 449\.00 \(Today\)/],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('who paid, at home', async () => {
  const home = await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'ASKED123', ownerId: 'x' } });
  const mpho = await app.user({ name: 'Mpho Dube', householdId: home.id });
  const ayesha = await app.user({ name: 'Ayesha Khan', householdId: home.id });
  await app.talk(ayesha, [['rent 8500 on the 1st every month', /Rent/], ['did mpho pay the rent', /Nothing is logged as paid/]]);
  await app.talk(mpho, [['rent 8500', /Rent/], ['petrol 600', /Petrol/], ['gift 300 private', /Gift/]]);
  await app.talk(ayesha, [
    ['did mpho pay the rent', /\*Mpho Dube\* logged \*Rent\*, R 8,500\.00, today/], ['who paid the rent', /Mpho Dube/],
    ['[⏭️ Skip this one]', /Rent/], ['who paid for petrol', /Petrol.*\n\*Mpho Dube\* logged that/s], ['did mpho buy petrol', /Mpho Dube/],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
  app.state.answerAi = () => heard({ intent: 'other' });
  for (const { text } of await app.say(ayesha, 'did mpho buy a gift')) assert.doesNotMatch(text, /300|Gift/); // private stays private

  await app.talk(ayesha, [['dinner 640 split with mpho', /Mpho/]]);
  await app.talk(mpho, [['did i pay ayesha back', /You owe \*Ayesha Khan\* R 320\.00 \(Dinner\)/], ['[✅ I paid them]', /320\.00\* paid back to Ayesha/], ['have i paid ayesha', /You paid it, once Ayesha/]]);
});

// ── Next to something else ───────────────────────────────────────────────────

test('a question behind a purchase', async () => {
  await app.talk(user, [
    ['lent sam 200', /Sam/], ['coffee 45, did sam pay me back', /Coffee.*R 45\.00.*Sam owes you \*R 200\.00\*/s], ['lunch 120, has sam paid me', /Lunch.*R 120\.00.*Sam owes you/s],
  ]);
  assert.equal(app.state.aiRequests.length, 0);
  assert.deepEqual((await all()).filter(line => /Coffee|Lunch/.test(line)).length, 2);
});

test('"did my nails 450" is what they did', async () => {
  for (const [text, name] of [
    ['did my nails 450', 'Nails'], ['did the groceries 500', 'Groceries'], ['did shopping 500', 'Shopping'], ['did a course 850', 'Course'],
  ]) {
    await newUser();
    await app.talk(user, [[text, new RegExp(`\\*${name}\\*: \\*R \\d`)]]);
  }
  await newUser();
  await app.talk(user, [['did my hair 350 at the salon', /\*Salon\*: \*R 350\.00\*/], ['has to be 340', /\*Salon\*: \*R 340\.00\*/]]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('somebody called Will', async () => {
  await app.talk(user, [['lent will 200', /Will owes you \*R 200\.00\*/], ['did will pay me back', /Will owes you/], ['will paid me back 200', /All settled with Will/]]);
});
