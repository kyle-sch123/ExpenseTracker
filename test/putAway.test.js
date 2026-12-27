// Money that is put away for something, and is not spent. Also: what somebody pays back for whom it was bought,
// days that have a name ("Black Friday tv"), and a price that is paid "in 6 months".

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { extractDate, todayIn } = await import('../src/utils/dates.js');
const { goalKey, readPutAway } = await import('../src/bot/goals.js');
const { inEnglish } = await import('../src/bot/afrikaans.js');
const { withPeople } = await import('../src/bot/withPeople.js');

const today = todayIn('Africa/Johannesburg');
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, today);
const saved = async () => (await app.prisma.goal.findMany()).map(g => [g.name, g.saved]);

// ── Goals ────────────────────────────────────────────────────────────────────

test('how people say that they put money away', () => {
  for (const [text, sum, name, isSure] of [
    ['1000 into bali fund', '1000', 'bali fund', true],
    ['put 500 in the holiday too', '500', 'the holiday', true],
    ['transferred R1 000 to the bali fund today', 'R1 000', 'the bali fund', true],
    ['added 1000 to bali', '1000', 'bali', true],
    ['another 500 for the holiday', '500', 'the holiday', true],
    ['500 more for the holiday', '500', 'the holiday', true],
    ['holiday fund 500', '500', 'holiday fund', true],
    ['500 holiday savings', '500', 'holiday savings', true],
    ['500 for the holiday', '500', 'the holiday', false],
  ]) assert.deepEqual(readPutAway(text), { sum, name, isSure }, text);
  for (const text of ['coffee 45', 'bali 1000', 'holiday flights 500', 'goal bali 1000', 'lunch 45, 500 to bali']) assert.equal(readPutAway(text), null, text);
  assert.equal(goalKey('my Bali fund'), 'bali');
  assert.equal(goalKey('Emergency fund'), goalKey('emergency'));
});

test('money for a goal goes to that goal', async () => {
  for (const text of ['1000 into bali fund', '1 000 into bali', 'transferred 1000 to the bali fund', 'added 1000 to bali', 'another 1000 for bali', 'bali fund 1000']) {
    await newUser();
    await app.talk(user, [['goal bali 30000', 'Goal set'], [text, 'Added R 1,000.00', 'R 1,000 of R 30,000']]);
    assert.deepEqual(await saved(), [['Bali', 1000]], text);
    assert.deepEqual(await all(), ['goal Bali 30000'], text);
  }
  await newUser();
  await app.talk(user, [['goal emergency fund 30000', 'Goal set'], ['emergency fund 1000', 'Added R 1,000.00'], ['500 to emergency fund', 'Added R 500.00']]);
  assert.deepEqual(await saved(), [['Emergency fund', 1500]]);
});

test('next to an expense, too', async () => {
  await app.talk(user, [['goal bali 30000', 'Goal set'], ['petrol 600 and 500 to the bali fund', 'Petrol', 'Added R 500.00']]);
  assert.deepEqual([await saved(), await all()], [[['Bali', 500]], ['Petrol 600 gas', 'goal Bali 30000']]);
});

test('only the name of a goal: saved, or spent?', async () => {
  const ask = ['bali 1000', 'put *R 1,000.00* away for your goal *Bali*, or spend it?'];
  await app.talk(user, [['goal bali 30000', 'Goal set'], ask, ['[🐖 Put it away]', 'Added R 1,000.00'], ['undo', 'Bali stands at R 0']]);
  assert.deepEqual([await saved(), await all()], [[['Bali', 0]], ['goal Bali 30000']]);
  await app.talk(user, [ask, ['i spent it', '✅ *Bali*: *R 1,000.00*']]);
  assert.deepEqual([await saved(), await all()], [[['Bali', 0]], ['Bali 1000 other', 'goal Bali 30000']]);
  await app.talk(user, [ask, ['saved it', 'Added R 1,000.00'], ['500 for bali', 'away for your goal *Bali*, or spend it?']]);
  assert.deepEqual(await saved(), [['Bali', 1000]]);
});

test('without such a goal it is an expense', async () => {
  await app.talk(user, [['goal bali 30000', 'Goal set'], ['holiday 500', 'Holiday', 'R 500.00'], ['200 to sam', 'R 200.00'], ['another 500 for petrol', '*Petrol*', 'R 500.00']]);
  assert.deepEqual(await saved(), [['Bali', 0]]);
});

test('savings that somebody has', async () => {
  for (const [text, name] of [
    ['i have savings of 5000', 'Savings'], ['i have a savings account with 5000', 'Savings'], ['savings of 5000', 'Savings'], ['i have a savings of 5000 at capitec', 'Capitec savings'],
    ['i have an emergency fund of 5000', 'Emergency fund'],
  ]) {
    await newUser();
    await app.say(user, text);
    assert.deepEqual(await all(), [`account ${name} 5000`], text);
  }
});

