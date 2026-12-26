// Bills, subscriptions and regular income: when they are due, whether they were
// paid, and which past expenses look like one.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { addDays, addMonths, diffDays, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { isIncomeCategory } from '../config/categories.js';
import { isValidCategory } from './categories.js';
import { recentRate } from './fx.js';

const FREQUENCIES = ['weekly', 'monthly', 'yearly'];

// How many days before the due date a payment still counts as that bill.
const EARLY_DAYS = { weekly: 3, monthly: 10, yearly: 30 };
// Bills that differ from month to month, such as electricity.
const AMOUNT_TOLERANCE = 0.35;

/** The due date after (or, with step -1, before) a given one. */
export function shiftDue({ frequency, anchorDay }, ymd, step = 1) {
  if (frequency === 'weekly') return addDays(ymd, 7 * step);
  return addMonths(ymd, (frequency === 'yearly' ? 12 : 1) * step, anchorDay);
}

/** What a bill from listRecurring costs a month, in the person's own currency. */
export function monthlyCost({ homeAmount: amount, frequency }) {
  if (frequency === 'weekly') return round2(amount * 52 / 12);
  if (frequency === 'yearly') return round2(amount / 12);
  return amount;
}

async function clean(user, input, before = {}) {
  const data = {};
  const has = key => input[key] !== undefined;
  if (has('merchant')) {
    data.merchant = String(input.merchant || '').trim().slice(0, 120);
    if (!data.merchant) throw new UserError('Please give the bill a name.');
  }
  if (has('amount')) {
    data.amount = round2(Number(input.amount));
    if (!(data.amount > 0) || data.amount >= 100_000_000) throw new UserError('Please enter a valid amount.');
  }
  if (has('frequency')) {
    if (!FREQUENCIES.includes(input.frequency)) throw new UserError('A bill can be weekly, monthly or yearly.');
    data.frequency = input.frequency;
  }
  if (has('nextDue')) {
    const ymd = String(input.nextDue).slice(0, 10);
    if (!isYmd(ymd)) throw new UserError('Please enter a valid due date.');
    data.nextDue = fromYmd(ymd);
    // Keep the 31st as the 31st even when the first due date is in a short month.
    data.anchorDay = Number(input.anchorDay) || Number(ymd.slice(8));
  }
  if (has('type')) data.type = input.type === 'income' ? 'income' : 'expense';
  if (has('category')) data.category = await isValidCategory(user.id, input.category) ? String(input.category) : 'other';
  if (has('currency') && input.currency) {
    data.currency = String(input.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(data.currency)) throw new UserError('Please use a three-letter currency code, such as USD.');
  }
  if (has('paymentMethod')) data.paymentMethod = input.paymentMethod ? String(input.paymentMethod).slice(0, 40) : null;
  if (has('autoLog')) data.autoLog = Boolean(input.autoLog);
  if (has('active')) data.active = Boolean(input.active);
  if (has('remaining')) {
    data.remaining = input.remaining === null || input.remaining === '' ? null : Math.round(Number(input.remaining));
    if (data.remaining !== null && !(data.remaining > 0 && data.remaining <= 600)) throw new UserError('Please enter how many payments are left.');
  }
  const type = data.type ?? before.type ?? 'expense';
  const category = data.category ?? before.category ?? 'other';
  if (type === 'income' && !isIncomeCategory(category)) data.category = 'other-income';
  if (type === 'expense' && isIncomeCategory(category)) data.category = 'other';
  return data;
}

/** Add a bill, or update the one with the same name. `earlier` is how that one was. */
export async function createRecurring(user, input) {
  const data = await clean(user, { type: 'expense', frequency: 'monthly', ...input });
  if (!data.merchant || !data.amount) throw new UserError('A bill needs a name and an amount.');
  if (!input.category && data.type === 'expense') data.category = findMerchant(data.merchant, { isName: true })?.category || 'other';
  const existing = (await prisma.recurring.findMany({ where: { userId: user.id, type: data.type } }))
    .find(r => merchantKey(r.merchant) === merchantKey(data.merchant));
  if (existing) {
    const bill = await prisma.recurring.update({ where: { id: existing.id }, data: { active: true, ...data } });
    return { ...bill, earlier: existing };
  }
  const today = todayIn(user.timezone);
  return {
    ...await prisma.recurring.create({ data: { nextDue: fromYmd(today), anchorDay: Number(today.slice(8)), currency: user.currency, ...data, userId: user.id } }),
    earlier: null,
  };
}

