// Bills, subscriptions and regular income: when they are due, whether they were
// paid, and which past expenses look like one.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { addDays, addMonths, diffDays, formatDay, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { inTurn } from '../utils/turns.js';
import { oneLine } from '../utils/text.js';
import { findMerchant, merchantKey, normalizeMerchant } from '../config/merchants.js';
import { isIncomeCategory } from '../config/categories.js';
import { guessCategory, isValidCategory } from './categories.js';
import { recentRate } from './fx.js';
import { keepBill } from './removed.js';
import { checkRoom } from './room.js';

const UNITS = { weekly: 'week', monthly: 'month', yearly: 'year' };
const TIMES_A_YEAR = { weekly: 52, monthly: 12, yearly: 1 };
const MAX_INTERVAL = 60;

// How many days before the due date a payment still counts as that bill.
const EARLY_DAYS = { weekly: 3, monthly: 10, yearly: 30 };
const earlyDays = ({ frequency, interval = 1, ...bill }) => (isOnce(bill) ? 30 : Math.min(30, EARLY_DAYS[frequency] * interval));
// Bills that differ from month to month, such as electricity.
const AMOUNT_TOLERANCE = 0.35;
// Part payments that come this close add up to the whole bill.
const ENOUGH = 0.99;
// Half of the rent is a part of it. Much less than this is likely to be something else with the
// same name, and nobody pays a part of Netflix or a phone contract: that is a gift card, or airtime.
const SMALLEST_PART = 0.2;
const PAID_WHOLE = new Set(['subscriptions', 'airtime', 'insurance']);

/** The due date after (or, with step -1, before) a given one. */
export function shiftDue({ frequency, interval = 1, anchorDay }, ymd, step = 1) {
  if (frequency === 'weekly') return addDays(ymd, 7 * interval * step);
  return addMonths(ymd, (frequency === 'yearly' ? 12 : 1) * interval * step, anchorDay);
}

/** How many payments there are from one due date up to the last day of a bill. */
function paymentsUntil(spec, first, until) {
  let count = 1;
  for (let due = shiftDue(spec, first); due <= until && count < 600; due = shiftDue(spec, due)) count++;
  return count;
}

/** A single payment, such as the plumber on Friday: one is left, and none came before it. */
export const isOnce = ({ remaining, lastPaidAt }) => remaining === 1 && !lastPaidAt;

/** "monthly", "every 3 months" or "once" */
export const rhythm = ({ frequency, interval = 1, ...bill }) => (isOnce(bill) ? 'once' : interval > 1 ? `every ${interval} ${UNITS[frequency]}s` : frequency);

/** What a bill from listRecurring costs a month, in the person's own currency. A single payment is not a monthly cost. */
export const monthlyCost = ({ homeAmount, frequency, interval = 1, ...bill }) => (isOnce(bill) ? 0 : round2(homeAmount * TIMES_A_YEAR[frequency] / interval / 12));

/** What is still to be paid for the next due date. The last payment of a plan is whatever is left of it. */
export function toPay({ amount, paidSoFar, remaining, planLeft }) {
  const open = round2(amount - (paidSoFar || 0));
  if (!planLeft) return open;
  return remaining === 1 ? planLeft : Math.min(open, planLeft);
}

