// Bills: which payment counts for which due date, part payments, taking a
// payment back, and payments found in a bank statement.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { matchBill, monthlyCost, planPayment, rhythm, shiftDue, takeBack } = await import('../src/services/recurring.js');

const day = ymd => new Date(`${ymd}T00:00:00Z`);
const ymd = date => date && new Date(date).toISOString().slice(0, 10);

const RENT = {
  id: 'rent', type: 'expense', merchant: 'Rent', category: 'home', amount: 8000, currency: 'ZAR', frequency: 'monthly', interval: 1,
  anchorDay: 1, nextDue: day('2027-01-01'), lastPaidAt: null, paidSoFar: 0, remaining: null, active: true,
};
const pay = (bill, total, date, said) => planPayment({ ...RENT, ...bill }, { total, currency: 'ZAR', ymd: date }, said).bill;

// ── What a payment does ──────────────────────────────────────────────────────

// [what, the bill, amount, date, what the bill should look like afterwards]
const PAYMENTS = [
  ['on time', {}, 8000, '2027-01-01', { nextDue: '2027-02-01', paidSoFar: 0, missed: 0, isExtra: undefined }],
  ['a few days early', {}, 8000, '2026-12-28', { nextDue: '2027-02-01' }],
  ['19 days late: still January', {}, 8000, '2027-01-20', { nextDue: '2027-02-01', missed: 0 }],
  ['30 days late: still January', {}, 8000, '2027-01-31', { nextDue: '2027-02-01', missed: 0 }],
  ['after yet another due date: that one', {}, 8000, '2027-02-03', { nextDue: '2027-03-01', missed: 1, paidFor: '2027-02-01' }],
  ['a new price', {}, 8500, '2027-01-01', { nextDue: '2027-02-01', amount: 8500, priceChange: { from: 8000, to: 8500 } }],
  ['a part', {}, 4000, '2027-01-01', { nextDue: '2027-01-01', paidSoFar: 4000, amount: 8000, lastPaidAt: null, part: { paid: 4000, toGo: 4000 } }],
  ['the rest', { paidSoFar: 4000 }, 4000, '2027-01-15', { nextDue: '2027-02-01', paidSoFar: 0, amount: 8000, part: undefined, priceChange: null }],
  ['another part', { paidSoFar: 4000 }, 1000, '2027-01-15', { nextDue: '2027-01-01', paidSoFar: 5000 }],
  ['the rest, a few rand short', { paidSoFar: 4000 }, 3950, '2027-01-15', { nextDue: '2027-02-01', paidSoFar: 0, amount: 8000 }],
  ['a whole payment a month after a part', { paidSoFar: 4000 }, 8000, '2027-02-01', { nextDue: '2027-03-01', paidSoFar: 0, missed: 1 }],
  ['far too much: paid, but not the new price', {}, 17000, '2027-01-01', { nextDue: '2027-02-01', amount: 8000, keepsPrice: true }],
  ['little, but all there is to pay', {}, 3000, '2027-01-01', { nextDue: '2027-02-01', amount: 8000, paidSoFar: 0, keepsPrice: true }, { isPart: false }],
  ['most of it, and more to come', {}, 7000, '2027-01-01', { nextDue: '2027-01-01', amount: 8000, paidSoFar: 7000 }, { isPart: true }],
  ['twice in a month', { nextDue: day('2027-02-01'), lastPaidAt: day('2026-12-28') }, 8000, '2027-01-05', { nextDue: '2027-02-01', isExtra: true }],
  ['the month before the first due date', {}, 8000, '2026-12-01', { nextDue: '2027-01-01', isExtra: false, lastPaidAt: '2026-12-01' }],
  ['long before the first due date', {}, 9000, '2026-08-01', { nextDue: '2027-01-01', amount: 8000, lastPaidAt: null }],
  ['a refund', {}, -500, '2027-01-01', { nextDue: '2027-01-01', amount: 8000, paidSoFar: 0 }],
  ['an instalment', { remaining: 3 }, 8000, '2027-01-01', { nextDue: '2027-02-01', remaining: 2, active: true }],
  ['the last instalment', { remaining: 1 }, 8000, '2027-01-01', { remaining: 0, active: false, finished: true }],
  ['two instalments on one day', { remaining: 2, nextDue: day('2027-02-01'), lastPaidAt: day('2027-01-01') }, 8000, '2027-01-01', { remaining: 1, nextDue: '2027-03-01' }],
  ['every three months', { interval: 3 }, 8000, '2027-01-01', { nextDue: '2027-04-01' }],
  ['every two weeks', { frequency: 'weekly', interval: 2 }, 8000, '2027-01-02', { nextDue: '2027-01-15' }],
  ['the 31st after a short month', { anchorDay: 31, nextDue: day('2027-02-28') }, 8000, '2027-02-28', { nextDue: '2027-03-31' }],
];