/** Put a bill back the way it was. */
export async function restoreRecurring(user, before) {
  const { id, userId, createdAt, homeAmount, ...data } = before;
  const bill = await ownRecurring(user, id);
  return prisma.recurring.update({ where: { id: bill.id }, data });
}

export async function ownRecurring(user, id) {
  const bill = await prisma.recurring.findFirst({ where: { id: String(id), userId: user.id } });
  if (!bill) throw new UserError('That bill was not found.', { status: 404, code: 'NOT_FOUND' });
  return bill;
}

export async function updateRecurring(user, id, input) {
  const before = await ownRecurring(user, id);
  return prisma.recurring.update({ where: { id: before.id }, data: await clean(user, input, before) });
}

export async function deleteRecurring(user, id) {
  const bill = await ownRecurring(user, id);
  await prisma.recurring.delete({ where: { id: bill.id } });
  return bill;
}

/** Bills by due date. `homeAmount` is in the person's own currency: use it to add up. */
export async function listRecurring(user, { includeInactive = false } = {}) {
  const bills = await prisma.recurring.findMany({
    where: { userId: user.id, ...(!includeInactive && { active: true }) },
    orderBy: { nextDue: 'asc' },
  });
  const rates = new Map([[user.currency, 1]]);
  for (const { currency } of bills) {
    if (!rates.has(currency)) rates.set(currency, await recentRate(currency, user.currency) || 1);
  }
  return bills.map(b => ({ ...b, homeAmount: round2(b.amount * rates.get(b.currency)) }));
}

/** Find an active bill by (part of) its name. */
export async function findRecurring(user, name) {
  const bills = await listRecurring(user);
  const key = merchantKey(name);
  return bills.find(b => merchantKey(b.merchant) === key)
    || bills.find(b => merchantKey(b.merchant).includes(key) || key.includes(merchantKey(b.merchant)))
    || null;
}

/** The bill a new expense pays, if any. */
export async function matchRecurring(user, { type, merchant, total, currency, ymd }) {
  const key = merchantKey(merchant);
  if (!key || total <= 0) return null;
  const bills = await prisma.recurring.findMany({ where: { userId: user.id, type, currency, active: true } });
  return bills
    .filter(b => merchantKey(b.merchant) === key
      && Math.abs(total - b.amount) <= b.amount * AMOUNT_TOLERANCE
      && diffDays(toYmd(b.nextDue), ymd) <= EARLY_DAYS[b.frequency])
    .sort((a, b) => Math.abs(total - a.amount) - Math.abs(total - b.amount))[0] || null;
}

/** Move a bill to its next due date after a payment, and notice price changes. */
export async function recordPayment(bill, entry) {
  const paidOn = toYmd(entry.date);
  // A late payment belongs to the due date it is closest to.
  let due = toYmd(bill.nextDue);
  for (;;) {
    const next = shiftDue(bill, due);
    if (Math.abs(diffDays(next, paidOn)) >= Math.abs(diffDays(due, paidOn))) break;
    due = next;
  }
  const remaining = bill.remaining === null ? null : Math.max(0, bill.remaining - 1);
  const change = round2(entry.total - bill.amount);
  const updated = await prisma.recurring.update({
    where: { id: bill.id },
    data: {
      nextDue: fromYmd(shiftDue(bill, due)),
      lastPaidAt: entry.date,
      amount: entry.total,
      remaining,
      active: remaining !== 0,
    },
  });
  return {
    ...updated,
    finished: remaining === 0,
    priceChange: Math.abs(change) >= Math.max(1, bill.amount * 0.01) ? { from: bill.amount, to: entry.total } : null,
  };
}

/** Put a bill back when its latest payment is deleted. */
export async function undoPayment(bill, entry) {
  if (!bill.lastPaidAt || toYmd(bill.lastPaidAt) !== toYmd(entry.date)) return;
  const previous = await prisma.receipt.findFirst({
    where: { recurringId: bill.id, id: { not: entry.id } }, orderBy: { date: 'desc' },
  });
  await prisma.recurring.updateMany({
    where: { id: bill.id },
    data: {
      nextDue: fromYmd(shiftDue(bill, toYmd(bill.nextDue), -1)),
      lastPaidAt: previous?.date || null,
      ...(previous && { amount: previous.total }),
      ...(bill.remaining !== null && { remaining: bill.remaining + 1, active: true }),
    },
  });
}

