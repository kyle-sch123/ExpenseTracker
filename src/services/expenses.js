// Creating, changing and deleting entries (money out and money in). Chat, web,
// photos and imports all go through here, so the same rules apply everywhere.

import { Prisma } from '@prisma/client';
import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { addDays, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { forget, inTurn, remember } from '../utils/turns.js';
import { cut } from '../utils/text.js';
import { EXPENSE_CATEGORIES, isIncomeCategory } from '../config/categories.js';
import { TAX_CATEGORIES } from '../config/tax.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { customCategories, guessCategory, isValidCategory } from './categories.js';
import { findRule, findRules, learnRule } from './rules.js';
import { getRate, recentRate } from './fx.js';
import { chooseAccount, followPayment, loanFor, ownAccounts } from './accounts.js';
import { checkRoom } from './room.js';
import { activeBills, changedPayment, checkOpen, isLatestPayment, matchBill, ownRecurring, planPayment, restoreBill, withoutPayments } from './recurring.js';
import { NO_RATE, countShares, readClaim, rescaleDebts, sharesOf } from './debts.js';
import { budgetAlerts, ownBudgets } from './budgets.js';
import { dropSlips, eraseRemoved, keepEntries } from './removed.js';

const MAX_AMOUNT = 100_000_000;
const GENERIC_MERCHANTS = new Set(['manual expense', 'unknown merchant', 'income', 'expense']);
// "Groceries 500" names a category, not a shop, so there is nothing to learn from it.
const CATEGORY_NAMES = new Set(EXPENSE_CATEGORIES.flatMap(c => [merchantKey(c.label), merchantKey(c.key)]));

// ── Cleaning input ───────────────────────────────────────────────────────────

/** Hide anything that looks like a bank card number. */
export function maskCards(text) {
  return String(text).replace(/\b(?:\d[ -]?){12,18}\d\b/g, match => {
    const digits = match.replace(/\D/g, '');
    const sum = [...digits].reverse().reduce((total, d, i) => {
      const n = i % 2 ? Number(d) * 2 : Number(d);
      return total + (n > 9 ? n - 9 : n);
    }, 0);
    return sum % 10 === 0 ? `••••${digits.slice(-4)}` : match;
  });
}

export function cleanText(value, max) {
  if (value === null || value === undefined) return null;
  const text = maskCards(String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim());
  return cut(text, max) || null;
}

function cleanAmount(value, name = 'amount') {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/\s/g, '') || NaN);
  if (!Number.isFinite(n) || Math.abs(n) >= MAX_AMOUNT) throw new UserError(`Please enter a valid ${name}.`);
  return round2(n);
}

const optionalAmount = (value, name) => (value === null || value === undefined || value === '' ? null : cleanAmount(value, name));

/** VAT, tip and subtotal of a refund come back too, so they are negative as well. */
const withSignOf = (total, value) => (value && total ? Math.abs(value) * Math.sign(total) : value);

function cleanDay(value, name = 'date') {
  const ymd = value instanceof Date ? toYmd(value) : String(value).slice(0, 10);
  if (!isYmd(ymd) || ymd < '1990-01-01' || ymd > '2100-01-01') throw new UserError(`Please enter a valid ${name}.`);
  return ymd;
}

export function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(/[,\s]+/);
  return [...new Set(list
    .map(t => String(t).toLowerCase().replace(/^#/, '').replace(/[^\p{L}\d_-]/gu, '')).map(t => cut(t, 30))
    .filter(Boolean))].slice(0, 10);
}

function cleanItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 300).filter(Boolean).map(item => {
    const number = (value, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : fallback);
    const quantity = number(item.quantity, 1) || 1;
    const total = number(item.total, null);
    const unitPrice = number(item.unitPrice ?? item.unit_price, null);
    return {
      name: cleanText(item.name, 200) || 'Item',
      quantity: Math.round(quantity * 1000) / 1000,
      unitPrice: round2(unitPrice ?? (total ?? 0) / quantity),
      total: round2(total ?? (unitPrice ?? 0) * quantity),
      category: cleanText(item.category, 40),
    };
  });
}

/**
 * Value in the user's own currency on the day of the purchase. Without a rate it
 * counts as nothing until repairExchangeRates() finds one: 20 francs are not R 20.
 */
async function convert(user, total, currency, ymd) {
  if (currency === user.currency) return { fxRate: null, homeTotal: total };
  // Asked once for everything in a message.
  const fxRate = await remember(`rate:${currency}:${user.currency}:${ymd}`, () => getRate(currency, user.currency, ymd));
  return { fxRate, homeTotal: fxRate ? round2(total * fxRate) : 0 };
}

