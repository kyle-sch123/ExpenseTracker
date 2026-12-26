// Bank statements: the layouts of South African banks and a few others.
//
// The FNB and Standard Bank rows follow the open-source @xpcoffee/bank-schema-parser,
// the Absa rows kdevnel/ynab-absa-csv-convert-js. The others are typical layouts.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';

let app;
let user;
let preview;
let importer;
before(async () => {
  app = await startApp();
  importer = await import('../src/services/importer.js');
  preview = (lines, options) => importer.previewCsv(user, [].concat(lines).join('\n'), options);
});
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const short = rows => rows.map(r => [r.date, r.merchant, r.type === 'income' ? r.amount : -r.amount, r.category]);

test('FNB, transaction history download', async () => {
  const p = await preview([
    'ACCOUNT TRANSACTION HISTORY', '', 'Name:, MR S SAMPLE', 'Account:, 62123456789, [Fusion Account]', 'Balance:, 82437.21, 82437.21', '',
    'Date, Amount, Balance, Description',
    '2026/08/01, -438.00, 82437.21, VIRGIN ACT4003863716:169314',
    '2026/08/02, -45.50, 82391.71, POS Purchase Vida E Caffe Sandton',
    '2026/08/25, 25000.00, 107391.71, FNB OB Pmt Acme Salary',
  ]);
  assert.deepEqual(short(p.rows), [
    ['2026-08-01', 'Virgin Active', -438, 'health'], ['2026-08-02', 'Vida e Caffè', -45.5, 'dining'], ['2026-08-25', p.rows[2].merchant, 25000, 'salary'],
  ]);
  assert.deepEqual([p.spent, p.received, p.skipped], [483.5, 25000, 0]);
});

test('FNB, statement with numbered sections and dates without a year', async () => {
  const p = await preview([
    "2,62123456789,'MR S SAMPLE','FNB Fusion Account'",
    "3,41,'14 November 2026','14 January 2027',1000.00,1204.50,0.00",
    '4,,,,', "5,'Number','Date','Description1','Description2','Description3','Amount','Balance','Accrued Charges'",
    '5,1,\'28 Nov\',"POS Purchase","Checkers Sandton","412345*1234  26 Nov",-250.00,750.00,',
    '5,2,\'02 Jan\',"FNB App Payment From","Thandi","dinner",454.50,1204.50,',
    '6,END',
  ]);
  // Today is the real date here, so rows in the future are left out.
  const rows = p.rows.map(r => [r.date, r.merchant, r.type]);
  assert.deepEqual(rows[0], ['2026-11-28', 'Checkers', 'expense']);
  assert.equal(p.rows.length + p.skipped, 2, 'only the two transactions count as rows');
});

test('Standard Bank, no header', async () => {
  const p = await preview([
    '0,,,,,,,', 'ALL,0,,,,,,', 'ACC-NO,0,,0,010101123,,0,0', 'OPEN,20261031,,1000,OPEN BALANCE,,0,0',
    'HIST,20261101,,-150,IB PAYMENT TO,THANDI RENT,1234,0', 'HIST,20261102,##,-6.5,FEE: ELECTRONIC ACCOUNT PAYMENT,,1234,0',
    'HIST,20261103,,-329.99,CHEQUE CARD PURCHASE,PNP CRP SANDTON 5222*1234 01 NOV,1234,0', 'HIST,20261125,,18500,SALARY,ACME PTY LTD,4411,0',
    'CLOSE,20261130,,19013.51,CLOSE BALANCE,,0,0',
  ]);
  assert.deepEqual(short(p.rows).map(r => [r[0], r[2], r[3]]), [
    ['2026-11-01', -150, 'home'], ['2026-11-02', -6.5, 'fees'], ['2026-11-03', -329.99, 'groceries'], ['2026-11-25', 18500, 'salary'],
  ]);
  assert.equal(p.rows[2].merchant, 'Pick n Pay');
  assert.equal(p.rows[0].merchant, 'Thandi Rent');
});

