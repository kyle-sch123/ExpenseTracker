import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { answering } from '../utils/turns.js';
import { toPay } from '../services/recurring.js';
import {
  addDays, formatDay, fromYmd, isYmd, monthRange, taxYearOf, taxYearRange, toYmd, todayIn, weekStart, yearRange,
} from '../utils/dates.js';
import { cut } from '../utils/text.js';

/** Send what the handler returns as JSON, and pass errors on. */
export const route = handler => async (req, res, next) => {
  try {
    const result = await answering(() => handler(req, res));
    if (!res.headersSent && !res.writableEnded) res.json(result ?? { ok: true });
  } catch (err) {
    next(err);
  }
};

const whole = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const FIRST_DAY = '1990-01-01';
const LAST_DAY = '2100-12-31';
const dayIn = (value, fallback) => (isYmd(value) && value >= FIRST_DAY && value <= LAST_DAY ? value : fallback);

export const readTaxYear = (value, user) => whole(value, taxYearOf(todayIn(user.timezone)), 2000, 2100);

/**
 * Read a period from the query: month=2026-12, year=2026, taxyear=2027,
 * week=this|last, or from=…&to=… (both included). Defaults to this month.
 * @returns {{ start: Date, end: Date, kind: string, label: string }}
 */
export function readPeriod(query, user) {
  const today = todayIn(user.timezone);
  if (query.from || query.to) {
    const from = dayIn(query.from, FIRST_DAY);
    const to = dayIn(query.to, today);
    if (from > to) throw new UserError('The first day has to come before the last.');
    const label = query.from ? `${formatDay(from)} – ${formatDay(to)}` : 'All time';
    return { start: fromYmd(from), end: fromYmd(addDays(to, 1)), kind: query.from ? 'custom' : 'all', label };
  }
  if (query.taxyear) {
    const year = readTaxYear(query.taxyear, user);
    return { ...taxYearRange(year), kind: 'taxyear', label: `${year} tax year` };
  }
  if (query.year) {
    const year = whole(query.year, Number(today.slice(0, 4)), 2000, 2100);
    return { ...yearRange(year), kind: 'year', label: String(year) };
  }
  if (query.week) {
    const monday = addDays(weekStart(today), query.week === 'last' ? -7 : 0);
    return { start: fromYmd(monday), end: fromYmd(addDays(monday, 7)), kind: 'week', label: query.week === 'last' ? 'Last week' : 'This week' };
  }
  // What someone still has to pay back can be from any month.
  if (query.owedBy && !query.month) return { start: fromYmd(FIRST_DAY), end: fromYmd(addDays(today, 366)), kind: 'all', label: 'All time' };
  const month = /^\d{4}-(?:0[1-9]|1[0-2])$/.test(query.month || '') ? query.month : today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const range = monthRange(y, m);
  return { ...range, kind: 'month', month, label: formatDay(range.start).split(' ').slice(1).join(' ') };
}

const flag = value => (value === undefined || value === '' ? undefined : value === 'true' || value === '1' || value === true);

/** Filters for a list of entries. Without a period it covers everything. */
export function readFilters(query, user) {
  const hasPeriod = ['from', 'to', 'month', 'year', 'taxyear', 'week'].some(key => query[key]);
  const { start, end } = hasPeriod ? readPeriod(query, user) : {};
  const text = value => (value ? cut(String(value), 100) : undefined);
  return {
    start, end,
    view: query.view === 'me' ? 'me' : 'all',
    type: ['expense', 'income'].includes(query.type) ? query.type : undefined,
    category: query.category ? String(query.category).split(',').slice(0, 60) : undefined,
    merchant: text(query.merchant), item: text(query.item), search: text(query.search),
    paymentMethod: text(query.payment), tag: text(query.tag), member: text(query.member), source: text(query.source),
    business: flag(query.business), review: flag(query.review),
    taxCategory: text(query.taxCategory), tax: flag(query.tax), slip: flag(query.slip), invoice: flag(query.invoice),
    account: text(query.account), owedBy: text(query.owedBy),
  };
}

const day = date => (date ? toYmd(date) : null);

/** An entry as the dashboard sees it. File addresses and raw AI output stay here. */
export function entryJson(entry, user) {
  const {
    imageUrl, rawJson, fileHash, householdId, recurring, billChange, messageRefs, date, warrantyUntil, returnBy, items, debts,
    paidBack, paidBackHome, user: owner, ...rest
  } = entry;
  const isMine = entry.userId === user.id;
  return {
    ...rest,
    date: day(date),
    warrantyUntil: day(warrantyUntil),
    returnBy: day(returnBy),
    hasFile: Boolean(imageUrl),
    isShared: Boolean(householdId),
    isMine,
    getBack: round2(paidBack + (isMine ? paidBackHome : 0)), // of homeTotal, and so not counted as spent
    ...(!isMine && { accountId: undefined }), // what someone holds is their own business
    ...(items && { items: items.map(({ receiptId, ...item }) => item) }),
    ...(isMine && debts && {
      debts: debts.map(d => ({ id: d.id, person: d.person, amount: d.amount, settled: Boolean(d.settledAt), isClaim: d.isClaim })),
    }),
  };
}

export const billJson = ({ earlier, ...bill }) => ({ ...bill, toPay: toPay(bill), nextDue: day(bill.nextDue), lastPaidAt: day(bill.lastPaidAt) });

/** What was deleted together, as one line in a list. */
export const removedJson = ({ id, removedAt, entries, moved, bills, goal, category, trip, account }) => ({
  id, removedAt, count: entries.length, moved,
  total: round2(entries.reduce((sum, e) => sum + e.homeTotal, 0)),
  entries: entries.slice(0, 4).map(e => ({ merchant: e.merchant, total: e.total, currency: e.currency, category: e.category, date: day(e.date) })),
  bills: bills.map(b => b.merchant),
  goal: goal?.name, category: category?.name, account: account && { name: account.name, kind: account.kind },
  trip: trip && { destination: trip.destination, km: trip.km, date: String(trip.date).slice(0, 10) },
});

/** Paging: page=1&limit=50 */
export function readPage(query) {
  const page = whole(query.page, 1, 1, 100_000);
  const limit = whole(query.limit, 50, 1, 200);
  return { page, limit, skip: (page - 1) * limit };
}
