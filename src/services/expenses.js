// Creating, changing and deleting entries (money out and money in). Chat, web,
// photos and imports all go through here, so the same rules apply everywhere.

import { Prisma } from '@prisma/client';
import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { addDays, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { forget, inTurn } from '../utils/turns.js';
import { cut } from '../utils/text.js';
import { EXPENSE_CATEGORIES, isIncomeCategory } from '../config/categories.js';
import { TAX_CATEGORIES } from '../config/tax.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { customCategories, guessCategory, isValidCategory } from './categories.js';
import { findRule, learnRule } from './rules.js';
import { getRate, recentRate } from './fx.js';
import { chooseAccount, followPayment, loanFor, ownAccounts } from './accounts.js';
import { deleteFiles } from './storage.js';
import { checkRoom } from './room.js';
import { activeBills, checkOpen, isLatestPayment, matchBill, ownRecurring, planPayment, takeBack, undoPayments } from './recurring.js';
import { countShares, readClaim, rescaleDebts } from './debts.js';
import { budgetAlerts } from './budgets.js';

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
  const fxRate = await getRate(currency, user.currency, ymd);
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
  const entry = await prisma.receipt.findFirst({
    where: { id: String(id), userId: user.id },
    include: { items: { orderBy: { id: 'asc' } }, recurring: true },
  });
  if (!entry) throw new UserError('That expense was not found.', { status: 404, code: 'NOT_FOUND' });
  return entry;
}

// ── Duplicates ───────────────────────────────────────────────────────────────

/**
 * Find an entry that looks like the same purchase: the identical file, or the
 * same amount within a day at the same shop (or in the same category, for a
 * typed "petrol 500" followed by the slip).
 */
