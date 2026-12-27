// The sums: overview, forecast, budgets, bills in other currencies, exchange rates, tax.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';

let app;
let user;
let analytics;
let budgets;
let recurring;
let fx;
before(async () => {
  app = await startApp();
  analytics = await import('../src/services/analytics.js');
  budgets = await import('../src/services/budgets.js');
  recurring = await import('../src/services/recurring.js');
  fx = await import('../src/services/fx.js');
});
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const TODAY = '2026-12-15';
const day = ymd => new Date(`${ymd}T00:00:00Z`);
const month = (y, m) => ({ start: day(`${y}-${String(m).padStart(2, '0')}-01`), end: new Date(Date.UTC(y, m, 1)) });
const spend = (merchant, total, date, data = {}) => app.prisma.receipt.create({
  data: { userId: user.id, merchant, total, homeTotal: total, category: 'groceries', date: day(date), ...data },
});
const bill = data => app.prisma.recurring.create({ data: { userId: user.id, merchant: 'Rent', amount: 8000, category: 'home', nextDue: day('2027-01-01'), ...data } });

// ── Overview ─────────────────────────────────────────────────────────────────

test('half a month is compared with the same half of the month before', async () => {
  await spend('Checkers', 300, '2026-12-10');
  await spend('Checkers', 200, '2026-11-15');
  await spend('Checkers', 5000, '2026-11-16');
  const o = await analytics.overview(user, { period: { ...month(2026, 12), kind: 'month' }, today: TODAY });
  assert.deepEqual([o.totals.spent, o.previous.spent, o.previous.partial], [300, 200, true]);
  assert.deepEqual(o.trend.slice(-2).map(t => [t.month, t.spent]), [['2026-11', 5200], ['2026-12', 300]], 'the trend shows whole months');
  assert.equal(o.trend.length, 6);
  assert.deepEqual(o.previousDays, { '2026-11-15': 200, '2026-11-16': 5000 }, 'the chart shows all of last month');

  const past = await analytics.overview(user, { period: { ...month(2026, 11), kind: 'month' }, today: TODAY });
  assert.deepEqual([past.totals.spent, past.previous.partial, past.forecast, past.left], [5200, false, null, null]);
});

test('previous periods', () => {
  const range = (kind, start, end, today = TODAY) => {
    const p = analytics.previousPeriod({ start: day(start), end: day(end) }, kind, today);
    return [p.start.toISOString().slice(0, 10), p.end.toISOString().slice(0, 10)];
  };
  assert.deepEqual(range('month', '2026-03-01', '2026-04-01', '2026-03-31'), ['2026-02-01', '2026-03-01'], 'February has no 31st');
  assert.deepEqual(range('year', '2026-01-01', '2027-01-01'), ['2025-01-01', '2025-12-16']);
  assert.deepEqual(range('taxyear', '2026-03-01', '2027-03-01'), ['2025-03-01', '2025-12-16']);
  assert.deepEqual(range('week', '2026-12-14', '2026-12-21'), ['2026-12-07', '2026-12-09'], 'a week of two days so far');
  assert.deepEqual(range('week', '2026-12-07', '2026-12-14'), ['2026-11-30', '2026-12-07']);
  assert.deepEqual(range('day', '2026-12-15', '2026-12-16'), ['2026-12-14', '2026-12-15']);
  assert.deepEqual(range('custom', '2026-12-01', '2026-12-11'), ['2026-11-21', '2026-12-01']);
});

test('refunds lower the total and income is kept apart', async () => {
  await spend('Takealot', 500, '2026-12-02');
  await spend('Takealot', -200, '2026-12-05');
  await spend('Acme', 20000, '2026-12-01', { type: 'income', category: 'salary' });
  const o = await analytics.overview(user, { period: { ...month(2026, 12), kind: 'month' }, today: TODAY });
  assert.deepEqual([o.totals.spent, o.totals.income, o.totals.net], [300, 20000, 19700]);
  assert.deepEqual(o.byMerchant.map(m => [m.label, m.total, m.count]), [['Takealot', 300, 2]]);
});

