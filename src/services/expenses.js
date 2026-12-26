// Creating, changing and deleting entries (money out and money in). Chat, web,
// photos and imports all go through here, so the same rules apply everywhere.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { addDays, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { EXPENSE_CATEGORIES, isIncomeCategory } from '../config/categories.js';
import { TAX_CATEGORIES } from '../config/tax.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { isValidCategory } from './categories.js';
import { findRule, learnRule } from './rules.js';
import { getRate } from './fx.js';
import { deleteFiles } from './storage.js';
import { matchRecurring, recordPayment, undoPayment } from './recurring.js';
import { budgetAlerts } from './budgets.js';

const MAX_AMOUNT = 100_000_000;
const MAX_ENTRIES = 50_000; // per person, so nobody fills up the free database for everyone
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

function cleanText(value, max) {
  if (value === null || value === undefined) return null;
  const text = maskCards(String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim());
  return text ? text.slice(0, max) : null;
}

function cleanAmount(value, name = 'amount') {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/\s/g, '') || NaN);
  if (!Number.isFinite(n) || Math.abs(n) >= MAX_AMOUNT) throw new UserError(`Please enter a valid ${name}.`);
  return round2(n);
}

const optionalAmount = (value, name) => (value === null || value === undefined || value === '' ? null : cleanAmount(value, name));

function cleanDay(value, name = 'date') {
  const ymd = value instanceof Date ? toYmd(value) : String(value).slice(0, 10);
  if (!isYmd(ymd) || ymd < '1990-01-01' || ymd > '2100-01-01') throw new UserError(`Please enter a valid ${name}.`);
  return ymd;
}

function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(/[,\s]+/);
  return [...new Set(list
    .map(t => String(t).toLowerCase().replace(/^#/, '').replace(/[^\p{L}\d_-]/gu, '').slice(0, 30))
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
    };
  });
}

/** Value in the user's own currency on the day of the purchase. */
async function convert(user, total, currency, ymd) {
  if (currency === user.currency) return { fxRate: null, homeTotal: total };
  const fxRate = await getRate(currency, user.currency, ymd);
  return { fxRate, homeTotal: fxRate ? round2(total * fxRate) : total };
}

/** Refuse more entries than anyone needs. */
export async function checkRoom(user, extra = 1) {
  if (await prisma.receipt.count({ where: { userId: user.id } }) + extra <= MAX_ENTRIES) return;
  throw new UserError(`An account holds up to ${MAX_ENTRIES.toLocaleString('en-US')} entries. Please export and delete old ones first.`, { status: 409 });
}

// ── Who can see what ─────────────────────────────────────────────────────────

/** Entries someone may see: their own, plus what their household shares. */
export function visibleTo(user, view = 'all') {
  if (!user.householdId || view === 'me') return { userId: user.id };
  return { OR: [{ userId: user.id }, { householdId: user.householdId }] };
}

