// Bills: which payment counts for which due date, part payments, taking a
// payment back, and payments found in a bank statement.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { dueBetween, matchBill, monthlyCost, planPayment, rhythm, shiftDue, takeBack } = await import('../src/services/recurring.js');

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
  ['a part after a due date that nobody logged: that date is open again', { nextDue: day('2027-02-01') }, 4000, '2027-01-08', { nextDue: '2027-01-01', paidSoFar: 4000, lastPaidAt: null, part: { paid: 4000, toGo: 4000 } }],
  ['a part after a due date that was paid: towards the next one', { nextDue: day('2027-02-01'), lastPaidAt: day('2026-12-28') }, 4000, '2027-01-08', { nextDue: '2027-02-01', paidSoFar: 4000 }, { isPart: true }],
  ['twice in a month', { nextDue: day('2027-02-01'), lastPaidAt: day('2026-12-28') }, 8000, '2027-01-05', { nextDue: '2027-02-01', isExtra: true }],
  ['the month before the first due date', {}, 8000, '2026-12-01', { nextDue: '2027-01-01', isExtra: false, lastPaidAt: '2026-12-01' }],
  ['long before the first due date', {}, 9000, '2026-08-01', { nextDue: '2027-01-01', amount: 8000, lastPaidAt: null }],
  ['a refund', {}, -500, '2027-01-01', { nextDue: '2027-01-01', amount: 8000, paidSoFar: 0 }],
  ['an instalment', { remaining: 3 }, 8000, '2027-01-01', { nextDue: '2027-02-01', remaining: 2, active: true }],
  ['the last instalment', { remaining: 1 }, 8000, '2027-01-01', { remaining: 0, active: false, finished: true }],
  ['what is paid once, weeks early', { remaining: 1, nextDue: day('2027-03-03') }, 8000, '2027-01-01', { remaining: 0, active: false, finished: true, wasOnce: true }],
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

// A television of R 1,000 in three payments: 333.33, 333.33 and then what is left.
const TV = { merchant: 'Tv', category: 'shopping', amount: 333.33, planLeft: 1000, remaining: 3, createdAt: day('2026-12-26') };
const LAST = { planLeft: 333.34, remaining: 1, lastPaidAt: day('2027-02-01'), nextDue: day('2027-03-01') };
const PLANS = [
  ['an instalment', {}, 333.33, '2027-01-01', { planLeft: 666.67, remaining: 2, nextDue: '2027-02-01', amount: 333.33, finished: false, tooMuch: 0 }],
  ['the last one is what is left', LAST, 333.34, '2027-03-01', { planLeft: 0, remaining: 0, active: false, finished: true, tooMuch: 0 }],
  ['a cent less than what is left', LAST, 333.33, '2027-03-01', { planLeft: 0, remaining: 0, active: false, finished: true }],
  ['the last one weeks early', LAST, 333.33, '2027-02-01', { remaining: 0, active: false, finished: true }],
  ['two at once', {}, 666.66, '2027-01-01', { planLeft: 333.34, remaining: 1, nextDue: '2027-03-01' }],
  ['a bit more: the last one gets smaller', {}, 400, '2027-01-01', { planLeft: 600, remaining: 2, nextDue: '2027-02-01', amount: 333.33 }],
  ['a part', {}, 100, '2027-01-01', { planLeft: 900, paidSoFar: 100, remaining: 3, nextDue: '2027-01-01', part: { paid: 100, toGo: 233.33 } }],
  ['the rest of a part', { planLeft: 900, paidSoFar: 100 }, 233.33, '2027-01-10', { planLeft: 666.67, paidSoFar: 0, remaining: 2, nextDue: '2027-02-01' }],
  ['less, and they say that is it', {}, 300, '2027-01-01', { planLeft: 700, paidSoFar: 0, remaining: 2, nextDue: '2027-02-01' }, { isPart: false }],
  ['all of it', {}, 1000, '2027-01-01', { planLeft: 0, remaining: 0, active: false, finished: true, tooMuch: 0 }],
  ['more than all of it', {}, 1100, '2027-01-01', { planLeft: 0, remaining: 0, finished: true, tooMuch: 100 }],
  ['a refund', {}, -333.33, '2027-01-01', { planLeft: 1000, remaining: 3, nextDue: '2027-01-01' }],
  ['something of long before the plan', {}, 333.33, '2026-08-01', { planLeft: 1000, remaining: 3, nextDue: '2027-01-01' }],
];

