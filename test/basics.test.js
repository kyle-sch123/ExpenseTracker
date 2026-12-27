// Dates, money, CSV: the small helpers everything else leans on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, addMonths, extractDate, extractPeriod, formatDay, hourIn, isYmd, monthRange, nearestMonthDay,
  relativeDay, taxYearOf, taxYearRange, toYmd, todayIn, weekStart,
} from '../src/utils/dates.js';
import { formatMoney, parseNumber, round2 } from '../src/utils/money.js';
import { decodeText, parseCsv, toCsv } from '../src/utils/csv.js';
import { fileTypeOf } from '../src/utils/fileType.js';
import { createLimiter } from '../src/utils/limiter.js';
import { CONNECTIONS, databaseUrl } from '../src/config/database.js';

const TODAY = '2026-12-26'; // a Saturday

// ── Dates ────────────────────────────────────────────────────────────────────

test('today follows the clock on the wall in South Africa, not in London', () => {
  assert.equal(todayIn('Africa/Johannesburg', new Date('2026-12-31T22:30:00Z')), '2027-01-01');
  assert.equal(todayIn('Africa/Johannesburg', new Date('2026-12-31T21:30:00Z')), '2026-12-31');
  assert.equal(hourIn('Africa/Johannesburg', new Date('2026-12-31T22:30:00Z')), 0);
  assert.equal(todayIn('Not/AZone', new Date('2026-12-31T22:30:00Z')), '2027-01-01', 'an unknown zone falls back');
});

test('months of different lengths', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31', 'a bill on the 31st goes back to the 31st');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2026-01-15', -1), '2025-12-15');
  assert.equal(addMonths('2028-02-29', 12), '2029-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(Object.values(monthRange(2026, 12)).map(toYmd), ['2026-12-01', '2027-01-01']);
});

test('weeks start on Monday and tax years on 1 March', () => {
  assert.equal(weekStart('2026-12-26'), '2026-12-21');
  assert.equal(weekStart('2026-12-21'), '2026-12-21');
  assert.equal(weekStart('2026-12-27'), '2026-12-21', 'Sunday belongs to the week before');
  assert.equal(taxYearOf('2026-02-28'), 2026);
  assert.equal(taxYearOf('2026-03-01'), 2027);
  assert.deepEqual(Object.values(taxYearRange(2028)).map(toYmd), ['2027-03-01', '2028-03-01']);
});

test('only real days are accepted', () => {
  for (const bad of ['2026-02-30', '2026-13-01', '26-12-26', '', null, undefined, '2026-1-1']) assert.equal(isYmd(bad), false, String(bad));
  assert.equal(isYmd('2028-02-29'), true);
});