/** What a new amount, currency or date does to that value. */
async function revalue(user, before, data) {
  if (data.total === undefined && !data.currency && !data.date) return {};
  const currency = data.currency ?? before.currency;
  const value = await convert(user, data.total ?? before.total, currency, toYmd(data.date ?? before.date));
  const reviewReasons = before.reviewReasons.filter(r => r !== 'no-rate');
  if (currency !== user.currency && !value.fxRate) reviewReasons.push('no-rate');
  return { ...value, reviewReasons, needsReview: reviewReasons.length > 0 };
}

// ── Who can see what ─────────────────────────────────────────────────────────

/** Entries someone may see: their own ("me"), what their household shares ("home"), or both. */
export function visibleTo(user, view = 'all') {
  if (!user.householdId || view === 'me') return { userId: user.id };
  if (view === 'home') return { householdId: user.householdId };
  return { OR: [{ userId: user.id }, { householdId: user.householdId }] };
}

/** An entry the user may change. Only the person who logged it can. */
export async function ownEntry(user, id) {
  const where = { id: String(id), userId: user.id };
  const [entry, items] = await Promise.all([
    prisma.receipt.findFirst({ where, include: { recurring: true } }),
    prisma.receiptItem.findMany({ where: { receipt: where }, orderBy: { id: 'asc' } }),
  ]);
  if (!entry) throw new UserError('That expense was not found.', { status: 404, code: 'NOT_FOUND' });
  return { ...entry, items };
}

// ── Duplicates ───────────────────────────────────────────────────────────────