for (const [what, bill, total, date, expected, said] of PLANS) {
  test(`a plan with a fixed price: ${what}`, () => {
    const after = pay({ ...TV, ...bill }, total, date, said);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(key === 'nextDue' ? ymd(after[key]) : after[key], value, key);
  });
}

test('what is still due of a plan adds up to its price', () => {
  const due = bill => dueBetween([{ ...RENT, ...TV, homeAmount: 333.33, ...bill }], '2027-01-01', '2028-01-01').map(d => [d.date, d.amount]);
  assert.deepEqual(due({}), [['2027-01-01', 333.33], ['2027-02-01', 333.33], ['2027-03-01', 333.34]]);
  assert.deepEqual(due({ planLeft: 600, remaining: 2, nextDue: day('2027-02-01') }), [['2027-02-01', 333.33], ['2027-03-01', 266.67]]);
  assert.deepEqual(due({ planLeft: 900, paidSoFar: 100 }), [['2027-01-01', 233.33], ['2027-02-01', 333.33], ['2027-03-01', 333.34]]);
});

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
    // Some are paid off: then all that was paid comes off one price.
    start.planLeft = start.remaining > 1 && pick([true, false]) ? 8000 * start.remaining - start.paidSoFar + pick([0, 0.01, 1500]) : null;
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
  // A fair part of what has a name of its own. Nobody pays half of Netflix.
  assert.equal(find('Rent', RENT.amount / 2, '2027-01-02'), 'rent');
  assert.equal(find('Rent', RENT.amount / 10, '2027-01-02'), undefined, 'too little to be sure');
  assert.equal(find('Rent', RENT.amount / 2, '2026-12-10'), undefined, 'too early');
  assert.equal(find('Rent a car', RENT.amount / 2, '2027-01-02'), undefined, 'something else');
  assert.equal(find('Gym', 45, '2027-01-03'), undefined);
  assert.equal(find('Rent', RENT.amount / 2, '2027-01-02', {}, { fromBank: true }), undefined, 'a bank statement has the exact amount');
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

test('something without a name is no bill on the list', async () => {
  const { knownBill } = await import('../src/bot/entries.js');
  await say('bill rent 8500 monthly');
  assert.equal((await knownBill(user, { merchant: 'Rent' })).amount, 8500);
  assert.equal(await knownBill(user, { merchant: null, note: 'rent' }), null);
});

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

test('a part of a bill, in everyday words', async () => {
  const PAID = /Counts as your Rent bill/;
  for (const [first, open, rest] of [
    ['paid R5000 towards rent', '3,000', 'rent 3000'],
    ['rent 5000', '3,000', 'paid the rest of the rent'],
    ['paid 5000 of the rent', '3,000', 'paid the rest'],
    ['paid half the rent', '4,000', 'paid the other half of the rent'],
    ['rent part payment 2000', '6,000', 'paid the balance of the rent'],
    ['paid a quarter of the rent', '6,000', 'paid rent'],
  ]) {
    await app.prisma.receipt.deleteMany();
    await app.prisma.recurring.deleteMany();
    await addBill();
    assert.match(await say(first), new RegExp(`of your Rent bill so far, \\*R ${open}\\.00\\* to go`), first);
    assert.match(await say(rest), PAID, rest);
    const paid = await app.prisma.receipt.findMany();
    assert.deepEqual([paid.length, paid.reduce((n, e) => n + e.total, 0)], [2, 8000], `${first}, ${rest}`);
    assert.match(await say('paid the rest of the rent'), /already logged Rent/, 'nothing is left of it');
  }
});

