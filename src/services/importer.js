// Bank statement import. Reads the CSV exports of South African banks (and most
// others): finds the header, works out the columns and date order, tidies the
// descriptions, and marks rows that are already logged.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { parseCsv } from '../utils/csv.js';
import { parseNumber, round2 } from '../utils/money.js';
import { MONTHS, addDays, diffDays, fromYmd, makeYmd, toYmd, todayIn } from '../utils/dates.js';
import { builtInCategory, isIncomeCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { matchCategory } from '../bot/quickAdd.js';
import { customCategories } from './categories.js';
import { maskCards } from './expenses.js';

const MAX_ROWS = 3000;
const POSTING_DELAY_DAYS = 4; // banks can post a card payment a few days late

const HEADERS = {
  date: /^(?:transaction |posting |value |effective )?date$|^datum$/i,
  description: /description|details|narrative|narration|merchant|payee|beneficiary|particulars|reference|memo/i,
  amount: /^(?:transaction |billing )?amount(?:\s*\(.*\))?$|^bedrag$|^value$/i,
  moneyOut: /money out|debit|withdrawal|paid out|amount out|payments?$/i,
  moneyIn: /money in|credit|deposit|paid in|amount in|receipts?$/i,
  fee: /^fees?$/i,
};

/** "R1 234,50-", "(150.00)", "-1,234.50", "150.00 Dr" → signed number or null. */
export function readAmount(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(text) || /-\s*$/.test(text) || /^\s*[-−]/.test(text) || /^\s*R\s*[-−]/i.test(text) || /\bdr\b\s*$/i.test(text)) sign = -1;
  text = text.replace(/\b(?:dr|cr)\b/gi, '').replace(/ZAR|[R$€£()+−-]/gi, '').trim();
  const value = parseNumber(text);
  return value === null ? null : sign * value;
}

const MONTH_INDEX = Object.fromEntries(MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [m.slice(0, 3).toLowerCase(), i + 1]]));

function readDate(raw, order) {
  const text = String(raw || '').trim().split(/[T ](?=\d{1,2}:)/)[0];
  let m = text.match(/^(\d{4})[-/. ]?(\d{2})[-/. ]?(\d{2})$/);
  if (m) return makeYmd(m[1], m[2], m[3]);
  m = text.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]*(\d{4}|\d{2})$/);
  if (m) return makeYmd(m[3].length === 2 ? `20${m[3]}` : m[3], MONTH_INDEX[m[2].toLowerCase()] || 0, m[1]);
  m = text.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})$/);
  if (!m) return null;
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return order === 'mdy' ? makeYmd(year, m[1], m[2]) : makeYmd(year, m[2], m[1]);
}

/** Day first unless a value such as 12/25/2026 proves otherwise. */
function dateOrder(values) {
  const parts = values.map(v => String(v).match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/)).filter(Boolean);
  const monthFirst = parts.some(p => Number(p[2]) > 12) && !parts.some(p => Number(p[1]) > 12);
  return monthFirst ? 'mdy' : 'dmy';
}

function findColumns(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const row = rows[i];
    const index = pattern => row.findIndex(c => pattern.test(c.trim()));
    const columns = {
      date: index(HEADERS.date), amount: index(HEADERS.amount), moneyOut: index(HEADERS.moneyOut),
      moneyIn: index(HEADERS.moneyIn), fee: index(HEADERS.fee),
      description: row.findIndex(c => /^(?:description|details|narrative|merchant|payee)$/i.test(c.trim())),
    };
    if (columns.description < 0) columns.description = index(HEADERS.description);
    const hasAmount = columns.amount >= 0 || columns.moneyOut >= 0 || columns.moneyIn >= 0;
    if (columns.date >= 0 && hasAmount) return { columns, firstRow: i + 1 };
  }

  // No header: judge the columns by what is in them.
  const width = Math.max(...rows.map(r => r.length));
  const sample = rows.slice(0, 60);
  const share = (col, test) => sample.filter(r => r[col] && test(r[col])).length / sample.length;
  const cols = Array.from({ length: width }, (_, i) => i);
  const date = cols.find(c => share(c, v => readDate(v, 'dmy')) > 0.6);
  const amounts = cols.filter(c => c !== date && share(c, v => readAmount(v) !== null && /[.,-]/.test(v)) > 0.6);
  const text = cols.filter(c => c !== date && !amounts.includes(c))
    .map(c => ({ c, length: sample.reduce((n, r) => n + (r[c] || '').length, 0) })).sort((a, b) => b.length - a.length)[0]?.c;
  if (date === undefined || !amounts.length) return null;
  // With an amount and a running balance, the amount is the one that turns negative or comes first.
  const amount = amounts.find(c => sample.some(r => (readAmount(r[c]) ?? 0) < 0)) ?? amounts[0];
  return { columns: { date, amount, moneyOut: -1, moneyIn: -1, fee: -1, description: text ?? -1 }, firstRow: 0 };
}