test('Absa, dates without separators and "effective" dates', async () => {
  const p = await preview([
    'Date,Description,Amount,Balance',
    '20261118,NOTIFIC FEE SMS     NOTIFYME 3 SMS NOTIFICATIONS,-1.20,20000.50', '20261126,ACB CREDIT THE WORKPLACE PAYMENT,2000.00,22000.50',
    '20261120,IBANK PAYMENT TO ABSA BANK Some Friend,-3000.00,18500.50', '20261119,POS PURCHASE (EFFEC 17112026) PNP CRP WATERFRONT WATER CARD NO. 0123,-456.78,17840.50',
    '20261125,POS CARD REFUND (EFFEC 21112026) WOOLWORTHS,100.00,17940.50', '20261127,NOTIFYME FREE SMS,0.00,17940.50',
  ]);
  assert.equal(p.rows.length, 5, 'a fee of zero is not a transaction');
  assert.deepEqual(short(p.rows).slice(0, 1).concat(short(p.rows).slice(3, 4)), [
    ['2026-11-18', p.rows[0].merchant, -1.2, 'fees'], ['2026-11-19', 'Pick n Pay', -456.78, 'groceries'],
  ]);
  assert.equal(p.rows[2].merchant, 'Some Friend');

  // Money back from a shop lowers what was spent there. It is not income.
  const refund = p.rows[4];
  assert.deepEqual([refund.merchant, refund.type, refund.amount, refund.isRefund], ['Woolworths', 'expense', -100, true]);
  await importer.commitImport(user, [refund]);
  const saved = await app.prisma.receipt.findFirst();
  assert.deepEqual([saved.type, saved.total, saved.homeTotal, saved.date.toISOString().slice(0, 10)], ['expense', -100, -100, '2026-11-25']);
  const again = await preview(['Date,Description,Amount', '20261125,POS CARD REFUND (EFFEC 21112026) WOOLWORTHS,100.00', '20261126,SPAR,-1.00']);
  assert.equal(again.duplicates, 1);
});

test('a column that says debit or credit', async () => {
  const p = await preview(['Date,Description,Type,Amount', '2026-12-01,Spar,Debit,150.00', '2026-12-02,Acme salary,Credit,20000.00']);
  assert.deepEqual(p.rows.map(r => [r.merchant, r.type, r.amount]), [['Spar', 'expense', 150], ['Acme salary', 'income', 20000]]);
  const q = await preview(['Date,Description,Debit/Credit,Amount', '2026-12-01,Spar,DR,150.00', '2026-12-02,Acme salary,CR,20000.00']);
  assert.deepEqual(q.rows.map(r => r.type), ['expense', 'income']);
});