test('a payment that must be made once can be paid in parts too', async () => {
  await say('remind me to pay the plumber 850 in 3 days');
  assert.match(await say('paid a deposit of 400 to the plumber'), /R 400\.00 of your Plumber bill so far, \*R 450\.00\* to go/);
  assert.match(await say('paid plumber'), /\*R 450\.00\*[\s\S]*off your list/);
  assert.match(await say('paid half the electricity'), /How much did you pay\? I don't have a bill called \*electricity\*/);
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

// ── Paid once, and paid in parts ─────────────────────────────────────────────

const bills = () => app.prisma.recurring.findMany({ orderBy: { createdAt: 'asc' } });
const tapOn = async (message, title) => (await app.tap(user, message.buttons.find(b => b.title.includes(title)).id)).map(m => m.text).join('\n');

test('"remind me to pay the plumber 850 in 3 days" is one payment, and off the list once paid', async () => {
  const [reply] = await app.say(user, 'remind me to pay the plumber 850 in 3 days');
  assert.match(reply.text, /🔔 \*Plumber\*: R 850\.00 once\nDue: .* I will remind you that morning\./);
  const [plumber] = await bills();
  assert.deepEqual([plumber.remaining, ymd(plumber.nextDue), plumber.category], [1, inDays(3), 'home']);
  assert.match(await say('reminders'), /🔁 \*Bills\*\n\n🏠 \*Plumber\*: R 850\.00 once, due [^,]*\n/, 'no monthly total, and no "1 payment left"');

  assert.match(await say('paid plumber 900'), /✅ Plumber is off your list/);
  assert.deepEqual((await bills()).map(b => [b.active, b.remaining]), [[false, 0]]);
  await say('undo');
  assert.deepEqual((await bills()).map(b => [b.active, b.remaining, b.amount]), [[true, 1, 850]]);
  assert.match(await say('skip plumber'), /Plumber is off your list/);
  assert.match(await say('undo'), /Plumber is back/);
  assert.equal((await bills())[0].active, true);
});

test('once or every month: the other reading is one tap away', async () => {
  const [once] = await app.say(user, 'remind me to pay the gardener 300 tomorrow');
  assert.match(await tapOn(once, 'Every month'), /R 300\.00 monthly\nNext due: tomorrow\. I will remind you the day before/);
  const [monthly] = await app.say(user, 'bill pool 850 tomorrow');
  assert.match(monthly.text, /R 850\.00 monthly/);
  assert.match(await tapOn(monthly, 'Just once'), /R 850\.00 once\nDue: tomorrow/);
  assert.deepEqual((await bills()).map(b => b.remaining), [null, 1]);
});

test('a reminder without an amount or a day asks for it', async () => {
  assert.match(await say('Remind me to pay rent tomorrow at 10'), /How much is \*Rent\*\?/);
  assert.match(await say('8000'), /R 8,000\.00 once\nDue: tomorrow/);
  assert.match(await say('remind me to pay sam 200'), /When must \*Sam\* be paid\?/);
  assert.match(await say('in 2 weeks'), /R 200\.00 once/);
  await say("don't forget the school fees");
  assert.match(await say('2400 every month on the 1st'), /R 2,400\.00 monthly/, 'both answers in one');
  await say('bill gym');
  assert.match(await say('450'), /R 450\.00 monthly/);
  await say('remind me to pay the dentist');
  assert.match(await say('not sure'), /I left it/);
  assert.deepEqual((await bills()).map(b => [b.merchant, b.amount, b.remaining, ymd(b.nextDue)]).slice(0, 2), [['Rent', 8000, 1, inDays(1)], ['Sam', 200, 1, inDays(14)]]);
  assert.equal(await app.prisma.receipt.count(), 0);
});

test('a reminder does not change a bill that is there already', async () => {
  await say('bill rent 8000 on the 1st');
  const [before] = await bills();
  assert.match(await say('remind me to pay rent tomorrow'), /\*Rent\* is on your list already: R 8,000\.00 monthly/);
  assert.match(await say('remind me to pay rent 9000 tomorrow'), /change rent to 9000/);
  assert.deepEqual(await bills(), [before]);
});

// [the message, the bill]
const REMINDERS = [
  ["don't forget the car licence 750 in 3 days", ['Car Licence', 750, 'once', 3]],
  ['I must pay the plumber 850 tomorrow', ['Plumber', 850, 'once', 1]],
  ['reminder: school fees 2400 tomorrow', ['School Fees', 2400, 'once', 1]],
  ['remind me tomorrow to pay sam 200', ['Sam', 200, 'once', 1]],
  ['remind me about the school fees 2400 the day after tomorrow', ['School Fees', 2400, 'once', 2]],
  ['set a reminder for the car service 3200 in two weeks', ['Car Service', 3200, 'once', 14]],
  ['remind us every month to pay the garden service 600', ['Garden Service', 600, 'monthly', 0]],
  ['remind me to pay the cleaner 350 every 2 weeks', ['Cleaner', 350, 'every 2 weeks', 0]],
  ['herinner my om die loodgieter 850 môre te betaal', ['Loodgieter', 850, 'once', 1]],
  ['bill car licence 750 once', ['Car Licence', 750, 'once', 0]],
];
for (const [message, expected] of REMINDERS) {
  test(`reminds: "${message}"`, async () => {
    await say(message);
    assert.deepEqual((await bills()).map(b => [b.merchant, b.amount, rhythm(b), ymd(b.nextDue)]), [[...expected.slice(0, 3), inDays(expected[3])]]);
    assert.equal(await app.prisma.receipt.count(), 0);
  });
}

test('it reminds of payments only, and says so', async () => {
  assert.match(await say('remind me to call mom tomorrow'), /I remind you of what must be paid/);
  assert.match(await say('remind me'), /I remind you of what must be paid/);
  assert.deepEqual(await bills(), []);
});

test('reminders are switched off and on in several ways', async () => {
  assert.match(await say('turn off reminders'), /No more reminders/);
  assert.match(await say('remind me to pay sam 200 tomorrow'), /Your reminders are off: send \*start reminders\*/);
  assert.match(await say('reminders on'), /Reminders are on/);
  assert.match(await say('no more reminders'), /No more reminders/);
  assert.match(await say('start reminders'), /Reminders are on/);
});

test('what is bought in parts is a bill for each part', async () => {
  const text = await say('Bought a laptop for R4,800 in 10x on my credit card');
  assert.match(text, /\*Laptop\*: R 480\.00 monthly[^]*That is R 4,800\.00 in 10 payments, the last one on/);
  assert.match(await say('paid laptop'), /R 480\.00[^]*Counts as your Laptop bill/);
  const [laptop] = await bills();
  assert.deepEqual([laptop.amount, laptop.remaining, laptop.paymentMethod, laptop.category], [480, 9, 'Credit card', 'shopping']);
  assert.equal(await app.prisma.receipt.count(), 1);
});

test('the dashboard: a single payment has no monthly cost, and skipping it is the end of it', async () => {
  const { data: bill } = await app.api(user, 'POST', '/bills', { merchant: 'Plumber', amount: 850, nextDue: inDays(4), remaining: 1 });
  const { data } = await app.api(user, 'GET', '/bills');
  assert.deepEqual([data.perMonth, data.bills[0].perMonth, data.upcoming.map(d => [d.date, d.amount])], [0, 0, [[inDays(4), 850]]]);
  const skipped = (await app.api(user, 'POST', `/bills/${bill.id}/skip`)).data;
  assert.deepEqual([skipped.active, skipped.remaining], [false, 0]);
  assert.equal((await app.api(user, 'POST', '/bills', { merchant: 'Plumber', amount: 600, nextDue: inDays(9), remaining: 1 })).status, 201, 'the same name can be used again');
});

test('what is due is still to be paid', async () => {
  assert.match(await say('water bill 450 due 7 january'), /R 450\.00 once/);
  assert.match(await say('the plumber 850 is due in 3 days'), /\*Plumber\*: R 850\.00 once/);
  assert.match(await say('rent 8000 due on the 1st'), /R 8,000\.00 monthly/);
  assert.match(await say('rent is due on the 3rd'), /📅 \*Rent\*: R 8,000\.00 monthly/);
  assert.match(await say('car licence is due in 2 weeks'), /How much is \*Car Licence\*\?/);
  await say('750');
  const [, plumber, rent, licence] = (await bills()).map(b => [b.merchant, b.amount, b.remaining, ymd(b.nextDue)]);
  assert.deepEqual([plumber, rent.slice(0, 3), rent[3].slice(8), licence], [['Plumber', 850, 1, inDays(3)], ['Rent', 8000, null], '03', ['Car Licence', 750, 1, inDays(14)]]);
  assert.equal(await app.prisma.receipt.count(), 0);
});

test('a payment for a day ahead waits on the list, unless it was paid already', async () => {
  const [plan] = await app.say(user, 'dentist 800 tomorrow');
  assert.match(plan.text, /🔔 \*Dentist\*: R 800\.00 once\nDue: tomorrow/);
  assert.equal(await app.prisma.receipt.count(), 0);
  assert.match(await tapOn(plan, 'Already paid'), /\*Dentist\*: \*R 800\.00\*[^]*off your list/);
  assert.deepEqual([await app.prisma.receipt.count(), (await bills())[0].active], [1, false]);
  assert.match(await say('coffee 45, plumber 850 tomorrow'), /Coffee[^]*🔔 \*Plumber\*/);
  assert.equal(await app.prisma.receipt.count(), 2);
  await say('bill rent 8000 on the 1st');
  assert.match(await say('rent 8000 tomorrow'), /\*Rent\* is on your list already/);
  assert.match(await say('salary 25000 tomorrow'), /Expected: tomorrow/);
  assert.match(await say('how much do I still have to pay this month?'), /Money coming in/);
});

// ── Everyday words about a bill ──────────────────────────────────────────────

const paidOut = async () => (await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } })).map(e => e.total);
/** A bill that was added after its day of this month: the next one is three weeks away. */
const lateBill = data => addBill({ nextDue: day(inDays(23)), anchorDay: Number(inDays(23).slice(8)), ...data });

