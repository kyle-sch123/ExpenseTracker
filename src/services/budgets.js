// Monthly budgets per category or in total, personal or shared by a household.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { addMonths, daysInMonth, fromYmd, monthRange, toYmd, todayIn } from '../utils/dates.js';
import { inTurn } from '../utils/turns.js';
import { categoryEmoji, categoryLabel, isIncomeCategory } from '../config/categories.js';
import { customCategories, isValidCategory } from './categories.js';

const THRESHOLDS = [100, 80]; // percent, highest first
const MAX_ROLLOVER_MONTHS = 12;

const ownedBy = user => ({ OR: [{ userId: user.id }, ...(user.householdId ? [{ householdId: user.householdId }] : [])] });
/** Someone's budgets, with those of their household. */
export const ownBudgets = user => prisma.budget.findMany({ where: ownedBy(user) });
const monthStart = ymd => `${ymd.slice(0, 7)}-01`;
/** The day from which unused money moves on. */
const carryStart = budget => budget.carryFrom || toYmd(budget.createdAt);

export function budgetName(category) {
  return category === 'total' ? 'Total spending' : categoryLabel(category);
}

/**
 * Create or change a budget. In a household it is shared unless told otherwise.
 * @param {Object} [input.carry] - { carryFrom, carried }, to put an earlier budget back
 * @returns {Promise<Object>} the budget; `earlier` is how it was before
 */
export const setBudget = inTurn(async (user, { category, amount, rollover, shared = Boolean(user.householdId), carry }) => {
  const value = round2(Number(amount));
  if (!(value > 0) || value >= 100_000_000) throw new UserError('Please enter a budget amount above zero.');
  if (category !== 'total' && (isIncomeCategory(category) || !(await isValidCategory(user.id, category)))) {
    throw new UserError('Please choose a spending category for the budget.');
  }
  const owner = shared && user.householdId ? { householdId: user.householdId } : { userId: user.id };
  const where = owner.householdId
    ? { householdId_category: { ...owner, category } }
    : { userId_category: { ...owner, category } };
  const today = todayIn(user.timezone);
  const earlier = await prisma.budget.findUnique({ where });
  const data = { amount: value, rollover: rollover === undefined ? Boolean(earlier?.rollover) : Boolean(rollover) };
  if (carry) Object.assign(data, carry);
  else if (data.rollover && !earlier?.rollover) Object.assign(data, { carryFrom: today, carried: 0 });
  else if (data.rollover && value !== earlier.amount && carryStart(earlier) < monthStart(today)) {
    // Earlier months keep the amount they had.
    const now = (await budgetStatus(user, today)).find(b => b.id === earlier.id);
    Object.assign(data, { carryFrom: monthStart(today), carried: now.carried });
  }
  const saved = await prisma.budget.upsert({ where, update: data, create: { ...owner, category, ...data } });
  return { ...saved, earlier };
});

/** @returns {Promise<Object>} the budget, as it was */
export const removeBudget = inTurn(async (user, id) => {
  const budget = await prisma.budget.findFirst({ where: { id: String(id), ...ownedBy(user) } });
  if (!budget) throw new UserError('That budget was not found.', { status: 404, code: 'NOT_FOUND' });
  return prisma.budget.delete({ where: { id: budget.id } });
});

/** Spending per month and category, for the budgets' owner. */
async function spendingByMonth(budget, startYmd, end) {
  const entries = await prisma.receipt.findMany({
    where: {
      ...(budget.householdId ? { householdId: budget.householdId } : { userId: budget.userId }),
      type: 'expense',
      date: { gte: fromYmd(startYmd), lt: end },
    },
    select: { date: true, category: true, homeTotal: true, paidBack: true, paidBackHome: true },
  });
  const totals = new Map();
  for (const e of entries) {
    const month = toYmd(e.date).slice(0, 7);
    // What a housemate pays back is still spent by the household.
    const cost = e.homeTotal - e.paidBack - (budget.householdId ? 0 : e.paidBackHome);
    for (const category of [e.category, 'total']) {
      const key = `${month}|${category}`;
      totals.set(key, (totals.get(key) || 0) + cost);
    }
  }
  return (month, category) => totals.get(`${month}|${category}`) || 0;
}

/** What was left (or overspent) in the months before. */
function carriedInto(budget, spentIn, month) {
  if (!budget.rollover) return 0;
  const now = `${month}-01`;
  const start = carryStart(budget);
  const oldest = addMonths(now, -MAX_ROLLOVER_MONTHS);
  let carried = start >= oldest && monthStart(start) <= now ? budget.carried : 0;
  for (let past = monthStart(start > oldest ? start : oldest); past < now; past = addMonths(past, 1)) {
    const left = budget.amount - spentIn(past.slice(0, 7), budget.category);
    // A budget set halfway a month is not to blame for what was spent before.
    carried += past < start ? Math.max(0, left) : left;
  }
  return carried;
}

