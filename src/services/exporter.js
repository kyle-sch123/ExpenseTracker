// Exports: Excel, CSV, PDF, and a zip with the slips themselves.

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Zip, ZipPassThrough } from 'fflate';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { addDays, formatDay, toYmd, todayIn } from '../utils/dates.js';
import { toCsv } from '../utils/csv.js';
import { MB, createLimiter, takeTurns } from '../utils/limiter.js';
import { listOf } from '../utils/text.js';
import { buildXlsx } from '../utils/xlsx.js';
import { categoryLabel } from '../config/categories.js';
import { byTaxUse, needsFullInvoice, taxCategoryLabel } from '../config/tax.js';
import { buildWhere, byCategory, costOf, paidBackOf, totals } from './analytics.js';
import { nameKey, paidAtHome } from './debts.js';
import { wholeSlip } from './expenses.js';
import { getHousehold } from './household.js';
import { logbook } from './trips.js';
import { readFile } from './storage.js';

const MAX_ENTRIES = 20_000;
const MAX_IN_PDF = 5000; // 100 pages; nobody reads more
const MAX_SLIPS = 1500;
const PAGE = 1000;
const WEIGHT = 8 * MB; // leaves room for slips
const STALLED_MS = 3 * 60_000; // a download that stands still for so long is broken off

// Two big exports at the same time need more memory than the free server has.
const oneByOne = createLimiter(1);
const inLine = job => oneByOne(1, () => takeTurns(WEIGHT, job));
const zips = createLimiter(2); // each keeps a slip in memory until it is sent

export const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
  zip: 'application/zip',
  json: 'application/json',
};

const nothing = message => new UserError(message, { status: 404, code: 'EMPTY' });
const tooMany = (max, what, instead = '') => new UserError(
  `That is more than ${max.toLocaleString('en-US')} ${what}. Please choose a shorter period${instead && `, ${instead}`}.`, { status: 413, code: 'TOO_MANY' },
);

const pageOf = (query, skip) => prisma.receipt.findMany({ ...query, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], skip, take: PAGE });

/** Entries, oldest first. Read in pages: one big answer takes several times as much memory. */
async function loadInPages(query) {
  const entries = [];
  for (;;) {
    const page = await pageOf(query, entries.length);
    entries.push(...page);
    if (page.length < PAGE) return entries;
  }
}

/** Tax is about your own costs: someone else in the household claims theirs. */
const forWhom = filters => (filters.tax ? { ...filters, view: 'me', type: 'expense' } : filters);

/** Entries, each with `back`: how much of it others pay back, and who. The same sums as on the dashboard. */
async function loadForExport(user, filters) {
  const where = buildWhere(user, filters);
  const count = await prisma.receipt.count({ where });
  if (!count) throw nothing('There is nothing to export for that period.');
  if (count > MAX_ENTRIES) throw tooMany(MAX_ENTRIES, 'entries');
  const [entries, household] = await Promise.all([
    loadInPages({ where, include: { items: true, debts: true, user: { select: { name: true } } } }), getHousehold(user),
  ]);
  const isHome = paidAtHome(household?.members, user.id);
  for (const e of entries) {
    const amount = paidBackOf(user, filters, e);
    const counts = debt => debt.amount > 0 && (!isHome(debt) || amount > e.paidBack); // what stays in the family is still spent by it
    e.back = { amount, by: amount && e.userId === user.id ? namesOf(e.debts.filter(counts)) : '' }; // whom somebody else shares with is not told
  }
  return entries;
}

const namesOf = debts => [...Map.groupBy(debts, d => nameKey(d.person)).values()].map(share => {
  const isPaid = d => Boolean(d.settledAt);
  return `${share[0].person}${share.every(isPaid) ? ' (paid)' : share.some(isPaid) ? ' (partly paid)' : ''}`;
}).join(', ');

const homeVat = e => (e.tax === null ? null : round2(e.tax * (e.fxRate || 1)));
/** What others pay back of an entry, for tax: also what a housemate does. */
const backForTax = (user, e) => paidBackOf(user, { view: 'me' }, e);