test('dates in a sentence', () => {
  const cases = {
    'lunch 90 yesterday': ['2026-12-25', 'lunch 90'],
    'lunch 90 day before yesterday': ['2026-12-24', 'lunch 90'],
    'lunch 90 on 3 dec': ['2026-12-03', 'lunch 90'],
    'lunch 90 on the 3rd of december': ['2026-12-03', 'lunch 90'],
    'lunch 90 on 28 dec': ['2025-12-28', 'lunch 90'], // the last one that has been
    'lunch 90 2026-11-05': ['2026-11-05', 'lunch 90'],
    'lunch 90 05/11/2026': ['2026-11-05', 'lunch 90'],
    'lunch 90 5/11': ['2026-11-05', 'lunch 90'],
    'lunch 90 on friday': ['2026-12-25', 'lunch 90'],
    'lunch 90 last monday': ['2026-12-21', 'lunch 90'],
    'lunch 90 3 days ago': ['2026-12-23', 'lunch 90'],
    'lunch 90 a week ago': ['2026-12-19', 'lunch 90'],
    'middagete 90 gister': ['2026-12-25', 'middagete 90'],
    'lunch 90': [null, 'lunch 90'],
    'lunch 90 on 31/02/2026': [null, 'lunch 90 on 31/02/2026'],
    'nandos 1/4 chicken 79': [null, 'nandos 1/4 chicken 79'], // a quarter, not 1 April
    'gift 300 on 25-12': ['2026-12-25', 'gift 300'],
    'taxi 20 mon': ['2026-12-21', 'taxi 20'],
    'taxi 20 last fri': ['2026-12-25', 'taxi 20'],
    'lunch with mon cheri 90': [null, 'lunch with mon cheri 90'],
    'groceries 800 last week': ['2026-12-19', 'groceries 800'],
    'taxi fare 18 izolo': ['2026-12-25', 'taxi fare 18'],
    'petrol 800 eergister': ['2026-12-24', 'petrol 800'],
    'drinks 320 eergisteraand': ['2026-12-24', 'drinks 320'],
    'braai meat 450 last friday night': ['2026-12-25', 'braai meat 450'],
    'lunch 120 12th': ['2026-12-12', 'lunch 120'],
    'licence 700 on 29 feb': ['2026-02-28', 'licence 700'], // no 29th this year
  };
  for (const [text, [date, rest]] of Object.entries(cases)) assert.deepEqual(extractDate(text, TODAY), { date, rest }, text);
  assert.equal(extractDate('due 3 march', TODAY, { future: true }).date, '2027-03-03');
  assert.deepEqual(extractDate('brood 20 vrydag', TODAY), { date: '2026-12-25', rest: 'brood 20' });
  assert.equal(extractDate('coffee 45 in 3 days', TODAY).date, null, 'only what is still to come can be in 3 days');
  // TODAY is a Saturday.
  const coming = {
    tomorrow: '2026-12-27', 'tomorrow morning': '2026-12-27', môre: '2026-12-27', 'day after tomorrow': '2026-12-28', 'in 3 days': '2026-12-29',
    'in two weeks': '2027-01-09', 'in a month': '2027-01-26', 'next week': '2027-01-02', 'next month': '2027-01-26', friday: '2027-01-01',
    'coming friday': '2027-01-01', vrydag: '2027-01-01', 'on the 5th': '2027-01-05', '3 jan': '2027-01-03', 'this weekend': '2026-12-26',
  };
  for (const [text, date] of Object.entries(coming)) assert.deepEqual(extractDate(text, TODAY, { future: true }), { date, rest: '' }, text);
  assert.equal(nearestMonthDay(31, '2026-02-10', true), '2026-02-28');
  assert.deepEqual(extractDate('rent 10 january 2500', TODAY, { future: true }), { date: '2027-01-10', rest: 'rent 2500' }, 'an amount, not a year');
  assert.deepEqual(extractDate('rent 10 january 2027 2500', TODAY), { date: '2027-01-10', rest: 'rent 2500' });
  assert.deepEqual(['2026-12-23', '2026-12-24', '2026-12-27'].map(today => extractDate('this weekend', today).date), ['2026-12-19', null, '2026-12-27']);
});

test('days in the words people use for them', () => {
  // TODAY is Saturday 26 December 2026.
  const cases = {
    'lunch 85 yest': ['2026-12-25', 'lunch 85'], 'yesterdays lunch 85': ['2026-12-25', 'lunch 85'], 'last nights dinner 340': ['2026-12-25', 'dinner 340'],
    'lunch 85 5-11': ['2026-11-05', 'lunch 85'], 'lunch 85 5.11.2026': ['2026-11-05', 'lunch 85'], 'shift 9-5 300': [null, 'shift 9-5 300'],
    'lunch 85 last month': ['2026-11-26', 'lunch 85'], 'petrol 600 a month ago': ['2026-11-26', 'petrol 600'], 'lunch 85 a week ago': ['2026-12-19', 'lunch 85'],
    'last week tuesday petrol 600': ['2026-12-15', 'petrol 600'], 'petrol 600 tuesday last week': ['2026-12-15', 'petrol 600'],
    'lunch 85 sat': ['2026-12-26', 'lunch 85'], 'lunch 85 saturday': ['2026-12-26', 'lunch 85'], 'lunch 85 last saturday': ['2026-12-19', 'lunch 85'],
    'lunch 85 this past sunday': ['2026-12-20', 'lunch 85'], 'gifts 900 on christmas': ['2026-12-25', 'gifts 900'], 'lunch 85 boxing day': ['2026-12-26', 'lunch 85'],
    'christmas gifts 900': [null, 'christmas gifts 900'],
  };
  for (const [text, [date, rest]] of Object.entries(cases)) assert.deepEqual(extractDate(text, TODAY), { date, rest }, text);
  assert.equal(extractDate('gifts 900 on christmas', '2027-01-02').date, '2026-12-25');
  assert.equal(extractDate('gifts 900 on christmas', '2026-11-12').date, null, 'last christmas is too long ago to be meant');
  assert.equal(extractDate('gifts 900 on christmas', '2026-11-12', { future: true }).date, '2026-12-25');
  assert.equal(extractDate('lunch 85 wed', '2026-11-18').date, '2026-11-18', 'on a wednesday "wed" is today');
});