for (const [what, bill, total, date, expected, said] of PAYMENTS) {
  test(`a payment: ${what}`, () => {
    const after = pay(bill, total, date, said);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual(['nextDue', 'lastPaidAt'].includes(key) ? ymd(after[key]) : after[key], value, key);
    }
  });
}

test('a payment in another currency pays the bill without changing its price', () => {
  const { bill } = planPayment({ ...RENT, amount: 10, currency: 'USD' }, { total: 185, currency: 'ZAR', ymd: '2027-01-01' });
  assert.deepEqual([ymd(bill.nextDue), bill.amount, bill.keepsPrice, bill.priceChange], ['2027-02-01', 10, false, null]);
});

test('payments taken back in reverse leave a bill as it was', () => {
  let seed = 7;
  const random = max => { seed = (seed * 48271) % 2147483647; return seed % max; };
  const pick = list => list[random(list.length)];
  for (let round = 0; round < 400; round++) {
    const start = {
      ...RENT, frequency: pick(['weekly', 'monthly', 'yearly']), interval: pick([1, 1, 2, 3]), remaining: pick([null, null, 1, 2, 6]),
      lastPaidAt: pick([null, day('2026-12-02')]), paidSoFar: pick([0, 0, 2500]),
    };
    let bill = { ...start };
    let date = new Date('2026-12-20T00:00:00Z');
    const records = [];
    for (let i = 0; i < 6; i++) {
      date = new Date(+date + random(40) * 86_400_000);
      const { data, record } = planPayment(bill, { total: pick([8000, 8000, 8200, 4000, 1000, 20000, -300]), currency: 'ZAR', ymd: ymd(date) });
      records.push(JSON.parse(JSON.stringify(record))); // as the database keeps it
      bill = { ...bill, ...data };
      if (!bill.active) break;
    }
    for (const record of records.reverse()) bill = { ...bill, ...takeBack(bill, record) };
    assert.deepEqual(bill, start, `round ${round}`);
  }
});

test('taking back an older payment leaves the later one alone, except for the count', () => {
  const first = planPayment({ ...RENT, remaining: 5 }, { total: 8000, currency: 'ZAR', ymd: '2027-01-01' });
  const second = planPayment(first.bill, { total: 8500, currency: 'ZAR', ymd: '2027-02-01' });
  const { nextDue, amount, remaining } = { ...second.bill, ...takeBack(second.bill, first.record) };
  assert.deepEqual([ymd(nextDue), amount, remaining], ['2027-03-01', 8500, 4]);
});

// ── Rhythm ───────────────────────────────────────────────────────────────────

test('how often a bill comes, in words and per month', () => {
  const costs = [['weekly', 1, 'weekly', 520], ['weekly', 2, 'every 2 weeks', 260], ['monthly', 1, 'monthly', 120], ['monthly', 3, 'every 3 months', 40], ['yearly', 1, 'yearly', 10], ['yearly', 2, 'every 2 years', 5]];
  for (const [frequency, interval, words, perMonth] of costs) {
    assert.equal(rhythm({ frequency, interval }), words);
    assert.equal(monthlyCost({ homeAmount: 120, frequency, interval }), perMonth, words);
  }
  assert.equal(shiftDue({ frequency: 'monthly', interval: 3, anchorDay: 31 }, '2026-11-30'), '2027-02-28');
  assert.equal(shiftDue({ frequency: 'yearly', anchorDay: 29 }, '2028-02-29', -1), '2027-02-28');
});

