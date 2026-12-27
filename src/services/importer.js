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
import { inTurn } from '../utils/turns.js';
import { cut, oneLine } from '../utils/text.js';
import { builtInCategory, isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant, findMerchantByStart, merchantKey, normalizeMerchant } from '../config/merchants.js';
import { kindNamed, loanFor, ownAccounts, payoffsIn } from './accounts.js';
import { customCategories } from './categories.js';
import { nameKey, personIn } from './debts.js';
import { maskCards, wholeSlip } from './expenses.js';
import { checkRoom } from './room.js';
import { isBillFor, matchPayments } from './recurring.js';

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
  /\b(?:ccn|yoco|ik|sq|sumup|payfast|paygate|payu|peach|ozow|zapper|snapscan|paypal)\s?\*\s?/gi, // who took the payment for the shop: "Yoco *Bean There"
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
  return cut(text, 80);
}

/** "POS PURCHASE CHECKERS SANDTON 5284*1234 05 JAN" → "Checkers" */
function tidyDescription(texts) {
  const list = [].concat(texts).map(t => maskCards(String(t || '')));
  for (const text of list) {
    const name = nameIn(text);
    if (name) return name;
  }
  return oneLine(list.find(Boolean), 80) || 'Bank transaction';
}

/** All texts in one line, without those that another one already contains. */
function fullDescription(texts) {
  const clean = texts.map(t => maskCards(t).replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kept = clean.filter((t, i) => !clean.some((other, j) =>
    i !== j && normalizeMerchant(other).includes(normalizeMerchant(t)) && (other.length > t.length || j < i)));
  return cut(kept.join(' '), 200);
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

/** The kinds of account a bank line can be a move to or from. */
const moveKinds = description => (NO_MOVE.test(description) ? [] : MOVES.filter(([, words]) => words.test(description)).map(([kind]) => kind));

/** The account of theirs on the other side of a bank line, or null when it is a payment like any other. */
function otherAccount(accounts, account, { description }) {
  if (NO_MOVE.test(description)) return null;
  const others = accounts.filter(a => a.id !== account?.id);
  const text = ` ${normalizeMerchant(description)} `;
  const named = OWN_TRANSFER.test(description) && others.find(a => text.includes(` ${normalizeMerchant(a.name)} `));
  return named || moveKinds(description).map(kind => others.find(a => a.kind === kind)).find(Boolean) || null;
}

const isMoneyIn = ({ type, amount }) => type === 'income' || amount < 0;

/** What people paid back, for someone who keeps no accounts: there, no transfer tells of it. */
async function repayments(user, settledAt) {
  const debts = await prisma.debt.findMany({ where: { userId: user.id, settledAt } });
  return [...Map.groupBy(debts, d => `${nameKey(d.person)}|${+d.settledAt}`).values()].map(([first, ...more]) => {
    const amount = round2([first, ...more].reduce((n, d) => n + d.amount, 0));
    const [note, side] = amount > 0 ? [`${first.person} paid back`, 'toId'] : [`Paid back ${first.person}`, 'fromId'];
    return { id: first.id, amount: Math.abs(amount), note, fromId: null, toId: null, [side]: 'here', date: fromYmd(todayIn(user.timezone, first.settledAt)) };
  });
}

/**
 * Money that moved and that we know of: someone told us, or it came with the statement
 * of the other account. For a side that is no account here the words must fit: "credit
 * card payment". A person can have another name at the bank, so then it stays a question.
 */
async function markKnownMoves(user, account, rows) {
  if (!rows.length) return;
  const days = rows.map(r => r.date).sort();
  const [from, to] = [addDays(days[0], -POSTING_DELAY_DAYS), addDays(days[days.length - 1], POSTING_DELAY_DAYS)];
  const known = account
    ? await prisma.transfer.findMany({ where: { userId: user.id, date: { gte: fromYmd(from), lte: fromYmd(to) } } })
    : await repayments(user, { gte: fromYmd(addDays(from, -1)), lte: fromYmd(addDays(to, 1)) });
  if (!known.length) return;
  const here = account?.id || 'here';
  const byAmount = Map.groupBy(known, t => t.amount);
  const isSure = (row, t) => {
    const [there, side] = isMoneyIn(row) ? [t.fromId, t.toId] : [t.toId, t.fromId];
    if (there) return there === row.moveWith || null;
    if (side !== here) return null;
    const who = personIn(t.note);
    const words = normalizeMerchant(who || t.note || '').split(' ').filter(w => w.length > 1);
    const text = ` ${normalizeMerchant(`${row.merchant} ${row.description}`)} `;
    if (words.length && words.every(w => text.includes(` ${w} `))) return true;
    if (who) return row.moveWith || findMerchant(row.merchant, { isName: true }) ? null : false;
    return moveKinds(row.description).includes(kindNamed(t.note || '')) || null;
  };
  for (const isWanted of [true, false]) { // those we are sure of go first
    for (const row of rows) {
      const list = row.duplicateOf ? [] : byAmount.get(Math.abs(row.amount)) || [];
      const at = list.findIndex(t => Math.abs(diffDays(toYmd(t.date), row.date)) <= POSTING_DELAY_DAYS && isSure(row, t) === isWanted);
      if (at === -1) continue;
      const [match] = list.splice(at, 1);
      row.duplicateOf = { id: match.id, merchant: match.note || 'Transfer', date: toYmd(match.date), sure: isWanted };
    }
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
  if (isFee) return { date, description: cut(`Fee: ${full}`, 200), merchant: 'Bank fee', type: 'expense', amount: round2(-amount), category: 'fees' };
  const merchant = tidyDescription(texts);
  const isRefund = amount > 0 && REFUND.test(texts.join(' '));
  const type = amount > 0 && !isRefund ? 'income' : 'expense';
  return {
    date, description: full, merchant, type, ...(isRefund && { isRefund }),
    amount: round2(type === 'income' ? amount : -amount),
    category: categorise(full, merchant, type === 'income', custom, rules, category),
  };
}

/** The shop and the category in one text from the bank. A name that says nothing about the category gets none. */
export function nameBankLine(text, amount, custom) {
  const { merchant, category } = toRow({ amount, texts: [text] }, custom, new Map());
  return { merchant, category: ['other', 'other-income'].includes(category) ? null : category };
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
  const bills = accounts.some(a => a.kind === 'loan') ? await prisma.recurring.findMany({ where: { userId: user.id, active: true } }) : [];
  const lastDay = addDays(todayIn(user.timezone), 1);
  // Without their own rate, amounts in another currency would be read as rand.
  const usable = lines.filter(l => l.date <= lastDay && (!l.currency || l.currency === user.currency));
  const rows = [];
  for (const line of usable) {
    rows.push(toRow(line, custom, rules));
    if (rows.length % 200 === 0) await setImmediate(); // let messages and health checks through
  }
  const moves = new Map();
  for (const row of rows) {
    const other = otherAccount(accounts, account, row);
    // The instalment of a loan that is on the list of bills is spent, as it is when they log it themselves.
    const bill = other?.kind === 'loan' && row.type === 'expense' && bills.find(b => isBillFor(b, other));
    if (bill) Object.assign(row, { merchant: bill.merchant, category: bill.category });
    else if (other) moves.set(row, other);
  }
  await markDuplicates(user, rows);
  for (const [row, { id, name }] of moves) {
    // "Transfer to savings 2000" is a move, also when something else cost R 2,000 that day.
    if (row.duplicateOf?.sure) continue;
    delete row.duplicateOf;
    Object.assign(row, { moveWith: id, moveName: name });
  }
  await markKnownMoves(user, account, rows);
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
    return { date: readDate(t.date), amount: t.direction === 'in' ? amount : -amount, texts: [oneLine(t.description, 300)], category: t.category };
  });
  const usable = lines.filter(l => l.date && l.amount);
  return buildPreview(user, usable, { unreadable: lines.length - usable.length, accountId, accounts: await ownAccounts(user) });
}

/**
 * Save the chosen rows. They can be removed again together with the batch id.
 * @returns {Promise<{ batchId: string, count: number, moved: number, bills: string[] }>}
 *   `moved` counts transfers between their own accounts; `bills` were paid by one of the rows
 */
export const commitImport = inTurn(async (user, rows, { isPrivate = false, accountId } = {}) => {
  if (!Array.isArray(rows) || !rows.length) throw new UserError('Choose at least one row to import.');
  if (rows.length > MAX_ROWS) throw new UserError(`Please import at most ${MAX_ROWS} rows at a time.`);
  await checkRoom(user, 'receipt', rows.length);
  const text = (value, max) => cut(maskCards(oneLine(value, 500)), max);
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
  const { updates, bills } = await matchPayments(user, data, payoffsIn(transfers, accounts));
  const billNames = new Map(bills.map(b => [b.id, b.merchant]));
  for (const entry of data) if (entry.type === 'expense') entry.loanId = loanFor(accounts, entry.merchant, billNames.get(entry.recurringId))?.id || null;
  const [{ count }, { count: moved }] = await prisma.$transaction([prisma.receipt.createMany({ data }), prisma.transfer.createMany({ data: transfers }), ...updates]);
  return { batchId, count, moved, bills: bills.map(b => b.merchant) };
});