/** What to look at before using a slip for a VAT claim. */
function vatRemark(entry) {
  const missing = [];
  if (entry.tax === null) missing.push('VAT amount');
  if (!entry.vatNumber) missing.push('supplier VAT number');
  if (needsFullInvoice(entry) && !entry.invoiceNumber) missing.push('invoice number');
  if (!entry.imageUrl) missing.push('slip');
  return missing.length ? `Missing: ${missing.join(', ')}` : 'Complete';
}

function entryColumns(currency) {
  return [
    { header: 'Date', type: 'date', width: 11 },
    { header: 'Type', width: 9 },
    { header: 'Shop / description', width: 28 },
    { header: 'Category', width: 16 },
    { header: `Amount (${currency})`, type: 'money', width: 15 },
    { header: 'Original amount', type: 'money', width: 15 },
    { header: 'Currency', width: 9 },
    { header: 'Exchange rate', type: 'number', width: 13 },
    { header: `VAT (${currency})`, type: 'money', width: 12 },
    { header: 'Payment', width: 13 },
    { header: 'Business', width: 9 },
    { header: 'Tax use', width: 22 },
    { header: 'Tags', width: 16 },
    { header: 'Note', width: 28 },
    { header: 'VAT number', width: 13 },
    { header: 'Invoice no.', width: 14 },
    { header: 'Slip', width: 6 },
    { header: 'Logged by', width: 14 },
    { header: 'Paid back by', width: 18 },
    { header: `Paid back (${currency})`, type: 'money', width: 15 },
  ];
}

const entryRow = e => [
  e.date, e.type === 'income' ? 'Income' : 'Expense', e.merchant, categoryLabel(e.category), e.homeTotal,
  e.total, e.currency, e.fxRate, homeVat(e), e.paymentMethod, e.isBusiness ? 'Yes' : '', taxCategoryLabel(e.taxCategory),
  e.tags.join(', '), e.note, e.vatNumber, e.invoiceNumber, e.imageUrl ? 'Yes' : '', e.user?.name || '', e.back.by, e.back.amount || null,
];

function categorySheet(user, entries) {
  const back = new Map();
  for (const e of entries) back.set(e.category, round2((back.get(e.category) || 0) + e.back.amount));
  const allBack = round2([...back.values()].reduce((n, amount) => n + amount, 0));
  const { spent } = totals(entries);
  const more = (category, total) => (allBack ? [back.get(category) || 0, round2(total - (back.get(category) || 0))] : []);
  return {
    name: 'By category',
    columns: [
      { header: 'Category', width: 22 }, { header: `Total (${user.currency})`, type: 'money', width: 16 }, { header: 'Expenses', type: 'number', width: 10 }, { header: 'Share', type: 'percent', width: 9 },
      ...(allBack ? [{ header: 'Paid back by others', type: 'money', width: 20 }, { header: 'Own cost', type: 'money', width: 15 }] : []),
    ],
    rows: byCategory(entries).map(c => [c.label, c.total, c.count, c.share / 100, ...more(c.key, c.total)]),
    totals: ['Total', spent, null, null, ...(allBack ? [allBack, round2(spent - allBack)] : [])],
  };
}

/** What one person still has to pay back of an entry. */
const openWith = (e, person) => round2(e.debts.filter(d => !d.settledAt && nameKey(d.person) === nameKey(person)).reduce((n, d) => n + d.amount, 0));

const claimSheet = (user, entries, person) => ({
  name: 'To pay back',
  columns: [
    { header: 'Date', type: 'date', width: 11 }, { header: 'Paid to', width: 28 }, { header: 'Category', width: 16 }, { header: 'Note', width: 32 },
    { header: 'Original amount', type: 'money', width: 15 }, { header: 'Currency', width: 9 }, { header: `Amount (${user.currency})`, type: 'money', width: 15 },
    { header: `VAT (${user.currency})`, type: 'money', width: 12 }, { header: 'Invoice no.', width: 14 }, { header: 'Slip', width: 6 },
    { header: `To pay back (${user.currency})`, type: 'money', width: 18 },
  ],
  rows: entries.map(e => [
    e.date, e.merchant, categoryLabel(e.category), e.note, e.total, e.currency, e.homeTotal, homeVat(e), e.invoiceNumber, e.imageUrl ? 'Yes' : '', openWith(e, person),
  ]),
  totals: ['Total', null, null, null, null, null, null, null, null, null, round2(entries.reduce((n, e) => n + openWith(e, person), 0))],
});