// ── Finding the bill ─────────────────────────────────────────────────────────

test('which bill an entry pays', () => {
  const bills = [
    RENT, { ...RENT, id: 'netflix', merchant: 'Netflix', category: 'subscriptions', amount: 199, nextDue: day('2027-01-05'), anchorDay: 5 },
    { ...RENT, id: 'pay', type: 'income', merchant: 'Acme payroll', category: 'salary', amount: 25000, nextDue: day('2027-01-25') },
    { ...RENT, id: 'gym', merchant: 'Gym', category: 'health', amount: 500, nextDue: day('2027-01-03') },
  ];
  const find = (merchant, total, date, extra = {}, options) => matchBill(bills, { type: 'expense', category: 'other', currency: 'ZAR', merchant, total, ymd: date, ...extra }, options)?.id;
  assert.equal(find('netflix', 229, '2027-01-04'), 'netflix');
  assert.equal(find('netflix', 50, '2027-01-04'), undefined, 'a gift card, not the bill');
  assert.equal(find('Netflix', 199, '2026-12-20'), undefined, 'far too early');
  assert.equal(find('Netflix', 199, '2027-01-04', { currency: 'USD' }), undefined);
  assert.equal(find('Netflix', -199, '2027-01-04'), undefined, 'a refund');
  assert.equal(find('Salary', 25500, '2027-01-24', { type: 'income', category: 'salary' }), 'pay', 'a salary under another name');
  assert.equal(find('Gift', 25000, '2027-01-24', { type: 'income', category: 'other-income' }), undefined);
  // Only a bank statement may match by amount, and only when that says enough.
  const bank = { fromBank: true };
  assert.equal(find('Dube Properties', 8000, '2027-01-02', {}, bank), 'rent');
  assert.equal(find('Dube Properties', 8000, '2027-01-02'), undefined);
  assert.equal(find('Dube Properties', 8000, '2027-01-12', {}, bank), undefined, 'too far from the due date');
  assert.equal(find('Dube Properties', 8000, '2027-01-02', { category: 'groceries' }, bank), undefined, 'known to be something else');
  assert.equal(find('Virgin Active', 500, '2027-01-03', {}, bank), undefined, 'a small round amount');
  assert.equal(find('Netflix Com Amsterdam', 199, '2027-01-05', {}, bank), 'netflix');
  // Two bills with one company: the whole name decides, or else the amount.
  bills.push(...[1, 2].map(n => ({ ...RENT, id: `sim${n}`, merchant: `Vodacom contract ${n}`, category: 'phone', amount: 300 + n * 50, nextDue: day('2027-01-05') })));
  assert.equal(find('vodacom contract 2', 350, '2027-01-05'), 'sim2');
  assert.equal(find('Vodacom', 350, '2027-01-05'), 'sim1');
  assert.equal(find('VODACOM 0800', 401, '2027-01-05', {}, bank), 'sim2');
});

// ── In the app ───────────────────────────────────────────────────────────────

let user;
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const inDays = n => ymd(Date.now() + 2 * 3_600_000 + n * 86_400_000);
const say = async text => (await app.say(user, text)).map(m => m.text).join('\n');
const addBill = data => app.prisma.recurring.create({
  data: { userId: user.id, merchant: 'Rent', amount: 8000, category: 'home', nextDue: day(inDays(0)), anchorDay: Number(inDays(0).slice(8)), ...data },
});
const theBill = async () => { const b = await app.prisma.recurring.findFirst(); return [ymd(b.nextDue), b.amount, b.paidSoFar, b.remaining, ymd(b.lastPaidAt)]; };