async function clean(user, input, before = {}) {
  const data = {};
  const has = key => input[key] !== undefined;
  if (has('merchant')) {
    data.merchant = oneLine(input.merchant, 120);
    if (!data.merchant) throw new UserError('Please give the bill a name.');
  }
  if (has('amount')) {
    data.amount = round2(Number(input.amount));
    if (!(data.amount > 0) || data.amount >= 100_000_000) throw new UserError('Please enter a valid amount.');
  }
  if (has('frequency')) {
    if (!Object.hasOwn(UNITS, String(input.frequency))) throw new UserError('A bill can be weekly, monthly or yearly.');
    data.frequency = String(input.frequency);
    if (before.frequency && before.frequency !== data.frequency) data.interval = 1;
  }
  if (has('interval')) {
    data.interval = Number(input.interval);
    if (!Number.isInteger(data.interval) || data.interval < 1 || data.interval > MAX_INTERVAL) throw new UserError('Please enter how often the bill comes back.');
  }
  if (has('nextDue')) {
    const ymd = String(input.nextDue).slice(0, 10);
    if (!isYmd(ymd) || ymd < '1990-01-01' || ymd > '2100-01-01') throw new UserError('Please enter a valid due date.');
    data.nextDue = fromYmd(ymd);
    // Keep the 31st as the 31st, also when this due date is in a short month.
    const day = Number(input.anchorDay);
    if (Number.isInteger(day) && day >= 1 && day <= 31) data.anchorDay = day;
    else if (!before.nextDue || toYmd(before.nextDue) !== ymd) data.anchorDay = Number(ymd.slice(8));
  }
  if (has('type')) data.type = input.type === 'income' ? 'income' : 'expense';
  if (has('category')) data.category = await isValidCategory(user.id, input.category) ? String(input.category) : 'other';
  if (has('currency') && input.currency) {
    data.currency = String(input.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(data.currency)) throw new UserError('Please use a three-letter currency code, such as USD.');
  }
  if (has('paymentMethod')) data.paymentMethod = oneLine(input.paymentMethod, 40) || null;
  if (has('autoLog')) data.autoLog = Boolean(input.autoLog);
  if (has('active')) data.active = Boolean(input.active);
  if (has('remaining')) {
    data.remaining = input.remaining === null || input.remaining === '' ? null : Math.round(Number(input.remaining));
    if (data.remaining !== null && !(data.remaining > 0 && data.remaining <= 600)) throw new UserError('Please enter how many payments are left.');
  }
  // Who changes the instalment, or how many there are, no longer pays off that one price.
  if (before.planLeft && ['amount', 'remaining'].some(key => key in data && data[key] !== before[key])) data.planLeft = null;
  const type = data.type ?? before.type ?? 'expense';
  const category = data.category ?? before.category ?? 'other';
  if (type === 'income' && !isIncomeCategory(category)) data.category = 'other-income';
  if (type === 'expense' && isIncomeCategory(category)) data.category = 'other';
  return data;
}

/**
 * What makes a bill the same bill. "Discovery life" and "Discovery medical" are two,
 * and so are "contract 1" and "contract 2"; "DSTV" and "MultiChoice" are one.
 */
function billKey(name) {
  // "Electricity bill" and "Gym membership" are paid as "electricity" and "gym".
  const text = normalizeMerchant(name).replace(/ (?:bill|payment|membership|subscription|debit order)$/, '');
  const known = findMerchant(name, { isName: true });
  return known?.alias === text ? normalizeMerchant(known.name) : text;
}

/**
 * Add a bill, or update the one with the same name. `earlier` is how that one was.
 * @param {Object} input - `total` is the price of something that is paid off in instalments, `until` the last day of a bill that ends
 * @param {{ isNew?: boolean }} [options] - isNew: it is meant as another bill, so an active one is left alone
 */
export const createRecurring = inTurn(async (user, input, { isNew = false } = {}) => {
  const data = await clean(user, { type: 'expense', frequency: 'monthly', interval: 1, ...input });
  if (!data.merchant || !data.amount) throw new UserError('A bill needs a name and an amount.');
  // 1000 in 3 payments is 1000, and not three times 333.33.
  const price = round2(Number(input.total)) || 0;
  const unsorted = data.type === 'income' ? 'other-income' : 'other';
  let guess = null;
  if (!input.category) {
    delete data.category;
    guess = await guessCategory(user.id, data.merchant, { income: data.type === 'income' });
  }
  const keyOf = isNew ? name => name.trim().toLowerCase() : billKey;
  const existing = (await prisma.recurring.findMany({ where: { userId: user.id, type: data.type }, orderBy: { active: 'desc' } }))
    .find(r => keyOf(r.merchant) === keyOf(data.merchant));
  if (existing?.active && isNew) {
    throw new UserError(`You already have a bill called "${existing.merchant}". Change that one, or give this one another name.`, { status: 409, code: 'EXISTS' });
  }
  const today = todayIn(user.timezone);
  if (input.until) {
    const { frequency, interval, nextDue = existing?.nextDue || fromYmd(today), anchorDay = existing?.anchorDay || Number(today.slice(8)) } = data;
    data.remaining = paymentsUntil({ frequency, interval, anchorDay }, toYmd(nextDue), input.until);
  }
  data.planLeft = data.remaining > 1 && Math.abs(price - data.amount * data.remaining) < data.amount ? price : null;
  if (existing) {
    const isSameDue = !data.nextDue || toYmd(data.nextDue) === toYmd(existing.nextDue);
    const bill = await prisma.recurring.update({
      where: { id: existing.id },
      data: {
        active: true, ...(!isSameDue && { paidSoFar: 0 }), ...(existing.remaining === 0 && { remaining: null }),
        ...(guess && existing.category === unsorted && { category: guess }), ...data,
      },
    });
    return { ...bill, earlier: existing };
  }
  await checkRoom(user, 'recurring');
  return {
    ...await prisma.recurring.create({ data: { nextDue: fromYmd(today), anchorDay: Number(today.slice(8)), currency: user.currency, category: guess || unsorted, ...data, userId: user.id } }),
    earlier: null,
  };
});