const itemSheet = entries => ({
  name: 'Items',
  columns: [{ header: 'Date', type: 'date', width: 11 }, { header: 'Shop', width: 24 }, { header: 'Item', width: 36 }, { header: 'Quantity', type: 'number', width: 9 }, { header: 'Unit price', type: 'money', width: 12 }, { header: 'Total', type: 'money', width: 12 }, { header: 'Currency', width: 9 }],
  rows: entries.flatMap(e => e.items.map(i => [e.date, e.merchant, i.name, i.quantity, i.unitPrice, i.total, e.currency])),
});

function vatSheet(entries, currency) {
  const business = entries.filter(e => e.isBusiness);
  return {
    name: 'VAT (business)',
    columns: [{ header: 'Date', type: 'date', width: 11 }, { header: 'Supplier', width: 26 }, { header: 'VAT number', width: 13 }, { header: 'Invoice no.', width: 14 }, { header: `Excl. VAT (${currency})`, type: 'money', width: 17 }, { header: `VAT (${currency})`, type: 'money', width: 13 }, { header: `Incl. VAT (${currency})`, type: 'money', width: 17 }, { header: 'Check', width: 40 }],
    rows: business.map(e => [e.date, e.merchant, e.vatNumber, e.invoiceNumber, round2(e.homeTotal - (homeVat(e) || 0)), homeVat(e) || 0, e.homeTotal, vatRemark(e)]),
    totals: ['Total', null, null, null, round2(totals(business).spent - totals(business).vat), totals(business).vat, totals(business).spent, null],
  };
}

function taxSheet(user, entries) {
  const { currency } = user;
  const uses = byTaxUse(entries);
  const kept = uses.flatMap(u => u.entries);
  return {
    name: 'For SARS',
    columns: [{ header: 'Tax use', width: 26 }, { header: 'Date', type: 'date', width: 11 }, { header: 'Paid to', width: 28 }, { header: 'Category', width: 16 }, { header: `Amount (${currency})`, type: 'money', width: 15 }, { header: 'Paid back by others', type: 'money', width: 20 }, { header: 'Slip', width: 6 }, { header: 'Note', width: 30 }],
    rows: uses.flatMap(({ label, entries: list }) => list.map(e => [
      label, e.date, e.merchant, categoryLabel(e.category), e.homeTotal, backForTax(user, e) || null, e.imageUrl ? 'Yes' : 'No', e.note,
    ])),
    totals: ['Total', null, null, null, totals(kept).spent, round2(kept.reduce((n, e) => n + backForTax(user, e), 0)), null, null],
  };
}

function tripSheet(book) {
  return {
    name: 'Travel logbook',
    columns: [{ header: 'Date', type: 'date', width: 11 }, { header: 'From', width: 22 }, { header: 'To', width: 22 }, { header: 'Reason', width: 32 }, { header: 'Km', type: 'number', width: 8 }, { header: 'Type', width: 10 }, { header: 'Odometer start', type: 'number', width: 14 }, { header: 'Odometer end', type: 'number', width: 13 }, { header: 'Rate per km', type: 'money', width: 11 }, { header: 'Value (R)', type: 'money', width: 12 }],
    rows: book.trips.map(t => [t.date, t.origin, t.destination, t.reason, t.km, t.isBusiness ? 'Business' : 'Private', t.odometerFrom, t.odometerTo, t.isBusiness ? t.ratePerKm : null, t.isBusiness ? round2(t.km * t.ratePerKm) : null]),
    totals: ['Business total', null, null, null, book.businessKm, null, null, null, null, book.claimValue],
  };
}

function odometerSheet(book) {
  return {
    name: 'Odometer',
    columns: [{ header: 'Date', type: 'date', width: 11 }, { header: 'Reading (km)', type: 'number', width: 14 }],
    rows: book.readings.map(r => [r.date, r.reading]),
  };
}

