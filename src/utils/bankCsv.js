// Reads the CSV files banks offer into plain lines: a day, an amount, some text.
//
// Banks differ in column names, order, date style and sign, and some leave out
// the header, so the layout is worked out from the file itself.

import { UserError } from './errors.js';
import { parseCsv } from './csv.js';
import { parseNumber, round2 } from './money.js';
import { MONTHS, makeYmd } from './dates.js';

export const MAX_ROWS = 3000;
const MAX_LENGTH = 2_000_000;

// Tried in this order: the day of the purchase is worth more than the day it was posted.
const DATE_HEADERS = [/^transaction date/i, /^(?:date|datum)(?:\/time| time)?$/i, /^started date$/i, /^[a-z]+ date$/i];
const HEADERS = {
  year: /^year$/i, month: /^month$/i, day: /^day$/i,
  amount: /^(?:(?:transaction|billing|zar) )?amount(?:\s*\(.*\))?$|^bedrag$|^value$/i,
  moneyOut: /money out|debit|withdrawal|paid out|amount out|payments?$/i,
  moneyIn: /money in|credit|deposit|paid in|amount in|receipts?$/i,
  direction: /^(?:debit ?\/ ?credit|credit ?\/ ?debit|dr ?\/ ?cr|cr ?\/ ?dr|(?:transaction )?type|indicator)$/i,
  fee: /^fees?\*?$/i,
  currency: /^(?:currency|ccy)$/i,
  category: /^category$/i,
  state: /^(?:state|status)$/i,
};
const TEXT = /^(?:(?:transaction|original|full) )?(?:description|details|narrative|narration|particulars|merchant|payee|memo|beskrywing) ?\d?$/i;
const MORE_TEXT = /^(?:(?:transaction )?type|reference|beneficiary)$/i;

const DIRECTION = /^(?:debit|dr|d|out|money out|credit|cr|c|in|money in)$/i;
const BALANCE_LINE = /^(?:statement )?(?:open(?:ing)?|clos(?:e|ing)|available|current) balance\b|\bbalance (?:brought|carried) forward\b|^(?:brought|carried) forward\b/i;
const NOT_DONE = /revert|declin|fail|cancel/i;

// ── Single values ────────────────────────────────────────────────────────────

/** "R1 234,50-", "(150.00)", "-1,234.50", "150.00 Dr" → signed number or null. */
function readAmount(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  const negative = /^\(.*\)$|-$|^[-−]|^R ?[-−]|\bdr$/i.test(text);
  text = text.replace(/\b(?:dr|cr)$/i, '').replace(/ZAR|[R$€£()+−-]/gi, '').trim();
  const value = parseNumber(text);
  return value === null ? null : (negative ? -value : value);
}

const MONTH_INDEX = Object.fromEntries([
  ...MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [m.slice(0, 3).toLowerCase(), i + 1]]),
  ['sept', 9], ['mrt', 3], ['maart', 3], ['mei', 5], ['okt', 10], ['oktober', 10], ['des', 12], ['desember', 12],
]);
const fullYear = y => (y.length === 2 ? `20${y}` : y);

/**
 * A day in any style a bank uses → "YYYY-MM-DD" or null.
 * @param {{ order?: 'dmy'|'mdy', until?: string }} options - a day without a
 *   year ("28 Nov") becomes the last one up to `until`
 */