test('the forecast: spent, bills to come and the everyday pace', async () => {
  await spend('Landlord', 8000, '2026-12-01', { category: 'home' });
  for (const d of ['02', '04', '08', '12']) await spend('Checkers', 150, `2026-12-${d}`);
  await bill({ merchant: 'Internet', amount: 700, category: 'utilities', nextDue: day('2026-12-20') });
  const o = await analytics.overview(user, { period: { ...month(2026, 12), kind: 'month' }, today: TODAY });
  // 600 in 15 days is 40 a day, for the 16 days that are left.
  assert.deepEqual([o.forecast.spent, o.forecast.comingBills, o.forecast.perDay, o.forecast.daysLeft, o.forecast.projected], [8600, 700, 40, 16, 8600 + 700 + 640]);
});

test('left to spend counts bills, income still to come and savings', async () => {
  await app.prisma.user.update({ where: { id: user.id }, data: { monthlyIncome: 20000 } });
  user.monthlyIncome = 20000;
  await spend('Checkers', 1000, '2026-12-02');
  await bill({ merchant: 'Insurance', amount: 900, nextDue: day('2026-12-28') });
  const goal = await app.prisma.goal.create({ data: { userId: user.id, name: 'Car', target: 6000, deadline: day('2027-06-30') } });
  let left = await analytics.leftToSpend(user, TODAY);
  assert.deepEqual([left.expected, left.spent, left.comingBills, left.forGoals, left.left, left.daysLeft], [20000, 1000, 900, 1000, 17100, 17]);
  assert.equal(left.perDay, 1005.88);

  // Money put into the goal this month is the same money that was set aside for it.
  const inDecember = new Date('2026-12-10T10:00:00Z');
  await app.prisma.goal.update({ where: { id: goal.id }, data: { saved: 400, entries: { create: { amount: 400, createdAt: inDecember } } } });
  left = await analytics.leftToSpend(user, TODAY);
  assert.deepEqual([left.forGoals, left.left], [1000, 17100]);
  await app.prisma.goal.update({ where: { id: goal.id }, data: { saved: 2500, entries: { create: { amount: 2100, createdAt: inDecember } } } });
  assert.equal((await analytics.leftToSpend(user, TODAY)).forGoals, 2500, 'more than planned counts in full');
});

test("a salary that nobody confirmed last month does not come in twice, and an invoice can still come", async () => {
  const expected = async () => (await analytics.leftToSpend(user, TODAY)).expected;
  await spend('Mom', 500, '2026-12-03', { type: 'income', category: 'gifts' });
  const { id } = await bill({ merchant: 'Salary', type: 'income', category: 'salary', amount: 25000, nextDue: day('2026-11-25'), anchorDay: 25 });
  assert.equal(await expected(), 25500, "only this month's");
  await bill({ merchant: 'Acme', type: 'income', category: 'other-income', amount: 4500, nextDue: day('2026-11-20'), anchorDay: 20, remaining: 1 });
  assert.equal(await expected(), 30000);
  await app.prisma.recurring.update({ where: { id }, data: { nextDue: day('2026-11-01'), anchorDay: 1 } });
  assert.equal(await expected(), 30000, 'that of the 1st of this month was not confirmed either, and is not the one of last month');
});

test('observations about the month', async () => {
  for (const m of ['09', '10', '11']) await spend('Vida', 200, `2026-${m}-05`, { category: 'dining' });
  for (const d of ['01', '03', '05', '07', '09']) await spend('Vida', 160, `2026-12-${d}`, { category: 'dining' });
  await bill({ merchant: 'Netflix', amount: 200, category: 'subscriptions' });
  await bill({ merchant: 'Prime', amount: 1200, category: 'subscriptions', frequency: 'yearly' });
  const texts = (await analytics.insights(user, { today: TODAY })).map(n => n.text).join('\n');
  assert.match(texts, /R 600 above your usual/);
  assert.match(texts, /Vida 5 times, R 160 on average/);
  assert.match(texts, /2 subscriptions add up to R 3,600 a year/);
  assert.match(texts, /10 days without spending/);
});