/** "expenses-december-2026.xlsx", "expenses-for-tax-2027-tax-year.zip", "expenses-to-claim-from-acme-…" */
function fileName(label, extension, { tax, owedBy } = {}) {
  const about = [tax && 'for tax', owedBy && (owedBy === 'any' ? 'to get back' : `to claim from ${owedBy}`)].filter(Boolean);
  return `${['expenses', ...about, label].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.${extension}`;
}

/**
 * Build an export in memory.
 * @param {'xlsx'|'csv'|'pdf'} format
 * @param {{ start: Date, end: Date, label: string, kind?: string }} period
 */
export function buildExport(user, format, period, filters) {
  return inLine(() => exportEntries(user, format, period, filters));
}

// Trips belong with everything, and with what is for work or tax. Not with a report about groceries.
const goesWithTrips = ({ start, end, view, tax, business, type, ...narrow }) => business !== false && type !== 'income' && Object.values(narrow).every(value => value === undefined);

async function exportEntries(user, format, period, filters = {}) {
  const range = { start: period.start, end: period.end };
  const entries = await loadForExport(user, { ...forWhom(filters), ...range });
  const count = entries.length;
  if (format === 'pdf' && count > MAX_IN_PDF) throw tooMany(MAX_IN_PDF, 'entries for a PDF', 'or Excel');
  const file = (extension, buffer) => ({ count, filename: fileName(period.label, extension, filters), mimeType: MIME[extension], buffer });

  // Made to be sent to whoever pays it back, so it holds nothing else.
  const claim = filters.owedBy && filters.owedBy !== 'any' && claimSheet(user, entries, filters.owedBy);
  if (format === 'csv') {
    const { columns, rows } = claim || { columns: entryColumns(user.currency), rows: entries.map(entryRow) };
    return file('csv', Buffer.from(toCsv(columns, rows)));
  }
  if (claim) return file(format, format === 'pdf' ? await buildPdf(user, claimReport(user, entries, period, filters.owedBy)) : buildXlsx([claim]));

  const book = goesWithTrips(filters) ? await logbook(user, range) : { trips: [], readings: [], businessKm: 0, claimValue: 0 };
  if (format === 'pdf') return file('pdf', await buildPdf(user, (filters.tax ? taxReport : fullReport)(user, entries, period, book)));
  const sheets = [
    { name: 'Expenses', columns: entryColumns(user.currency), rows: entries.map(entryRow) },
    categorySheet(user, entries),
  ];
  if (entries.some(e => e.items.length)) sheets.push(itemSheet(entries));
  const own = entries.filter(e => e.userId === user.id && e.type === 'expense');
  if (own.some(e => e.isBusiness)) sheets.push(vatSheet(own, user.currency));
  if (own.some(e => e.taxCategory)) sheets.push(taxSheet(user, own));
  if (book.trips.length) sheets.push(tripSheet(book));
  if (book.readings.length) sheets.push(odometerSheet(book));
  return file('xlsx', buildXlsx(sheets));
}

/** Only the travel logbook, as Excel. */
export async function buildLogbook(user, period) {
  const book = await logbook(user, period);
  if (!book.trips.length && !book.readings.length) throw nothing('There are no trips in that period.');
  return {
    count: book.trips.length, filename: `travel-logbook-${period.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.xlsx`,
    mimeType: MIME.xlsx, buffer: buildXlsx([tripSheet(book), odometerSheet(book)]),
  };
}

// ── PDF ──────────────────────────────────────────────────────────────────────

/** The built-in PDF fonts only know Western characters. */
const plain = text => String(text ?? '').normalize('NFC').replace(/[^\u0020-\u007e\u00a0-\u00ff–—‘’“”•…€]/gu, '').replace(/\s{2,}/g, ' ').trim();

const inCurrency = (e, user) => (e.currency === user.currency
  ? formatMoney(e.homeTotal, user.currency) : `${formatMoney(e.homeTotal, user.currency)} (${formatMoney(e.total, e.currency)})`);

const travelTable = book => ({
  heading: `Business travel: ${book.businessKm} km, worth ${formatMoney(book.claimValue)} at the SARS rate`,
  columns: [{ header: 'Date', width: 62 }, { header: 'From', width: 110, lines: 2 }, { header: 'To', width: 110, lines: 2 }, { header: 'Reason', lines: 3 }, { header: 'Km', width: 60, align: 'right' }],
  rows: book.trips.filter(t => t.isBusiness).map(t => [formatDay(t.date), t.origin, t.destination, t.reason, String(t.km)]),
});