test('periods in a sentence', () => {
  const cases = {
    'this month': ['2026-12-01', '2027-01-01'], 'last month': ['2026-11-01', '2026-12-01'],
    'this week': ['2026-12-21', '2026-12-28'], 'last week': ['2026-12-14', '2026-12-21'],
    'in november': ['2026-11-01', '2026-12-01'], 'november 2025': ['2025-11-01', '2025-12-01'],
    'this year': ['2026-01-01', '2027-01-01'], '2025': ['2025-01-01', '2026-01-01'],
    'last 7 days': ['2026-12-20', '2026-12-27'], 'last 3 months': ['2026-09-27', '2026-12-27'],
    'this tax year': ['2026-03-01', '2027-03-01'], 'tax year 2026': ['2025-03-01', '2026-03-01'], 'last tax year': ['2025-03-01', '2026-03-01'],
    'from 1 nov to 15 nov': ['2026-11-01', '2026-11-16'], yesterday: ['2026-12-25', '2026-12-26'],
    'from 1 to 15 december': ['2026-12-01', '2026-12-16'], 'on 3 dec': ['2026-12-03', '2026-12-04'], 'on monday': ['2026-12-21', '2026-12-22'],
    'since monday': ['2026-12-21', '2026-12-27'], 'since the 1st': ['2026-12-01', '2026-12-27'], 'since 1 nov': ['2026-11-01', '2026-12-27'],
  };
  for (const [text, [start, end]] of Object.entries(cases)) {
    const period = extractPeriod(text, TODAY);
    assert.deepEqual([toYmd(period.start), toYmd(period.end)], [start, end], text);
  }
  assert.equal(extractPeriod('what did I spend on food', TODAY), null);
  assert.equal(extractPeriod('may I buy this', TODAY), null, '"may" is not always a month');
});

test('how days are written', () => {
  assert.equal(formatDay('2026-12-26'), '26 Dec 2026');
  assert.equal(formatDay('2026-12-26', { today: '2026-01-01' }), '26 Dec');
  assert.equal(relativeDay('2026-12-25', TODAY), 'Yesterday');
  assert.equal(relativeDay('2026-12-27', TODAY, { inline: true }), 'tomorrow');
  assert.equal(relativeDay('2026-12-21', TODAY), 'Mon 21 Dec');
});

// ── Money ────────────────────────────────────────────────────────────────────

test('amounts the way people type them', () => {
  const cases = {
    45: 45, '45.50': 45.5, '45,50': 45.5, '1,299': 1299, '1,299.50': 1299.5, '1 299,50': 1299.5, '1.299,50': 1299.5,
    '1.299.500': 1299500, '2k': 2000, '1.5k': 1500, '1m': 1000000, '1\u00a0299': 1299, 0.5: 0.5,
  };
  for (const [text, value] of Object.entries(cases)) assert.equal(parseNumber(text), value, text);
  for (const bad of ['', 'abc', 'R', '12abc', '1.2.3', '-5', null, '1,,2', '.5.']) assert.equal(parseNumber(bad), null, String(bad));
  // A dot before three digits is a decimal point in a bank file, and thousands in a typed amount.
  assert.equal(parseNumber('8.500'), 8.5);
  const typed = { '8.500': 8500, '12.999': 12999, '1.299,50': 1299.5, '1.234,56': 1234.56, '0.750': 0.75, '45.50': 45.5, '1.5': 1.5, '2.5k': 2500 };
  for (const [text, value] of Object.entries(typed)) assert.equal(parseNumber(text, { dotThousands: true }), value, text);
});

test('cents add up', () => {
  assert.equal(round2(0.1 + 0.2), 0.3);
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(-1.005), -1);
  assert.equal(formatMoney(1234.5), 'R 1,234.50');
  assert.equal(formatMoney(-12, 'USD'), '-$12.00');
  assert.equal(formatMoney(1234.5, 'XYZ', { decimals: 0 }), 'XYZ 1,235');
});

// ── CSV ──────────────────────────────────────────────────────────────────────

test('reading CSV: quotes, line breaks, separators', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\r\n"two\nlines",3\n\n'), [['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', '3']]);
  assert.deepEqual(parseCsv('\ufeffDatum;Bedrag\n01/12/2026;-45,50'), [['Datum', 'Bedrag'], ['01/12/2026', '-45,50']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv(''), []);
});

test('a file made to be slow is still read in no time', () => {
  const started = performance.now();
  parseCsv(`Date,Description,Amount\n01/12/2026,${' '.repeat(400_000)}${'"'.repeat(400_000)}`);
  parseCsv(`Date,Description,Amount\n01/12/2026,"${' "" '.repeat(200_000)}`);
  assert.ok(performance.now() - started < 1000);
  assert.equal(parseCsv(`a,${'x'.repeat(5000)}`)[0][1].length, 500, 'a cell is cut where no bank would still be writing');
});