/** Entries that may be the same purchase: the identical file, and the same amount within a day. */
function findSimilar(user, { input: { fileHash }, type, total, currency, ymd }) {
  const amount = { gte: total - 0.005, lte: total + 0.005 };
  return Promise.all([
    fileHash ? prisma.receipt.findFirst({ where: { userId: user.id, fileHash }, orderBy: { createdAt: 'desc' } }) : null,
    prisma.receipt.findMany({
      where: {
        AND: [visibleTo(user), { OR: [{ slipId: null, total: amount }, { slipTotal: amount }] }],
        type,
        currency,
        date: { gte: fromYmd(addDays(ymd, -1)), lte: fromYmd(addDays(ymd, 1)) },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ]);
}

// Two people often pay the same small amount on one day: a taxi of R 15, or a coffee each.
const isWorthAsking = ({ total, currency }) => Math.abs(total) >= (currency === 'ZAR' ? 100 : 10);

/** What others at home logged that may be the same purchase, for each of the drafts. One lookup for all of them. */
async function findAtHome(user, drafts) {
  const shared = drafts.filter(d => d.type === 'expense' && !d.input.isPrivate && isWorthAsking(d));
  if (!user.householdId || !shared.length) return () => [];
  const days = shared.map(d => d.ymd).sort();
  const theirs = await prisma.receipt.findMany({
    where: {
      householdId: user.householdId, userId: { not: user.id }, type: 'expense', slipId: null, total: { in: shared.map(d => d.total) },
      date: { gte: fromYmd(days[0]), lte: fromYmd(days.at(-1)) },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const taken = new Set(); // one of theirs is one of these
  return draft => (shared.includes(draft) ? theirs.filter(e => e.total === draft.total && e.currency === draft.currency && toYmd(e.date) === draft.ymd && !taken.has(e.id)) : [])
    .map(e => ({ ...e, take: () => taken.add(e.id) }));
}

const MINUTES = 60_000;
const isALot = ({ total, currency }) => Math.abs(total) >= (currency === 'ZAR' ? 1000 : 100);
/** The same line once more: it was sent again because the answer took long, or it really was a second one. */
async function findSentTwice(user, drafts) {
  const theirs = await prisma.receipt.findMany({
    where: { userId: user.id, slipId: null, total: { in: drafts.map(d => d.total) }, date: { in: drafts.map(d => fromYmd(d.ymd)) }, createdAt: { gte: new Date(Date.now() - 1440 * MINUTES) } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return draft => theirs.filter(e => e.total === draft.total && e.currency === draft.currency && e.type === draft.type && toYmd(e.date) === draft.ymd
    && merchantKey(e.merchant) === merchantKey(draft.merchant) && (isALot(e) || Date.now() - e.createdAt < 10 * MINUTES));
}

/**
 * The one of those that is the same purchase: at the same shop, or in the same
 * category on the same day for a typed "petrol 500" followed by the slip.
 */
function pickDuplicate([sameFile, candidates], { merchant, category, ymd }) {
  if (sameFile) return { entry: sameFile, exact: true };
  const key = merchantKey(merchant);
  const match = candidates.find(c => {
    const other = merchantKey(c.merchant);
    if (other === key || GENERIC_MERCHANTS.has(other) || GENERIC_MERCHANTS.has(key)) return true;
    const oneIsTyped = !findMerchant(c.merchant, { isName: true }) || !findMerchant(merchant, { isName: true });
    return oneIsTyped && c.category === category && toYmd(c.date) === ymd;
  });
  return match ? { entry: match, exact: false } : null;
}

// ── Create ───────────────────────────────────────────────────────────────────

/** What can be told from the input alone. */
function readInput(user, input, today) {
  const type = input.type === 'income' ? 'income' : 'expense';
  const total = cleanAmount(input.amount ?? input.total);
  if (total === 0 && !input.isUnread) throw new UserError('The amount cannot be zero.');
  const code = String(input.currency || '').toUpperCase();
  return {
    type,
    total,
    currency: /^[A-Z]{3}$/.test(code) ? code : user.currency,
    ymd: input.date ? cleanDay(input.date) : today,
    merchant: cleanText(input.merchant, 120) || (type === 'income' ? 'Income' : 'Manual expense'),
    paymentMethod: cleanText(input.paymentMethod, 40),
    learnedCategory: type === 'expense' && !input.categoryIsExplicit, // a correction made earlier for this shop beats a guess, not a choice
  };
}

/**
 * Save entries that belong together, such as everything in one message: all of
 * them or none. "Undo" takes them back together.
 *
 * @param {Object} user
 * @param {{ input: Object, bill?: Object, due?: string, isPart?: boolean, isAnother?: boolean }[]} wanted
 *   input  - amount, currency, merchant, category, date, ... Only `amount` is required.
 *            `isUnread` keeps a slip whose amount could not be read, to be filled in later.
 *   bill   - the bill it pays; otherwise one is looked for by name
 *   due    - the due date they saw on that bill, so nobody pays it twice
 *   isPart - whether it is only a part of that bill, when that was said
 *   isAnother - it was said that this is one more: "another coffee 45", "the other half of the rent"
 * @param {Object} options
 * @param {string}  options.source
 * @param {string}  [options.batchId]
 * @param {string}  [options.today]    - "YYYY-MM-DD" the message was sent
 * @param {boolean|'home'|'typed'} [options.findDuplicates] - whether the same purchase may be there already; "home": only look at what others at home logged;
 *   "typed": also at what they sent themselves a moment ago
 * @returns {Promise<{ results: { entry, duplicate, bill }[], alerts: string[] }>}
 */
export const createEntries = inTurn(async (user, wanted, {
  source = 'manual', batchId, today = todayIn(user.timezone), findDuplicates = false,
} = {}) => {
  batchId ||= nanoid(12);
  const startedAt = Date.now();
  const drafts = wanted.map(w => ({ ...w, ...readInput(user, w.input, today) }));

  // Everything to look up, at the same time: the database may be far away. The bills
  // are read again, because a payment just before this one may have changed them.
  const [ruleFor, values, similar, atHome, sentTwice, bills, accounts, budgets] = await Promise.all([
    findRules(user.id, drafts.filter(d => d.learnedCategory).map(d => d.merchant)),
    Promise.all(drafts.map(d => convert(user, d.total, d.currency, d.ymd))),
    Promise.all(drafts.map(d => (findDuplicates === true ? findSimilar(user, d) : null))),
    typeof findDuplicates === 'string' ? findAtHome(user, drafts) : () => [],
    findDuplicates === 'typed' ? findSentTwice(user, drafts) : () => [],
    activeBills(user, drafts.map(d => String(d.bill?.id))),
    ownAccounts(user),
    ownBudgets(user),
    customCategories(user.id),
    checkRoom(user, 'receipt', drafts.length),
  ]);

  const rows = [];
  const items = [];
  const claims = [];
  const paid = new Map(); // what changes on each bill
  const results = [];
  for (const [i, { input, type, total, currency, ymd, merchant, paymentMethod, ...draft }] of drafts.entries()) {
    const { fxRate, homeTotal } = values[i];
    const rule = draft.learnedCategory ? ruleFor(merchant) : null;
    let category = rule?.category || input.category || null;
    category ||= await guessCategory(user.id, merchant, { income: type === 'income' });
    if (type === 'income' && !isIncomeCategory(category)) category = 'other-income';
    if (!category || !(await isValidCategory(user.id, category))) category = 'other';

    const reviewReasons = [...(input.reviewReasons || [])];
    if (currency !== user.currency && !fxRate) reviewReasons.push('no-rate');
    const duplicate = pickDuplicate(similar[i] || [null, draft.isAnother ? [] : [...sentTwice(drafts[i]), ...atHome(drafts[i])]], { merchant, category, ymd });
    duplicate?.entry.take?.();
    if (duplicate) reviewReasons.push('duplicate');

    const bill = draft.bill ? bills.find(b => b.id === draft.bill.id) || await ownRecurring(user, draft.bill.id)
      : matchBill(bills, { type, merchant, note: input.note, category, total, currency, ymd, paymentMethod, isBought: input.isBought || input.items?.length > 0 });
    if (draft.bill) checkOpen(bill, draft.due);
    const isBusiness = Boolean(input.isBusiness) || input.taxCategory === 'business' || rule?.isBusiness === true || bill?.isBusiness === true;
    if (bill && type === 'income' && category === 'other-income') category = bill.category; // it says what the money is for
    const payment = bill && planPayment(bill, { total, currency, ymd }, { isPart: draft.isPart });
    if (payment) {
      Object.assign(bill, payment.data); // the next one in this message may pay it as well
      paid.set(bill.id, { ...paid.get(bill.id), ...payment.data });
    }

    const id = nanoid();
    let claim = null;
    if (input.claimFrom && type === 'expense') {
      if (currency !== user.currency && !fxRate) throw new UserError(NO_RATE);
      const amount = input.claimAmount && input.claimCurrency === currency ? round2(input.claimAmount * homeTotal / total) : input.claimAmount;
      claim = readClaim(user, { person: input.claimFrom, amount }, homeTotal);
      claims.push({ ...claim, isClaim: true, note: merchant, userId: user.id, receiptId: id });
    }
    items.push(...cleanItems(input.items).map(item => ({ ...item, receiptId: id })));
    rows.push({
      id,
      createdAt: new Date(startedAt + i), // in the order they were written
      type,
      source,
      merchant,
      merchantAddress: cleanText(input.merchantAddress, 300),
      date: fromYmd(ymd),
      time: /^\d{1,2}:\d{2}$/.test(input.time || '') ? input.time.padStart(5, '0') : null,
      subtotal: withSignOf(total, optionalAmount(input.subtotal, 'subtotal')),
      tax: withSignOf(total, optionalAmount(input.tax, 'VAT amount')),
      tip: withSignOf(total, optionalAmount(input.tip, 'tip')),
      total,
      currency,
      fxRate,
      homeTotal,
      paidBack: claim?.amount || 0,
      paymentMethod,
      accountId: chooseAccount(accounts, { accountId: input.accountId, paymentMethod, merchant }),
      loanId: (type === 'expense' && loanFor(accounts, merchant, bill?.merchant)?.id) || null,
      category,
      tags: cleanTags(input.tags),
      note: cleanText(input.note, 500),
      isBusiness,
      taxCategory: TAX_CATEGORIES.some(t => t.key === input.taxCategory) ? input.taxCategory : (isBusiness ? 'business' : null),
      vatNumber: cleanText(input.vatNumber, 20),
      invoiceNumber: cleanText(input.invoiceNumber, 60),
      needsReview: reviewReasons.length > 0,
      reviewReasons,
      duplicateOfId: duplicate?.entry.id || null,
      warrantyUntil: input.warrantyUntil ? fromYmd(cleanDay(input.warrantyUntil, 'warranty date')) : null,
      returnBy: input.returnBy ? fromYmd(cleanDay(input.returnBy, 'return date')) : null,
      imageUrl: input.filePath || null,
      fileType: input.fileType || null,
      fileHash: input.fileHash || null,
      rawJson: input.rawJson ? cut(maskCards(input.rawJson), 100_000) : null,
      batchId,
      userId: user.id,
      householdId: input.isPrivate ? null : user.householdId,
      ...(payment && { recurringId: bill.id, billChange: payment.record }),
    });
    results.push({ duplicate, bill: payment?.bill || null });
  }

  // A single statement needs no transaction, which would take three trips.
  const [saved, savedItems = []] = await prisma.$transaction([
    rows.length === 1 ? prisma.receipt.create({ data: rows[0] }) : prisma.receipt.createManyAndReturn({ data: rows }),
    ...(items.length ? [prisma.receiptItem.createManyAndReturn({ data: items })] : []),
    ...(claims.length ? [prisma.debt.createMany({ data: claims })] : []),
    ...[...paid].map(([id, data]) => prisma.recurring.update({ where: { id }, data })),
  ]);
  const entries = rows.map(({ id }) => ({
    ...[].concat(saved).find(e => e.id === id), items: items.length ? savedItems.filter(item => item.receiptId === id) : [],
  }));
  return { results: results.map((r, i) => ({ entry: entries[i], ...r })), alerts: await budgetAlerts(user, entries, today, budgets) };
});

/**
 * Save one entry. See createEntries() for what is in `input` and the rest.
 * @returns {Promise<{ entry, duplicate, bill, alerts: string[] }>}
 */
export async function createEntry(user, input, { bill, due, isPart, ...options } = {}) {
  const { results: [result], alerts } = await createEntries(user, [{ input, bill, due, isPart }], options);
  return { ...result, alerts };
}

// ── Change ───────────────────────────────────────────────────────────────────

/** What a purchase came to, also when it is divided over categories (services/parts.js). */
export const wholeSlip = entry => entry.slipTotal ?? entry.total;

// What holds for the whole slip changes for all of its parts at once.
const OF_THE_SLIP = ['merchant', 'date', 'currency', 'paymentMethod', 'accountId', 'householdId', 'vatNumber', 'invoiceNumber', 'slipTotal'];

/** The other parts of a divided slip, with what changes on them. */
async function changeOtherParts(user, before, data) {
  if (!before.slipId) return [];
  if (data.total !== undefined) data.slipTotal = round2(before.slipTotal + data.total - before.total);
  const same = Object.fromEntries(OF_THE_SLIP.filter(key => data[key] !== undefined).map(key => [key, data[key]]));
  if (!Object.keys(same).length) return [];
  const others = await prisma.receipt.findMany({
    where: { userId: user.id, slipId: before.slipId, NOT: { id: before.id } }, include: { recurring: true },
  });
  return Promise.all(others.map(async part => ({ before: part, data: { ...same, ...await revalue(user, part, same) } })));
}

/**
 * Work out what a change of the entry means for the bill it pays. Now that its
 * name or amount is right it may turn out to pay one, or another one.
 * @returns {Promise<{ id: string|null, record: Object, bill: Object|null, updates: Promise[] }|null>}
 */
async function changePayment(user, bills, before, data) {
  const after = { ...before, ...data };
  const { type, merchant, note, category, currency, paymentMethod } = after;
  const total = wholeSlip(after);
  const payment = { type, merchant, note, category, total, currency, ymd: toYmd(after.date), paymentMethod };
  const isAlike = merchant === before.merchant && type === before.type;
  if (isAlike && total === wholeSlip(before) && currency === before.currency && +after.date === +before.date) return null;

  const known = before.billChange && before.recurring;
  const other = known && isAlike ? null : matchBill(bills, payment);
  if (other && other.id !== before.recurring?.id) {
    const plan = planPayment(other, payment);
    const left = known ? (await withoutPayments(user, [before])).updates : [];
    return { id: other.id, record: plan.record, bill: plan.bill, updates: [...left, prisma.recurring.update({ where: { id: other.id }, data: plan.data })] };
  }
  if (!known) return null;
  if (known.type !== type) return { id: null, record: Prisma.DbNull, bill: null, updates: (await withoutPayments(user, [before])).updates };
  return { id: known.id, ...await changedPayment(user, known, before.id, payment) };
}

/** What a shop or a thing is filed under, as they taught it or as it is known. */
export const categoryOfShop = async (userId, merchant) => (await findRule(userId, merchant))?.category || guessCategory(userId, merchant);

/**
 * Change an entry. Only the fields present in `patch` are touched. A new
 * category is remembered for the shop unless `learn` is false.
 * @returns {Promise<{ entry, before, learned: Object|null, bill: Object|null, shares: Object|null, alerts: string[] }>}
 */
export const updateEntry = inTurn(async (user, id, patch, { learn = true, today = todayIn(user.timezone) } = {}) => {
  // Whatever it may take, looked up at the same time: the database may be far away.
  const [before, bills, accounts, owed, budgets] = await Promise.all([
    ownEntry(user, id), activeBills(user), ownAccounts(user), sharesOf(user, id), ownBudgets(user), customCategories(user.id),
  ]);
  const data = {};
  const has = key => patch[key] !== undefined;

  if (has('merchant')) {
    data.merchant = cleanText(patch.merchant, 120);
    if (!data.merchant) throw new UserError('Please enter a shop or description.');
  }
  if (has('type')) data.type = patch.type === 'income' ? 'income' : 'expense';
  if (has('total') || has('amount')) {
    data.total = cleanAmount(patch.total ?? patch.amount);
    if (data.total === 0) throw new UserError('The amount cannot be zero.');
  }
  if (has('currency')) {
    data.currency = String(patch.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(data.currency)) throw new UserError('Please use a three-letter currency code, such as USD.');
  }
  if (has('date')) data.date = fromYmd(cleanDay(patch.date));
  if (has('category')) {
    if (!(await isValidCategory(user.id, patch.category))) throw new UserError('That category does not exist.');
    data.category = String(patch.category);
  } else if (data.merchant && (data.type ?? before.type) === 'expense') {
    // Another shop sells other things, so a category that came with the old one goes with it.
    const [old, next] = await Promise.all([before.merchant, data.merchant].map(name => categoryOfShop(user.id, name)));
    if (next && [old, 'other'].includes(before.category)) data.category = next;
  }
  if (has('subtotal')) data.subtotal = optionalAmount(patch.subtotal, 'subtotal');
  if (has('tax')) data.tax = optionalAmount(patch.tax, 'VAT amount');
  if (has('tip')) data.tip = optionalAmount(patch.tip, 'tip');
  if (has('paymentMethod')) data.paymentMethod = cleanText(patch.paymentMethod, 40);
  if (has('accountId')) data.accountId = chooseAccount(accounts, patch);
  else if (has('paymentMethod') && data.paymentMethod !== before.paymentMethod) data.accountId = followPayment(accounts, before, data.paymentMethod);
  if (has('note')) data.note = cleanText(patch.note, 500);
  if (has('tags')) data.tags = cleanTags(patch.tags);
  if (has('addTags')) data.tags = cleanTags([...before.tags, ...cleanTags(patch.addTags)]);
  if (has('isBusiness')) data.isBusiness = Boolean(patch.isBusiness);
  if (has('taxCategory')) {
    data.taxCategory = TAX_CATEGORIES.some(t => t.key === patch.taxCategory) ? patch.taxCategory : null;
    if (data.taxCategory === 'business') data.isBusiness ??= true;
  }
  if (has('isBusiness') || has('taxCategory')) {
    // For the business and "business" as its tax use are one thing.
    const [isBusiness, use] = [data.isBusiness ?? before.isBusiness, 'taxCategory' in data ? data.taxCategory : before.taxCategory];
    if (isBusiness && !use) data.taxCategory = 'business';
    if (!isBusiness && use === 'business') data.taxCategory = null;
  }
  if (has('vatNumber')) data.vatNumber = cleanText(patch.vatNumber, 20);
  if (has('invoiceNumber')) data.invoiceNumber = cleanText(patch.invoiceNumber, 60);
  if (has('warrantyUntil')) data.warrantyUntil = patch.warrantyUntil ? fromYmd(cleanDay(patch.warrantyUntil, 'warranty date')) : null;
  if (has('returnBy')) data.returnBy = patch.returnBy ? fromYmd(cleanDay(patch.returnBy, 'return date')) : null;
  if (has('isPrivate')) data.householdId = patch.isPrivate ? null : user.householdId;
  if (has('items')) data.items = { deleteMany: {}, create: cleanItems(patch.items) };
  for (const key of ['subtotal', 'tax', 'tip']) {
    const value = withSignOf(data.total ?? before.total, key in data ? data[key] : before[key]);
    if (value !== before[key]) data[key] = value;
  }

  // Keep the category in line with money in / money out.
  const type = data.type ?? before.type;
  const category = data.category ?? before.category;
  if (type === 'income' && !isIncomeCategory(category)) data.category = 'other-income';
  if (type === 'expense' && isIncomeCategory(category)) data.category = 'other';

  Object.assign(data, await revalue(user, before, data));
  // Someone looked at it and changed it: nothing is left to check, except
  // whether it is a duplicate.
  if (Object.keys(data).length) {
    data.reviewReasons = (data.reviewReasons ?? before.reviewReasons).filter(r => r === 'duplicate' || r === 'no-rate');
    data.needsReview = data.reviewReasons.length > 0;
  }

  const others = await changeOtherParts(user, before, data);
  const changes = [{ before, data }, ...others];
  // A bill is paid by the slip as a whole; one part keeps the record of it.
  const payer = changes.find(c => c.before.billChange) || changes.find(c => c.before.id === (before.slipId || before.id));
  const payment = payer && await changePayment(user, bills, payer.before, payer.data);
  if (payment) {
    for (const change of changes) change.data.recurringId = payment.id;
    payer.data.billChange = payment.record;
  }
  // Another name or bill can make it the instalment of a loan, or no longer.
  if ((data.merchant ?? before.merchant) !== before.merchant || (payment && payment.id !== before.recurringId)) {
    const loan = loanFor(accounts, data.merchant ?? before.merchant, payment?.bill?.merchant);
    for (const change of changes) change.data.loanId = loan?.id || null;
  }
  const after = { ...before, ...data };
  const learns = learn && has('category') && after.type === 'expense' && after.category !== before.category
    && !GENERIC_MERCHANTS.has(merchantKey(after.merchant)) && !CATEGORY_NAMES.has(merchantKey(after.merchant));
  const [[saved], rule] = await Promise.all([
    prisma.$transaction([
      // Asking for the lines as well takes four more trips to the database.
      ...changes.map(c => prisma.receipt.update({ where: { id: c.before.id }, data: c.data, ...(c.data.items && { include: { items: true } }) })),
      ...(payment?.updates || []),
    ]),
    learns ? findRule(user.id, after.merchant) : null,
  ]);
  const entry = { items: before.items, ...saved };
  const shares = await rescaleDebts(user, entry, before, owed);
  for (const { before: part, data: changed } of others) await rescaleDebts(user, { ...part, ...changed }, part);

  const learned = learns ? await learnRule(user.id, entry.merchant, entry.category) : null;
  if (learned) learned.previous = rule?.category || null;
  const moved = data.total !== undefined || data.category || data.date;
  const alerts = moved ? await budgetAlerts(user, [entry], today, budgets) : [];
  return { entry, before, learned, bill: payment?.bill || null, shares, alerts };
});

/** Someone says a part payment is all there is to pay this time. Returns the bill, or null when it moved on already. */
export const payInFull = inTurn(async (user, id) => {
  const entry = await ownEntry(user, id);
  const { recurring: bill, billChange, currency, date } = entry;
  if (!bill?.paidSoFar || !isLatestPayment(bill, billChange)) return null;
  const paid = await changedPayment(user, bill, id, { total: wholeSlip(entry), currency, ymd: toYmd(date), isPart: false });
  await prisma.$transaction([prisma.receipt.update({ where: { id }, data: { billChange: paid.record } }), ...paid.updates]);
  return paid.bill;
});

/** Settle a flagged entry: "ok" and "keep" clear the flag, "delete" removes it. */
export const resolveReview = inTurn(async (user, id) => {
  const entry = await ownEntry(user, id);
  return prisma.receipt.update({
    where: { id: entry.id },
    data: { needsReview: false, reviewReasons: [], duplicateOfId: null },
    include: { items: true },
  });
});

// ── Delete ───────────────────────────────────────────────────────────────────

/**
 * Delete entries and transfers, with their shares, and give back what they paid of a bill.
 * @param {{ id: string, before?: Object }[]} bills - go as well, or become what they were before
 * @returns {Promise<Deleted>}
 */
async function removeAll(user, entries, transfers = [], bills = []) {
  const ids = entries.map(e => e.id);
  // Nobody owes a share of something that did not happen.
  const shares = { receiptId: { in: ids }, settledAt: null };
  const [hasShares, payments, known] = await Promise.all([
    prisma.debt.count({ where: shares }), withoutPayments(user, [...entries, ...transfers].filter(e => !bills.some(b => b.id === e.recurringId))),
    bills.length ? prisma.recurring.findMany({ where: { userId: user.id, id: { in: bills.map(b => b.id) } } }) : [],
  ]);
  const earlier = new Map(bills.filter(b => b.before).map(b => [b.id, b.before]));
  const [changed, gone] = [known.filter(b => earlier.has(b.id)), known.filter(b => !earlier.has(b.id))];
  const restored = changed.map(b => restoreBill(b, earlier.get(b.id)));
  const kept = await keepEntries(user, entries, transfers, { gone, changed: [...payments.kept, ...restored.map(r => r.kept)] });
  await prisma.$transaction([
    ...payments.updates,
    ...(kept ? [kept.save] : []),
    ...(hasShares ? [prisma.debt.deleteMany({ where: shares })] : []),
    prisma.receipt.deleteMany({ where: { id: { in: ids } } }),
    ...(transfers.length ? [prisma.transfer.deleteMany({ where: { id: { in: transfers.map(t => t.id) } } })] : []),
    ...(gone.length ? [prisma.recurring.deleteMany({ where: { id: { in: gone.map(b => b.id) } } })] : []),
    ...restored.map(r => r.update),
  ]);
  if (!kept) await dropSlips(entries);
  return { entries, moved: transfers.length, bills: { gone, changed, open: payments.open.filter(b => b.active) }, kept: kept?.id };
}

/**
 * What was deleted: `kept` is what bringBack() needs to undo that.
 * @typedef {{ entries: Object[], moved: number, bills?: { gone: Object[], changed: Object[], open: Object[] }, kept?: string }} Deleted
 *   bills: that went too, that are what they were before, and that have to be paid again
 */

/** @returns {Promise<Deleted>} */
export const deleteEntry = inTurn(async (user, id) => removeAll(user, [await ownEntry(user, id)]));

/**
 * Delete what belongs together, such as everything one message or one import added. What is gone already is left out.
 * @param {{ batchId?: string, ids?: string[], bills?: { id: string, before?: Object }[] }} what - ids: of entries;
 *   bills: they go as well, or become what they were before
 * @returns {Promise<Deleted>}
 */
export const deleteTogether = inTurn(async (user, { batchId, ids, bills = [] }) => {
  const where = { userId: user.id, ...(ids ? { id: { in: ids.map(String) } } : { batchId: String(batchId) }) };
  const [entries, transfers] = await Promise.all([
    ids || batchId ? prisma.receipt.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }) : [],
    batchId ? prisma.transfer.findMany({ where }) : [],
  ]);
  return entries.length || transfers.length || bills.length ? removeAll(user, entries, transfers, bills) : { entries, moved: 0 };
});
export const deleteBatch = (user, batchId) => deleteTogether(user, { batchId });

/** The entry someone most likely means by "undo" or "it was 50". */
export function latestEntry(user, { withinHours = 24 } = {}) {
  return prisma.receipt.findFirst({
    where: {
      userId: user.id,
      source: { notIn: ['import', 'recurring'] },
      createdAt: { gte: new Date(Date.now() - withinHours * 3_600_000) },
    },
    orderBy: { createdAt: 'desc' },
  });
}

/** Whether they logged anything that was paid this way since a day. */
export async function hasPaidBy(user, paymentMethod, since) {
  return Boolean(await prisma.receipt.findFirst({ where: { userId: user.id, type: 'expense', paymentMethod, date: { gte: fromYmd(since) } }, select: { id: true } }));
}

/** Convert amounts that were saved while no exchange rate was available. */
export async function repairExchangeRates(users) {
  users ||= await prisma.user.findMany({ select: { id: true, currency: true } });
  const fixed = [];
  for (const user of users) {
    const entries = await prisma.receipt.findMany({
      where: { userId: user.id, fxRate: null, NOT: { currency: user.currency } }, select: { id: true, currency: true, date: true },
    });
    const days = [...Map.groupBy(entries, e => `${e.currency}|${toYmd(e.date)}`)];
    const repair = async ([key, group]) => {
      const [currency, ymd] = key.split('|');
      const ids = group.map(e => e.id);
      const rate = await getRate(currency, user.currency, ymd);
      if (rate) {
        fixed.push(...ids);
        await prisma.$executeRaw`
          UPDATE "Receipt" SET "fxRate" = ${rate}::float8, "homeTotal" = ROUND(("total" * ${rate}::float8)::numeric, 2),
            "reviewReasons" = array_remove("reviewReasons", 'no-rate'), "needsReview" = cardinality(array_remove("reviewReasons", 'no-rate')) > 0
          WHERE "id" = ANY(${ids}::text[])`;
      } else {
        await prisma.$executeRaw`
          UPDATE "Receipt" SET "homeTotal" = 0, "reviewReasons" = array_append("reviewReasons", 'no-rate'), "needsReview" = true
          WHERE "id" = ANY(${ids}::text[]) AND NOT 'no-rate' = ANY("reviewReasons")`;
      }
    };
    // A few days at a time: a rate that is not stored yet has to be looked up.
    while (days.length) await Promise.all(days.splice(0, 5).map(repair));
  }
  const owed = fixed.length ? await prisma.debt.findMany({ where: { receiptId: { in: fixed } }, select: { receiptId: true } }) : [];
  if (owed.length) await countShares([...new Set(owed.map(d => d.receiptId))]);
  return fixed.length;
}

/**
 * Re-value everything after someone changes their main currency: entries at the
 * rate of their own day; income, budgets, goals, debts and accounts at today's rate.
 */
export const changeCurrency = inTurn(async (user, currency) => {
  const code = String(currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new UserError('Please use a three-letter currency code, such as ZAR or USD.');
  user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } }); // a second click must not convert again
  if (code === user.currency) return user;
  if (user.householdId) throw new UserError('Leave your household first: everyone in it uses the same currency.');
  const rate = await recentRate(user.currency, code);
  if (!rate) throw new UserError(`I don't have exchange rates for ${code}.`);
  const own = { userId: user.id };
  // What someone owes for an expense follows the rate of that expense.
  const owed = await prisma.debt.findMany({ where: { ...own, receipt: { NOT: { homeTotal: 0 } } }, include: { receipt: { select: { homeTotal: true } } } });
  const inNew = column => Prisma.sql`${Prisma.raw(`"${column}"`)} = ROUND((${Prisma.raw(`"${column}"`)} * ${rate}::float8)::numeric, 2)`;
  const convertAll = (table, columns, where) => prisma.$executeRaw`
    UPDATE ${Prisma.raw(`"${table}"`)} SET ${Prisma.join(columns.map(inNew))} WHERE ${where}`;
  const [updated] = await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id }, data: { currency: code, ...(user.monthlyIncome && { monthlyIncome: round2(user.monthlyIncome * rate) }) },
    }),
    convertAll('Budget', ['amount', 'carried'], Prisma.sql`"userId" = ${user.id}`),
    convertAll('Goal', ['target', 'saved'], Prisma.sql`"userId" = ${user.id}`),
    convertAll('GoalEntry', ['amount'], Prisma.sql`"goalId" IN (SELECT "id" FROM "Goal" WHERE "userId" = ${user.id})`),
    convertAll('Debt', ['amount'], Prisma.sql`"userId" = ${user.id}`),
    convertAll('Account', ['balance', 'monthly', 'creditLimit'], Prisma.sql`"userId" = ${user.id}`),
    convertAll('Transfer', ['amount'], Prisma.sql`"userId" = ${user.id}`),
    // Anything whose rate cannot be found stays at zero and is flagged.
    prisma.receipt.updateMany({ where: own, data: { fxRate: null, homeTotal: 0 } }),
    prisma.$executeRaw`UPDATE "Receipt" SET "homeTotal" = "total" WHERE "userId" = ${user.id} AND "currency" = ${code}`,
  ]);
  forget();
  await eraseRemoved(own); // in the old currency, so it cannot come back
  await repairExchangeRates([updated]);
  if (owed.length) {
    await prisma.$executeRaw`
      UPDATE "Debt" d SET "amount" = ROUND((o."part" * r."homeTotal")::numeric, 2)
      FROM unnest(${owed.map(d => d.id)}::text[], ${owed.map(d => d.amount / d.receipt.homeTotal)}::float8[]) AS o("id", "part"), "Receipt" r
      WHERE d."id" = o."id" AND r."id" = d."receiptId" AND r."homeTotal" <> 0`;
    await countShares([...new Set(owed.map(d => d.receiptId))]);
  }
  return updated;
});