test('the same in Afrikaans', async () => {
  for (const [text, english] of [
    ['begroting kruideniersware 5000', 'budget groceries 5000'], ['doel vakansie 20000', 'goal vakansie 20000'], ['spaar 1000 vir vakansie', 'save 1000 for vakansie'],
    ['het 1000 gespaar vir vakansie', 'saved 1000 for vakansie'], ['ek wil 1000 per maand spaar', 'i want to save 1000 a month'], ['ek wil 20000 spaar vir vakansie', 'i want to save 20000 for vakansie'],
    ['spaarvarkie 120', 'spaarvarkie 120'], ['kos 85', 'kos 85'],
  ]) assert.equal(inEnglish(text), english, text);
  await app.talk(user, [['doel vakansie 20000', 'Goal set'], ['spaar 1000 vir vakansie', 'Added R 1,000.00'], ['begroting kruideniersware 5000', 'Budget set', 'Groceries']]);
  assert.deepEqual(await saved(), [['Vakansie', 1000]]);
});

// ── "She pays me back" ───────────────────────────────────────────────────────

test('whoever it was bought for pays it back', () => {
  for (const [text, plain] of [
    ['dischem 312 for my mom, she pays me back', 'dischem 312 for my mom, claim from my mom'],
    ["dischem for my mom 312, she'll pay me back on friday", 'dischem for my mom 312, claim from my mom'],
    ['petrol 300 for sam and he owes me 150', 'petrol 300 for sam, claim 150 from sam'],
    ['airtime 50 for thandi, she must pay me back next week', 'airtime 50 for thandi, claim from thandi'],
    ['groceries 850 vir ouma, sy betaal my terug', 'groceries 850 vir ouma, claim from ouma'],
    ['for my mom, she pays me back', 'for my mom, claim from my mom'],
    ['takkies 800 for my kids, they love them', 'takkies 800 for my kids, they love them'],
    ['gift 300 for sam, she is lovely', 'gift 300 for sam, she is lovely'],
  ]) assert.equal(withPeople(text), plain, text);
});

test('and does not count as my spending', async () => {
  await app.talk(user, [['dischem 312 for my mom, she pays me back', 'Dis-Chem', 'R 312.00', '*Mom* pays back all of it']]);
  assert.deepEqual(await all(), ['Dis-Chem 312 pharmacy "mom"', 'Mom 312 open']);
});

test('what was owed, said the other way round', async () => {
  for (const text of ['wifi 250 to ayesha paid', 'wifi 250 paid to ayesha', '250 wifi to ayesha']) {
    await newUser();
    await app.talk(user, [['i owe ayesha 250 for wifi', 'You owe Ayesha'], [text, 'All settled with Ayesha']]);
    assert.deepEqual(await all(), ['Ayesha -250 settled'], text);
  }
  await newUser();
  await app.talk(user, [['i owe sam 250', 'You owe Sam'], ['uber 90 to sam', '*Uber*: *R 90.00*']]);
  assert.deepEqual(await all(), ['Uber 90 transport "sam"', 'Sam -250 open']);
});

// ── Days with a name, and "in 6 months" ──────────────────────────────────────

test('Black Friday is a day of its own, and not last friday', () => {
  for (const [text, on, date, rest] of [
    ['black friday tv 4999 at makro', '2026-11-24', null, 'black friday tv 4999 at makro'],
    ['tv 4999 at makro black friday', '2026-11-27', '2026-11-27', 'tv 4999 at makro'],
    ['tv 4999 on black friday', '2026-12-02', '2026-11-27', 'tv 4999'],
    ['headphones 899 on cyber monday', '2026-12-02', '2026-11-30', 'headphones 899'],
    ['good friday lunch 450', '2026-04-03', null, 'good friday lunch 450'],
    ['lunch 450 friday', '2026-04-03', '2026-04-03', 'lunch 450'],
    ['black coffee friday 40', '2026-04-03', '2026-04-03', 'black coffee 40'],
  ]) assert.deepEqual(extractDate(text, on), { date, rest }, text);
  assert.equal(extractDate('tv 4999 on black friday', '2026-11-20', { future: true }).date, '2026-11-27');
  assert.deepEqual([2023, 2024, 2025, 2027, 2028].map(y => extractDate('on black friday', `${y}-12-10`).date), ['2023-11-24', '2024-11-29', '2025-11-28', '2027-11-26', '2028-11-24']);
});

test('"in 6 months": paid off, or all at once?', async () => {
  const ask = ['tv 4999 at makro in 6 months', 'off in 6 payments, or all of it on'];
  await app.talk(user, [ask, ['[🔁 6 payments]', 'R 833.17 monthly', 'in 6 payments']]);
  assert.deepEqual(await all(), ['bill Makro tv 833.17 monthly 6 times']);
  await newUser();
  await app.talk(user, [ask, ['all at once', 'R 4,999.00 once']]);
  assert.deepEqual(await all(), ['bill Makro tv 4999 once']);
  await newUser();
  await app.talk(user, [['car service 2500 in three months', 'off in 3 payments'], ['3 payments', 'R 833.33 monthly']]);
  assert.deepEqual(await all(), ['bill Car Service 833.33 monthly 3 times']);
});