/** The update that makes a bill what it was before. */
export const restoreBill = (user, { id, userId, createdAt, homeAmount, ...data }) => prisma.recurring.updateMany({ where: { id, userId: user.id }, data });

export async function ownRecurring(user, id) {
  const bill = await prisma.recurring.findFirst({ where: { id: String(id), userId: user.id } });
  if (!bill) throw new UserError('That bill was not found.', { status: 404, code: 'NOT_FOUND' });
  return bill;
}

export const updateRecurring = inTurn(async (user, id, input) => {
  const before = await ownRecurring(user, id);
  const data = await clean(user, input, before);
  if (data.active && !before.active) {
    // Taken up again: what came due during the break is over.
    const today = todayIn(user.timezone);
    let due = toYmd(data.nextDue ?? before.nextDue);
    while (due < today) due = shiftDue({ ...before, ...data }, due);
    Object.assign(data, { nextDue: fromYmd(due), paidSoFar: 0, ...(before.remaining === 0 && !data.remaining && { remaining: null }) });
  }
  const isNextPeriod = data.nextDue && toYmd(data.nextDue) >= shiftDue(before, toYmd(before.nextDue));
  if (isNextPeriod || before.paidSoFar >= (data.amount ?? before.amount)) data.paidSoFar = 0;
  return prisma.recurring.update({ where: { id: before.id }, data });
});

/** @returns {Promise<Object>} the bill, with `kept` to bring it back with (restore.js) */
export const deleteRecurring = inTurn(async (user, id) => {
  const bill = await ownRecurring(user, id);
  const kept = await keepBill(user, bill);
  await prisma.$transaction([kept.save, prisma.recurring.delete({ where: { id: bill.id } })]);
  return { ...bill, kept: kept.id };
});

/** Bills by due date. `homeAmount` is in the person's own currency: use it to add up. */
export async function listRecurring(user, { includeInactive = false } = {}) {
  const bills = await prisma.recurring.findMany({
    where: { userId: user.id, ...(!includeInactive && { active: true }) },
    orderBy: { nextDue: 'asc' },
  });
  const rates = new Map([[user.currency, 1]]);
  for (const { currency } of bills) {
    if (!rates.has(currency)) rates.set(currency, await recentRate(currency, user.currency) || 0); // unknown: left out of the sums
  }
  return bills.map(b => ({ ...b, homeAmount: round2(b.amount * rates.get(b.currency)) }));
}

/** Find an active bill by (part of) its name. When it could be one of several, the error asks which and lists them as `bills`. */
export async function findRecurring(user, name) {
  const bills = await listRecurring(user);
  const [text, key] = [billKey(name), merchantKey(name)];
  if (!key) return null;
  const isPart = (a, b) => ` ${a}`.includes(` ${b}`) || ` ${b}`.includes(` ${a}`); // from the start of a word
  const found = [
    b => billKey(b.merchant) === text,
    b => merchantKey(b.merchant) === key && isPart(billKey(b.merchant), text),
    b => merchantKey(b.merchant) === key,
    b => isPart(merchantKey(b.merchant), key),
  ].map(test => bills.filter(test)).find(list => list.length) || [];
  if (found.length > 1) {
    const names = found.slice(0, 5).map(b => `*${b.merchant}* (${formatMoney(b.amount, b.currency)})`);
    const question = new UserError(`Which one do you mean: ${names.slice(0, -1).join(', ')} or ${names.at(-1)}? Please use its whole name.`);
    throw Object.assign(question, { bills: found });
  }
  return found[0] || null;
}