/** An entry the user may change. Only the person who logged it can. */
export async function ownEntry(user, id) {
  const entry = await prisma.receipt.findFirst({
    where: { id: String(id), userId: user.id },
    include: { items: true, recurring: true },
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
  const candidates = await prisma.receipt.findMany({
    where: {
      ...visibleTo(user),
      type: 'expense',
      currency,
      total: { gte: total - 0.005, lte: total + 0.005 },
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
 * @returns {Promise<{ entry, duplicate, bill, alerts: string[] }>}
 */
export async function createEntry(user, input, { source = 'manual', batchId = null, today, findDuplicates = false, bill: paidBill = null } = {}) {
  today ||= todayIn(user.timezone);
  const type = input.type === 'income' ? 'income' : 'expense';
  const total = cleanAmount(input.amount ?? input.total);
  if (total === 0 && !input.isUnread) throw new UserError('The amount cannot be zero.');
  const code = String(input.currency || '').toUpperCase();
  const currency = /^[A-Z]{3}$/.test(code) ? code : user.currency;
  const ymd = input.date ? cleanDay(input.date) : today;
  const merchant = cleanText(input.merchant, 120) || (type === 'income' ? 'Income' : 'Manual expense');

  // A correction made earlier for this shop beats a guess, not a choice.
  let category = input.category || null;
  let isBusiness = Boolean(input.isBusiness);
  if (type === 'expense' && !input.categoryIsExplicit) {
    const rule = await findRule(user.id, merchant);
    if (rule) {
      category = rule.category;
      isBusiness ||= rule.isBusiness === true;
    }
  }
  category ||= findMerchant(merchant, { isName: true })?.category;
  if (type === 'income' && !isIncomeCategory(category)) category = 'other-income';
  if (!category || !(await isValidCategory(user.id, category))) category = 'other';

  const reviewReasons = [...(input.reviewReasons || [])];
  const { fxRate, homeTotal } = await convert(user, total, currency, ymd);
  if (currency !== user.currency && !fxRate) reviewReasons.push('no-rate');

  const duplicate = findDuplicates && type === 'expense'
    ? await findDuplicate(user, { fileHash: input.fileHash, merchant, total, currency, category, ymd })
    : null;
  if (duplicate) reviewReasons.push('duplicate');

  const recurring = paidBill || await matchRecurring(user, { type, merchant, total, currency, ymd });

  const items = cleanItems(input.items);
  const entry = await prisma.receipt.create({
    data: {
      type,
      source,
      merchant,
      merchantAddress: cleanText(input.merchantAddress, 300),
      date: fromYmd(ymd),
      time: /^\d{1,2}:\d{2}$/.test(input.time || '') ? input.time.padStart(5, '0') : null,
      subtotal: optionalAmount(input.subtotal, 'subtotal'),
      tax: optionalAmount(input.tax, 'VAT amount'),
      tip: optionalAmount(input.tip, 'tip'),
      total,
      currency,
      fxRate,
      homeTotal,
      paymentMethod: cleanText(input.paymentMethod, 40),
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
      rawJson: input.rawJson ? maskCards(input.rawJson).slice(0, 100_000) : null,
      batchId: batchId || nanoid(12),
      userId: user.id,
      householdId: input.isPrivate ? null : user.householdId,
      recurringId: recurring?.id || null,
      ...(items.length && { items: { create: items } }),
    },
    include: { items: true },
  });

  const bill = recurring ? await recordPayment(recurring, entry) : null;
  const alerts = type === 'expense' ? await budgetAlerts(user, entry, today) : [];
  return { entry, duplicate, bill, alerts };
}

// ── Change ───────────────────────────────────────────────────────────────────

/**
 * Change an entry. Only the fields present in `patch` are touched. A new
 * category is remembered for the shop unless `learn` is false.
 * @returns {Promise<{ entry, before, learned: Object|null, alerts: string[] }>}
 */
export async function updateEntry(user, id, patch, { learn = true, today } = {}) {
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
    const guess = rule?.category || findMerchant(data.merchant, { isName: true })?.category;
    if (guess) data.category = guess;
  }
  if (has('subtotal')) data.subtotal = optionalAmount(patch.subtotal, 'subtotal');
  if (has('tax')) data.tax = optionalAmount(patch.tax, 'VAT amount');
  if (has('tip')) data.tip = optionalAmount(patch.tip, 'tip');
  if (has('paymentMethod')) data.paymentMethod = cleanText(patch.paymentMethod, 40);
  if (has('note')) data.note = cleanText(patch.note, 500);
  if (has('tags')) data.tags = cleanTags(patch.tags);
  if (has('addTags')) data.tags = cleanTags([...before.tags, ...patch.addTags]);
  if (has('isBusiness')) {
    data.isBusiness = Boolean(patch.isBusiness);
    if (data.isBusiness && !before.taxCategory) data.taxCategory = 'business';
    if (!data.isBusiness && before.taxCategory === 'business') data.taxCategory = null;
  }
  if (has('taxCategory')) {
    data.taxCategory = TAX_CATEGORIES.some(t => t.key === patch.taxCategory) ? patch.taxCategory : null;
  }
  if (has('vatNumber')) data.vatNumber = cleanText(patch.vatNumber, 20);
  if (has('invoiceNumber')) data.invoiceNumber = cleanText(patch.invoiceNumber, 60);
  if (has('warrantyUntil')) data.warrantyUntil = patch.warrantyUntil ? fromYmd(cleanDay(patch.warrantyUntil, 'warranty date')) : null;
  if (has('returnBy')) data.returnBy = patch.returnBy ? fromYmd(cleanDay(patch.returnBy, 'return date')) : null;
  if (has('isPrivate')) data.householdId = patch.isPrivate ? null : user.householdId;
  if (has('items')) data.items = { deleteMany: {}, create: cleanItems(patch.items) };

  // Keep the category in line with money in / money out.
  const type = data.type ?? before.type;
  const category = data.category ?? before.category;
  if (type === 'income' && !isIncomeCategory(category)) data.category = 'other-income';
  if (type === 'expense' && isIncomeCategory(category)) data.category = 'other';

  let reasons = before.reviewReasons;
  if (data.total !== undefined || data.currency || data.date) {
    const total = data.total ?? before.total;
    const currency = data.currency ?? before.currency;
    Object.assign(data, await convert(user, total, currency, toYmd(data.date ?? before.date)));
    reasons = reasons.filter(r => r !== 'no-rate');
    if (currency !== user.currency && !data.fxRate) reasons.push('no-rate');
  }
  // Someone looked at it and changed it: nothing is left to check, except
  // whether it is a duplicate.
  if (Object.keys(data).length) {
    reasons = reasons.filter(r => r === 'duplicate' || r === 'no-rate');
    data.reviewReasons = reasons;
    data.needsReview = reasons.length > 0;
  }

  const entry = await prisma.receipt.update({ where: { id: before.id }, data, include: { items: true } });

  let learned = null;
  if (learn && has('category') && entry.type === 'expense' && entry.category !== before.category
    && !GENERIC_MERCHANTS.has(merchantKey(entry.merchant)) && !CATEGORY_NAMES.has(merchantKey(entry.merchant))) {
    const known = await findRule(user.id, entry.merchant);
    learned = await learnRule(user.id, entry.merchant, entry.category);
    if (learned) learned.previous = known?.category || null;
  }
  const moved = data.total !== undefined || data.category || data.date;
  const alerts = moved && entry.type === 'expense' ? await budgetAlerts(user, entry, today || todayIn(user.timezone)) : [];
  return { entry, before, learned, alerts };
}

/** Settle a flagged entry: "ok" and "keep" clear the flag, "delete" removes it. */
export async function resolveReview(user, id, action) {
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
}

// ── Delete ───────────────────────────────────────────────────────────────────

async function removeAll(entries) {
  const ids = entries.map(e => e.id);
  await prisma.$transaction([
    // Nobody owes a share of something that did not happen.
    prisma.debt.deleteMany({ where: { receiptId: { in: ids }, settledAt: null } }),
    prisma.receipt.deleteMany({ where: { id: { in: ids } } }),
  ]);
  for (const entry of entries) if (entry.recurring) await undoPayment(entry.recurring, entry);
  await deleteFiles(entries.map(e => e.imageUrl).filter(Boolean));
}

export async function deleteEntry(user, id) {
  const entry = await ownEntry(user, id);
  await removeAll([entry]);
  return entry;
}

/** Delete everything logged by one message or one import. */
export async function deleteBatch(user, batchId) {
  if (!batchId) return [];
  const entries = await prisma.receipt.findMany({
    where: { userId: user.id, batchId: String(batchId) }, include: { recurring: true },
  });
  if (entries.length) await removeAll(entries);
  return entries;
}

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

/** Convert amounts that were saved while no exchange rate was available. */
export async function repairExchangeRates() {
  const users = await prisma.user.findMany({ select: { id: true, currency: true } });
  let fixed = 0;
  for (const user of users) {
    const entries = await prisma.receipt.findMany({
      where: { userId: user.id, fxRate: null, NOT: { currency: user.currency } },
      select: { id: true, total: true, currency: true, date: true, reviewReasons: true },
    });
    for (const entry of entries) {
      const { fxRate, homeTotal } = await convert(user, entry.total, entry.currency, toYmd(entry.date));
      if (!fxRate) continue;
      const reviewReasons = entry.reviewReasons.filter(r => r !== 'no-rate');
      await prisma.receipt.update({
        where: { id: entry.id },
        data: { fxRate, homeTotal, reviewReasons, needsReview: reviewReasons.length > 0 },
      });
      fixed++;
    }
  }
  return fixed;
}

/** Re-value everything after someone changes their main currency. */
export async function changeCurrency(user, currency) {
  const code = String(currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new UserError('Please use a three-letter currency code, such as ZAR or USD.');
  if (code === user.currency) return user;
  if (user.householdId) throw new UserError('Leave your household first: everyone in it uses the same currency.');
  if (!(await getRate(code, 'ZAR', todayIn(user.timezone))) && code !== 'ZAR') {
    throw new UserError(`I don't have exchange rates for ${code}.`);
  }
  const updated = await prisma.user.update({ where: { id: user.id }, data: { currency: code } });
  await prisma.$transaction([
    prisma.receipt.updateMany({ where: { userId: user.id }, data: { fxRate: null } }),
    prisma.$executeRaw`UPDATE "Receipt" SET "homeTotal" = "total" WHERE "userId" = ${user.id} AND "currency" = ${code}`,
  ]);
  await repairExchangeRates();
  return updated;
}