function status(budget, spentIn, month, today) {
  const [year, m] = month.split('-').map(Number);
  const carried = carriedInto(budget, spentIn, month);
  const spent = round2(spentIn(month, budget.category));
  const limit = round2(budget.amount + carried);
  const remaining = round2(limit - spent);
  const days = daysInMonth(year, m);
  const current = today.slice(0, 7) === month;
  const daysLeft = current ? days - Number(today.slice(8)) + 1 : (month > today.slice(0, 7) ? days : 0);
  const elapsed = days - daysLeft + (current ? 1 : 0);
  return {
    id: budget.id,
    category: budget.category,
    label: budgetName(budget.category),
    shared: Boolean(budget.householdId),
    rollover: budget.rollover,
    amount: budget.amount,
    carried: round2(carried),
    carries: budget.rollover && `${month}-01` >= monthStart(carryStart(budget)), // what is left of this month moves on
    limit,
    spent,
    remaining,
    percent: limit > 0 ? Math.round(spent / limit * 100) : (spent > 0 ? 999 : 0),
    daysLeft,
    perDay: daysLeft > 0 && remaining > 0 ? round2(remaining / daysLeft) : 0,
    // Spending evenly through the month would have used this much by now.
    expected: round2(limit * elapsed / days),
  };
}

/**
 * Where every budget stands in a month ("YYYY-MM"). The total comes first.
 * @param {Object[]} [budgets] - only these, from ownBudgets()
 */
export async function budgetStatus(user, today, month = today.slice(0, 7), budgets = null) {
  budgets ||= await ownBudgets(user);
  if (!budgets.length) return [];
  const [year, m] = month.split('-').map(Number);
  const { end } = monthRange(year, m);
  const from = budgets.some(b => b.rollover) ? addMonths(`${month}-01`, -MAX_ROLLOVER_MONTHS) : `${month}-01`;
  const ownerOf = b => b.householdId || b.userId;
  const owners = [...new Map(budgets.map(b => [ownerOf(b), b]))]; // someone and their household
  const spending = new Map(await Promise.all(owners.map(async ([owner, b]) => [owner, await spendingByMonth(b, from, end)])));
  return budgets.map(b => status(b, spending.get(ownerOf(b)), month, today))
    .sort((a, b) => (b.category === 'total') - (a.category === 'total') || b.percent - a.percent);
}

/** "🟠 Groceries: 85% used, R 450 left for 5 days (R 90 a day)" */
export function describeBudget(b, currency, custom = []) {
  const money = n => formatMoney(n, currency, { decimals: 0 });
  const light = b.percent >= 100 ? '🔴' : b.percent >= 80 ? '🟠' : '🟢';
  const emoji = b.category === 'total' ? '💰' : categoryEmoji(b.category, custom);
  const name = `${emoji} *${b.label}*${b.shared ? ' (shared)' : ''}`;
  if (b.remaining < 0) {
    const [over, spent, limit] = [-b.remaining, b.spent, b.limit].map(n => formatMoney(n, currency, { decimals: b.remaining > -1 ? 2 : 0 }));
    return `${light} ${name}: over budget by ${over} (${spent} of ${limit})`;
  }
  const left = b.daysLeft > 1 ? `, ${money(b.remaining)} left for ${b.daysLeft} days (${money(b.perDay)} a day)` : `, ${money(b.remaining)} left`;
  return `${light} ${name}: ${b.percent}% of ${money(b.limit)} used${left}`;
}

/**
 * Warnings to show after new expenses: one when a budget passes 80%, one when it
 * passes 100%, each once a month. Other household members get theirs queued.
 * @param {Object[]} entries - what was just saved
 * @param {Object[]} [budgets] - from ownBudgets(), when they were looked up already
 */
export async function budgetAlerts(user, entries, today, budgets = null) {
  const month = today.slice(0, 7);
  const spent = entries.filter(e => e.type === 'expense' && toYmd(e.date).slice(0, 7) === month);
  if (!spent.length) return [];
  const affected = (budgets || await ownBudgets(user)).filter(b =>
    spent.some(e => (b.category === 'total' || b.category === e.category) && (!b.householdId || e.householdId)));
  if (!affected.length) return [];
  const keyOf = (b, threshold) => `budget:${b.id}:${month}:${threshold}`;
  const [states, told, custom] = await Promise.all([
    budgetStatus(user, today, month, affected),
    prisma.notice.findMany({
      where: { userId: user.id, dedupeKey: { in: affected.flatMap(b => THRESHOLDS.map(t => keyOf(b, t))) } }, select: { dedupeKey: true },
    }),
    customCategories(user.id),
  ]);
  const alerts = [];
  for (const b of states) {
    // Reaching 100% makes a later "80% used" pointless.
    const keys = THRESHOLDS.filter(t => b.percent >= t).map(t => keyOf(b, t));
    if (!keys.length || told.some(n => n.dedupeKey === keys[0])) continue;
    const text = describeBudget(b, user.currency, custom);
    // The unique key decides who was first, even when two expenses arrive together.
    const mine = await prisma.notice.createManyAndReturn({
      data: keys.map(dedupeKey => ({ userId: user.id, kind: 'budget', dedupeKey, body: text, sentAt: new Date() })),
      skipDuplicates: true, select: { dedupeKey: true },
    });
    if (!mine.some(n => n.dedupeKey === keys[0])) continue;
    alerts.push(text);
    if (b.shared) {
      const others = await prisma.user.findMany({ where: { householdId: user.householdId, NOT: { id: user.id } }, select: { id: true } });
      await prisma.notice.createMany({
        data: others.map(o => ({
          userId: o.id, kind: 'budget', dedupeKey: keys[0], body: text,
          expiresAt: monthRange(...addMonths(monthStart(today), 1).split('-').map(Number)).start,
        })),
        skipDuplicates: true,
      });
    }
  }
  return alerts;
}