test('what a file is follows from its first bytes', () => {
  const type = (...parts) => fileTypeOf(Buffer.concat(parts.map(p => Buffer.from(p, 'latin1'))));
  assert.equal(type('\xff\xd8\xff\xe0'), 'image/jpeg');
  assert.equal(type('\x89PNG\r\n'), 'image/png');
  assert.equal(type('RIFF\x00\x00\x00\x00WEBPVP8 '), 'image/webp');
  assert.equal(type('\x00\x00\x00\x18ftypheic'), 'image/heic');
  assert.equal(type('\x00\x00\x00\x18ftypmif1'), 'image/heif');
  assert.equal(type('%PDF-1.7'), 'application/pdf');
  assert.equal(type('\r\n%PDF-1.4'), 'application/pdf');
  for (const other of ['', 'MZ', 'PK\x03\x04', 'GIF89a', '<html>', '\x00\x00\x00\x18ftypisom', 'RIFF\x00\x00\x00\x00WAVE']) assert.equal(type(other), null);
});

test('writing CSV: what goes in comes out, and formulas are defused', () => {
  const text = toCsv([{ header: 'Shop' }, { header: 'Total', type: 'money' }], [['Joe\'s, "The" Bar\nCape Town', 12.5], ['=SUM(A1)', -3], ['@x', 0], [null, null]]);
  assert.deepEqual(parseCsv(text), [['Shop', 'Total'], ['Joe\'s, "The" Bar\nCape Town', '12.5'], ["'=SUM(A1)", '-3'], ["'@x", '0']]);
});

test('files in old encodings', () => {
  assert.equal(decodeText(Buffer.from('Café R5', 'utf8')), 'Café R5');
  assert.equal(decodeText(Buffer.from('Café R5', 'latin1')), 'Café R5');
  assert.equal(decodeText(Buffer.from('\ufeffCafé', 'utf16le')).replace(/^\ufeff/, ''), 'Café');
});

// ── Taking turns ─────────────────────────────────────────────────────────────

test('big jobs take turns, small ones run side by side', async () => {
  const takeTurns = createLimiter(10);
  const log = [];
  let busy = 0;
  let most = 0;
  const job = (name, weight) => takeTurns(weight, async () => {
    busy += weight;
    most = Math.max(most, busy);
    log.push(name);
    await new Promise(resolve => setTimeout(resolve, 5));
    busy -= weight;
    return name;
  });
  const results = await Promise.all([job('a', 4), job('b', 4), job('c', 4), job('huge', 50), job('d', 1)]);
  assert.deepEqual(results, ['a', 'b', 'c', 'huge', 'd']);
  assert.deepEqual(log, ['a', 'b', 'c', 'huge', 'd'], 'nobody is overtaken');
  assert.equal(most, 50, 'the huge one ran alone');
  await assert.rejects(takeTurns(10, async () => { throw new Error('failed'); }), /failed/);
  assert.equal(await job('after', 10), 'after', 'a failure frees its place');
});

// ── The database ─────────────────────────────────────────────────────────────

test('whichever address was copied from Supabase, the server uses the mode for servers', () => {
  const pooler = 'postgresql://postgres.abc:p%40ss@aws-0-eu-central-1.pooler.supabase.com';
  const settings = `connection_limit=${CONNECTIONS}&max_idle_connection_lifetime=0`;
  assert.equal(databaseUrl(`${pooler}:6543/postgres?pgbouncer=true&connection_limit=1`), `${pooler}:5432/postgres?${settings}`);
  assert.equal(databaseUrl(`${pooler}:5432/postgres`), `${pooler}:5432/postgres?${settings}`);
  const own = 'connection_limit=2&max_idle_connection_lifetime=60';
  assert.equal(databaseUrl(`${pooler}:5432/postgres?${own}`), `${pooler}:5432/postgres?${own}`, 'fewer is fine');
  assert.equal(databaseUrl(`${pooler}:5432/postgres?connection_limit=40`), `${pooler}:5432/postgres?${settings}`, 'a free project has 15 for everyone');
  for (const other of ['postgresql://me@localhost:5432/tracker?schema=public', 'postgresql://postgres@db.abc.supabase.co:5432/postgres', 'not an address', '', undefined]) {
    assert.equal(databaseUrl(other), other);
  }
});