export function readDate(raw, { order = 'dmy', until } = {}) {
  const text = String(raw ?? '').trim().replace(/[T ]\d{1,2}:\d{2}.*$/, '');
  let m = text.match(/^(20\d{2})(\d{2})(\d{2})$/) || text.match(/^(20\d{2})[-/. ](\d{1,2})[-/. ](\d{1,2})$/);
  if (m) return makeYmd(m[1], m[2], m[3]);
  m = text.match(/^(\d{1,2})[-/. ]?([a-z]{3,9})\.?(?:[-/. ,]*(20\d{2}|\d{2}))?$/i);
  if (m) {
    const month = MONTH_INDEX[m[2].toLowerCase()];
    if (!month) return null;
    if (m[3]) return makeYmd(fullYear(m[3]), month, m[1]);
    const year = until && Number(until.slice(0, 4));
    return year ? [year, year - 1].map(y => makeYmd(y, month, m[1])).find(d => d && d <= until) || null : null;
  }
  m = text.match(/^([a-z]{3,9})\.? (\d{1,2}),? (20\d{2})$/i);
  if (m) return makeYmd(m[3], MONTH_INDEX[m[1].toLowerCase()] || 0, m[2]);
  m = text.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](20\d{2}|\d{2})$/);
  if (!m) return null;
  return order === 'mdy' ? makeYmd(fullYear(m[3]), m[1], m[2]) : makeYmd(fullYear(m[3]), m[2], m[1]);
}

/** Day first, unless a value such as 12/25/2026 proves otherwise. */
function dateOrder(values) {
  const parts = values.map(v => String(v ?? '').match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/)).filter(Boolean);
  return parts.some(p => Number(p[2]) > 12) && !parts.some(p => Number(p[1]) > 12) ? 'mdy' : 'dmy';
}

// ── Layout ───────────────────────────────────────────────────────────────────

function columnsFromHeader(row) {
  const find = pattern => row.findIndex(cell => pattern.test(cell));
  const all = pattern => row.flatMap((cell, i) => (pattern.test(cell) ? [i] : []));
  const columns = Object.fromEntries(Object.entries(HEADERS).map(([name, pattern]) => [name, find(pattern)]));
  columns.date = DATE_HEADERS.map(find).find(i => i >= 0) ?? -1;
  // "Debit/Credit" says which way the money went. It is not a column of debits.
  if (columns.direction >= 0) for (const key of ['moneyOut', 'moneyIn']) if (columns[key] === columns.direction) columns[key] = -1;
  columns.text = all(TEXT);
  columns.moreText = all(MORE_TEXT);
  const hasDate = columns.date >= 0 || (columns.year >= 0 && columns.month >= 0 && columns.day >= 0);
  return hasDate && (columns.amount >= 0 || columns.moneyOut >= 0 || columns.moneyIn >= 0) ? columns : null;
}

/** No header: judge the columns by what is in the rows that have a date. */
function columnsFromContent(rows) {
  const sample = rows.filter(r => r.some(cell => readDate(cell))).slice(0, 100);
  if (!sample.length) return null;
  const width = Math.max(...sample.map(r => r.length));
  const cols = Array.from({ length: width }, (_, i) => i);
  const values = col => sample.map(r => r[col] || '').filter(Boolean);
  const date = cols.find(c => values(c).length > sample.length * 0.6 && values(c).every(v => readDate(v)));
  const numeric = cols.filter(c => c !== date && values(c).length > sample.length * 0.6 && values(c).every(v => readAmount(v) !== null));
  // Next to a running balance, the amount is the column with a minus sign, or else the first with cents.
  const amount = numeric.find(c => values(c).some(v => readAmount(v) < 0)) ?? numeric.find(c => values(c).some(v => /[.,]\d\d$/.test(v)));
  if (date === undefined || amount === undefined) return null;
  const text = cols.filter(c => c !== date && !numeric.includes(c) && values(c).some(v => /\p{L}{2}/u.test(v))
    && (sample.length < 3 || new Set(values(c)).size > 1)); // a column that never changes says nothing
  return { ...Object.fromEntries(Object.keys(HEADERS).map(name => [name, -1])), date, amount, text, moreText: [] };
}

// ── The whole file ───────────────────────────────────────────────────────────

/**
 * @param {string} csv
 * @param {{ today: string, flipSigns?: boolean }} options - flipSigns for exports where spending is positive
 * @returns {{ lines: Array, unreadable: number, flipSigns: boolean }} lines with date, amount
 *   (negative: money out), texts, currency, category and isFee
 */
