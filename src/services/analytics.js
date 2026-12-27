// Totals, comparisons and insights. All in the user's own currency, and all
// calculated here rather than by the AI. What others pay back does not count as
// spending: `cost` is what an entry really cost, `homeTotal` what was paid.

import prisma from '../db.js';
import { formatMoney, parseNumber, round2 } from '../utils/money.js';
import {
  MONTHS, addDays, addMonths, daysInMonth, diffDays, formatDay, fromYmd, monthRange, toYmd, todayIn,
} from '../utils/dates.js';
import { categoryLabel } from '../config/categories.js';
import { FULL_INVOICE_ABOVE } from '../config/tax.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { visibleTo } from './expenses.js';
import { getHousehold, memberName } from './household.js';
import { plainName } from './debts.js';
import { monthsLeft } from './goals.js';
import { dueBetween, isBillFor, isOnce, listRecurring, monthlyCost, shiftDue } from './recurring.js';
import { ownAccounts } from './accounts.js';
import { cardsToPay } from './reminders.js';
import { budgetStatus } from './budgets.js';

const FIELDS = {
  id: true, type: true, date: true, homeTotal: true, total: true, currency: true, fxRate: true, category: true,
  merchant: true, paymentMethod: true, isBusiness: true, tax: true, recurringId: true, userId: true, tags: true, source: true, slipId: true, householdId: true,
  paidBack: true, paidBackHome: true,
};

/** What an entry cost. In a report, whose entries have no `cost`, that is the full amount. */
export const costOf = e => e.cost ?? e.homeTotal;
const sum = (entries, value = costOf) => round2(entries.reduce((total, e) => total + value(e), 0));
const spending = entries => entries.filter(e => e.type === 'expense');
const earning = entries => entries.filter(e => e.type === 'income');

/** What was bought, each with what it cost altogether: a slip divided over categories was one purchase. */
export const purchases = entries => [...Map.groupBy(entries, e => e.slipId || e.id).values()]
  .map(parts => (parts.length > 1 ? { ...parts[0], cost: sum(parts) } : parts[0]));

/** VAT in the user's currency: all of it, and on the part they paid themselves. */
const paidVat = e => (e.tax || 0) * (e.fxRate || 1);
const vatOf = e => paidVat(e) * (e.homeTotal ? costOf(e) / e.homeTotal : 1);

// Business expenses for which SARS wants a full tax invoice, but which lack its
// details. The same rule as needsFullInvoice(), for the database.
const WITHOUT_INVOICE = {
  type: 'expense', isBusiness: true,
  AND: [
    { OR: [{ homeTotal: { gt: FULL_INVOICE_ABOVE } }, { fxRate: null, slipTotal: { gt: FULL_INVOICE_ABOVE } }] },
    { OR: [{ vatNumber: null }, { invoiceNumber: null }] },
  ],
};

// Prisma passes % and _ on as wildcards, so they are escaped here.
const literal = text => String(text).trim().replace(/[\\%_]/g, '\\$&');
const like = text => ({ contains: literal(text), mode: 'insensitive' });