test('bills with one company are kept apart by their names', async () => {
  const names = async () => (await app.prisma.recurring.findMany({ orderBy: { createdAt: 'asc' } })).map(b => [b.merchant, b.amount, b.active]);
  await say('bill discovery life 890 monthly');
  await say('bill discovery medical 3200 monthly');
  await say('bill vodacom contract 1 R399 monthly');
  await say('bill vodacom contract 2 R599 monthly');
  assert.deepEqual((await names()).map(([name]) => name.toLowerCase()), ['discovery life', 'discovery medical', 'vodacom contract 1', 'vodacom contract 2']);
  app.state.aiAnswers.push(heard({ entries: [{ type: 'expense', amount: 580, merchant: 'Vodacom', note: 'contract 2' }] }));
  await say('vodacom contract 2 R580');
  assert.equal((await app.prisma.receipt.findFirst({ include: { recurring: true } })).recurring.merchant.toLowerCase(), 'vodacom contract 2');
  await app.prisma.receipt.deleteMany();
  // The same name, or another name for the same company, is the same bill.
  assert.match(await say('bill discovery life 950 monthly'), /R 950\.00 monthly \(was R 890\.00 monthly\)/);
  await say('bill dstv 929 monthly');
  await say('bill multichoice 979 monthly');
  assert.deepEqual((await names()).slice(4).map(([, amount]) => amount), [979]);

  assert.match(await say('skip discovery'), /Which one do you mean: \*Discovery life\* \(R 950\.00\) or \*Discovery medical\* \(R 3,200\.00\)\?/i);
  assert.match(await say('stop discovery medical'), /Stopped tracking Discovery medical/i);
  assert.match(await say('skip discovery'), /Skipped Discovery life/i, 'only one left');
  await say('bill discovery medical 3300 monthly');
  assert.match(await say('paid discovery 1000'), /Which one do you mean/);
  assert.match(await say('paid discovery 3300'), /Discovery Medical[\s\S]*Next (?:one|due)/i);
  const { recurring } = await app.prisma.receipt.findFirst({ include: { recurring: true } });
  assert.match(recurring.merchant, /medical/i);
  await say('bill gym 500 monthly');
  assert.doesNotMatch(await say('paid gym shoes 500'), /Next (?:one|due)/i, 'something else');
});

test('the dashboard adds a bill next to one with a similar name, but not twice the same', async () => {
  const add = body => app.api(user, 'POST', '/bills', { amount: 399, frequency: 'monthly', ...body });
  assert.deepEqual([(await add({ merchant: 'Vodacom contract' })).status, (await add({ merchant: 'Vodacom fibre' })).status], [201, 201]);
  const { status, data } = await add({ merchant: ' vodacom CONTRACT ', amount: 1 });
  assert.deepEqual([status, data.code], [409, 'EXISTS']);
  assert.match(data.error, /already have a bill called "Vodacom contract"/);
  assert.equal((await add({ merchant: 'Vodacom contract', type: 'income' })).status, 201, 'money in is something else');

  const { data: { bills } } = await app.api(user, 'GET', '/bills');
  const stopped = bills.find(b => b.merchant === 'Vodacom fibre');
  await app.api(user, 'PATCH', `/bills/${stopped.id}`, { active: false });
  const again = await add({ merchant: 'Vodacom fibre', amount: 699 });
  assert.deepEqual([again.status, again.data.id, again.data.active, again.data.amount], [201, stopped.id, true, 699], 'taken up again');
});

test('part payments add up, and the rest is what is still to pay', async () => {
  await addBill();
  const [reply] = await app.say(user, 'paid rent 5000');
  assert.match(reply.text, /R 5,000\.00 of your Rent bill so far, \*R 3,000\.00\* to go/);
  assert.match(await say('bills'), /R 8,000\.00 monthly, due today, R 3,000\.00 still to pay[\s\S]*next 7 days: \*R 3,000\*/);
  assert.match(await say('paid rent'), /R 3,000\.00[\s\S]*Counts as your Rent bill/);
  const [nextDue, ...rest] = await theBill();
  assert.ok(nextDue > inDays(20));
  assert.deepEqual(rest, [8000, 0, null, inDays(0)]);
});

test('a part payment can be all there is', async () => {
  await addBill({ merchant: 'Electricity', category: 'utilities', amount: 1500 });
  const [reply] = await app.say(user, 'paid electricity 700');
  const [full] = await app.tap(user, reply.buttons.find(b => /Paid in full/.test(b.title)).id);
  assert.match(full.text, /Counts as your Electricity bill[\s\S]*keep expecting R 1,500\.00/);
  assert.ok((await theBill())[0] > inDays(20));
  const [again] = await app.tap(user, reply.buttons.find(b => /Paid in full/.test(b.title)).id);
  assert.match(again.text, /already sorted/);
  await app.tap(user, reply.buttons.find(b => /Undo/.test(b.title)).id);
  assert.deepEqual(await theBill(), [inDays(0), 1500, 0, null, null], 'undo takes it all back');
});