// ── Budgets ──────────────────────────────────────────────────────────────────

test('unused budget moves on when asked to', async () => {
  await app.prisma.budget.create({ data: { userId: user.id, category: 'groceries', amount: 1000, rollover: true, createdAt: day('2026-10-20') } });
  await spend('Checkers', 700, '2026-10-05');
  await spend('Checkers', 1100, '2026-11-05');
  await spend('Checkers', 600, '2026-12-05');
  const [b] = await budgets.budgetStatus(user, TODAY);
  assert.deepEqual([b.carried, b.limit, b.spent, b.remaining, b.percent, b.daysLeft], [200, 1200, 600, 600, 50, 17]);
});

test('a budget set halfway a month is not to blame for what was spent before', async () => {
  const data = { userId: user.id, category: 'groceries', amount: 1000, rollover: true };
  await spend('Checkers', 5000, '2026-11-05');
  const { id } = await app.prisma.budget.create({ data: { ...data, carryFrom: '2026-11-20' } });
  assert.equal((await budgets.budgetStatus(user, TODAY))[0].carried, 0);
  await app.prisma.budget.update({ where: { id }, data: { carryFrom: '2026-11-01' } });
  assert.equal((await budgets.budgetStatus(user, TODAY))[0].carried, -4000, 'a whole month does count');
});