function fullReport(user, entries, period, book) {
  const money = n => formatMoney(n, user.currency);
  const own = entries.map(e => ({ ...e, cost: round2(e.homeTotal - e.back.amount) }));
  const sums = totals(own);
  const listed = type => own.filter(e => e.type === type);
  const names = [...new Set(entries.map(e => e.user?.name).filter(Boolean))];
  const paidBy = e => (names.length > 1 && e.user?.name ? ` (${e.user.name.split(' ')[0]})` : '');
  return {
    title: 'Expense report', by: listOf(names), period,
    facts: [
      ['Spent', money(sums.spent)], ...(sums.getBack ? [['Paid back by others', money(sums.getBack)]] : []),
      ['Received', money(sums.income)], ['Business', money(sums.business)], ['VAT on slips', money(sums.vat)],
    ],
    categories: byCategory(own).filter(c => c.total !== 0),
    tables: [{
      heading: 'Expenses',
      columns: [
        { header: 'Date', width: 62 }, { header: 'Shop / description', width: sums.getBack ? 130 : 170, lines: 2 }, { header: 'Category', width: 90 }, { header: 'Payment', width: 62 },
        { header: 'Amount', align: 'right', lines: 2 }, ...(sums.getBack ? [{ header: 'Paid back', width: 72, align: 'right' }] : []),
      ],
      rows: listed('expense').map(e => [
        formatDay(e.date), `${e.merchant}${paidBy(e)}${e.isBusiness ? ' [business]' : ''}`, categoryLabel(e.category), e.paymentMethod, e.total ? inCurrency(e, user) : 'not read yet',
        e.homeTotal === costOf(e) ? '' : money(e.homeTotal - costOf(e)),
      ]),
    }, {
      heading: 'Money received',
      columns: [{ header: 'Date', width: 62 }, { header: 'From', width: 230 }, { header: 'Category', width: 90 }, { header: 'Amount', align: 'right', lines: 2 }],
      rows: listed('income').map(e => [formatDay(e.date), `${e.merchant}${paidBy(e)}`, categoryLabel(e.category), inCurrency(e, user)]),
    }, travelTable(book)],
  };
}

/** For whoever does the tax return: a list per deduction, with what there is proof of. */
function taxReport(user, entries, period, book) {
  const money = n => formatMoney(n, user.currency);
  const sum = (list, value) => round2(list.reduce((n, e) => n + value(e), 0));
  const back = list => sum(list, e => e.back.amount);
  const uses = byTaxUse(entries);
  const business = entries.filter(e => e.isBusiness);
  const others = entries.filter(e => !e.isBusiness);
  return {
    title: 'Records for tax', period,
    facts: [
      ['Business expenses', money(sum(business, e => e.homeTotal))], ['VAT on those', money(sum(business, e => homeVat(e) || 0))],
      ['Other deductions', money(sum(others, e => e.homeTotal) - back(others))], ['Work travel', `${book.businessKm} km`],
      ['With a slip', `${entries.filter(e => e.imageUrl).length} of ${entries.length}`],
    ],
    remark: `${back(business) ? 'Business expenses are counted in full, also those that somebody paid back, because that money is often income. ' : ''}This keeps records in order. It is not tax advice.`,
    tables: [...uses.map(({ key, label, entries: list }) => ({
      // As on the tax page: what others pay back is no deduction, but a business counts its costs in full.
      heading: key === 'business'
        ? `${label}: ${money(sum(list, e => e.homeTotal))}${back(list) ? `, of which others pay back ${money(back(list))}` : ''}`
        : `${label}: ${money(sum(list, e => e.homeTotal) - back(list))}${back(list) ? `, without the ${money(back(list))} that others pay back` : ''}`,
      columns: [
        { header: 'Date', width: 62 }, { header: 'Paid to', width: 112, lines: 2 }, { header: 'What for', lines: 3 }, { header: 'Slip', width: 28 },
        ...(key === 'business' ? [{ header: 'VAT', width: 62, align: 'right' }] : []), { header: 'Amount', width: 72, align: 'right' },
        ...(back(list) ? [{ header: 'Paid back', width: 66, align: 'right' }] : []),
      ],
      rows: list.map(e => [
        formatDay(e.date), e.merchant,
        [
          e.note || categoryLabel(e.category), key !== e.taxCategory && taxCategoryLabel(e.taxCategory), e.currency !== user.currency && formatMoney(e.total, e.currency),
        ].filter(Boolean).join(', '),
        e.imageUrl ? 'Yes' : 'No', ...(key === 'business' ? [e.tax === null ? '' : money(homeVat(e))] : []), money(e.homeTotal),
        e.back.amount ? money(e.back.amount) : '',
      ]),
    })), travelTable(book)],
  };
}