test('correcting a payment corrects the bill', async () => {
  await addBill({ remaining: 6 });
  await say('paid rent 5000');
  assert.match(await say('it was 8200'), /Counts as your Rent bill[\s\S]*went from R 8,000\.00 to R 8,200\.00/);
  assert.deepEqual((await theBill()).slice(1), [8200, 0, 5, inDays(0)]);
  assert.match(await say('undo'), /Changed back/);
  assert.deepEqual(await theBill(), [inDays(0), 8000, 5000, 6, null]);
  const { id } = await app.prisma.receipt.findFirst();
  await app.api(user, 'PATCH', `/receipts/${id}`, { type: 'income' });
  assert.deepEqual(await theBill(), [inDays(0), 8000, 0, 6, null], 'money in is no bill payment');
  assert.equal((await app.prisma.receipt.findFirst()).recurringId, null);
});

test('an entry counts as a payment once its name or amount is right', async () => {
  await addBill({ merchant: 'Netflix', category: 'subscriptions', amount: 199 });
  await say('netflix 19');
  assert.deepEqual((await theBill())[0], inDays(0));
  assert.match(await say('it was 199'), /Counts as your Netflix bill/);
  await app.api(user, 'DELETE', `/receipts/${(await app.prisma.receipt.findFirst()).id}`);
  assert.deepEqual(await theBill(), [inDays(0), 199, 0, null, null]);
});

test('another name can make it the payment of another bill, and undo moves it back', async () => {
  await addBill({ merchant: 'Netflix', category: 'subscriptions', amount: 199 });
  await addBill({ merchant: 'Spotify', category: 'subscriptions', amount: 189 });
  const due = async () => Object.fromEntries((await app.prisma.recurring.findMany()).map(b => [b.merchant, ymd(b.nextDue) > inDays(20)]));
  await say('netflix 195');
  assert.deepEqual(await due(), { Netflix: true, Spotify: false });
  const { id } = await app.prisma.receipt.findFirst();
  const { data } = await app.api(user, 'PATCH', `/receipts/${id}`, { merchant: 'Spotify' });
  assert.equal(data.bill.merchant, 'Spotify');
  assert.deepEqual(await due(), { Netflix: false, Spotify: true });
  await app.api(user, 'PATCH', `/receipts/${id}`, { merchant: 'Netflix' });
  assert.deepEqual(await due(), { Netflix: true, Spotify: false });
  await app.api(user, 'PATCH', `/receipts/${id}`, { merchant: 'NETFLIX.COM' });
  assert.deepEqual(await due(), { Netflix: true, Spotify: false }, 'a name that fits no other bill changes nothing');
  assert.deepEqual((await app.prisma.recurring.findMany({ orderBy: { amount: 'asc' } })).map(b => b.amount), [189, 195]);
});

test('a bill paid around the end of a month is expected around the end of the next', async () => {
  const { suggestRecurring } = await import('../src/services/recurring.js');
  const paid = (merchant, dates) => app.prisma.receipt.createMany({ data: dates.map(date => ({ userId: user.id, merchant, total: 750, homeTotal: 750, category: 'education', date: day(date) })) });
  await paid('Creche', ['2026-10-30', '2026-11-30', '2027-01-01']);
  await paid('Lessons', ['2026-10-31', '2026-11-30', '2026-12-31']);
  await paid('Pool', ['2026-07-01', '2026-09-30', '2027-01-01']);
  const found = Object.fromEntries((await suggestRecurring(user, '2027-01-05')).map(s => [s.merchant, [s.nextDue, s.interval]]));
  assert.deepEqual(found, { Creche: ['2027-01-30', 1], Lessons: ['2027-01-31', 1], Pool: ['2027-03-30', 3] });
});