// ── Payments ─────────────────────────────────────────────────────────────────

const isNear = (total, amount, tolerance = AMOUNT_TOLERANCE) => Math.abs(total - amount) <= amount * tolerance;
const startsAlike = (a, b) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);

/**
 * The bill an entry pays, if any: the same name, about the same amount or a fair
 * part of it, and not long before it is due.
 * @param {Object[]} bills
 * @param {{ type, merchant, note, category, total, currency, ymd }} entry
 * @param {{ fromBank?: boolean }} options - on a bank statement names differ, but amounts are exact
 */
export function matchBill(bills, { type, merchant, note, category, total, currency, ymd }, { fromBank = false } = {}) {
  if (!(total > 0)) return null;
  const isExactly = b => [merchant, `${merchant} ${note}`].some(name => billKey(name) === billKey(b.merchant));
  const isAbout = b => isNear(total, toPay(b)) || isNear(total, b.amount) || (b.paidSoFar > 0 && total <= toPay(b))
    || (b.planLeft > 0 && isNear(total, b.planLeft, 1 - ENOUGH)) // all that is left of a plan, at once
    || (!fromBank && type === 'expense' && total < toPay(b) && total >= b.amount * SMALLEST_PART && !PAID_WHOLE.has(b.category) && isExactly(b));
  const daysEarly = b => diffDays(toYmd(b.nextDue), ymd);
  // Comparing names takes the most time, so it comes last: a statement has thousands of rows.
  const likely = bills.filter(b => b.active && b.type === type && b.currency === currency && isAbout(b) && daysEarly(b) <= earlyDays(b));
  const key = likely.length ? merchantKey(merchant) : '';
  if (!key) return null;

  const isNamed = b => (fromBank ? startsAlike(merchantKey(b.merchant), key) : merchantKey(b.merchant) === key || billKey(b.merchant) === billKey(merchant));
  const apart = b => Math.abs(total - toPay(b));
  const [named] = likely.filter(isNamed).sort((a, b) => isExactly(b) - isExactly(a) || apart(a) - apart(b));
  if (named) return named;

  const alike = likely.filter(b => {
    const days = Math.abs(daysEarly(b));
    // A salary is a salary, whoever pays it.
    if (type === 'income') return category === 'salary' && b.category === 'salary' && isNear(total, b.amount, 0.1) && days <= 10;
    // The bill says "Rent", the bank names the landlord. A small round amount proves too little.
    return fromBank && total === toPay(b) && days <= 4 && [b.category, 'other'].includes(category) && (total % 100 !== 0 || total >= 2000);
  });
  return alike.length === 1 ? alike[0] : null;
}

/** The bills to match a payment with, and those with one of the `ids` as well. */
export const activeBills = (user, ids = []) => prisma.recurring.findMany({ where: { userId: user.id, OR: [{ active: true }, { id: { in: ids } }] } });

/**
 * Refuse to pay a bill again that was paid somewhere else in the meantime: in the chat
 * while the dashboard was open, or by a second click.
 * @param {string} [due] - "YYYY-MM-DD", the due date they saw
 */
export function checkOpen(bill, due) {
  if (!bill.active && bill.remaining === 0) throw new UserError(`${bill.merchant} is paid already.`, { status: 409 });
  if (due && toYmd(bill.nextDue) > due) throw new UserError(`${bill.merchant} is not due on ${formatDay(due)} any more. The next one is ${formatDay(bill.nextDue)}.`, { status: 409 });
}

const CARD = 'credit card';

/**
 * Whether a bill is about this account: a credit card or a loan can be on the list of bills as well.
 * Whoever has one card may call it "FNB credit card" in one place, and just "credit card" in the other.
 */
export function isBillFor(bill, { name, isOnlyCard }) {
  const [said, own] = [bill.merchant, name].map(normalizeMerchant);
  const isThatCard = isOnlyCard && (said === CARD || (own === CARD && said.endsWith(` ${CARD}`)));
  return bill.type === 'expense' && (said === own || Boolean(isThatCard));
}