test('a bill that was added after its day is paid in parts without losing or doubling any', async () => {
  for (const [first, rest] of [['paid half the rent', 'paid the other half of the rent'], ['paid 5000 of the rent', 'paid the rest of the rent'], ['paid 3000 towards the rent', 'paid the rest']]) {
    await app.prisma.receipt.deleteMany();
    await app.prisma.recurring.deleteMany();
    await lateBill();
    assert.match(await say(first), /of your Rent bill so far, \*R [345],000\.00\* to go/, first);
    assert.match(await say('bills'), /was due .*, R [345],000\.00 still to pay/);
    assert.match(await say(rest), /Counts as your Rent bill/, rest);
    assert.equal((await paidOut()).reduce((n, total) => n + total, 0), 8000, `${first}, ${rest}`);
    assert.deepEqual((await theBill()).slice(0, 3), [inDays(23), 8000, 0]);
    assert.match(await say('paid the rest of the rent'), /already logged Rent/);
  }
  await say('undo');
  assert.deepEqual((await theBill()).slice(1, 3), [8000, 3000], 'the second part is taken back');
  assert.ok((await theBill())[0] < inDays(0), 'and the day that went by is open again');
  await app.prisma.receipt.deleteMany();
  await app.prisma.recurring.deleteMany();
  await lateBill();
  await app.talk(user, [['coffee 45', 'Coffee'], ['paid half the rent with my card', /Card[^]*to go/], ['undo', 'Removed']]);
  assert.deepEqual(await theBill(), [inDays(23), 8000, 0, null, null], 'undo of the only part puts the bill back');
});