test('a bank statement pays the bills in it, and undo takes that back', async () => {
  await addBill({ nextDue: day('2026-11-01'), anchorDay: 1 });
  await addBill({ merchant: 'Netflix', category: 'subscriptions', amount: 199, nextDue: day('2026-12-05'), anchorDay: 5, remaining: 2 });
  const { commitImport } = await import('../src/services/importer.js');
  const row = (date, merchant, amount, category = 'other', type = 'expense') => ({ date, merchant, amount, category, type, description: merchant });
  // Newest first, as banks list them.
  const result = await commitImport(user, [
    row('2026-12-05', 'Netflix Com', 229, 'subscriptions'), row('2026-12-02', 'J Dube Properties', 8000), row('2026-12-01', 'Checkers', 8000, 'groceries'),
    row('2026-11-05', 'Netflix Com', 199, 'subscriptions'), row('2026-11-02', 'J Dube Properties', 8000), row('2026-09-01', 'J Dube Properties', 8000),
  ]);
  assert.deepEqual([result.count, result.bills.sort()], [6, ['Netflix', 'Rent']]);
  const bills = async () => (await app.prisma.recurring.findMany({ orderBy: { amount: 'desc' } })).map(b => [b.merchant, ymd(b.nextDue), b.amount, b.remaining, ymd(b.lastPaidAt)]);
  assert.deepEqual(await bills(), [['Rent', '2027-01-01', 8000, null, '2026-12-02'], ['Netflix', '2027-01-05', 229, 1, '2026-12-05']]);
  assert.equal(await app.prisma.receipt.count({ where: { recurringId: { not: null } } }), 3);
  await app.api(user, 'DELETE', `/batches/${result.batchId}`);
  assert.deepEqual(await bills(), [['Rent', '2026-11-01', 8000, null, null], ['Netflix', '2026-12-05', 199, 2, null]]);
});

test('regular income is not counted twice', async () => {
  await addBill({ merchant: 'Acme payroll', type: 'income', category: 'other-income', amount: 25000 });
  await say('salary 25000');
  const { leftToSpend } = await import('../src/services/analytics.js');
  assert.equal((await leftToSpend(user, inDays(0))).expected, 25000);
});

test('the dashboard: a bill every three months, a part payment, and what is due', async () => {
  const create = (await app.api(user, 'POST', '/bills', { merchant: 'Car service', amount: 3000, frequency: 'monthly', interval: 3, nextDue: inDays(3), remaining: 4 })).data;
  assert.deepEqual([create.frequency, create.interval, create.remaining], ['monthly', 3, 4]);
  const paid = (await app.api(user, 'POST', `/bills/${create.id}/pay`, { amount: 2500, isPart: true })).data;
  assert.deepEqual([paid.bill.part, paid.bill.nextDue], [{ paid: 2500, toGo: 500 }, inDays(3)]);
  assert.equal('billChange' in paid.entry, false);
  const { data } = await app.api(user, 'GET', '/bills');
  assert.deepEqual([data.perMonth, data.upcoming.map(d => [d.date, d.amount])], [1000, [[inDays(3), 500]]]);
  assert.equal((await app.api(user, 'PATCH', `/bills/${create.id}`, { interval: 0 })).status, 400);
  assert.equal((await app.api(user, 'PATCH', `/bills/${create.id}`, { frequency: 'yearly' })).data.interval, 1, 'three months do not become three years');
});

test('saving a bill unchanged keeps the 31st in a short month', async () => {
  const { id } = await addBill({ nextDue: day('2027-02-28'), anchorDay: 31 });
  const change = async body => (await app.api(user, 'PATCH', `/bills/${id}`, body)).data.anchorDay;
  assert.equal(await change({ amount: 8100, nextDue: '2027-02-28', frequency: 'monthly', interval: 1 }), 31);
  assert.equal(await change({ nextDue: '2027-02-27' }), 27);
});

test('a bill taken up again starts from today', async () => {
  const { id } = await addBill({ nextDue: day('2026-01-01'), anchorDay: 1, active: false, remaining: 0 });
  const { data } = await app.api(user, 'PATCH', `/bills/${id}`, { active: true });
  assert.ok(data.nextDue >= inDays(0), data.nextDue);
  assert.equal(data.remaining, null);
});