test('dates in every style', async () => {
  const { readDate } = await import('../src/utils/bankCsv.js');
  const cases = {
    20261205: '2026-12-05', '2026/12/05': '2026-12-05', '2026-12-05T14:22:00': '2026-12-05', '2026-12-05 14:22': '2026-12-05', '05/12/2026': '2026-12-05', '5.12.26': '2026-12-05',
    '05Dec2026': '2026-12-05', '5 December 2026': '2026-12-05', '05-DEC-26': '2026-12-05', 'Dec 5, 2026': '2026-12-05', '5 Des 2026': '2026-12-05', '12 Mrt 2026': '2026-03-12',
    '31/02/2026': null, 12345678: null, hello: null, '5 Dec': null, '': null, '1234.50': null, '-150': null, '5 potatoes 2026': null,
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(readDate(text), expected, text);
  assert.equal(readDate('28 Nov', { until: '2027-01-14' }), '2026-11-28');
  assert.equal(readDate('2 Jan', { until: '2027-01-14' }), '2027-01-02');
  assert.equal(readDate('12/05/2026', { order: 'mdy' }), '2026-12-05');
});

test('Capitec style: money in, money out and a fee in separate columns', async () => {
  const p = await preview([
    'Nr,Account,Posting Date,Transaction Date,Description,Original Description,Parent Category,Category,Money In,Money Out,Fee,Balance',
    '1,1234567890,2026/12/03,2026/12/01,Checkers Sixty60,POS CHECKERS SIXTY60 CAPE TOWN ZA,Food,Groceries,,-350.25,,5000.00',
    '2,1234567890,2026/12/04,2026/12/04,Cash Withdrawal,ATM CASH WITHDRAWAL SANDTON,Transfer,Cash,,-500.00,-10.00,4490.00',
    '3,1234567890,2026/12/05,2026/12/05,Monthly Account Admin Fee,MONTHLY ACCOUNT ADMIN FEE,Fees,Fees,,,-7.50,4482.50',
    '4,1234567890,2026/12/05,2026/12/05,Payshap Payment Received: Thandi,PAYSHAP,Income,Other Income,300.00,,,4782.50',
  ]);
  assert.deepEqual(p.rows.map(r => [r.date, r.type === 'income' ? r.amount : -r.amount]), [
    ['2026-12-01', -350.25], ['2026-12-04', -500], ['2026-12-04', -10], ['2026-12-05', -7.5], ['2026-12-05', 300],
  ], 'the day of the purchase, and the fee as a line of its own');
  assert.deepEqual([p.rows[0].category, p.rows[2].category, p.rows[3].category], ['groceries', 'fees', 'fees']);
  assert.deepEqual([p.spent, p.received], [867.75, 300]);
});

test('Nedbank style: 01Dec2026, no header, balances between the rows', async () => {
  const p = await preview([
    'Statement Enquiry :', 'Account Number :,1234567890', 'Account Description :,Savvy', 'Statement Number :,12',
    '01Dec2026,OPENING BALANCE,0,1000.00', '03Dec2026,CHECKERS SANDTON,-123.45,876.55', '04Dec2026,ENGEN RIVONIA 60KM,-700.00,176.55',
    '05Dec2026,CLOSING BALANCE,0,176.55',
  ]);
  assert.deepEqual(short(p.rows), [['2026-12-03', 'Checkers', -123.45, 'groceries'], ['2026-12-04', 'Engen', -700, 'gas']]);
});

test('Discovery and card exports: value date, type and card holder', async () => {
  const p = await preview([
    'Value Date,Value Time,Type,Description,Beneficiary or CardHolder,Amount',
    '2026-12-01,13:05,Purchase,Woolworths Sandton,S Sample,-210.10', '2026-12-02,09:00,Payment received,Rent share,T Partner,4000.00',
  ]);
  assert.deepEqual(short(p.rows).map(r => [r[0], r[1], r[2]]), [['2026-12-01', 'Woolworths', -210.1], ['2026-12-02', 'Rent share', 4000]]);
});

test('Bank Zero style: year, month and day in their own columns', async () => {
  const p = await preview([
    'Year,Month,Day,Time,Type,Amount,Balance,Fee,Description 1,Description 2',
    '2026,12,3,14:22,Card purchase,-89.90,910.10,0.00,Spar Rosebank,', '2026,12,4,08:10,EFT,-300.00,610.10,0.00,Municipality,Electricity',
  ]);
  assert.deepEqual(p.rows.map(r => [r.date, r.merchant, r.amount]), [['2026-12-03', 'Spar', 89.9], ['2026-12-04', 'Municipality', 300]]);
});

test('other notations: debit and credit columns, brackets, Afrikaans, decimal commas', async () => {
  const p = await preview(['Transaction Date;Details;Debits;Credits;Balance', '01/12/2026;SPAR ROSEBANK;1 234,50;;500,00', '13/12/2026;Thandi lunch;;99,00;599,00']);
  assert.deepEqual(p.rows.map(r => [r.date, r.type, r.amount]), [['2026-12-01', 'expense', 1234.5], ['2026-12-13', 'income', 99]]);
  const brackets = await preview(['Datum,Beskrywing,Bedrag', '2026-12-01,SPAR,(150.00)', '2026-12-02,SALARIS,R 20 000.00']);
  assert.deepEqual(brackets.rows.map(r => [r.type, r.amount]), [['expense', 150], ['income', 20000]]);
  const suffix = await preview(['Date,Description,Amount', '2026-12-01,SPAR,150.00 Dr', '2026-12-02,SALARY,20.00 Cr', '2026-12-03,SHELL,300.00-']);
  assert.deepEqual(suffix.rows.map(r => [r.type, r.amount]), [['expense', 150], ['income', 20], ['expense', 300]]);
});

test('American dates are recognised from a day above 12', async () => {
  const p = await preview(['Date,Description,Amount', '12/01/2026,SPAR,-5.00', '12/25/2026,SPAR,-6.00']);
  assert.deepEqual(p.rows.map(r => r.date), ['2026-12-01', '2026-12-25']);
});

test('a card export that lists spending as positive, and turning it around by hand', async () => {
  const lines = ['Date,Description,Amount', '2026-12-01,SPAR,150.00', '2026-12-02,SHELL,300.00'];
  const p = await preview(lines);
  assert.deepEqual([p.flipSigns, p.spent, p.received], [true, 450, 0]);
  const flipped = await preview(lines, { flipSigns: false });
  assert.deepEqual([flipped.spent, flipped.received], [0, 450]);
});

test('other currencies in the file are left out rather than read as rand', async () => {
  const p = await preview([
    'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
    'CARD_PAYMENT,Current,2026-12-01 10:00:00,2026-12-02 11:00:00,Spar,-150.00,0.00,ZAR,COMPLETED,850.00',
    'CARD_PAYMENT,Current,2026-12-03 10:00:00,2026-12-04 11:00:00,Netflix,-9.99,0.00,USD,COMPLETED,90.01',
  ]);
  assert.deepEqual(p.rows.map(r => [r.merchant, r.amount]), [['Spar', 150]]);
  assert.equal(p.skipped, 1);
});

test('what is already logged is not imported twice', async () => {
  const day = ymd => new Date(`${ymd}T00:00:00Z`);
  await app.prisma.receipt.createMany({ data: [
    { userId: user.id, merchant: 'Checkers', total: 100, homeTotal: 100, category: 'groceries', date: day('2026-12-01') },
    { userId: user.id, merchant: 'Lunch', total: 80, homeTotal: 80, category: 'dining', date: day('2026-12-02') },
    { userId: user.id, merchant: 'AWS', total: 10, currency: 'USD', fxRate: 18, homeTotal: 180, category: 'subscriptions', date: day('2026-12-05') },
  ] });
  const p = await preview([
    'Date,Description,Amount', '2026-12-03,CHECKERS SANDTON,-100.00', '2026-12-03,CHECKERS SANDTON,-100.00',
    '2026-12-03,OCEAN BASKET,-80.00', '2026-12-20,CHECKERS,-100.00', '2026-12-06,AWS EMEA,-183.20', '2026-12-10,Transfer to own savings,-500.00',
  ]);
  assert.deepEqual(p.rows.map(r => Boolean(r.duplicateOf)), [true, false, true, false, true, false]);
  assert.deepEqual(p.rows.map(r => r.include), [false, true, false, true, false, false]);
  assert.equal(p.duplicates, 3);
  assert.deepEqual(p.rows.map(r => r.duplicateOf?.sure), [true, undefined, false, undefined, true, undefined], 'lunch at Ocean Basket is only likely');
});

test('the same amount at another shop is another purchase', async () => {
  const day = ymd => new Date(`${ymd}T00:00:00Z`);
  await app.prisma.receipt.createMany({ data: [
    { userId: user.id, merchant: 'Checkers', total: 100, homeTotal: 100, category: 'groceries', date: day('2026-12-01') },
    { userId: user.id, merchant: 'Birthday', total: 60, homeTotal: 60, category: 'gifts', date: day('2026-12-01') },
  ] });
  const p = await preview(['Date,Description,Amount', '2026-12-01,WOOLWORTHS SANDTON,-100.00', '2026-12-01,TYPO MENLYN,-60.00', '2026-12-01,SOME CAFE,-100.00']);
  assert.deepEqual(p.rows.map(r => r.duplicateOf && [r.duplicateOf.merchant, r.duplicateOf.sure]), [undefined, ['Birthday', false], ['Checkers', false]]);
});

test('files that are not statements get a clear answer', async () => {
  await assert.rejects(preview(''), /empty/);
  await assert.rejects(preview(['hello', 'world']), /could not find a date/);
  await assert.rejects(preview(['Name,Phone', 'Sam,082', 'Thandi,083']), /could not find a date/);
  await assert.rejects(preview('x'.repeat(2_000_001)), /too big/);
});

test('endless descriptions take no time and are cut', async () => {
  const started = performance.now();
  const { rows } = await preview(['Date,Description,Amount', ...Array.from({ length: 1500 }, (_, i) => `01/12/2026,${'(eff'.repeat(300)}${i},-${i + 1}.00`)]);
  assert.equal(rows.length, 1500);
  assert.ok(rows.every(r => r.description.length <= 200 && r.merchant.length <= 80));
  assert.ok(performance.now() - started < 3000);
});