test('a bill that is said together with its payment is saved as both, and undo takes back both', async () => {
  for (const [message, total, anchor] of [
    ['rent 8500 monthly, paid today', 8500], ['paid rent 8500, its monthly', 8500], ["just paid gym 450, it's monthly", 450],
    ['paid rent 8500 today, every month on the 1st', 8500, 1], ['rent 8500 monthly on the 1st, paid yesterday', 8500, 1],
  ]) {
    assert.match(await say(message), /\*R [\d,]+\.00\*[^]*is now a bill: R [\d,]+\.00 monthly\. Next one: /, message);
    const [bill] = await bills();
    const [entry] = await app.prisma.receipt.findMany();
    assert.deepEqual([entry.total, entry.recurringId, bill.amount, ymd(bill.lastPaidAt), bill.anchorDay], [total, bill.id, total, ymd(entry.date), anchor || Number(ymd(entry.date).slice(8))], message);
    assert.ok(ymd(bill.nextDue) > inDays(10), `${message}: the next one is not due at once`);
    assert.match(await say('undo'), /Removed[^]*no longer tracked/);
    assert.deepEqual([await app.prisma.receipt.count(), (await bills()).length], [0, 0], message);
  }
  await say('netflix 199 monthly paid by card');
  assert.deepEqual([await app.prisma.receipt.count(), (await bills()).length], [0, 1], 'how it is paid does not say that it was');
  await say('paid netflix 199, its monthly');
  assert.deepEqual([await paidOut(), (await bills()).length], [[199], 1], 'a bill that is there is paid, and not made again');
});