async function findDuplicate(user, { fileHash, merchant, total, currency, category, ymd }) {
  if (fileHash) {
    const same = await prisma.receipt.findFirst({ where: { userId: user.id, fileHash }, orderBy: { createdAt: 'desc' } });
    if (same) return { entry: same, exact: true };
  }
  const amount = { gte: total - 0.005, lte: total + 0.005 };
  const candidates = await prisma.receipt.findMany({
    where: {
      AND: [visibleTo(user), { OR: [{ slipId: null, total: amount }, { slipTotal: amount }] }],
      type: 'expense',
      currency,
      date: { gte: fromYmd(addDays(ymd, -1)), lte: fromYmd(addDays(ymd, 1)) },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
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

/**
 * Save one entry.
 *
 * @param {Object} user
 * @param {Object} input - amount, currency, merchant, category, date, ... Only `amount` is required.
 *   `isUnread` keeps a slip whose amount could not be read, to be filled in later.
 * @param {Object} options
 * @param {string}  options.source
 * @param {string}  [options.batchId]  - groups entries that are undone together
 * @param {string}  [options.today]    - "YYYY-MM-DD" the message was sent
 * @param {boolean} [options.findDuplicates]
 * @param {Object}  [options.bill]     - the bill this pays; otherwise one is looked for by name
 * @param {string}  [options.due]      - the due date they saw on that bill, so nobody pays it twice
 * @param {boolean} [options.isPart]   - whether it is only a part of that bill, when that was said
 * @returns {Promise<{ entry, duplicate, bill, alerts: string[] }>}
 */
export const createEntry = inTurn(async (user, input, {
  source = 'manual', batchId = null, today, findDuplicates = false, bill: paidBill = null, due, isPart,
} = {}) => {
  today ||= todayIn(user.timezone);
  const type = input.type === 'income' ? 'income' : 'expense';
  const total = cleanAmount(input.amount ?? input.total);
  if (total === 0 && !input.isUnread) throw new UserError('The amount cannot be zero.');
  const code = String(input.currency || '').toUpperCase();
  const currency = /^[A-Z]{3}$/.test(code) ? code : user.currency;
  const ymd = input.date ? cleanDay(input.date) : today;
  const merchant = cleanText(input.merchant, 120) || (type === 'income' ? 'Income' : 'Manual expense');
  const paymentMethod = cleanText(input.paymentMethod, 40);

  // Everything to look up, at the same time: the database may be far away. The bill is
  // read again, because a payment just before this one may have changed it.
  const [rule, { fxRate, homeTotal }, bills, accounts] = await Promise.all([
    type === 'expense' && !input.categoryIsExplicit ? findRule(user.id, merchant) : null,
    convert(user, total, currency, ymd),
    paidBill ? ownRecurring(user, paidBill.id) : activeBills(user),
    ownAccounts(user),
    customCategories(user.id),
    checkRoom(user, 'receipt'),
  ]);

  // A correction made earlier for this shop beats a guess, not a choice.
  let category = rule?.category || input.category || null;
  const isBusiness = Boolean(input.isBusiness) || input.taxCategory === 'business' || rule?.isBusiness === true;
  category ||= await guessCategory(user.id, merchant, { income: type === 'income' });
  if (type === 'income' && !isIncomeCategory(category)) category = 'other-income';
  if (!category || !(await isValidCategory(user.id, category))) category = 'other';

  const reviewReasons = [...(input.reviewReasons || [])];
  if (currency !== user.currency && !fxRate) reviewReasons.push('no-rate');

  const duplicate = findDuplicates && type === 'expense'
    ? await findDuplicate(user, { fileHash: input.fileHash, merchant, total, currency, category, ymd })
    : null;
  if (duplicate) reviewReasons.push('duplicate');

  const bill = paidBill ? bills : matchBill(bills, { type, merchant, note: input.note, category, total, currency, ymd });
  if (paidBill) checkOpen(bill, due);
  const payment = bill && planPayment(bill, { total, currency, ymd }, { isPart });

  const claim = input.claimFrom && type === 'expense' ? readClaim(user, { person: input.claimFrom, amount: input.claimAmount }, homeTotal) : null;
  const items = cleanItems(input.items);
  const accountId = chooseAccount(accounts, { accountId: input.accountId, paymentMethod });
  const loan = type === 'expense' ? loanFor(accounts, merchant, bill?.merchant) : null;
  const saving = prisma.receipt.create({
    data: {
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
      paymentMethod,
      accountId,
      loanId: loan?.id || null,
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
      batchId: batchId || nanoid(12),
      userId: user.id,
      householdId: input.isPrivate ? null : user.householdId,
      ...(bill && { recurringId: bill.id, billChange: payment.record }),
      ...(claim && { paidBack: claim.amount, debts: { create: { ...claim, isClaim: true, note: merchant, userId: user.id } } }),
      ...(items.length && { items: { create: items } }),
    },
    ...(items.length && { include: { items: true } }),
  });
  const [saved] = bill ? await prisma.$transaction([saving, prisma.recurring.update({ where: { id: bill.id }, data: payment.data })]) : [await saving];
  const entry = { items: [], ...saved };

  const alerts = type === 'expense' ? await budgetAlerts(user, entry, today) : [];
  return { entry, duplicate, bill: payment?.bill || null, alerts };
});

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
async function changePayment(user, before, data) {
  const after = { ...before, ...data };
  const { type, merchant, note, category, currency } = after;
  const total = wholeSlip(after);
  const payment = { type, merchant, note, category, total, currency, ymd: toYmd(after.date) };
  const isAlike = merchant === before.merchant && type === before.type;
  if (isAlike && total === wholeSlip(before) && currency === before.currency && +after.date === +before.date) return null;

  const known = before.recurring;
  const undone = known ? takeBack(known, before.billChange) : null;
  const update = (bill, changes) => prisma.recurring.update({ where: { id: bill.id }, data: changes });
  const other = known && isAlike ? null : matchBill(await activeBills(user), payment);
  if (other && other.id !== known?.id) {
    const plan = planPayment(other, payment);
    return { id: other.id, record: plan.record, bill: plan.bill, updates: [...(known ? [update(known, undone)] : []), update(other, plan.data)] };
  }
  if (!known) return null;
  if (known.type !== type) return { id: null, record: Prisma.DbNull, bill: null, updates: [update(known, undone)] };
  if (!isLatestPayment(known, before.billChange)) return null;
  const plan = planPayment({ ...known, ...undone }, payment);
  return { id: known.id, record: plan.record, bill: plan.bill, updates: [update(known, { ...undone, ...plan.data })] };
}

/**
 * Change an entry. Only the fields present in `patch` are touched. A new
 * category is remembered for the shop unless `learn` is false.
 * @returns {Promise<{ entry, before, learned: Object|null, bill: Object|null, shares: Object|null, alerts: string[] }>}
 */
export const updateEntry = inTurn(async (user, id, patch, { learn = true, today } = {}) => {
  const before = await ownEntry(user, id);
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
  } else if (data.merchant && before.category === 'other' && (data.type ?? before.type) === 'expense') {
    // Now that the shop is known, file it properly.
    const rule = await findRule(user.id, data.merchant);
    const guess = rule?.category || await guessCategory(user.id, data.merchant);
    if (guess) data.category = guess;
  }
  if (has('subtotal')) data.subtotal = optionalAmount(patch.subtotal, 'subtotal');
  if (has('tax')) data.tax = optionalAmount(patch.tax, 'VAT amount');
  if (has('tip')) data.tip = optionalAmount(patch.tip, 'tip');
  if (has('paymentMethod')) data.paymentMethod = cleanText(patch.paymentMethod, 40);
  if (has('accountId')) data.accountId = chooseAccount(await ownAccounts(user), patch);
  else if (has('paymentMethod') && data.paymentMethod !== before.paymentMethod) data.accountId = followPayment(await ownAccounts(user), before, data.paymentMethod);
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
  const payment = payer && await changePayment(user, payer.before, payer.data);
  if (payment) {
    for (const change of changes) change.data.recurringId = payment.id;
    payer.data.billChange = payment.record;
  }
  // Another name or bill can make it the instalment of a loan, or no longer.
  if ((data.merchant ?? before.merchant) !== before.merchant || (payment && payment.id !== before.recurringId)) {
    const loan = loanFor(await ownAccounts(user), data.merchant ?? before.merchant, payment?.bill?.merchant);
    for (const change of changes) change.data.loanId = loan?.id || null;
  }
  const [entry] = await prisma.$transaction([
    ...changes.map(c => prisma.receipt.update({ where: { id: c.before.id }, data: c.data, include: { items: true } })),
    ...(payment?.updates || []),
  ]);
  const shares = await rescaleDebts(user, entry, before);
  for (const { before: part, data: changed } of others) await rescaleDebts(user, { ...part, ...changed }, part);

  let learned = null;
  if (learn && has('category') && entry.type === 'expense' && entry.category !== before.category
    && !GENERIC_MERCHANTS.has(merchantKey(entry.merchant)) && !CATEGORY_NAMES.has(merchantKey(entry.merchant))) {
    const known = await findRule(user.id, entry.merchant);
    learned = await learnRule(user.id, entry.merchant, entry.category);
    if (learned) learned.previous = known?.category || null;
  }
  const moved = data.total !== undefined || data.category || data.date;
  const alerts = moved && entry.type === 'expense' ? await budgetAlerts(user, entry, today || todayIn(user.timezone)) : [];
  return { entry, before, learned, bill: payment?.bill || null, shares, alerts };
});

/** Someone says a part payment is all there is to pay this time. Returns the bill, or null when it moved on already. */
export const payInFull = inTurn(async (user, id) => {
  const entry = await ownEntry(user, id);
  const { recurring: bill, billChange, currency, date } = entry;
  if (!bill?.paidSoFar || !isLatestPayment(bill, billChange)) return null;
  const undone = takeBack(bill, billChange);
  const plan = planPayment({ ...bill, ...undone }, { total: wholeSlip(entry), currency, ymd: toYmd(date) }, { isPart: false });
  await prisma.$transaction([
    prisma.receipt.update({ where: { id }, data: { billChange: plan.record } }),
    prisma.recurring.update({ where: { id: bill.id }, data: { ...undone, ...plan.data } }),
  ]);
  return plan.bill;
});

/** Settle a flagged entry: "ok" and "keep" clear the flag, "delete" removes it. */
export const resolveReview = inTurn(async (user, id, action) => {
  if (action === 'delete') {
    await deleteEntry(user, id);
    return null;
  }
  const entry = await ownEntry(user, id);
  return prisma.receipt.update({
    where: { id: entry.id },
    data: { needsReview: false, reviewReasons: [], duplicateOfId: null },
    include: { items: true },
  });
});

// ── Delete ───────────────────────────────────────────────────────────────────

async function removeAll(entries, transfers = []) {
  const ids = entries.map(e => e.id);
  await prisma.$transaction([
    // Nobody owes a share of something that did not happen.
    prisma.debt.deleteMany({ where: { receiptId: { in: ids }, settledAt: null } }),
    ...await undoPayments([...entries, ...transfers]),
    prisma.receipt.deleteMany({ where: { id: { in: ids } } }),
    prisma.transfer.deleteMany({ where: { id: { in: transfers.map(t => t.id) } } }),
  ]);
  // A slip divided over categories has its photo with every part, so it goes with the last one.
  const files = [...new Set(entries.map(e => e.imageUrl).filter(Boolean))];
  const inUse = files.length ? await prisma.receipt.findMany({ where: { imageUrl: { in: files } }, select: { imageUrl: true } }) : [];
  await deleteFiles(files.filter(file => !inUse.some(e => e.imageUrl === file)));
}

export const deleteEntry = inTurn(async (user, id) => {
  const entry = await ownEntry(user, id);
  await removeAll([entry]);
  return entry;
});

/** Delete everything logged by one message or one import. */
export const deleteBatch = inTurn(async (user, batchId) => {
  if (!batchId) return { entries: [], moved: 0 };
  const where = { userId: user.id, batchId: String(batchId) };
  const [entries, transfers] = await Promise.all([prisma.receipt.findMany({ where }), prisma.transfer.findMany({ where })]);
  if (entries.length || transfers.length) await removeAll(entries, transfers);
  return { entries, moved: transfers.length };
});

/** The entry someone most likely means by "undo" or "it was 50". */
export function latestEntry(user, { withinHours = 24 } = {}) {
  return prisma.receipt.findFirst({
    where: {
      userId: user.id,
      source: { notIn: ['import', 'recurring'] },
      createdAt: { gte: new Date(Date.now() - withinHours * 3_600_000) },
    },
    orderBy: { createdAt: 'desc' },
    include: { items: true },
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