export function readBankCsv(csv, { today, flipSigns }) {
  if (csv.length > MAX_LENGTH) throw new UserError('That file is too big. Please export fewer months at a time.', { status: 413 });
  const table = parseCsv(csv).map(row => row.map(cell => cell.replace(/^'(.*)'$/, '$1').trim()));
  if (!table.length) throw new UserError('That file is empty.');
  if (table.length > MAX_ROWS + 50) throw new UserError(`That file has too many rows. Please import at most ${MAX_ROWS} at a time.`);

  const isBalance = row => row.some(cell => BALANCE_LINE.test(cell));
  let columns = null;
  let headerRow = -1;
  for (let i = 0; i < Math.min(table.length, 40) && !columns; i++) {
    columns = columnsFromHeader(table[i]);
    headerRow = i;
  }
  if (!columns) headerRow = -1;
  const body = table.slice(headerRow + 1).filter(row => !isBalance(row));
  columns ||= columnsFromContent(body);
  if (!columns) {
    throw new UserError('I could not find a date and an amount column. Export the statement as CSV, with a header row, and try again.', { code: 'NO_COLUMNS' });
  }

  const cell = (row, name) => (columns[name] >= 0 ? row[columns[name]] || '' : '');
  // "28 Nov" needs a year: the statement period above the header has it.
  const until = table.slice(0, headerRow + 1).flat().map(v => readDate(v)).filter(Boolean).sort().pop() || today;
  const order = dateOrder(body.map(row => cell(row, 'date')));
  const dateOf = row => (columns.date >= 0
    ? readDate(cell(row, 'date'), { order, until })
    : [cell(row, 'year'), cell(row, 'month'), cell(row, 'day')].every(Boolean) ? makeYmd(cell(row, 'year'), cell(row, 'month'), cell(row, 'day')) : null);

  const directions = body.map(row => cell(row, 'direction')).filter(Boolean);
  const hasDirection = columns.direction >= 0 && directions.length > 0 && directions.every(d => DIRECTION.test(d));

  function amountOf(row) {
    const single = readAmount(cell(row, 'amount'));
    if (single !== null) {
      if (!hasDirection) return single;
      return /^(?:d|money out|out)/i.test(cell(row, 'direction')) ? -Math.abs(single) : Math.abs(single);
    }
    const out = Math.abs(readAmount(cell(row, 'moneyOut')) || 0);
    const into = Math.abs(readAmount(cell(row, 'moneyIn')) || 0);
    return out || into ? round2(into - out) : null;
  }

  let unreadable = 0;
  const lines = [];
  for (const row of body) {
    if (NOT_DONE.test(cell(row, 'state'))) continue;
    const date = dateOf(row);
    const amount = amountOf(row);
    const fee = Math.abs(readAmount(cell(row, 'fee')) || 0);
    if (!amount && !fee) continue; // a note, a total of nothing, the end of the file
    if (!date) { unreadable++; continue; }
    const pick = list => list.map(i => row[i] || '').filter(Boolean);
    const texts = [...pick(columns.text), ...pick(columns.moreText)];
    const line = { date, texts, mainTexts: columns.text.length ? pick(columns.text) : texts, currency: /^[A-Z]{3}$/.test(cell(row, 'currency')) ? cell(row, 'currency') : null, category: cell(row, 'category') };
    if (amount) lines.push({ ...line, amount, isFee: false });
    if (fee) lines.push({ ...line, amount: -fee, isFee: Boolean(amount) }); // charged on top
  }
  // A card export without a single minus sign lists spending as positive.
  const flip = flipSigns ?? (columns.amount >= 0 && !hasDirection && !lines.some(l => l.amount < 0));
  if (flip) for (const line of lines) if (!line.isFee) line.amount = -line.amount;
  return { lines, unreadable, flipSigns: flip };
}