/** The due date to wait for after a payment: one that comes within days of it was paid with it. */
export const dueAfter = (bill, paidOn, due) => (diffDays(due, paidOn) <= earlyDays(bill) ? shiftDue(bill, due) : due);

/** Which due date a payment is for: the next one, the one before that, or an older one. */
function periodOf(bill, ymd) {
  const next = toYmd(bill.nextDue);
  const before = shiftDue(bill, next, -1);
  if (diffDays(next, ymd) <= earlyDays(bill)) return 'next';
  if (diffDays(before, ymd) > earlyDays(bill)) return 'older';
  return diffDays(next, ymd) <= diffDays(ymd, before) ? 'next' : 'before';
}

/**
 * What a payment changes on something with a fixed price, such as "tv 6000 over 6
 * months". All that is paid comes off that price: two instalments at once count as
 * two, and a bit more than one makes the last one smaller.
 */
function judgePlan(bill, { total, currency, ymd }, isPart) {
  const isTracked = bill.createdAt && ymd >= toYmd(bill.createdAt);
  if (!(total > 0) || !(isTracked || periodOf(bill, ymd) === 'next')) return { data: {} };
  const open = toPay(bill);
  const paid = currency === bill.currency ? total : open;
  const planLeft = Math.max(0, round2(bill.planLeft - paid));
  const isPaidOff = planLeft < bill.amount * (1 - ENOUGH);
  if (!isPaidOff && isPart !== false && paid < open * ENOUGH) {
    const paidSoFar = round2((bill.paidSoFar || 0) + paid);
    return { data: { paidSoFar, planLeft }, part: { paid: paidSoFar, toGo: round2(open - paid) } };
  }
  const remaining = isPaidOff ? 0 : Math.min(bill.remaining - 1, Math.ceil(planLeft / bill.amount - (1 - ENOUGH)));
  let nextDue = toYmd(bill.nextDue);
  for (let n = remaining; n < bill.remaining; n++) nextDue = shiftDue(bill, nextDue);
  const last = bill.lastPaidAt ? toYmd(bill.lastPaidAt) : ymd;
  return {
    data: {
      nextDue: fromYmd(nextDue), lastPaidAt: fromYmd(last > ymd ? last : ymd), paidSoFar: 0, remaining,
      planLeft: remaining ? planLeft : 0, ...(remaining === 0 && { active: false }),
    },
    finished: remaining === 0,
    tooMuch: Math.max(0, round2(paid - bill.planLeft)),
  };
}

/** What a payment changes on a bill, and what there is to say about it. */
function judgePayment(bill, { total, currency, ymd }, isPart) {
  if (bill.planLeft > 0 && bill.remaining > 0) return judgePlan(bill, { total, currency, ymd }, isPart);
  const due = toYmd(bill.nextDue);
  const last = bill.lastPaidAt && toYmd(bill.lastPaidAt);
  const isWhole = isNear(total, bill.amount);
  // A whole payment after yet another due date is not the rest of an old one.
  const soFar = isWhole && shiftDue(bill, due) <= ymd ? 0 : bill.paidSoFar || 0;
  const isPlan = (bill.remaining ?? null) !== null;
  const countDown = () => {
    if (!isPlan) return {};
    const remaining = Math.max(0, bill.remaining - 1);
    return { remaining, ...(remaining === 0 && { active: false }) };
  };

  let period = total > 0 ? (isOnce(bill) ? 'next' : periodOf(bill, ymd)) : 'older';
  // Instalments may be paid far ahead, also several on one day.
  if (period === 'older' && total > 0 && isPlan && last && ymd >= last) period = 'next';
  if (period === 'before') {
    const wasPaid = last && diffDays(shiftDue(bill, due, -1), last) <= earlyDays(bill);
    // A part of a due date that went by without a payment: that one is open until the parts add up.
    const isLess = currency === bill.currency && total < bill.amount * ENOUGH && (isPart ?? !isWhole);
    if (!soFar && !wasPaid && isLess) {
      return { data: { nextDue: fromYmd(shiftDue(bill, due, -1)), paidSoFar: total }, part: { paid: total, toGo: round2(bill.amount - total) } };
    }
    if (soFar || isPart || (isPlan && wasPaid)) period = 'next';
    else {
      const data = { lastPaidAt: fromYmd(last > ymd ? last : ymd), ...countDown() };
      return { data, isExtra: Boolean(wasPaid), finished: data.remaining === 0 };
    }
  }
  if (period === 'older') return { data: {} };

  const isSameMoney = currency === bill.currency;
  const sum = round2(soFar + total);
  if (isSameMoney && sum < bill.amount * ENOUGH && (isPart ?? (soFar > 0 || !isWhole))) {
    return { data: { paidSoFar: sum }, part: { paid: sum, toGo: round2(bill.amount - sum) } };
  }

  let paidFor = due;
  let missed = 0;
  for (let next = shiftDue(bill, due); !soFar && next <= ymd; next = shiftDue(bill, next)) { paidFor = next; missed++; }
  const isNewPrice = isSameMoney && !soFar && isWhole;
  const data = {
    nextDue: fromYmd(shiftDue(bill, paidFor)), lastPaidAt: fromYmd(ymd), paidSoFar: 0, ...(isNewPrice && { amount: total }), ...countDown(),
  };
  return {
    data, paidFor, missed,
    finished: data.remaining === 0,
    wasOnce: isOnce(bill),
    priceChange: isNewPrice && Math.abs(total - bill.amount) >= Math.max(1, bill.amount * 0.01) ? { from: bill.amount, to: total } : null,
    keepsPrice: isSameMoney && !soFar && !isWhole,
  };
}