/** Skip one due date without logging anything. */
export async function skipRecurring(user, id) {
  const bill = await ownRecurring(user, id);
  return prisma.recurring.update({
    where: { id: bill.id }, data: { nextDue: fromYmd(shiftDue(bill, toYmd(bill.nextDue))) },
  });
}

/** What is due from `start` up to (not including) `end`, repeats included. */
export function dueBetween(bills, startYmd, endYmd) {
  const due = [];
  for (const bill of bills) {
    let ymd = toYmd(bill.nextDue);
    let left = bill.remaining ?? Infinity;
    // Overdue bills still have to be paid, so they count once.
    if (ymd < startYmd) { due.push({ bill, date: ymd, overdue: true }); left--; }
    while (ymd < startYmd) ymd = shiftDue(bill, ymd);
    for (; ymd < endYmd && left > 0; ymd = shiftDue(bill, ymd), left--) due.push({ bill, date: ymd, overdue: false });
  }
  return due.sort((a, b) => a.date.localeCompare(b.date));
}

// ── Detection ────────────────────────────────────────────────────────────────

const PATTERNS = [
  { frequency: 'weekly', min: 6, max: 8, times: 4 },
  { frequency: 'monthly', min: 26, max: 35, times: 3 },
  { frequency: 'yearly', min: 350, max: 380, times: 2 },
];
const VARIABLE = new Set(['utilities', 'home', 'insurance', 'airtime', 'education']);

const median = numbers => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];

/** Past expenses that repeat like a bill but are not tracked as one yet. */
export async function suggestRecurring(user, today = todayIn(user.timezone)) {
  const [entries, bills] = await Promise.all([
    prisma.receipt.findMany({
      where: { userId: user.id, type: 'expense', recurringId: null, total: { gt: 0 }, date: { gte: fromYmd(addDays(today, -800)) } },
      select: { id: true, merchant: true, total: true, currency: true, date: true, category: true, paymentMethod: true },
      orderBy: { date: 'asc' },
    }),
    listRecurring(user, { includeInactive: true }), // a paused bill was dismissed on purpose
  ]);
  const known = new Set(bills.map(b => merchantKey(b.merchant)));
  const groups = Map.groupBy(entries, e => `${merchantKey(e.merchant)}|${e.currency}`);

  const suggestions = [];
  for (const [key, group] of groups) {
    if (known.has(key.split('|')[0])) continue;
    for (const { frequency, min, max, times } of PATTERNS) {
      const last = group.slice(-times);
      if (last.length < times) continue;
      const gaps = last.slice(1).map((e, i) => diffDays(toYmd(e.date), toYmd(last[i].date)));
      if (!gaps.every(g => g >= min && g <= max)) continue;
      const latest = last[last.length - 1];
      // Stopped already: the next one should have come by now.
      if (diffDays(today, toYmd(latest.date)) > max + 7) continue;
      const typical = median(last.map(e => e.total));
      const tolerance = VARIABLE.has(latest.category) ? AMOUNT_TOLERANCE : 0.075;
      if (!last.every(e => Math.abs(e.total - typical) <= typical * tolerance)) continue;
      const anchorDay = Math.max(...last.map(e => Number(toYmd(e.date).slice(8))));
      suggestions.push({
        key: key.split('|')[0], entryIds: group.map(e => e.id), lastPaidAt: latest.date,
        merchant: latest.merchant, amount: latest.total, currency: latest.currency, category: latest.category,
        paymentMethod: latest.paymentMethod, frequency, times: group.length,
        nextDue: shiftDue({ frequency, anchorDay }, toYmd(latest.date)),
      });
      break;
    }
  }
  return suggestions.sort((a, b) => b.amount - a.amount);
}

/** Track a suggested bill, or (accept = false) never suggest it again. */
export async function answerSuggestion(user, key, accept, today) {
  const found = (await suggestRecurring(user, today)).find(s => s.key === key);
  if (!found) return null;
  const { merchant, amount, currency, category, paymentMethod, frequency, nextDue } = found;
  const bill = await createRecurring(user, { merchant, amount, currency, category, paymentMethod, frequency, nextDue, active: accept });
  if (accept) {
    await prisma.$transaction([
      prisma.receipt.updateMany({ where: { id: { in: found.entryIds } }, data: { recurringId: bill.id } }),
      prisma.recurring.update({ where: { id: bill.id }, data: { lastPaidAt: found.lastPaidAt } }),
    ]);
  }
  return bill;
}
