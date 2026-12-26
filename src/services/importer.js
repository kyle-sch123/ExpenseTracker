// Bank statement import: turns the lines of a CSV or PDF statement into expenses,
// tidies the descriptions, and marks what is already logged. Nothing is saved
// until the person has seen the preview.

import { setImmediate } from 'node:timers/promises';
import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { MAX_ROWS, readBankCsv, readDate } from '../utils/bankCsv.js';
import { round2 } from '../utils/money.js';
import { addDays, diffDays, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { builtInCategory, isIncomeCategory } from '../config/categories.js';
import { findMerchant, findMerchantByStart, merchantKey, normalizeMerchant } from '../config/merchants.js';
import { matchCategory } from '../bot/quickAdd.js';
import { ownAccounts } from './accounts.js';
import { customCategories } from './categories.js';
import { checkRoom, maskCards, wholeSlip } from './expenses.js';
import { matchPayments } from './recurring.js';

const POSTING_DELAY_DAYS = 4; // banks can post a card payment a few days late
const RATE_DIFFERENCE = 0.06; // between our exchange rate and the bank's

// ── Descriptions ─────────────────────────────────────────────────────────────

const BANKS = 'fnb|rmb|absa|nedbank|capitec|standard bank|std bank|discovery bank|tyme ?bank|investec|bank zero';
/** The kind of transaction a description starts with: "FNB App Payment To", "POS CARD REFUND". */
const KIND = new RegExp(`^(?:(?:${BANKS}|pos|card|cheque|debit|credit|online|internet|int|ibank|ib|ob|app|mobile|contactless|international|local|foreign|immediate|instant|payshap|prepaid|scheduled|electronic|account|external|acb|rtc|eft|magtape|debicheck)\\s+)*(?:purchase|payment|pmt|transfer|trf|transaction|refund|debit order|debicheck|debit|credit)s?(?:\\s+(?:received|made))?(?:\\s+(?:to|from|at|by))?\\b[\\s:]*`, 'i');
const LEADING_BANK = new RegExp(`^(?:${BANKS})(?: bank)?\\b[\\s:-]*`, 'i');
const NOISE = [
  /\((?:effec|eff)\b[^)]*\)/gi,
  /\bcard no\.? ?[\d*x]*/gi,
  /\b\d{4,6}[*x•]+\d{2,4}\b/gi, // masked card number
  /\b\d{1,2}[ /-]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:[ /-]?\d{2,4})?\b/gi,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  /\b\d{5,}\b/g,
];