const NOISE = [
  /\b(?:pos|card|cheque card|debit card|credit card|online|contactless|international|local)?\s*(?:purchase|payment|transaction)s?\b(?:\s+(?:to|from|at))?/gi,
  /\b(?:fnb app|absa|capitec|nedbank|standard bank|tymebank|discovery bank)?\s*(?:payment|transfer|prepaid purchase)\s+(?:to|from)\b/gi,
  /\b(?:debit order|debicheck|magtape|int(?:ernet|ernal)?(?:\s+pmt)?|immediate payment|rtc|eft|settlement|c\*)\b/gi,
  /\b\d{4,6}[*x•]+\d{2,4}\b/gi, // masked card number
  /\b\d{1,2}[ /-]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:[ /-]?\d{2,4})?\b/gi,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  /\b\d{5,}\b/g,
];

/** "POS PURCHASE CHECKERS SANDTON 5284*1234 05 JAN" → "Checkers" */
export function tidyDescription(raw) {
  const original = maskCards(String(raw || '')).replace(/\s+/g, ' ').trim();
  const known = findMerchant(original, { isName: true });
  if (known && known.alias.length > 2) return known.name;
  let text = original;
  for (const pattern of NOISE) text = text.replace(pattern, ' ');
  text = text.replace(/[*_|]+/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s,.:;/-]+|[\s,.:;/-]+$/g, '');
  if (text.replace(/[^\p{L}]/gu, '').length < 3) text = original;
  if (text === text.toUpperCase()) text = text.toLowerCase().replace(/(^|[\s\-/&(])\p{L}/gu, c => c.toUpperCase());
  return text.slice(0, 80) || 'Bank transaction';
}

const OWN_TRANSFER = /\b(?:transfer (?:to|from) (?:own|savings|cheque|current|credit card)|inter[- ]?account|own account|balance (?:brought|carried) forward|(?:opening|closing) balance)\b/i;

/** Guess a category for a bank line. */
function categorise(description, merchant, income, custom, rules) {
  const rule = rules.get(merchantKey(merchant));
  if (rule && !income) return rule;
  if (income) {
    const guess = matchCategory(description, custom, { income: true });
    return isIncomeCategory(guess) ? guess : 'other-income';
  }
  if (/\b(?:fee|fees|charge|charges)\b/i.test(description)) return 'fees';
  const guess = findMerchant(merchant, { isName: true })?.category || matchCategory(description, custom);
  return guess && !isIncomeCategory(guess) ? guess : 'other';
}

/** Mark rows that match something already logged. Each entry is matched once. */
async function markDuplicates(user, rows) {
  if (!rows.length) return;
  const days = rows.map(r => r.date).sort();
  const existing = await prisma.receipt.findMany({
    where: {
      userId: user.id,
      date: { gte: fromYmd(addDays(days[0], -POSTING_DELAY_DAYS)), lte: fromYmd(addDays(days[days.length - 1], POSTING_DELAY_DAYS)) },
    },
    select: { id: true, type: true, total: true, date: true, merchant: true },
  });
  const byAmount = Map.groupBy(existing, e => `${e.type}|${round2(e.total)}`);
  const used = new Set();
  const claim = (row, accept) => {
    const match = (byAmount.get(`${row.type}|${row.amount}`) || [])
      .filter(e => !used.has(e.id) && Math.abs(diffDays(toYmd(e.date), row.date)) <= POSTING_DELAY_DAYS && accept(e))
      .sort((a, b) => Math.abs(diffDays(toYmd(a.date), row.date)) - Math.abs(diffDays(toYmd(b.date), row.date)))[0];
    if (!match) return;
    used.add(match.id);
    row.duplicateOf = { id: match.id, merchant: match.merchant, date: toYmd(match.date) };
  };
  // Same shop first, so an exact match is not used up by a lookalike.
  for (const row of rows) claim(row, e => merchantKey(e.merchant) === merchantKey(row.merchant));
  for (const row of rows) if (!row.duplicateOf) claim(row, () => true);
}

async function finish(user, rows, extra) {
  const today = todayIn(user.timezone);
  const usable = rows.filter(r => r.date && r.date <= addDays(today, 1) && r.amount > 0);
  await markDuplicates(user, usable);
  for (const row of usable) row.include = !row.duplicateOf && !OWN_TRANSFER.test(row.description);
  const sum = type => round2(usable.filter(r => r.type === type && r.include).reduce((n, r) => n + r.amount, 0));
  return {
    rows: usable,
    skipped: rows.length - usable.length,
    duplicates: usable.filter(r => r.duplicateOf).length,
    spent: sum('expense'),
    received: sum('income'),
    ...extra,
  };
}