test('a bill can have an end: a number of payments, or a day', async () => {
  const until = inDays(70);
  await say(`gym 500 monthly until ${until}`);
  let [bill] = await bills();
  const dates = [ymd(bill.nextDue)];
  for (let next = shiftDue(bill, dates[0]); next <= until; next = shiftDue(bill, next)) dates.push(next);
  assert.deepEqual([bill.remaining, dates.length], [3, 3], dates.join());
  assert.match(await say('bills'), /3 payments left/);
  // The first of them was paid already.
  await say('undo');
  assert.match(await say('paid gym 500 monthly for 6 months'), /\*Gym\*: \*R 500\.00\*[^]*is now a bill[^]*It stops after 5 payments/);
  [bill] = await bills();
  assert.deepEqual([bill.remaining, await paidOut()], [5, [500]]);
  await say('undo');
  assert.match(await say('gym 500 monthly for 6 months'), /Next due: today[^]*It stops after 6 payments/);
  await say('undo');
  // Straight after the expense.
  await say('gym 500');
  assert.match(await say('monthly for 12 months'), /is now a bill[^]*It stops after 11 payments/);
  await say('undo');
  assert.match(await say('weekly on fridays'), /is now a bill: R 500\.00 weekly/);
  [bill] = await bills();
  assert.equal(new Date(bill.nextDue).getUTCDay(), 5);
});

test('more, extra and another add to a bill; in full, paid off and settled pay all that is left', async () => {
  await addBill();
  await app.talk(user, [
    ['paid half the rent', '*R 4,000.00* to go'], ['paid 1000 more on the rent', '*R 3,000.00* to go'], ['another 1000 for the rent', '*R 2,000.00* to go'],
    ['paid 500 extra on the rent', '*R 1,500.00* to go'], ['rent paid in full', /\*R 1,500\.00\*[^]*Counts as your Rent bill/],
  ]);
  assert.deepEqual(await paidOut(), [4000, 1000, 1000, 500, 1500]);
  for (const [words, payments] of [['paid the fridge in full', [6000]], ['paid off the fridge', [6000]], ['settled the fridge', [6000]], ['paid 1500 extra on the fridge', [1500]]]) {
    await app.prisma.receipt.deleteMany();
    await app.prisma.recurring.deleteMany();
    await say('fridge 6000 over 12 months');
    assert.match(await say(words), payments[0] === 6000 ? /last payment for Fridge/ : /R 4,500\.00 is left to pay, in 9 payments/, words);
    assert.deepEqual(await paidOut(), payments, words);
  }
  assert.match(await say('paid off the fridge'), /\*R 4,500\.00\*[^]*last payment/, 'also on the day of another payment');
  assert.match(await say('undo'), /Removed/);
  assert.deepEqual((await bills()).map(b => [b.active, b.remaining, b.planLeft]), [[true, 9, 4500]]);
  assert.doesNotMatch(await say('settled the couch'), /Counts as|last payment/, 'no bill with that name');
});

test('a bill is found by its plain name, and a price is changed in other words', async () => {
  await say('electricity bill 1200 monthly');
  await say('gym membership 450 monthly');
  assert.match(await say('electricity cable 90'), /^(?![^]*Counts as)/, 'something else');
  assert.match(await say('electricity 1350'), /Counts as your Electricity Bill\.[^]*went from R 1,200\.00 to R 1,350\.00/);
  assert.match(await say('gym 450'), /Counts as your Gym Membership bill/);
  assert.match(await say('gym is 480 now'), /\*Gym Membership\* is now R 480\.00 monthly \(was R 450\.00\)/);
  assert.match(await say('electricity 1400 monthly'), /R 1,400\.00 monthly \(was R 1,350\.00 monthly\)/, 'the same bill, and not a second one');
  assert.deepEqual([(await bills()).length, await paidOut()], [2, [90, 1350, 450]]);
});

test('payday in everyday words is the salary on the list, or else asks how much', async () => {
  assert.match(await say('got my salary'), /How much came in\?/);
  assert.match(await say('24500'), /\*Salary\*: \*R 24,500\.00\*/);
  assert.match(await say('i got paid 24500 today'), /\*Salary\*: \*R 24,500\.00\*\n💼 Salary/);
  assert.match(await say('got paid 200 by lerato'), /^(?![^]*Salary)/);
  await app.prisma.receipt.deleteMany();
  app.state.aiRequests.length = 0;
  await say('salary 24000 monthly');
  await say('freelance 5000 monthly');
  for (const words of ['got my salary', 'salary is in', 'salary came in', 'got paid', 'i got paid today', 'received my salary']) {
    assert.match(await say(words), /\*Salary\*: \*R 24,000\.00\*[^]*Counts as your Salary income/, words);
    assert.match(await say(words), /already logged Salary/, `${words}, once more`);
    assert.match(await say('undo'), /Removed/);
  }
  assert.match(await say('i got paid 24500 today'), /R 24,500\.00[^]*went from R 24,000\.00 to R 24,500\.00/);
  assert.match(await say('got paid 24500'), /already logged Salary for today\. Is this another one\? Then send \*salary 24500\*/);
  const [entry] = await app.prisma.receipt.findMany({ include: { recurring: true } });
  assert.deepEqual([entry.type, entry.total, entry.recurring.merchant], ['income', 24500, 'Salary']);
  assert.equal(app.state.aiRequests.length, 0);
});