const DAYS = new Set(['nextDue', 'lastPaidAt']);
const plain = (key, value) => (DAYS.has(key) && value ? toYmd(value) : value ?? null);

/**
 * Work out a payment without saving anything, so an import can go through
 * hundreds of them.
 *
 * A late payment is for the oldest due date still open, unless whole periods went
 * by. Clearly less than the bill is a part payment: the due date stays until the
 * parts add up. A small difference is a new price; a big one is not.
 *
 * @param {Object} bill
 * @param {{ total: number, currency: string, ymd: string }} payment
 * @param {{ isPart?: boolean }} said - when the person told us; otherwise the amount decides
 * @returns {{ data: Object, record: Object, bill: Object }} what to save on the bill, what to
 *   keep with the entry to take it back later, and the bill afterwards with what to say about it
 */
export function planPayment(bill, payment, { isPart } = {}) {
  const { data, ...result } = judgePayment(bill, payment, isPart);
  const changed = Object.keys(data).filter(key => plain(key, data[key]) !== plain(key, bill[key]));
  return {
    data,
    record: {
      due: toYmd(data.nextDue ?? bill.nextDue),
      set: Object.fromEntries(changed.map(key => [key, [plain(key, bill[key]), plain(key, data[key])]])),
    },
    bill: { ...bill, ...data, ...result },
  };
}

/**
 * Find the bills that new entries pay, such as the rows of a bank statement, and those
 * that are settled by paying off a card. Adds `recurringId` and `billChange` to them.
 * @param {Object[]} entries - as they will be saved
 * @param {Map<Object, Object>} [payoffs] - transfers, each with the card or loan that it pays off
 * @param {{ isPart?: boolean }} [said] - as for planPayment(), about the transfers
 * @returns {Promise<{ updates: Promise[], bills: Object[] }>} what to save together with the entries, and
 *   the bills afterwards with what to say about them
 */
export async function matchPayments(user, entries, payoffs = new Map(), said = {}) {
  const all = entries.length || payoffs.size ? await activeBills(user) : [];
  const changes = new Map();
  const pay = (item, bill, payment, how) => {
    const { data, record, bill: after } = planPayment(bill, payment, how);
    Object.assign(item, { recurringId: bill.id, billChange: record });
    Object.assign(bill, data);
    changes.set(bill, { data: { ...changes.get(bill)?.data, ...data }, after });
  };
  const inOrder = items => [...items].sort((a, b) => a.date - b.date);
  if (all.length) {
    for (const entry of inOrder(entries)) {
      const payment = { ...entry, ymd: toYmd(entry.date) };
      const bill = matchBill(all, payment, { fromBank: true });
      if (bill) pay(entry, bill, payment);
    }
    for (const transfer of inOrder(payoffs.keys())) {
      const bill = all.find(b => b.active && b.currency === user.currency && isBillFor(b, payoffs.get(transfer)));
      if (bill) pay(transfer, bill, { total: transfer.amount, currency: user.currency, ymd: toYmd(transfer.date) }, said);
    }
  }
  return {
    updates: [...changes].map(([{ id }, { data }]) => prisma.recurring.update({ where: { id }, data })),
    bills: [...changes.values()].map(c => c.after),
  };
}