function claimReport(user, entries, period, person) {
  const money = n => formatMoney(n, user.currency);
  const slips = entries.filter(e => e.imageUrl).length;
  return {
    title: `Expenses to pay back: ${entries[0].debts.find(d => nameKey(d.person) === nameKey(person)).person}`, period,
    facts: [['To pay back', money(entries.reduce((n, e) => n + openWith(e, person), 0))], ['Expenses', String(entries.length)], ['With a slip', String(slips)]],
    tables: [{
      heading: 'Expenses',
      columns: [
        { header: 'Date', width: 62 }, { header: 'Paid to', width: 110, lines: 2 }, { header: 'What for', lines: 4 }, { header: 'Slip', width: 32 },
        { header: 'Amount', width: 110, align: 'right', lines: 2 }, { header: 'To pay back', width: 72, align: 'right' },
      ],
      rows: entries.map(e => [
        formatDay(e.date), e.merchant, e.note || categoryLabel(e.category), e.imageUrl ? 'Yes' : '', inCurrency(e, user), money(openWith(e, person)),
      ]),
    }],
  };
}

/**
 * Draw a report on A4: facts, bars per category, then tables. A column without a width
 * gets what is left; one with `lines` may use that many, others are cut off.
 */
async function buildPdf(user, { title, by = user.name, period, facts, remark, categories = [], tables }) {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: plain(`${title}, ${period.label}`) } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const INK = '#1c241c';
  const MUTED = '#667066';
  const BAR = '#4d7c0f';
  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;
  const bottom = doc.page.height - doc.page.margins.bottom;
  const lastDay = addDays(toYmd(period.end), -1);
  const days = period.kind === 'all' ? '' : `${formatDay(period.start)} – ${formatDay(lastDay)}  •  `;

  doc.font('Helvetica-Bold').fontSize(20).fillColor(INK).text(plain(title));
  doc.font('Helvetica').fontSize(10).fillColor(MUTED)
    .text(plain(`${by ? `${by}  •  ` : ''}${days}made on ${formatDay(todayIn(user.timezone))}`));
  doc.moveDown(1.2);

  const top = doc.y;
  facts.forEach(([label, value], i) => {
    const x = left + i * (width / facts.length);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(label, x, top, { width: width / facts.length - 8, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(facts.length > 4 ? 11 : 13).fillColor(INK).text(value, x, top + 13, { width: width / facts.length - 8, lineBreak: false });
  });
  doc.x = left;
  doc.y = top + 44;
  if (remark) doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(remark, left, doc.y - 6, { width }).moveDown(0.6);

  const heading = text => {
    if (doc.y > bottom - 80) doc.addPage();
    doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(text, left, doc.y, { width });
    doc.moveDown(0.4);
  };

  if (categories.length) {
    heading('By category');
    const largest = Math.max(1, ...categories.map(c => c.total));
    for (const c of categories) {
      if (doc.y > bottom - 18) doc.addPage();
      const y = doc.y;
      doc.font('Helvetica').fontSize(10).fillColor(INK).text(plain(c.label), left, y, { width: 130, lineBreak: false });
      doc.rect(left + 138, y + 1, Math.max(1, Math.max(0, c.total) / largest * (width - 138 - 130)), 8).fill(BAR);
      doc.fillColor(INK).text(`${formatMoney(c.total, user.currency)}  (${c.share}%)`, left + width - 125, y, { width: 125, align: 'right', lineBreak: false });
      doc.y = y + 16;
    }
  }

  /** Shorten a text to a width in halves, because measuring is the slow part. */
  const fit = (text, room) => {
    if (doc.widthOfString(text) <= room) return text;
    let [short, long] = [0, text.length];
    while (long - short > 1) {
      const middle = Math.floor((short + long) / 2);
      if (doc.widthOfString(`${text.slice(0, middle)}…`) <= room) short = middle; else long = middle;
    }
    return `${text.slice(0, short).trimEnd()}…`;
  };

  /** Spread words over several lines. What is still too long is cut off on the last one. */
  const wrap = (text, room, max) => {
    const lines = [];
    while (lines.length < max - 1 && doc.widthOfString(text) > room) {
      const start = fit(text, room).slice(0, -1);
      const blank = text[start.length] === ' ' ? start.length : start.lastIndexOf(' ');
      const end = blank > 0 ? blank : start.length;
      lines.push(text.slice(0, end));
      text = text.slice(end).trimStart();
    }
    return [...lines, fit(text, room)];
  };

  for (const { heading: text, columns, rows } of tables.filter(t => t.rows.length)) {
    heading(text);
    const rest = width - columns.reduce((n, c) => n + (c.width || 0), 0);
    const drawRow = (values, bold) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      const cells = columns.map((c, i) => wrap(plain(values[i]).slice(0, 300), (c.width || rest) - 6, bold ? 1 : c.lines || 1));
      const height = 14 + 11 * (Math.max(...cells.map(lines => lines.length)) - 1);
      if (!bold && doc.y + height > bottom) {
        doc.addPage();
        drawRow(columns.map(c => c.header), true);
        doc.font('Helvetica');
      }
      const { y } = doc;
      let x = left;
      doc.fillColor(bold ? MUTED : INK);
      columns.forEach((c, i) => {
        const room = (c.width || rest) - 6;
        cells[i].forEach((line, n) => doc.text(line, x, y + 11 * n, { width: room, align: c.align || 'left', lineBreak: false }));
        x += room + 6;
      });
      doc.y = y + height;
    };
    drawRow(columns.map(c => c.header), true);
    for (const [i, row] of rows.entries()) {
      drawRow(row);
      if (i % 50 === 49) await new Promise(setImmediate); // let other people's requests through
    }
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    // Writing below the margin would otherwise start a new page.
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text(`Page ${i + 1} of ${pages.count}`, left, doc.page.height - 32, { width, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

// ── Slips ────────────────────────────────────────────────────────────────────

const safeName = text => plain(text).replace(/[^\p{L}\d .,'&+_()-]+/gu, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 60) || 'slip';

/** Wait until a slow download has caught up, or was broken off. */
const roomFor = response => new Promise(resolve => {
  const done = () => { response.off('drain', done); response.off('close', done); resolve(); };
  response.on('drain', done);
  response.on('close', done);
});

/** A slip from the storage. One hiccup must not leave it out, but when more of them fail nobody waits for each. */
async function readSlip(url, { isPatient }) {
  for (const wait of isPatient ? [500, 2000, null] : [null]) {
    const buffer = await readFile(url).catch(() => null);
    if (buffer || wait === null) return buffer;
    await new Promise(resolve => setTimeout(resolve, wait));
  }
  return null;
}

/** The download has begun by the time we know, so the zip itself has to say what is not in it. */
const missingText = (missing, count) => `${missing.length} of ${count} slips could not be read, so they are NOT in this file.\r\nPlease download it again later. These are missing:\r\n\r\n${missing.join('\r\n')}\r\n`;

/**
 * Stream a zip with every slip and the Excel file. Slips are fetched one at a
 * time, because the free server has little memory.
 */
export const streamZip = (...args) => zips(1, () => writeZip(...args));

async function writeZip(user, period, filters, response) {
  const slips = await prisma.receipt.findMany({
    where: { AND: [buildWhere(user, { ...forWhom(filters), start: period.start, end: period.end }), { imageUrl: { not: null } }] },
    select: { date: true, merchant: true, total: true, slipTotal: true, imageUrl: true },
    distinct: ['imageUrl'], // the parts of a divided slip share one photo
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    take: MAX_SLIPS + 1,
  });
  if (slips.length > MAX_SLIPS) throw tooMany(MAX_SLIPS, 'slips');
  const book = await buildExport(user, 'xlsx', period, filters);
  response.setHeader('Content-Type', MIME.zip);
  response.setHeader('Content-Disposition', `attachment; filename="${fileName(period.label, 'zip', filters)}"`);

  let failure = null;
  const zip = new Zip((err, chunk, final) => {
    if (err) { failure = err; return; }
    response.write(chunk);
    if (final) response.end();
  });
  const add = (name, buffer) => {
    const file = new ZipPassThrough(name); // photos and Excel files are already compressed
    zip.add(file);
    file.push(buffer, true);
  };
  response.setTimeout(STALLED_MS, () => response.destroy());
  add(book.filename, book.buffer);
  const used = new Set();
  const missing = [];
  for (const e of slips) {
    if (failure || response.destroyed) break;
    const buffer = await readSlip(e.imageUrl, { isPatient: missing.length < 3 });
    if (!buffer) {
      missing.push(`${toYmd(e.date)}  ${plain(e.merchant)}  ${wholeSlip(e).toFixed(2)}`);
      continue;
    }
    const extension = String(e.imageUrl).split('?')[0].split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const base = `slips/${toYmd(e.date).slice(0, 7)}/${toYmd(e.date)} ${safeName(e.merchant)} ${wholeSlip(e).toFixed(2)}`;
    let name = `${base}.${extension}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).${extension}`;
    used.add(name.toLowerCase());
    add(name, buffer);
    if (response.writableNeedDrain) await roomFor(response);
  }
  if (missing.length && !response.destroyed) {
    console.error(`[Export] ${missing.length} of ${slips.length} slips could not be read for a zip.`);
    add('MISSING SLIPS.txt', Buffer.from(missingText(missing, slips.length)));
  }
  zip.end();
}

/**
 * Send everything stored about someone, for "my data" (POPIA section 23). The entries go page by page: with
 * what the AI read on each slip they are more than the memory holds.
 */
export async function sendPersonalData(user, response) {
  const about = JSON.stringify(await inLine(() => collectPersonalData(user)));
  const query = { where: { userId: user.id }, include: { items: true }, omit: { rawJson: false } };
  async function* parts() {
    yield `${about.slice(0, -1)},"entries":[`;
    for (let from = 0, page; !page || page.length === PAGE; from += PAGE) {
      page = await inLine(() => pageOf(query, from));
      if (page.length) yield `${from ? ',' : ''}${page.map(e => JSON.stringify(e)).join(',')}`;
    }
    yield ']}';
  }
  response.setHeader('Content-Type', MIME.json);
  response.setTimeout(STALLED_MS, () => response.destroy());
  await pipeline(Readable.from(parts(), { objectMode: false }), response);
}

async function collectPersonalData(user) {
  const where = { userId: user.id };
  const [budgets, bills, goals, debts, trips, odometer, categories, rules, accounts, transfers, notices, messages, openQuestion, removed, household] = await Promise.all([
    prisma.budget.findMany({ where }), prisma.recurring.findMany({ where }),
    prisma.goal.findMany({ where, include: { entries: true } }), prisma.debt.findMany({ where }),
    prisma.trip.findMany({ where }), prisma.odometer.findMany({ where }),
    prisma.category.findMany({ where }), prisma.merchantRule.findMany({ where }),
    prisma.account.findMany({ where }), prisma.transfer.findMany({ where }),
    prisma.notice.findMany({ where }), prisma.messageRef.findMany({ where }), // what the bot wrote by itself, and which message was about which entry
    prisma.session.findUnique({ where: { phone: user.phone } }),
    prisma.removed.findMany({ where, omit: { userId: true } }), // deleted, but it can still come back
    user.householdId && prisma.household.findUnique({ where: { id: user.householdId }, select: { name: true } }),
  ]);
  const { dashboardToken, ...profile } = user;
  return {
    exportedAt: new Date().toISOString(), profile, household, budgets, bills, goals, debts, trips, odometer, categories, rules, accounts, transfers,
    notices, messages, openQuestion, removed,
  };
}
