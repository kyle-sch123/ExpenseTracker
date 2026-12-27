// What is for work: "lunch 120 work", a bill that is for work, who pays it back, and what the accountant gets.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { fromYmd, taxYearOf, todayIn } = await import('../src/utils/dates.js');
const { parseQuickAdd } = await import('../src/bot/quickAdd.js');

const today = todayIn('Africa/Johannesburg');
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, today);
const read = text => parseQuickAdd(text, { today, custom: [], accounts: [] })[0];
const bill = () => app.prisma.recurring.findFirst();

test('"work" behind the price, and a trip for work', () => {
  for (const [text, merchant, note] of [
    ['lunch 120 work', 'Lunch', null], ['clothes 350 work', 'Clothes', null], ['uber 90 work', 'Uber', null], ['lunch 120 business', 'Lunch', null],
    ['dinner 285 work trip', 'Dinner', 'work trip'], ['hotel 1200 business trip', 'Hotel', 'business trip'],
  ]) {
    const entry = read(text);
    assert.deepEqual([entry.merchant, Boolean(entry.isBusiness), entry.note], [merchant, true, note], text);
  }
  for (const text of ['uber to work 90', 'work lunch 120', 'lunch at work 120', 'gym workout 100', 'lunch 120']) assert.equal(Boolean(read(text).isBusiness), false, text);
});

test('a bill for work: every payment is for work', async () => {
  await app.talk(user, [
    ['adobe 1099 monthly for work', '🔁 *Adobe*: R 1,099.00 monthly · 💼 Business'], ['bills', '*Adobe*: R 1,099.00 monthly 💼'],
    ['paid adobe', '✅ *Adobe*: *R 1,099.00*', '💼 Business', 'Counts as your Adobe bill'],
  ]);
  assert.deepEqual(await all(), ['Adobe 1099 subscriptions for work', 'bill Adobe 1099 monthly']);
  // Another price keeps it for work.
  await app.talk(user, [['adobe 1199 monthly', 'was R 1,099.00 monthly', '💼 Business']]);
  assert.equal((await bill()).isBusiness, true);
});

test('it is marked afterwards, and by its name', async () => {
  for (const text of ['for work', "it's for work", 'its a business expense', 'that is for work', "that's for work", 'business']) {
    await newUser();
    await app.talk(user, [['adobe 1099 monthly', '🔁 *Adobe*'], [text, '💼 *Adobe* is for work now']]);
    assert.equal((await bill()).isBusiness, true, text);
  }
  await app.talk(user, [['undo', 'Adobe is back as it was']]);
  assert.equal((await bill()).isBusiness, false);
  await app.talk(user, [['coffee 45', '✅ *Coffee*'], ['adobe is for work', '💼 *Adobe* is for work now']]);
  assert.deepEqual([(await bill()).isBusiness, await all()], [true, ['Coffee 45 dining', 'bill Adobe 1099 monthly']]);
  await app.talk(user, [['adobe is not for work', '*Adobe* is not for work any more'], ['mark adobe as business', '💼 *Adobe* is for work now']]);
  await newUser();
  await app.talk(user, [['bill adobe 1099 monthly, bill canva 200 monthly', '🔁 *Adobe*'], ['for work', '💼 *Adobe* and *Canva* are for work now. Each payment']]);
  assert.equal(await app.prisma.recurring.count({ where: { isBusiness: true } }), 2);
  // It is about the coffee when that came last, and money that comes in has no such thing.
  await newUser();
  await app.talk(user, [['adobe 1099 monthly', '🔁 *Adobe*'], ['coffee 45', '✅ *Coffee*'], ["that's for work", '*Coffee*', '💼 Business']]);
  assert.equal((await bill()).isBusiness, false);
  await newUser();
  await app.talk(user, [['salary 25000 monthly', '🔁 *Salary*'], ['for work', 'Do you mean *salary 25000 monthly*?']]);
});

test('an expense for work that comes back every month', async () => {
  await app.talk(user, [['adobe 1099 for work', '💼 Business'], ['every month', '🔁 *Adobe* is now a bill']]);
  assert.equal((await bill()).isBusiness, true);
});

test('a bill from the dashboard', async () => {
  const made = await app.api(user, 'POST', '/bills', { merchant: 'Adobe', amount: 1099, frequency: 'monthly', nextDue: today, isBusiness: true });
  assert.equal(made.data.isBusiness, true);
  await app.talk(user, [['paid adobe', '✅ *Adobe*', '💼 Business']]);
  const changed = await app.api(user, 'PATCH', `/bills/${made.data.id}`, { isBusiness: false });
  assert.equal(changed.data.isBusiness, false);
});

test('who pays it back, without "from"', async () => {
  for (const [text, who] of [
    ['uber 312 claim blue whale', 'Blue Whale'], ['uber 312, claim blue whale', 'Blue Whale'], ['uber 312 must claim blue whale', 'Blue Whale'], ['uber 312 claim it from blue whale', 'Blue Whale'],
    ['uber 312 claim work', 'Work'], ['doctor 312 claim medical aid', 'Medical Aid'],
  ]) {
    await newUser();
    await app.talk(user, [[text, `*${who}* pays back all of it`]]);
    assert.deepEqual((await app.prisma.debt.findMany()).map(d => [d.person, d.amount, d.isClaim]), [[who, 312, true]], text);
  }
  for (const text of ['uber 312 claim', 'uber 312 must claim it back', 'uber 312 i will claim it', 'uber 312, claim it']) {
    await newUser();
    await app.talk(user, [[text, '✅ *Uber*: *R 312.00*', 'Who pays *Uber* back?'], ['blue whale', /\*Blue whale\* pays back all of it/i]]);
  }
  await newUser();
  await app.talk(user, [['insurance claim 312', '✅ *Insurance Claim*']]);
});

test('what the accountant gets: all of this tax year', async () => {
  await app.prisma.receipt.create({ data: { userId: user.id, merchant: 'Old', total: 10, homeTotal: 10, currency: 'ZAR', category: 'other', date: fromYmd('2019-05-05'), source: 'text' } });
  await app.talk(user, [['coffee 45, lunch 120 work', '2 saved']]);
  const year = `${taxYearOf(today)} tax year: 2 entries`;
  for (const text of ['export for my accountant', 'excel for my accountant', 'export for my bookkeeper', 'report for the auditor']) await app.talk(user, [[text, year]]);
  await app.talk(user, [['export for my records', '2 entries'], ['export for work', 'For work', '1 entry'], ['export work this month', 'For work', '1 entry']]);
});