const rulesOf = async user => new Map(
  (await prisma.merchantRule.findMany({ where: { userId: user.id } })).map(r => [r.match, r.category]),
);

/**
 * Read a CSV without saving anything.
 * @param {{ flipSigns?: boolean }} options - for exports where spending is positive
 */
export async function previewCsv(user, text, { flipSigns } = {}) {
  const table = parseCsv(text);
  if (!table.length) throw new UserError('That file is empty.');
  if (table.length > MAX_ROWS + 50) throw new UserError(`That file has too many rows. Please import at most ${MAX_ROWS} at a time.`);
  const found = findColumns(table);
  if (!found) {
    throw new UserError('I could not find a date and an amount column. Export the statement as CSV, with a header row, and try again.', { code: 'NO_COLUMNS' });
  }
  const { columns, firstRow } = found;
  const body = table.slice(firstRow);
  const order = dateOrder(body.map(r => r[columns.date]));
  const [custom, rules] = await Promise.all([customCategories(user.id), rulesOf(user)]);

  const signed = body.map(r => {
    if (columns.amount >= 0 && readAmount(r[columns.amount]) !== null) return readAmount(r[columns.amount]);
    const out = Math.abs(readAmount(r[columns.moneyOut]) || 0);
    const into = Math.abs(readAmount(r[columns.moneyIn]) || 0);
    const fee = Math.abs(readAmount(r[columns.fee]) || 0);
    return into || out || fee ? round2(into - (out || fee)) : null;
  });
  // A card export without a single negative number lists spending as positive.
  const flip = flipSigns ?? (columns.amount >= 0 && !signed.some(n => n < 0));
  const rows = body.map((r, i) => {
    const amount = signed[i] === null ? 0 : (flip ? -signed[i] : signed[i]);
    const description = maskCards(columns.description >= 0 ? r[columns.description] || '' : '').slice(0, 200);
    const type = amount > 0 ? 'income' : 'expense';
    const merchant = tidyDescription(description);
    return {
      date: readDate(r[columns.date], order), description, merchant, type,
      amount: round2(Math.abs(amount)), category: categorise(description, merchant, type === 'income', custom, rules),
    };
  });
  return finish(user, rows, { flipSigns: flip });
}

/** The same preview for transactions Gemini read from a PDF statement. */
export async function previewTransactions(user, transactions) {
  const [custom, rules] = await Promise.all([customCategories(user.id), rulesOf(user)]);
  const rows = (transactions || []).slice(0, MAX_ROWS).map(t => {
    const type = t.direction === 'in' ? 'income' : 'expense';
    const description = maskCards(t.description || '').slice(0, 200);
    const merchant = tidyDescription(description);
    let category = categorise(description, merchant, type === 'income', custom, rules);
    // Gemini may know a shop that our list does not.
    if (['other', 'other-income'].includes(category) && t.category && isIncomeCategory(t.category) === (type === 'income')) category = t.category;
    return { date: readDate(t.date), description, merchant, type, amount: round2(Math.abs(Number(t.amount) || 0)), category };
  });
  return finish(user, rows, { flipSigns: false });
}

/** Save the chosen rows. They can be removed again together with the batch id. */
export async function commitImport(user, rows, { isPrivate = false } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new UserError('Choose at least one row to import.');
  if (rows.length > MAX_ROWS) throw new UserError(`Please import at most ${MAX_ROWS} rows at a time.`);
  const custom = new Set((await customCategories(user.id)).map(c => c.name));
  const batchId = `import-${nanoid(12)}`;
  const data = rows.map((r, i) => {
    const amount = round2(Math.abs(Number(r.amount)));
    const date = String(r.date || '').slice(0, 10);
    if (!(amount > 0) || !readDate(date)) throw new UserError(`Row ${i + 1} needs a valid date and amount.`);
    const type = r.type === 'income' ? 'income' : 'expense';
    const valid = custom.has(r.category) || (builtInCategory(r.category) && isIncomeCategory(r.category) === (type === 'income'));
    const merchant = maskCards(String(r.merchant || '')).trim().slice(0, 120) || 'Bank transaction';
    const description = maskCards(String(r.description || '')).trim().slice(0, 200);
    return {
      type, source: 'import', merchant, date: fromYmd(date), total: amount, homeTotal: amount, currency: user.currency,
      category: valid ? r.category : (type === 'income' ? 'other-income' : 'other'),
      note: description && merchantKey(description) !== merchantKey(merchant) ? description : null,
      userId: user.id, householdId: isPrivate ? null : user.householdId, batchId,
    };
  });
  const { count } = await prisma.receipt.createMany({ data });
  return { batchId, count };
}