/** The shop or person in one bank text, or null when it only says what kind of payment it was. */
function nameIn(raw) {
  const original = raw.replace(/\s+/g, ' ').trim();
  // Debit orders are cut off after ten letters and glued to a reference: "VIRGIN ACT4003863716:169314".
  const glued = original.match(/^(\D*\p{L})\d{6,}/u);
  const readable = glued ? glued[1] : original;
  const known = findMerchant(readable, { isName: true }) || (glued && findMerchantByStart(readable));
  if (known && known.alias.length > 2) return known.name;
  let text = readable;
  for (const pattern of NOISE) text = text.replace(pattern, ' ');
  text = text.replace(/[*_|]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const rest = text.replace(KIND, '');
  text = (rest !== text ? rest.replace(LEADING_BANK, '') : text).replace(/^[\s,.:;/-]+|[\s,.:;/-]+$/g, '');
  if (text.replace(/[^\p{L}]/gu, '').length < 3) return null;
  if (text === text.toUpperCase()) text = text.toLowerCase().replace(/(^|[\s\-/&(])\p{L}/gu, c => c.toUpperCase());
  return text.slice(0, 80);
}

/** "POS PURCHASE CHECKERS SANDTON 5284*1234 05 JAN" → "Checkers" */
function tidyDescription(texts) {
  const list = [].concat(texts).map(t => maskCards(String(t || '')));
  for (const text of list) {
    const name = nameIn(text);
    if (name) return name;
  }
  return list.find(Boolean)?.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Bank transaction';
}

/** All texts in one line, without those that another one already contains. */
function fullDescription(texts) {
  const clean = texts.map(t => maskCards(t).replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kept = clean.filter((t, i) => !clean.some((other, j) =>
    i !== j && normalizeMerchant(other).includes(normalizeMerchant(t)) && (other.length > t.length || j < i)));
  return kept.join(' ').slice(0, 200);
}

const OWN_TRANSFER = /\b(?:transfer (?:to|from) (?:own|savings|cheque|current|credit card)|inter[- ]?account|own account)\b/i;
const REFUND = /\b(?:refund|reversal|reversed|returned|chargeback)\b/i;

// Money that only moves to or from another account of theirs, by what banks call it.
const MOVES = [
  ['cash', /\b(?:atm|autobank|cash ?(?:withdrawal|wdl|w\/d|deposit|dep))\b/i],
  ['card', /\bcredit card\b/i],
  ['savings', /\b(?:savings?|money ?market|notice deposit|fixed deposit|tax[- ]free)\b/i],
  ['loan', /\b(?:home|vehicle|car|personal|student) loan\b/i],
  ['bank', /\b(?:cheque|current|transact(?:ion|ional)?) ?acc(?:ount)?\b|\btransfer (?:to|from) (?:cheque|current)\b/i],
];
const NO_MOVE = /\b(?:fees?|charges?|interest|purchase|pos)\b/i;

/** The account of theirs on the other side of a bank line, or null when it is a payment like any other. */
function otherAccount(accounts, account, { description, category }) {
  if (category === 'fees' || NO_MOVE.test(description)) return null;
  const others = accounts.filter(a => a.id !== account?.id);
  const text = ` ${normalizeMerchant(description)} `;
  const named = OWN_TRANSFER.test(description) && others.find(a => text.includes(` ${normalizeMerchant(a.name)} `));
  return named || MOVES.map(([kind, words]) => words.test(description) && others.find(a => a.kind === kind)).find(Boolean) || null;
}

/** A transfer someone told us about already, or that came in with the statement of the other account. */
async function markKnownMoves(user, rows) {
  const moves = rows.filter(r => r.moveWith);
  if (!moves.length) return;
  const days = moves.map(r => r.date).sort();
  const known = await prisma.transfer.findMany({
    where: { userId: user.id, date: { gte: fromYmd(addDays(days[0], -POSTING_DELAY_DAYS)), lte: fromYmd(addDays(days[days.length - 1], POSTING_DELAY_DAYS)) } },
  });
  for (const row of moves) {
    const at = known.findIndex(t => t.amount === Math.abs(row.amount) && Math.abs(diffDays(toYmd(t.date), row.date)) <= POSTING_DELAY_DAYS
      && row.moveWith === (row.type === 'income' ? t.fromId : t.toId));
    if (at === -1) continue;
    const [match] = known.splice(at, 1);
    row.duplicateOf = { id: match.id, merchant: match.note || 'Transfer', date: toYmd(match.date) };
  }
}

/** Guess a category for a bank line. `hint` is what the bank itself calls it. */
function categorise(description, merchant, income, custom, rules, hint) {
  const rule = rules.get(merchantKey(merchant));
  if (rule && !income) return rule;
  if (income) {
    return [matchCategory(description, custom, { income: true }), hint].find(isIncomeCategory) || 'other-income';
  }
  if (/\b(?:fee|fees|charge|charges)\b/i.test(description)) return 'fees';
  for (const guess of [findMerchant(merchant, { isName: true })?.category, matchCategory(description, custom), hint && matchCategory(hint, custom)]) {
    if (guess && guess !== 'other' && !isIncomeCategory(guess)) return guess;
  }
  return 'other';
}

/** One line of a statement as an expense or income. Money back from a shop is a negative expense. */
function toRow({ date, amount, texts, mainTexts = texts, isFee, category }, custom, rules) {
  const full = fullDescription(mainTexts);
  if (isFee) return { date, description: `Fee: ${full}`.slice(0, 200), merchant: 'Bank fee', type: 'expense', amount: round2(-amount), category: 'fees' };
  const merchant = tidyDescription(texts);
  const isRefund = amount > 0 && REFUND.test(texts.join(' '));
  const type = amount > 0 && !isRefund ? 'income' : 'expense';
  return {
    date, description: full, merchant, type, ...(isRefund && { isRefund }),
    amount: round2(type === 'income' ? amount : -amount),
    category: categorise(full, merchant, type === 'income', custom, rules, category),
  };
}

// ── Already logged? ──────────────────────────────────────────────────────────

const shopOf = name => ({ key: merchantKey(name), isKnown: Boolean(findMerchant(name, { isName: true })) });
const sameShop = ({ key: a }, { key: b }) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
/** The bank may write a shop's name in its own way, but Checkers is never Woolworths. */
const mayBeSameShop = (a, b) => !(a.isKnown && b.isKnown) || sameShop(a, b);

/**
 * Mark rows that match something already logged. Each entry is matched once.
 * `sure` tells whether it is the same shop too, or only the same amount around the same day.
 */
async function markDuplicates(user, rows) {
  if (!rows.length) return;
  const days = rows.map(r => r.date).sort();
  const logged = await prisma.receipt.findMany({
    where: {
      userId: user.id,
      date: { gte: fromYmd(addDays(days[0], -POSTING_DELAY_DAYS)), lte: fromYmd(addDays(days[days.length - 1], POSTING_DELAY_DAYS)) },
    },
    select: { id: true, type: true, total: true, homeTotal: true, currency: true, date: true, merchant: true, slipId: true, slipTotal: true },
    orderBy: { createdAt: 'desc' }, // the main part of a divided slip first
  });
  // The bank sees a slip that was divided over categories as one payment.
  const existing = [...Map.groupBy(logged, e => e.slipId || e.id).values()]
    .map(([e]) => ({ ...e, total: wholeSlip(e), homeTotal: e.homeTotal * wholeSlip(e) / (e.total || 1), shop: shopOf(e.merchant) }));
  const byAmount = Map.groupBy(existing.filter(e => e.currency === user.currency), e => `${e.type}|${round2(e.total)}`);
  const foreign = existing.filter(e => e.currency !== user.currency);
  const used = new Set();
  const shops = new Map(rows.map(row => [row, shopOf(row.merchant)]));
  const apart = (e, row) => Math.abs(diffDays(toYmd(e.date), row.date));
  const claim = (row, candidates, accept, sure) => {
    if (row.duplicateOf) return;
    const match = candidates.filter(e => !used.has(e.id) && apart(e, row) <= POSTING_DELAY_DAYS && accept(e))
      .sort((a, b) => apart(a, row) - apart(b, row))[0];
    if (!match) return;
    used.add(match.id);
    row.duplicateOf = { id: match.id, merchant: match.merchant, date: toYmd(match.date), sure };
  };
  const sameAmount = row => byAmount.get(`${row.type}|${row.amount}`) || [];
  // Same shop first, so an exact match is not used up by a lookalike.
  for (const row of rows) claim(row, sameAmount(row), e => sameShop(e.shop, shops.get(row)), true);
  for (const row of rows) claim(row, sameAmount(row), e => mayBeSameShop(e.shop, shops.get(row)), false);
  if (foreign.length) {
    for (const row of rows) {
      claim(row, foreign, e => e.type === row.type && sameShop(e.shop, shops.get(row))
        && Math.abs(e.homeTotal - row.amount) <= Math.abs(e.homeTotal) * RATE_DIFFERENCE, true);
    }
  }
}

// ── Preview ──────────────────────────────────────────────────────────────────

/** The account a statement belongs to: the one they say, or their main one. */
const statementAccount = (accounts, accountId) => accounts.find(a => (accountId ? a.id === accountId : a.isMain)) || null;

async function buildPreview(user, lines, { unreadable = 0, flipSigns = false, accountId, accounts } = {}) {
  const [custom, rules] = await Promise.all([
    customCategories(user.id),
    prisma.merchantRule.findMany({ where: { userId: user.id } }).then(list => new Map(list.map(r => [r.match, r.category]))),
  ]);
  const account = statementAccount(accounts, accountId);
  const lastDay = addDays(todayIn(user.timezone), 1);
  // Without their own rate, amounts in another currency would be read as rand.
  const usable = lines.filter(l => l.date <= lastDay && (!l.currency || l.currency === user.currency));
  const rows = [];
  for (const line of usable) {
    rows.push(toRow(line, custom, rules));
    if (rows.length % 200 === 0) await setImmediate(); // let messages and health checks through
  }
  await markDuplicates(user, rows);
  for (const row of rows) {
    // "Transfer to savings 2000" is a move, also when something else cost R 2,000 that day.
    const other = !row.duplicateOf?.sure && otherAccount(accounts, account, row);
    if (!other) continue;
    delete row.duplicateOf;
    Object.assign(row, { moveWith: other.id, moveName: other.name });
  }
  await markKnownMoves(user, rows);
  for (const row of rows) row.include = !row.duplicateOf && (Boolean(row.moveWith) || !OWN_TRANSFER.test(row.description));
  const sum = type => round2(rows.filter(r => r.type === type && r.include && !r.moveWith).reduce((n, r) => n + r.amount, 0));
  return {
    rows, skipped: lines.length - usable.length + unreadable, duplicates: rows.filter(r => r.duplicateOf).length,
    spent: sum('expense'), received: sum('income'), flipSigns, accountId: account?.id || null,
  };
}

/**
 * Read a CSV without saving anything.
 * @param {{ flipSigns?: boolean, accountId?: string }} options - `flipSigns` is for exports where
 *   spending is positive; `accountId` says whose statement it is
 */
export async function previewCsv(user, text, { flipSigns, accountId } = {}) {
  const accounts = await ownAccounts(user);
  // Without one minus in the file, the reader takes the amounts for spending. On a savings account they are deposits.
  if (statementAccount(accounts, accountId)?.kind === 'savings') flipSigns ??= false;
  const { lines, ...rest } = readBankCsv(text, { today: todayIn(user.timezone), flipSigns });
  return buildPreview(user, lines, { ...rest, accountId, accounts });
}

/** The same preview for transactions Gemini read from a PDF statement. */
export async function previewTransactions(user, transactions, { accountId } = {}) {
  const lines = (transactions || []).slice(0, MAX_ROWS).map(t => {
    const amount = Math.abs(Number(t.amount) || 0);
    return { date: readDate(t.date), amount: t.direction === 'in' ? amount : -amount, texts: [String(t.description || '').slice(0, 300)], category: t.category };
  });
  const usable = lines.filter(l => l.date && l.amount);
  return buildPreview(user, usable, { unreadable: lines.length - usable.length, accountId, accounts: await ownAccounts(user) });
}

/**
 * Save the chosen rows. They can be removed again together with the batch id.
 * @returns {Promise<{ batchId: string, count: number, moved: number, bills: string[] }>}
 *   `moved` counts transfers between their own accounts; `bills` were paid by one of the rows
 */
export async function commitImport(user, rows, { isPrivate = false, accountId } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new UserError('Choose at least one row to import.');
  if (rows.length > MAX_ROWS) throw new UserError(`Please import at most ${MAX_ROWS} rows at a time.`);
  await checkRoom(user, rows.length);
  const text = (value, max) => maskCards(String(value || '').slice(0, 500)).trim().slice(0, max);
  const [categories, accounts] = await Promise.all([customCategories(user.id), ownAccounts(user)]);
  const custom = new Set(categories.map(c => c.name));
  const account = statementAccount(accounts, accountId);
  const batchId = `import-${nanoid(12)}`;
  const transfers = [];
  const data = rows.flatMap((row, i) => {
    const r = row || {};
    const type = r.type === 'income' ? 'income' : 'expense';
    const amount = round2(Number(r.amount));
    if (!isYmd(r.date) || !amount || !(Math.abs(amount) < 100_000_000) || (type === 'income' && amount < 0)) {
      throw new UserError(`Row ${i + 1} needs a valid date and amount.`);
    }
    const valid = custom.has(r.category) ? type === 'expense' : Boolean(builtInCategory(r.category)) && isIncomeCategory(r.category) === (type === 'income');
    const merchant = text(r.merchant, 120) || 'Bank transaction';
    const description = text(r.description, 200);
    const other = r.moveWith && r.moveWith !== account?.id && accounts.find(a => a.id === r.moveWith);
    if (other) {
      const [from, to] = type === 'income' ? [other, account] : [account, other];
      transfers.push({ userId: user.id, fromId: from?.id || null, toId: to?.id || null, amount: Math.abs(amount), date: fromYmd(r.date), note: description || merchant, batchId });
      return [];
    }
    return {
      type, source: 'import', merchant, date: fromYmd(r.date), total: amount, homeTotal: amount, currency: user.currency,
      category: valid ? r.category : (type === 'income' ? 'other-income' : 'other'),
      note: description && merchantKey(description) !== merchantKey(merchant) ? description : null,
      userId: user.id, householdId: isPrivate ? null : user.householdId, batchId, accountId: account?.id || null,
    };
  });
  const { updates, names } = await matchPayments(user, data);
  const [{ count }, { count: moved }] = await prisma.$transaction([prisma.receipt.createMany({ data }), prisma.transfer.createMany({ data: transfers }), ...updates]);
  return { batchId, count, moved, bills: names };
}