/**
 * Money paid back to somebody ticks off the bill that reminds them of it. It is no expense.
 * @returns {Promise<{ before: Object, bill: Object }>} the bill as it was, and afterwards with what to say about it
 */
export const tickOff = inTurn(async (user, id, { total, ymd }) => {
  const before = await ownRecurring(user, id);
  const { data, bill } = planPayment(before, { total, currency: before.currency, ymd });
  await prisma.recurring.update({ where: { id: before.id }, data });
  return { before, bill };
});

/** Whether a payment is the newest one of its bill, which may still be changed freely. */
export const isLatestPayment = (bill, record) => toYmd(bill.nextDue) === record?.due;

/** What to save on a bill to take a payment back. */
export function takeBack(bill, record) {
  const data = {};
  for (const [key, [before, after]] of Object.entries(record?.set || {})) {
    if (key === 'remaining') {
      if (bill.remaining === null) continue;
      data.remaining = bill.remaining + before - after;
      if (bill.remaining === 0 && data.remaining > 0) data.active = true;
    } else if (key === 'planLeft') {
      if (bill.planLeft !== null) data.planLeft = round2(bill.planLeft + before - after);
    } else if (!isLatestPayment(bill, record)) {
      continue; // a later payment moved the bill on
    } else if (key === 'paidSoFar') {
      data.paidSoFar = Math.max(0, round2(bill.paidSoFar + before - after));
    } else if (plain(key, bill[key]) === after) {
      data[key] = DAYS.has(key) && before ? fromYmd(before) : before;
    }
  }
  return data;
}

/** @param {{ recurringId: string, record: Object }[]} payments - to take back, in this order */
async function changeBack(payments) {
  if (!payments.length) return [];
  const bills = await prisma.recurring.findMany({ where: { id: { in: payments.map(p => p.recurringId) } } });
  return bills.flatMap(bill => {
    const data = {};
    for (const p of payments) if (p.recurringId === bill.id) Object.assign(data, takeBack({ ...bill, ...data }, p.record));
    return Object.keys(data).length ? [prisma.recurring.update({ where: { id: bill.id }, data })] : [];
  });
}

const paymentsIn = entries => entries.filter(e => e.recurringId && e.billChange)
  .sort((a, b) => a.billChange.due.localeCompare(b.billChange.due) || new Date(a.date) - new Date(b.date));

/** The updates that put bills back when these entries or transfers are deleted. */
export const undoPayments = entries => changeBack(paymentsIn(entries).reverse().map(({ recurringId, billChange }) => ({ recurringId, record: billChange })));

/** The updates that count them again, when they come back. */
export const redoPayments = entries => changeBack(paymentsIn(entries).map(({ recurringId, billChange: { due, set = {} } }) => ({
  recurringId,
  // Taking back that it was taken back.
  record: { due: set.nextDue?.[0] ?? due, set: Object.fromEntries(Object.entries(set).map(([key, [before, after]]) => [key, [after, before]])) },
})));

/** Skip one due date without logging anything. A single payment has no next one: it is off the list. */
export const skipRecurring = inTurn(async (user, id) => {
  const bill = await ownRecurring(user, id);
  const data = isOnce(bill) ? { active: false, remaining: 0 } : { nextDue: fromYmd(shiftDue(bill, toYmd(bill.nextDue))), paidSoFar: 0 };
  return prisma.recurring.update({ where: { id: bill.id }, data });
});

/**
 * What is due from `start` up to (not including) `end`, repeats included.
 * `amount` and `homeAmount` leave out what was already paid towards it.
 */