test('several bills at once, and questions about one, without asking AI', async () => {
  await addBill();
  await addBill({ merchant: 'Gym', amount: 450, category: 'health' });
  await app.talk(user, [
    ['did i pay rent', /\*Rent\*: R 8,000\.00 monthly\nNothing is logged as paid for it yet\.\nNext due: today/], ['when is gym due?', 'Next due: today'],
    ['skip rent and gym', /Skipped:\n• Rent\. Next one: .*\n• Gym\. Next one: /], ['undo', /Rent is back[^]*Gym is back/],
    ['paid all my bills', /Did you pay all of these\? Together: \*R 8,450\.00\*\n🏠 Rent: R 8,000\.00 \(due .*\n.*Gym: R 450\.00/],
    ['[Yes, all 2]', '2 saved: R 8,450.00'], ['undo', 'Removed 2'], ['paid rent and gym', '2 saved: R 8,450.00'], ['paid rent and gym', 'logged as paid already'],
  ], { single: true });
  await app.talk(user, [
    ['have i paid gym', 'Last paid: today'], ['is the rent paid?', 'Last paid: today'],
    ['move gym to the 15th', /📅 \*Gym\*: R 450\.00 monthly\nNext due: /], ['change rent to the 28th', '📅 *Rent*: R 8,000.00 monthly'], ['rent is due on the 27th now', '📅 *Rent*'], ['rent is now on the 28th', '📅 *Rent*'], ['cancelled gym', 'Stopped tracking Gym'],
  ]);
  assert.deepEqual((await bills()).map(b => [b.merchant, b.active, b.anchorDay]), [['Rent', true, 28], ['Gym', false, 15]]);
  assert.equal(app.state.aiRequests.length, 0);
  assert.doesNotMatch(await say('paid rent and the dentist'), /saved|Counts as/, 'one of them is no bill');
  assert.deepEqual(await paidOut(), [8000, 450]);
});

test('"paid" asks which bill, and its name is an answer', async () => {
  const user = await app.user();
  const talk = (...lines) => app.talk(user, lines);
  const paid = async () => (await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } })).map(e => e.merchant);
  await talk(['bill rent 8500 monthly'], ['bill dstv 929 monthly'], ['bill gym 450 monthly'], ['bill netflix 199 monthly']);
  await app.prisma.recurring.updateMany({ where: { merchant: { in: ['Gym', 'Netflix'] } }, data: { nextDue: new Date(Date.now() + 9 * 86_400_000) } });
  // Two are due today.
  await talk(['paid', 'Which did you pay?', 'Rent: R 8,500.00', 'DStv: R 929.00', /^(?![^]*Gym)/], ['not yet', '👍 OK, Rent and DStv stay on your list.'], ['paid'], ['dstv', '*DStv*: *R 929.00*', 'Counts as your DStv bill']);
  await talk(['paid', 'Do you mean this one?', 'Rent'], ['yes', '*Rent*: *R 8,500.00*', 'Counts as your Rent bill'], ['undo']);
  await talk(['paid', 'Do you mean this one?'], ['not yet', '👍 OK, Rent stays on your list.'], ['paid', '*Rent*: *R 8,500.00*', 'Counts as your Rent bill']);
  // Nothing is due now, but it may be paid early.
  await talk(['paid', 'Which bill did you pay?'], ['not yet', '👍 OK'], ['paid'], ['the gym', '*Gym*: *R 450.00*', 'Counts as your Gym bill'], ['not yet', "I didn't get that"]);
  assert.deepEqual(await paid(), ['DStv', 'Rent', 'Gym']);
});

test('"both" is about two bills, and not about three', async () => {
  const user = await app.user();
  await app.talk(user, [['bill rent 8500 monthly'], ['bill dstv 929 monthly'], ['bill gym 450 monthly'], ['paid', 'Which did you pay?'], ['both', /^(?![^]*saved)/], ['paid'], ['all of them', '3 saved: R 9,879.00']]);
});
