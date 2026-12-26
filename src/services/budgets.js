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

export const removeBudget = inTurn(async (user, id) => {
  const { count } = await prisma.budget.deleteMany({ where: { id: String(id), ...ownedBy(user) } });
  if (!count) throw new UserError('That budget was not found.', { status: 404, code: 'NOT_FOUND' });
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

/** Where every budget stands in a month ("YYYY-MM"). The total comes first. */
export async function budgetStatus(user, today, month = today.slice(0, 7)) {
  const budgets = await prisma.budget.findMany({ where: ownedBy(user) });
  if (!budgets.length) return [];
  const [year, m] = month.split('-').map(Number);
  const { end } = monthRange(year, m);
  const from = budgets.some(b => b.rollover) ? addMonths(`${month}-01`, -MAX_ROLLOVER_MONTHS) : `${month}-01`;
  const readers = {};
  const results = [];
  for (const budget of budgets) {
    const owner = budget.householdId || budget.userId;
    readers[owner] ||= await spendingByMonth(budget, from, end);
    results.push(status(budget, readers[owner], month, today));
  }
  return results.sort((a, b) => (b.category === 'total') - (a.category === 'total') || b.percent - a.percent);
}

/** "🟠 Groceries: 85% used, R 450 left for 5 days (R 90 a day)" */
export function describeBudget(b, currency, custom = []) {
  const money = n => formatMoney(n, currency, { decimals: 0 });
  const light = b.percent >= 100 ? '🔴' : b.percent >= 80 ? '🟠' : '🟢';
  const emoji = b.category === 'total' ? '💰' : categoryEmoji(b.category, custom);
  const name = `${emoji} *${b.label}*${b.shared ? ' (shared)' : ''}`;
  if (b.remaining < 0) return `${light} ${name}: over budget by ${money(-b.remaining)} (${money(b.spent)} of ${money(b.limit)})`;
  const left = b.daysLeft > 1 ? `, ${money(b.remaining)} left for ${b.daysLeft} days (${money(b.perDay)} a day)` : `, ${money(b.remaining)} left`;
  return `${light} ${name}: ${b.percent}% of ${money(b.limit)} used${left}`;
}

/**
 * Warnings to show after an expense: one when a budget passes 80%, one when it
 * passes 100%, each once a month. Other household members get theirs queued.
 */
export async function budgetAlerts(user, entry, today) {
  const month = today.slice(0, 7);
  if (toYmd(entry.date).slice(0, 7) !== month) return [];
  const affected = (await budgetStatus(user, today)).filter(b =>
    (b.category === 'total' || b.category === entry.category) && (!b.shared || entry.householdId));
  const alerts = [];
  const custom = affected.length ? await customCategories(user.id) : [];
  for (const b of affected) {
    const reached = THRESHOLDS.find(t => b.percent >= t);
    if (!reached) continue;
    const text = describeBudget(b, user.currency, custom);
    const keys = THRESHOLDS.filter(t => t <= reached).map(t => `budget:${b.id}:${month}:${t}`);
    // The unique key decides who was first, even when two expenses arrive together.
    const { count } = await prisma.notice.createMany({
      data: [{ userId: user.id, kind: 'budget', dedupeKey: keys[0], body: text, sentAt: new Date() }],
      skipDuplicates: true,
    });
    // Reaching 100% makes a later "80% used" pointless.
    if (keys[1]) {
      await prisma.notice.createMany({
        data: [{ userId: user.id, kind: 'budget', dedupeKey: keys[1], body: text, sentAt: new Date() }], skipDuplicates: true,
      });
    }
    if (!count) continue;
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