export function dueBetween(bills, startYmd, endYmd) {
  const due = [];
  for (const bill of bills) {
    let ymd = toYmd(bill.nextDue);
    let next = { ...bill, remaining: bill.remaining ?? Infinity }; // as it is after the payments before
    const add = () => {
      const amount = toPay(next);
      due.push({ bill, date: ymd, overdue: ymd < startYmd, amount, homeAmount: round2(bill.homeAmount * amount / bill.amount) });
      next = { ...next, paidSoFar: 0, remaining: next.remaining - 1, planLeft: next.planLeft && round2(next.planLeft - amount) };
    };
    // Overdue bills still have to be paid, so they count once.
    if (ymd < startYmd && next.remaining > 0) add();
    while (ymd < startYmd) ymd = shiftDue(bill, ymd);
    for (; ymd < endYmd && next.remaining > 0; ymd = shiftDue(bill, ymd)) add();
  }
  return due.sort((a, b) => a.date.localeCompare(b.date));
}

// ── Detection ────────────────────────────────────────────────────────────────

const PATTERNS = [
  { frequency: 'weekly', min: 6, max: 8, times: 4 },
  { frequency: 'weekly', interval: 2, min: 13, max: 15, times: 4 },
  { frequency: 'monthly', min: 26, max: 35, times: 3 },
  { frequency: 'monthly', interval: 3, min: 84, max: 98, times: 3 },
  { frequency: 'yearly', min: 350, max: 380, times: 2 },
];
const VARIABLE = new Set(['utilities', 'home', 'insurance', 'airtime', 'education']);

const median = numbers => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];

/** Past expenses that repeat like a bill but are not tracked as one yet. */
export async function suggestRecurring(user, today = todayIn(user.timezone)) {
  const [found, bills] = await Promise.all([
    prisma.receipt.findMany({
      where: { userId: user.id, type: 'expense', recurringId: null, total: { gt: 0 }, date: { gte: fromYmd(addDays(today, -800)) } },
      select: { id: true, merchant: true, total: true, currency: true, date: true, category: true, paymentMethod: true, slipId: true, slipTotal: true },
      orderBy: { date: 'asc' },
    }),
    listRecurring(user, { includeInactive: true }), // a paused bill was dismissed on purpose
  ]);
  // A payment that was divided over categories is still one payment.
  const entries = found.filter(e => !e.slipId || e.slipId === e.id).map(e => ({ ...e, total: e.slipTotal ?? e.total }));
  const known = new Set(bills.map(b => merchantKey(b.merchant)));
  const groups = Map.groupBy(entries, e => `${merchantKey(e.merchant)}|${e.currency}`);

  const suggestions = [];
  for (const [key, group] of groups) {
    if (known.has(key.split('|')[0])) continue;
    for (const { frequency, interval = 1, min, max, times } of PATTERNS) {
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
      const paidOn = toYmd(latest.date);
      let nextDue = shiftDue({ frequency, interval, anchorDay }, paidOn);
      // Due on the 30th but paid on the 1st: the next one is not two months away.
      if (diffDays(nextDue, paidOn) > max + 7) nextDue = addMonths(nextDue, -1, anchorDay);
      suggestions.push({
        key: key.split('|')[0], entryIds: group.map(e => e.id), lastPaidAt: latest.date,
        merchant: latest.merchant, amount: latest.total, currency: latest.currency, category: latest.category,
        paymentMethod: latest.paymentMethod, frequency, interval, times: group.length, nextDue, anchorDay,
      });
      break;
    }
  }
  return suggestions.sort((a, b) => b.amount - a.amount);
}

/** Track a suggested bill, or (accept = false) never suggest it again. */
export const answerSuggestion = inTurn(async (user, key, accept, today) => {
  const found = (await suggestRecurring(user, today)).find(s => s.key === key);
  if (!found) return null;
  const { key: _key, times, entryIds, lastPaidAt, ...input } = found;
  const bill = await createRecurring(user, { ...input, active: accept });
  if (accept) {
    await prisma.$transaction([
      prisma.receipt.updateMany({ where: { id: { in: entryIds } }, data: { recurringId: bill.id } }),
      prisma.recurring.update({ where: { id: bill.id }, data: { lastPaidAt } }),
    ]);
  }
  return bill;
});