test('changing a budget leaves the months before alone', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${TODAY}T10:00:00Z`) });
  await app.prisma.budget.create({ data: { userId: user.id, category: 'groceries', amount: 1000, rollover: true, carryFrom: '2026-10-01' } });
  await spend('Checkers', 700, '2026-10-05');
  await spend('Checkers', 900, '2026-11-05');
  const carried = async () => (await budgets.budgetStatus(user, TODAY)).map(b => [b.amount, b.carried, b.limit])[0];
  assert.deepEqual(await carried(), [1000, 400, 1400]);
  const { earlier } = await budgets.setBudget(user, { category: 'groceries', amount: 3000 });
  assert.deepEqual(await carried(), [3000, 400, 3400], 'not 4,400: October and November had 1,000');
  await budgets.setBudget(user, { category: 'groceries', amount: 2000 });
  assert.deepEqual(await carried(), [2000, 400, 2400], 'twice in one month');
  assert.deepEqual((await budgets.budgetStatus(user, '2027-01-10')).map(b => b.carried), [2400], 'and December counts with its own amount');
  await budgets.setBudget(user, { ...earlier, shared: false, carry: { carryFrom: earlier.carryFrom, carried: earlier.carried } });
  assert.deepEqual(await carried(), [1000, 400, 1400], 'undo');
  // Switched off and on again starts afresh.
  await budgets.setBudget(user, { category: 'groceries', amount: 1000, rollover: false });
  await budgets.setBudget(user, { category: 'groceries', amount: 1000, rollover: true });
  assert.deepEqual(await carried(), [1000, 0, 1000]);
});

// ── Goals ────────────────────────────────────────────────────────────────────

test('deposits at the same moment all count, and nothing goes below zero', async () => {
  const goals = await import('../src/services/goals.js');
  const { id } = await goals.createGoal(user, { name: 'Car', target: 1000 });
  await Promise.all(Array.from({ length: 10 }, () => goals.contribute(user, id, 100.1)));
  const goal = await app.prisma.goal.findUnique({ where: { id }, include: { entries: true } });
  assert.deepEqual([goal.saved, goal.entries.length, Boolean(goal.completedAt)], [1001, 10, true]);
  await assert.rejects(goals.contribute(user, id, -2000), /not that much/);
  assert.equal(await app.prisma.goalEntry.count(), 10);
  assert.equal((await goals.contribute(user, id, -1)).completedAt instanceof Date, true, 'still 1,000');
  assert.equal((await goals.contribute(user, id, -0.01)).completedAt, null);
  assert.equal((await goals.createGoal(user, { name: 'car', target: 900 })).completedAt instanceof Date, true, 'a lower target is reached already');
  assert.equal((await goals.createGoal(user, { name: 'car', target: 5000 })).completedAt, null);
});

test('a deposit just after midnight on the 1st belongs to the new month', async () => {
  await app.prisma.user.update({ where: { id: user.id }, data: { monthlyIncome: 1000 } });
  user.monthlyIncome = 1000;
  const goal = await app.prisma.goal.create({ data: { userId: user.id, name: 'Car', target: 6000, saved: 300 } });
  const save = createdAt => app.prisma.goalEntry.create({ data: { goalId: goal.id, amount: 100, createdAt } });
  await save(new Date('2026-11-30T21:59:00Z')); // 23:59 in South Africa
  await save(new Date('2026-11-30T22:30:00Z')); // 00:30 on 1 December
  assert.equal((await analytics.leftToSpend(user, TODAY)).forGoals, 100);
});

// ── Household ────────────────────────────────────────────────────────────────

test('in a household, "on track" compares like with like', async () => {
  const today = new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
  const home = await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'ABCDEFGH', ownerId: user.id } });
  const partner = await app.user({ name: 'Thandi', householdId: home.id });
  user = await app.prisma.user.update({ where: { id: user.id }, data: { householdId: home.id, monthlyIncome: 10000 } });
  await spend('Hotel', 3000, today, { category: 'home', householdId: home.id });
  await spend('Gift', 500, today, { category: 'home' }); // private
  await spend('Kitchen', 90000, today, { category: 'home', householdId: home.id, userId: partner.id });
  const say = async text => (await app.say(user, text))[0].text;
  assert.match(await say('am i on track'), /Yes\.\* You are heading for about R 3,500 by month end, R 6,500 under your income/);
  const overview = async view => (await app.api(user, 'GET', `/overview?view=${view}`)).data.forecast?.projected ?? null;
  assert.deepEqual([await overview('all'), await overview('me')], [null, 3500], 'the bills of the others are not known');
  assert.match(await say('household'), /this month: R 93,000\.00[\s\S]*\(you\): R 3,000\.00/, 'without what is private');
  await say('budget total 100000');
  assert.match(await say('am i on track'), /Together you are heading for about R 93,000 by month end, R 7,000 under your budget/);
});

// ── Refunds and shares ───────────────────────────────────────────────────────

test('VAT on a refund is taken off again', async () => {
  const { createEntry, updateEntry } = await import('../src/services/expenses.js');
  const { entry } = await createEntry(user, { merchant: 'Makro', amount: -115, tax: 15, subtotal: 100, isBusiness: true });
  assert.deepEqual([entry.total, entry.tax, entry.subtotal], [-115, -15, -100]);
  const { entry: bought } = await updateEntry(user, entry.id, { total: 230 });
  assert.deepEqual([bought.total, bought.tax, bought.subtotal], [230, 15, 100]);
  assert.equal((await updateEntry(user, entry.id, { total: -230, tax: 30 })).entry.tax, -30);
});

test('shares follow when the amount of a split expense is corrected', async () => {
  const say = async text => (await app.say(user, text)).map(m => m.text).join('\n');
  await say('dinner 300 split with Sam and Thandi');
  assert.match(await say('it was 360'), /Sam and Thandi each owe you \*R 120\.00\* now/);
  assert.match(await say('undo'), /Changed back/);
  assert.deepEqual((await app.prisma.debt.findMany()).map(d => d.amount), [100, 100]);
});

// ── Changing the main currency ───────────────────────────────────────────────

test('another main currency converts everything, and never counts francs as rand', async () => {
  const { changeCurrency } = await import('../src/services/expenses.js');
  Object.assign(user, await app.prisma.user.update({ where: { id: user.id }, data: { monthlyIncome: 18000 } }));
  await spend('Checkers', 180, '2026-12-01');
  await spend('AWS', 10, '2026-12-01', { currency: 'USD', fxRate: 18, homeTotal: 180 });
  await spend('Hotel', 20, '2026-12-01', { currency: 'XXX', homeTotal: 0 });
  await bill({ merchant: 'Rent', amount: 9000, nextDue: day('2026-12-20') });
  await app.prisma.budget.create({ data: { userId: user.id, category: 'groceries', amount: 1800, carried: 36 } });
  const goal = await app.prisma.goal.create({ data: { userId: user.id, name: 'Car', target: 36000, saved: 1800, entries: { create: { amount: 1800 } } } });
  await app.prisma.debt.create({ data: { userId: user.id, person: 'Sam', amount: -90 } });
  user = await changeCurrency(user, 'usd');
  assert.deepEqual([user.currency, user.monthlyIncome], ['USD', 1000]);
  const entries = await app.prisma.receipt.findMany({ orderBy: { merchant: 'asc' } });
  assert.deepEqual(entries.map(e => [e.merchant, e.homeTotal, e.reviewReasons]), [['AWS', 10, []], ['Checkers', 10, []], ['Hotel', 0, ['no-rate']]]);
  const row = await app.prisma.goal.findUnique({ where: { id: goal.id }, include: { entries: true } });
  assert.deepEqual([row.target, row.saved, row.entries[0].amount], [2000, 100, 100]);
  assert.deepEqual([(await app.prisma.budget.findFirst()).amount, (await app.prisma.budget.findFirst()).carried, (await app.prisma.debt.findFirst()).amount], [100, 2, -5]);
  const [rent] = await recurring.listRecurring(user);
  assert.deepEqual([rent.amount, rent.currency, rent.homeAmount], [9000, 'ZAR', 500], 'bills keep their own currency');
  await assert.rejects(changeCurrency(user, 'QQQ'), /exchange rates/);
});

// ── Bills in other currencies ────────────────────────────────────────────────

test('a bill in dollars is added up in rand', async () => {
  await bill({ merchant: 'Claude', amount: 20, currency: 'USD', category: 'subscriptions', nextDue: day('2026-12-20') });
  await bill({ merchant: 'Showmax', amount: 100, category: 'subscriptions', nextDue: day('2026-12-21') });
  const [first] = await recurring.listRecurring(user);
  assert.deepEqual([first.amount, first.homeAmount, recurring.monthlyCost(first)], [20, 360, 360]);
  const { left, comingBills } = await analytics.leftToSpend(user, TODAY);
  assert.deepEqual([left, comingBills], [-460, 460]);
  const o = await analytics.overview(user, { period: { ...month(2026, 12), kind: 'month' }, today: TODAY });
  assert.equal(o.forecast.comingBills, 460);
  const { data } = await app.api(user, 'GET', '/bills');
  assert.equal(data.perMonth, 460);
  assert.match((await app.say(user, 'bills'))[0].text, /R 460 a month[\s\S]*\$20\.00/);
  assert.match((await app.say(user, 'stop claude'))[0].text, /saves R 4,320 a year/);
  await app.say(user, 'undo');
  assert.equal((await recurring.listRecurring(user)).length, 2);
});

test('due dates keep the 31st, and instalments run out', async () => {
  const b = await bill({ nextDue: day('2027-01-31'), anchorDay: 31, remaining: 3 });
  assert.deepEqual(recurring.dueBetween([b], '2027-01-01', '2028-01-01').map(d => d.date), ['2027-01-31', '2027-02-28', '2027-03-31']);
  const late = await bill({ merchant: 'Gym', nextDue: day('2026-11-05'), anchorDay: 5 });
  assert.deepEqual(recurring.dueBetween([late], TODAY, '2027-01-01').map(d => [d.date, d.overdue]), [['2026-11-05', true]]);
});

// ── Exchange rates ───────────────────────────────────────────────────────────

test('rates: asked once a day, with a backup source', async () => {
  assert.equal(await fx.getRate('ZAR', 'ZAR', TODAY), 1);
  assert.equal(await fx.getRate('NAD', 'ZAR', TODAY), 1, 'pegged to the rand');
  assert.equal(await fx.getRate('USD', 'ZAR', TODAY), 18);
  app.state.rates.USD = 99;
  assert.equal(await fx.getRate('USD', 'ZAR', TODAY), 18, 'remembered');
  assert.equal(await fx.getRate('USD', 'ZAR', '2026-12-14'), 99);
  app.state.rates.USD = 18;
  app.state.fallbackRates = { bwp: { zar: 1.35 } };
  assert.equal(await fx.getRate('BWP', 'ZAR', TODAY), 1.35, 'from the second source');
  assert.equal(await fx.getRate('XXX', 'ZAR', TODAY), null);
});

test('looking ahead uses the last known rate instead of waiting for a new one', async () => {
  const ago = n => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  await app.prisma.fxRate.create({ data: { date: ago(3), base: 'USD', quote: 'ZAR', rate: 17 } });
  assert.equal(await fx.recentRate('USD', 'ZAR'), 17);
  await app.prisma.fxRate.create({ data: { date: ago(90), base: 'XXX', quote: 'ZAR', rate: 5 } });
  assert.equal(await fx.recentRate('XXX', 'ZAR'), 5, 'an old rate is better than none');
  assert.equal(await fx.recentRate('YYY', 'ZAR'), null);
});

// ── Tax year ─────────────────────────────────────────────────────────────────

test('the tax year adds up business, other deductions and travel', async () => {
  const { taxYearOverview } = await import('../src/services/tax.js');
  await spend('Makro', 1150, '2026-03-01', { isBusiness: true, tax: 150 });
  await spend('Dell', 11500, '2026-12-01', { isBusiness: true, tax: 1500, imageUrl: 'x.jpg' });
  await spend('Amazon', 100, '2026-12-01', { isBusiness: true, tax: 10, currency: 'USD', fxRate: 18, homeTotal: 1800, imageUrl: 'x.jpg' });
  await spend('Dis-Chem', 400, '2027-02-28', { taxCategory: 'medical' });
  await spend('Makro', 999, '2027-03-01', { isBusiness: true });
  await spend('Checkers', 50, '2026-12-01');
  await app.prisma.trip.createMany({ data: [
    { userId: user.id, date: day('2026-12-02'), km: 100, isBusiness: true }, { userId: user.id, date: day('2026-12-03'), km: 40, isBusiness: false },
  ] });
  const year = await taxYearOverview(user, 2027);
  assert.deepEqual(year.business, { total: 14450, count: 3, paidBack: 0, vat: 1830 });
  assert.deepEqual(year.others.map(o => [o.key, o.total]), [['medical', 400]]);
  assert.deepEqual([year.travel.km, year.travel.value, year.travel.isRateMissing, year.withoutSlip, year.withoutInvoice], [100, 495, false, 2, 1]);
  // A year without a rate says so.
  await app.prisma.trip.create({ data: { userId: user.id, date: day('2035-06-01'), km: 10, isBusiness: true } });
  const later = await taxYearOverview(user, 2036);
  assert.deepEqual([later.travel.value > 0, later.travel.isRateMissing], [true, true]);

  // The same entries can be listed.
  const list = async query => (await app.api(user, 'GET', `/receipts?taxyear=2027&sort=oldest&${query}`)).data.entries.map(e => e.merchant);
  assert.deepEqual(await list('invoice=false'), ['Dell']);
  assert.deepEqual(await list('taxCategory=medical'), ['Dis-Chem']);
  assert.deepEqual(await list('taxCategory=any'), ['Dis-Chem']);
  assert.deepEqual(await list('slip=true'), ['Dell', 'Amazon']);
  assert.deepEqual(await list('slip=false&business=true'), ['Makro']);
});