/** Filters shared by the dashboard, the exports and chat questions. */
export function buildWhere(user, filters = {}) {
  const {
    start, end, view, type, category, merchant, item, search, paymentMethod, tag, business, review, member, source, taxCategory, tax, slip, invoice, account, bank, owedBy,
  } = filters;
  const and = [visibleTo(user, view)];
  if (start || end) and.push({ date: { ...(start && { gte: start }), ...(end && { lt: end }) } });
  if (type) and.push({ type });
  if (category) and.push({ category: Array.isArray(category) ? { in: category } : category });
  if (paymentMethod) and.push({ paymentMethod: like(paymentMethod) });
  if (tag) and.push({ tags: { has: String(tag).toLowerCase() } });
  if (business !== undefined && business !== null) and.push({ isBusiness: business });
  if (review) and.push({ needsReview: true, userId: user.id });
  if (member) and.push({ userId: member });
  if (source) and.push({ source });
  // `bank`: also what they said was paid from there before they kept that account here.
  if (account) and.push({ userId: user.id, OR: [{ accountId: account }, ...(bank ? [{ accountId: null, note: like(bank) }] : [])] });
  if (taxCategory) and.push({ taxCategory: taxCategory === 'any' ? { not: null } : taxCategory });
  if (tax) and.push({ OR: [{ isBusiness: true }, { taxCategory: { not: null } }] });
  if (owedBy) {
    const names = ['', 'my ', 'the ', 'our '].map(lead => ({ person: { equals: lead + literal(plainName(owedBy)), mode: 'insensitive' } }));
    and.push({ type: 'expense', homeTotal: { gt: 0 }, debts: { some: { ...(owedBy !== 'any' && { OR: names }), userId: user.id, settledAt: null, amount: { gt: 0 } } } });
  }
  if (slip !== undefined) and.push({ imageUrl: slip ? { not: null } : null });
  if (invoice !== undefined) and.push(invoice ? { NOT: WITHOUT_INVOICE } : WITHOUT_INVOICE);
  if (item) and.push({ items: { some: { name: like(item) } } });
  if (merchant) {
    // "woolies" should find Woolworths, and the other way round.
    const known = findMerchant(merchant, { isName: true })?.name;
    and.push({ OR: [{ merchant: like(merchant) }, ...(known ? [{ merchant: like(known) }] : [])] });
  }
  if (search) {
    const known = findMerchant(search, { isName: true })?.name;
    and.push({
      OR: [
        ...withAmount(search),
        { merchant: like(search) }, ...(known ? [{ merchant: like(known) }] : []),
        { note: like(search) }, { category: like(String(search).replace(/\s+/g, '-')) },
        { tags: { has: String(search).toLowerCase().replace(/^#/, '') } }, { items: { some: { name: like(search) } } },
      ],
    });
  }
  return { AND: and };
}

/** "215" → 215.00 up to 215.99, "R 215,50" → that amount, both spent and refunded. In the currency on the slip or their own, and also of a whole slip that was divided. */
function withAmount(search) {
  const said = String(search).trim().match(/^(?:r|zar|[$€£])?\s*(\d[\d\s.,]*)$/i)?.[1];
  const from = said ? parseNumber(said, { dotThousands: true }) : null;
  if (!from) return [];
  const to = Number.isInteger(from) && !/[.,]\d{1,2}$/.test(said) ? from + 0.994 : from;
  const [least, most] = [round2(from) - 0.001, round2(to) + 0.001];
  return ['total', 'homeTotal', 'slipTotal'].flatMap(field => [{ [field]: { gte: least, lte: most } }, { [field]: { gte: -most, lte: -least } }]);
}

/** Whether sums are about one person. For a whole household, what a housemate pays back is still spent. */
const isPersonal = (user, { view, member } = {}) => !user.householdId || view === 'me' || Boolean(member);

/** What others pay back of an entry, or of the sum of several. */
export const paidBackOf = (user, filters, { paidBack, paidBackHome }) => round2((paidBack || 0) + (isPersonal(user, filters) ? paidBackHome || 0 : 0));

/** Entries to add up, each with what it really `cost`. */
export async function loadEntries(user, filters, { take, withNotes, orderBy = [{ date: 'desc' }, { createdAt: 'desc' }] } = {}) {
  const entries = await prisma.receipt.findMany({ where: buildWhere(user, filters), select: { ...FIELDS, ...(withNotes && { note: true }) }, orderBy, ...(take && { take }) });
  return entries.map(e => ({ ...e, cost: round2(e.homeTotal - paidBackOf(user, filters, e)) }));
}

/**
 * What was spent on one thing, such as milk or taxis. An expense with the word in its name or note
 * counts in full; of a slip that only has it on some lines, those lines count.
 * @returns {Promise<Object[]>} like loadEntries(), with the lines in the name where it was a part of a slip
 */
export async function spentOn(user, word, filters) {
  const one = String(word).trim().replace(/(?<=.{3})(?<![su])s$/i, ''); // "taxis" also finds "taxi"; "gas" and "bus" stay
  const has = new RegExp(`(?<![\\p{L}\\d])${one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:e?s)?(?![\\p{L}\\d])`, 'iu');
  const found = await prisma.receipt.findMany({
    where: { AND: [buildWhere(user, { ...filters, type: 'expense' }), { OR: [{ merchant: like(one) }, { note: like(one) }, { items: { some: { name: like(one) } } }] }] },
    select: { ...FIELDS, note: true, items: { select: { name: true, total: true } } }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });
  return found.flatMap(({ note, items, ...entry }) => {
    const cost = round2(entry.homeTotal - paidBackOf(user, filters, entry));
    if (has.test(entry.merchant) || has.test(note || '')) return [{ ...entry, cost }];
    const lines = items.filter(item => has.test(item.name));
    if (!lines.length || !entry.total) return [];
    // The lines are in the money of the slip, and others may pay a part of the whole slip back.
    return [{ ...entry, merchant: `${lines.map(l => l.name).join(', ')} at ${entry.merchant}`, cost: round2(sum(lines, l => l.total) * cost / entry.total) }];
  });
}

/** Group entries and add up each group, largest first. */
function groupTotals(entries, keyOf, labelOf = key => key) {
  const total = sum(entries);
  return [...Map.groupBy(entries, keyOf)]
    .map(([key, group]) => ({
      key, label: labelOf(key, group), total: sum(group), count: purchases(group).length,
      share: total > 0 ? Math.round(sum(group) / total * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);
}

export function totals(entries) {
  const out = spending(entries);
  const spent = sum(out);
  const income = sum(earning(entries));
  const count = purchases(out).length;
  return {
    spent,
    income,
    net: round2(income - spent),
    count,
    average: count ? round2(spent / count) : 0,
    getBack: sum(out, e => e.homeTotal - costOf(e)),
    // The full amount, as on the tax page: what a client pays back is income of the business.
    business: sum(out.filter(e => e.isBusiness), e => e.homeTotal),
    businessVat: sum(out.filter(e => e.isBusiness), paidVat),
    vat: sum(out, vatOf),
  };
}

export const byCategory = entries => groupTotals(spending(entries), e => e.category, categoryLabel);
export const byMerchant = entries => groupTotals(spending(entries), e => merchantKey(e.merchant), (_, group) => group[0].merchant);
const byPayment = entries => groupTotals(spending(entries), e => e.paymentMethod || 'Not set');

export function byDay(entries) {
  const days = {};
  for (const e of spending(entries)) {
    const day = toYmd(e.date);
    days[day] = round2((days[day] || 0) + costOf(e));
  }
  return days;
}

/** Spending and income per calendar month, oldest first. */
export async function monthlyTrend(user, { months = 6, endMonth, view, category } = {}) {
  const last = `${endMonth}-01`;
  const first = addMonths(last, -(months - 1));
  const entries = await loadEntries(user, { start: fromYmd(first), end: fromYmd(addMonths(last, 1)), view, category });
  const groups = Map.groupBy(entries, e => toYmd(e.date).slice(0, 7));
  return Array.from({ length: months }, (_, i) => {
    const month = addMonths(first, i).slice(0, 7);
    const { spent, income } = totals(groups.get(month) || []);
    return { month, label: MONTHS[Number(month.slice(5)) - 1].slice(0, 3), spent, income };
  });
}

/** The period before. For one that is still running only its first days, so half a month is not compared with a whole one. */
export function previousPeriod({ start, end }, kind, today) {
  const [from, to] = [toYmd(start), toYmd(end)];
  const months = { month: 1, year: 12, taxyear: 12 }[kind];
  const back = ymd => (months ? addMonths(ymd, -months) : addDays(ymd, diffDays(from, to)));
  const running = today >= from && today < addDays(to, -1);
  return { start: fromYmd(back(from)), end: running ? fromYmd(addDays(back(today), 1)) : start, partial: running };
}

/** Bills still to be spent. Paying off a credit card is not: what was bought with it counted already. */
async function toSpendOn(user, bills) {
  const cards = (await ownAccounts(user)).filter(a => a.kind === 'card');
  return cards.length ? bills.filter(b => !cards.some(card => isBillFor(b, card))) : bills;
}

/**
 * Where the month is heading: what is spent, plus bills still to come, plus
 * everyday spending at the pace so far. Bills are kept out of the pace, because
 * rent on the 1st says nothing about the 20th.
 */
export function forecast(entries, bills, today) {
  const [year, month, day] = today.split('-').map(Number);
  const days = daysInMonth(year, month);
  const out = spending(entries);
  const spent = sum(out);
  const everyday = out.filter(e => !e.recurringId && !['home', 'insurance', 'education'].includes(e.category));
  // One unusual purchase should not be multiplied across the month.
  const largest = everyday.length > 4 ? Math.max(...everyday.map(costOf)) : 0;
  const pace = Math.max(0, sum(everyday) - largest) / day;
  const comingBills = sum(dueBetween(bills.filter(b => b.type === 'expense'), today, toYmd(monthRange(year, month).end)), d => d.homeAmount);
  return {
    spent,
    comingBills,
    perDay: round2(pace),
    daysLeft: days - day,
    projected: round2(spent + comingBills + pace * (days - day)),
  };
}

/** What can still be spent this month: income minus spending, bills and goals. */
export async function leftToSpend(user, today) {
  const [year, month] = today.split('-').map(Number);
  const range = monthRange(year, month);
  const [entries, bills, goals] = await Promise.all([
    loadEntries(user, { ...range, view: 'me' }),
    listRecurring(user).then(all => toSpendOn(user, all)),
    prisma.goal.findMany({ where: { userId: user.id }, include: { entries: { where: { createdAt: { gte: fromYmd(addDays(toYmd(range.start), -1)) } } } } }),
  ]);
  const { spent, income } = totals(entries);
  const due = dueBetween(bills, today, toYmd(range.end));
  const comingBills = sum(due.filter(d => d.bill.type === 'expense'), d => d.homeAmount);
  // Money that came in under another name than the regular income is not still to come.
  const received = earning(entries).filter(e => !e.recurringId);
  const isIn = d => {
    const i = received.findIndex(e => Math.abs(e.homeTotal - d.homeAmount) <= d.homeAmount * 0.1 && Math.abs(diffDays(d.date, toYmd(e.date))) <= 10);
    return i >= 0 && received.splice(i, 1).length > 0;
  };
  // Last month's salary came in then, also when nobody said so, and this month's counts. An invoice that is not paid yet can still come.
  const lastDue = d => {
    let { date } = d;
    if (d.overdue && !isOnce(d.bill)) for (let next = shiftDue(d.bill, date); next < today; next = shiftDue(d.bill, date)) date = next;
    return { ...d, date };
  };
  const comingIncome = sum(due.filter(d => d.bill.type === 'income').map(lastDue).filter(d => (d.date >= toYmd(range.start) || isOnce(d.bill)) && !isIn(d)), d => d.homeAmount);
  // "My salary is 25000 on the 25th", said on the 27th: what came in this month was not logged, and is known all the same.
  const regular = sum(bills.filter(b => b.active && b.type === 'income'), monthlyCost);
  const expected = Math.max(user.monthlyIncome || 0, income + comingIncome) || regular;
  // This month's share of every goal with a deadline, or what was already put aside if that is more.
  const forGoals = round2(goals.reduce((total, g) => {
    const saved = sum(g.entries.filter(e => todayIn(user.timezone, e.createdAt).slice(0, 7) === today.slice(0, 7)), e => e.amount);
    const planned = !g.completedAt && g.deadline && toYmd(g.deadline) >= today
      ? (g.target - g.saved + saved) / monthsLeft(g.deadline, today) : 0;
    return total + Math.max(0, planned, saved);
  }, 0));
  const room = round2(expected - spent - comingBills); // before anything is put aside
  const left = round2(room - forGoals);
  const daysLeft = diffDays(toYmd(range.end), today);
  return {
    hasIncome: expected > 0, expected, received: income, spent, comingBills, forGoals, room, left, daysLeft,
    perDay: left > 0 ? round2(left / daysLeft) : 0,
  };
}

/** Short observations worth knowing, most useful first. */
export async function insights(user, { today, view }) {
  const [year, month, day] = today.split('-').map(Number);
  const range = monthRange(year, month);
  const threeBack = fromYmd(addMonths(toYmd(range.start), -3));
  const entries = await loadEntries(user, { start: threeBack, end: range.end, view });
  const money = n => formatMoney(n, user.currency, { decimals: 0 });
  const current = spending(entries).filter(e => e.date >= range.start && toYmd(e.date) <= today);
  const earlier = spending(entries).filter(e => e.date < range.start);
  const notes = [];

  // Categories running above their own normal, up to the same day of the month.
  const monthsWithData = new Set(earlier.map(e => toYmd(e.date).slice(0, 7))).size;
  if (monthsWithData >= 1) {
    const sameDays = earlier.filter(e => Number(toYmd(e.date).slice(8)) <= day);
    const normal = new Map(groupTotals(sameDays, e => e.category).map(c => [c.key, c.total / monthsWithData]));
    const changes = groupTotals(current, e => e.category, categoryLabel)
      .map(c => ({ ...c, usual: normal.get(c.key) || 0 }))
      .filter(c => c.usual > 0)
      .map(c => ({ ...c, difference: c.total - c.usual }));
    const up = changes.filter(c => c.difference > c.usual * 0.25 && c.difference > 100).sort((a, b) => b.difference - a.difference)[0];
    const down = changes.filter(c => -c.difference > c.usual * 0.25 && -c.difference > 100).sort((a, b) => a.difference - b.difference)[0];
    if (up) notes.push({ kind: 'up', text: `${up.label} is ${money(up.difference)} above your usual for this point in the month.` });
    if (down) notes.push({ kind: 'down', text: `${down.label} is ${money(-down.difference)} below your usual. Nice.` });
  }

  // Rent is the biggest every month, so bills are left out here.
  const [biggest] = purchases(current.filter(e => !e.recurringId)).sort((a, b) => b.cost - a.cost);
  const spent = sum(current);
  if (biggest && spent > 0 && current.length >= 5) {
    notes.push({
      kind: 'largest',
      text: `Biggest expense: ${biggest.merchant}, ${money(biggest.cost)} on ${formatDay(biggest.date, { today })} (${Math.round(biggest.cost / spent * 100)}% of the month).`,
    });
  }

  const [top] = byMerchant(current).filter(m => m.count >= 3).sort((a, b) => b.count - a.count);
  if (top) notes.push({ kind: 'frequent', text: `You went to ${top.label} ${top.count} times, ${money(top.total / top.count)} on average.` });

  if (day >= 7 && monthsWithData >= 1) {
    const daysWithSpending = new Set(current.map(e => toYmd(e.date))).size;
    const free = day - daysWithSpending;
    if (free >= 3 && current.length) notes.push({ kind: 'free-days', text: `${free} days without spending so far this month.` });
  }

  const subscriptions = (await listRecurring(user)).filter(b => b.type === 'expense' && b.category === 'subscriptions');
  if (subscriptions.length >= 2) {
    notes.push({ kind: 'subscriptions', text: `Your ${subscriptions.length} subscriptions add up to ${money(sum(subscriptions, monthlyCost) * 12)} a year.` });
  }
  return notes.slice(0, 5);
}

/** What a product cost at each shop over time, from slip lines. */
export async function priceHistory(user, item) {
  const lines = await prisma.receiptItem.findMany({
    where: { name: like(item), total: { gt: 0 }, receipt: { ...visibleTo(user), type: 'expense' } },
    include: { receipt: { select: { merchant: true, date: true, currency: true } } },
    orderBy: { receipt: { date: 'desc' } },
    take: 200,
  });
  return lines.map(l => ({
    name: l.name,
    price: l.unitPrice > 0 ? l.unitPrice : round2(l.total / l.quantity),
    quantity: l.quantity,
    merchant: l.receipt.merchant,
    currency: l.receipt.currency,
    date: toYmd(l.receipt.date),
  }));
}

/** An item from dueBetween() as the dashboard sees it. */
const billDue = ({ bill: { id, merchant, currency, type, category }, ...due }) => ({ id, merchant, currency, type, category, ...due });
// Not an expense: what was bought with the card is counted already.
const cardDue = currency => ({ id, name, statement: { left, dueOn, isLate } }) =>
  ({ id, merchant: name, currency, type: 'card', category: null, date: dueOn, overdue: isLate, amount: left, homeAmount: left });

/** Bills, and credit cards to pay off, that are due before a day. What is overdue is in it too. */
export async function comingUp(user, bills, today, end) {
  const cards = (await cardsToPay(user, bills, today)).map(cardDue(user.currency)).filter(c => c.date < end);
  return [...cards, ...dueBetween(bills, today, end).map(billDue)].sort((a, b) => a.date.localeCompare(b.date));
}

/** Everything the overview page shows, in one answer to keep data use low. */
export async function overview(user, { period, view, today }) {
  const { start, end, kind } = period;
  const previous = previousPeriod(period, kind, today);
  // The chart shows all of last month, the comparison only as many days as this month has had.
  const previousEnd = kind === 'month' ? start : previous.end;
  const thisMonth = today.slice(0, 7);
  const month = kind === 'month' ? toYmd(start).slice(0, 7) : thisMonth;
  const isCurrentMonth = kind === 'month' && month === thisMonth;
  // The bills of others in the household are theirs, so there is no forecast for everyone.
  const isOwn = !user.householdId || view === 'me';
  const bills = listRecurring(user);
  const [entries, allBefore, trend, budgets, household, left, notes, upcoming, toPay] = await Promise.all([
    loadEntries(user, { start, end, view }),
    loadEntries(user, { start: previous.start, end: previousEnd, view }),
    monthlyTrend(user, { months: 6, endMonth: month, view }),
    budgetStatus(user, today, month),
    view === 'me' ? null : getHousehold(user),
    isCurrentMonth ? leftToSpend(user, today) : null,
    isCurrentMonth ? insights(user, { today, view }) : [],
    bills.then(all => comingUp(user, all, today, addDays(today, 31))),
    isCurrentMonth && isOwn ? bills.then(all => toSpendOn(user, all)) : null,
  ]);
  const nameOf = id => household.members.find(m => m.id === id);
  const before = allBefore.filter(e => e.date < previous.end);
  const previousByCategory = new Map(byCategory(before).map(c => [c.key, c.total]));
  return {
    totals: totals(entries),
    previous: { ...totals(before), partial: previous.partial },
    byCategory: byCategory(entries).map(c => ({ ...c, previous: previousByCategory.get(c.key) || 0 })),
    byMerchant: byMerchant(entries).slice(0, 8),
    byPayment: byPayment(entries),
    byMember: household ? groupTotals(spending(entries), e => e.userId, id => memberName(nameOf(id))) : [],
    days: byDay(entries),
    previousDays: kind === 'month' ? byDay(allBefore) : {},
    trend,
    budgets,
    forecast: toPay && forecast(entries.filter(e => toYmd(e.date) <= today), toPay, today),
    left,
    insights: notes,
    upcoming: upcoming.slice(0, 6),
  };
}
