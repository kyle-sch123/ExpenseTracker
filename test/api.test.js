// The web API behind the dashboard.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { jpeg, slip, startApp } from './helpers/app.js';
import { pdfTexts } from './helpers/pdf.js';

let app;
let user;
let api;
before(async () => { app = await startApp(); });
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  api = async (method, path, body, headers) => (await app.api(user, method, path, body, headers)).data;
});
after(() => app.stop());

const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const status = async (who, method, path, body) => (await app.api(who, method, path, body)).status;
const create = (data = {}, who = user) => app.api(who, 'POST', '/receipts', { merchant: 'Checkers', amount: 100, category: 'groceries', ...data }).then(r => r.data.entry);
const download = async (body, who = user) => {
  const { data } = await app.api(who, 'POST', '/exports', body);
  const res = await fetch(app.base + data.url);
  return { status: res.status, type: res.headers.get('content-type'), name: res.headers.get('content-disposition'), buffer: Buffer.from(await res.arrayBuffer()), url: data.url };
};

// ── Access ───────────────────────────────────────────────────────────────────

test('every address needs a valid token of an active person', async () => {
  const blocked = await app.user({ status: 'blocked' });
  const waiting = await app.user({ status: 'pending' });
  for (const path of ['/me', '/receipts', '/overview', '/bills', '/budgets', '/household', '/me/data', '/nothing']) {
    assert.equal(await status({ dashboardToken: 'wrong' }, 'GET', path), 401, path);
    assert.equal(await status(blocked, 'GET', path), 403, path);
    assert.equal(await status(waiting, 'GET', path), 403, path);
  }
  assert.equal((await fetch(`${app.base}/api/me`)).status, 401);
  assert.equal((await fetch(`${app.base}/api/me?token=${user.dashboardToken}`)).status, 401, 'not through the address');
  assert.equal(await status(user, 'GET', '/nothing'), 404);
});

test('nobody reaches the data of someone else', async () => {
  const other = await app.user({ name: 'Other' });
  const entry = await create();
  await api('POST', '/bills', { merchant: 'Gym', amount: 500 });
  await api('PUT', '/budgets', { category: 'total', amount: 5000 });
  await api('POST', '/goals', { name: 'Car', target: 1000 });
  await api('POST', '/debts', { person: 'Sam', amount: 50 });
  await api('POST', '/trips', { km: 10 });
  await api('POST', '/rules', { merchant: 'Spar', category: 'groceries' });
  const ids = {
    bill: (await app.prisma.recurring.findFirst()).id, budget: (await app.prisma.budget.findFirst()).id, goal: (await app.prisma.goal.findFirst()).id,
    debt: (await app.prisma.debt.findFirst()).id, trip: (await app.prisma.trip.findFirst()).id, rule: (await app.prisma.merchantRule.findFirst()).id,
  };
  for (const [method, path, body] of [
    ['GET', `/receipts/${entry.id}`], ['PATCH', `/receipts/${entry.id}`, { total: 1 }], ['DELETE', `/receipts/${entry.id}`], ['GET', `/receipts/${entry.id}/file`],
    ['POST', `/receipts/${entry.id}/resolve`, { action: 'delete' }], ['POST', `/receipts/${entry.id}/split`, { people: ['X'] }],
    ['PATCH', `/bills/${ids.bill}`, { amount: 1 }], ['DELETE', `/bills/${ids.bill}`], ['POST', `/bills/${ids.bill}/pay`, {}], ['POST', `/bills/${ids.bill}/skip`],
    ['DELETE', `/budgets/${ids.budget}`], ['PATCH', `/goals/${ids.goal}`, { target: 1 }], ['DELETE', `/goals/${ids.goal}`], ['POST', `/goals/${ids.goal}/entries`, { amount: 5 }],
    ['DELETE', `/debts/${ids.debt}`], ['DELETE', `/trips/${ids.trip}`],
  ]) assert.equal(await status(other, method, path, body), 404, `${method} ${path}`);
  assert.deepEqual((await app.api(other, 'POST', '/receipts/bulk', { ids: [entry.id], action: 'delete' })).data, { changed: 0 });
  assert.equal((await app.api(other, 'DELETE', `/batches/${entry.batchId}`)).data.removed, 0);
  await app.api(other, 'DELETE', `/rules/${ids.rule}`);
  for (const [path, key] of [['/receipts', 'entries'], ['/bills', 'bills'], ['/budgets', 'budgets'], ['/goals', 'goals'], ['/debts', 'people'], ['/trips', 'trips'], ['/rules', 'rules']]) {
    assert.equal((await app.api(other, 'GET', path)).data[key].length, 0, path);
    assert.equal((await app.api(user, 'GET', path)).data[key].length, 1, path);
  }
});

test('internal details stay on the server', async () => {
  await app.photo(user, slip({ date: day(0) }));
  const [entry] = (await api('GET', '/receipts')).entries;
  assert.equal(entry.hasFile, true);
  for (const key of ['imageUrl', 'rawJson', 'fileHash', 'householdId', 'phone', 'dashboardToken']) assert.ok(!(key in entry), key);
  const me = await api('GET', '/me');
  assert.ok(!JSON.stringify(me).includes(user.dashboardToken));
  const data = await api('GET', '/me/data');
  assert.equal(data.entries.length, 1);
  assert.match(data.entries[0].rawJson, /"merchant":"Checkers"/, 'what the AI read is personal data too');
  assert.ok(!JSON.stringify(data).includes(user.dashboardToken));
});

test('pages and files carry security headers, and errors tell nothing', async () => {
  const page = await fetch(`${app.base}/`);
  const policy = page.headers.get('content-security-policy');
  assert.match(policy, /default-src 'none'.*script-src 'self';/);
  assert.doesNotMatch(policy, /unsafe/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-powered-by'), null);
  assert.match(page.headers.get('content-encoding'), /br|gzip/, 'pages travel compressed');
  const broken = await fetch(`${app.base}/api/receipts`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.dashboardToken}` }, body: '{oops' });
  assert.deepEqual([broken.status, (await broken.json()).error], [400, 'That request could not be read.']);
  for (const path of ['/.env', '/package.json', '/src/index.js', '/..%2fpackage.json', '/vendor/..%2f..%2fpackage.json', '/%', '/prisma/schema.prisma']) {
    assert.ok([400, 403, 404].includes((await fetch(app.base + path)).status), path);
  }
  const old = await fetch(`${app.base}/receipts.html`, { redirect: 'manual' });
  assert.deepEqual([old.status, old.headers.get('location')], [301, '/transactions']);
});

// ── Entries ──────────────────────────────────────────────────────────────────

test('add, read, change and delete an entry', async () => {
  const entry = await create({ note: 'milk', tags: ['Home', '#Home', 'week 1'], date: day(-1), paymentMethod: 'Card' });
  assert.deepEqual([entry.total, entry.date, entry.tags, entry.isMine, entry.source], [100, day(-1), ['home', 'week1'], true, 'web']);
  const changed = await api('PATCH', `/receipts/${entry.id}`, { total: 120.5, category: 'home', items: [{ name: 'Paint', quantity: 2, unitPrice: 60.25 }] });
  assert.deepEqual([changed.entry.total, changed.entry.category, changed.learned.category], [120.5, 'home', 'home']);
  const { items: [{ id, ...item }] } = await api('GET', `/receipts/${entry.id}`);
  assert.deepEqual([typeof id, item], ['string', { name: 'Paint', quantity: 2, unitPrice: 60.25, total: 120.5, category: null }]);
  await api('DELETE', `/receipts/${entry.id}`);
  assert.equal(await status(user, 'GET', `/receipts/${entry.id}`), 404);
});

test('bad input is refused with a clear message', async () => {
  for (const body of [{}, { merchant: 'X' }, { merchant: 'X', amount: 'abc' }, { merchant: 'X', amount: 0 }, { merchant: 'X', amount: 1e12 }, { merchant: 'X', amount: 5, date: '2026-02-31' }, { merchant: ' ', amount: null }]) {
    const { status: code, data } = await app.api(user, 'POST', '/receipts', body);
    assert.equal(code, 400, JSON.stringify(body));
    assert.ok(data.error && !/prisma|undefined/i.test(data.error));
  }
  const entry = await create();
  assert.equal(await status(user, 'PATCH', `/receipts/${entry.id}`, { category: 'nonsense' }), 400);
  assert.equal(await status(user, 'PATCH', `/receipts/${entry.id}`, { currency: 'RANDS' }), 400);
  assert.equal(await status(user, 'POST', '/bills', { merchant: 'X' }), 400);
  assert.equal(await status(user, 'POST', '/bills', { merchant: 'X', amount: 5, currency: '<b>' }), 400);
  assert.equal(await status(user, 'POST', '/goals', { name: 'X' }), 400);
  assert.equal(await status(user, 'POST', '/trips', { km: -5 }), 400);
  assert.equal(await status(user, 'PUT', '/budgets', { category: 'salary', amount: 5 }), 400);
  assert.equal(await status(user, 'PATCH', '/me', { timezone: 'Mars/Base' }), 400);
  assert.equal(await status(user, 'GET', '/overview?from=2026-05-01&to=2026-01-01'), 400);
});

test('without a category, everyday words decide, as they do in the chat', async () => {
  await api('POST', '/categories', { name: 'Kids', emoji: '🧸' });
  const names = { Coffee: 'dining', 'Kids party': 'kids', Zxqv: 'other' };
  for (const [merchant, category] of Object.entries(names)) assert.equal((await create({ merchant, category: undefined })).category, category, merchant);
  assert.equal((await create({ merchant: 'Pension', type: 'income', category: undefined })).category, 'other-income');
  assert.equal((await create({ merchant: 'Salary', type: 'income', category: undefined })).category, 'salary');
  const { id } = await create({ merchant: 'Zxqv', category: undefined });
  assert.equal((await api('PATCH', `/receipts/${id}`, { merchant: 'Dentist' })).entry.category, 'health');
  const bill = async data => (await api('POST', '/bills', { amount: 500, ...data })).category;
  assert.equal(await bill({ merchant: 'Dentist' }), 'health');
  assert.equal(await bill({ merchant: 'Salary', type: 'income' }), 'salary');
  assert.equal(await bill({ merchant: 'Acme', type: 'income' }), 'other-income');
  // Money out never lands in a category for money in.
  assert.equal(await bill({ merchant: 'Salary advance' }), 'other');
  assert.equal((await create({ merchant: 'Salary advance', category: undefined })).category, 'other');
});

test('a new amount for a bill leaves the category that was chosen for it', async () => {
  await api('POST', '/bills', { merchant: 'Zumba with Ann', amount: 250, category: 'education' });
  await app.say(user, 'bill zumba with ann 300 monthly');
  const { bills } = await api('GET', '/bills');
  assert.deepEqual(bills.map(b => [b.amount, b.category]), [[300, 'education']]);
  // The same for money that comes in, when it was stopped and starts again.
  const { id } = await api('POST', '/bills', { merchant: 'Acme', amount: 25000, type: 'income', category: 'salary' });
  await api('PATCH', `/bills/${id}`, { active: false });
  const back = await api('POST', '/bills', { merchant: 'Acme', amount: 26000, type: 'income' });
  assert.deepEqual([back.id, back.category], [id, 'salary']);
});

test('an unknown category on a bill becomes "other"', async () => {
  assert.equal((await api('POST', '/bills', { merchant: 'X', amount: 5, category: 'nonsense' })).category, 'other');
});

test('possible duplicates are pointed out when asked', async () => {
  const first = await create();
  const again = await api('POST', '/receipts?check=true', { merchant: 'Checkers', amount: 100, category: 'groceries' });
  assert.equal(again.duplicate.id, first.id);
  assert.equal(again.entry.needsReview, true);
  await api('POST', `/receipts/${again.entry.id}/resolve`, { action: 'keep' });
  assert.equal((await api('GET', '/me')).review, 0);
});

test('lists: filters, sorting, paging and totals', async () => {
  await create({ merchant: 'Checkers', amount: 100, tags: ['home'], date: day(-1) });
  await create({ merchant: 'Engen', amount: 700, category: 'gas', isBusiness: true, date: day(-40) });
  await create({ merchant: 'Acme', amount: 25000, type: 'income', category: 'salary' });
  await create({ merchant: 'checkers liquor', amount: 200, category: 'groceries', items: [{ name: 'Milk 2L', quantity: 1, unitPrice: 35 }] });
  const names = async query => (await api('GET', `/receipts?${query}`)).entries.map(e => e.merchant);
  assert.deepEqual(await names('sort=highest'), ['Acme', 'Engen', 'checkers liquor', 'Checkers']);
  assert.deepEqual((await names('search=CHECKERS')).sort(), ['Checkers', 'checkers liquor']);
  assert.deepEqual(await names('search=milk'), ['checkers liquor'], 'items are searched too');
  assert.deepEqual(await names('category=gas,salary&sort=lowest'), ['Engen', 'Acme']);
  assert.deepEqual(await names('type=income'), ['Acme']);
  assert.deepEqual(await names('business=true'), ['Engen']);
  assert.deepEqual(await names('tag=home'), ['Checkers']);
  assert.deepEqual(await names(`from=${day(-50)}&to=${day(-30)}`), ['Engen']);
  assert.deepEqual(await names('search=%25'), [], 'a percent sign is just a character');
  assert.deepEqual(await names('search=check_rs'), [], 'and so is an underscore');
  const page = await api('GET', '/receipts?limit=3&page=2&sort=highest');
  assert.deepEqual([page.total, page.pages, page.entries.length, page.spent, page.received], [4, 2, 1, 1000, 25000]);
  assert.deepEqual((await api('GET', '/filters')).tags, ['home']);
});

test('changing many at once', async () => {
  const ids = [(await create()).id, (await create()).id];
  assert.equal((await api('POST', '/receipts/bulk', { ids: [...ids, 'gone'], patch: { category: 'home', addTags: ['x'] } })).changed, 2);
  const list = await api('GET', '/receipts');
  assert.deepEqual(list.entries.map(e => [e.category, e.tags]), [['home', ['x']], ['home', ['x']]]);
  assert.equal((await api('GET', '/rules')).rules.length, 0, 'nothing is learned from a bulk change');
  assert.equal((await api('POST', '/receipts/bulk', { ids, action: 'delete' })).changed, 2);
});

test('uploading a slip, opening it and refusing other files', async () => {
  app.state.aiAnswers.push(slip({ date: day(0) }));
  const { status: code, data } = await app.api(user, 'POST', '/receipts/upload', jpeg('photo'), { 'Content-Type': 'image/jpeg' });
  assert.deepEqual([code, data.kind, data.entry.merchant], [201, 'entry', 'Checkers']);
  const { url, type } = await api('GET', `/receipts/${data.entry.id}/file`);
  assert.equal(type, 'image/jpeg');
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), jpeg('photo'));
  assert.equal((await app.api(user, 'POST', '/receipts/upload', jpeg('photo'), { 'Content-Type': 'image/jpeg' })).data.kind, 'same-file');
  assert.equal((await app.api(user, 'POST', '/receipts/upload', Buffer.from('MZ'), { 'Content-Type': 'application/x-msdownload' })).status, 415);
  assert.equal((await app.api(user, 'POST', '/receipts/upload', Buffer.alloc(14 * 1024 * 1024 + 1), { 'Content-Type': 'image/jpeg' })).status, 413);
  assert.equal((await app.api(user, 'POST', '/receipts/upload', Buffer.from('GIF89a'), { 'Content-Type': 'image/gif' })).status, 415);
  app.state.aiAnswers.push(slip({ document_type: 'other' }));
  assert.equal((await app.api(user, 'POST', '/receipts/upload', jpeg('cat'), { 'Content-Type': 'image/png' })).status, 422);
  assert.equal((await app.api(user, 'POST', '/receipts/upload', Buffer.from('MZ'), { 'Content-Type': 'image/png' })).status, 415, 'a label does not make it a photo');
});

// ── Overview ─────────────────────────────────────────────────────────────────

test('the overview: totals, comparison, categories and trend', async () => {
  await create({ amount: 100 });
  await create({ merchant: 'Engen', amount: 300, category: 'gas' });
  await create({ merchant: 'Acme', amount: 5000, type: 'income', category: 'salary' });
  const now = await api('GET', '/overview');
  assert.deepEqual([now.totals.spent, now.totals.income, now.totals.count], [400, 5000, 2]);
  assert.deepEqual(now.byCategory.map(c => [c.key, c.total, c.share]), [['gas', 300, 75], ['groceries', 100, 25]]);
  assert.equal(now.trend.at(-1).spent, 400);
  await create({ merchant: 'Takealot', amount: 230, tax: 30, isBusiness: true });
  await create({ merchant: 'Makro', amount: 115, tax: 15 });
  const { totals } = await api('GET', '/overview');
  assert.deepEqual([totals.business, totals.businessVat, totals.vat], [230, 30, 45]);
  for (const query of ['month=2026-02', 'year=2025', 'taxyear=2027', 'week=this', 'week=last', 'from=2026-01-01&to=2026-12-31', 'month=2026-13', 'year=abc']) {
    assert.equal(await status(user, 'GET', `/overview?${query}`), 200, query);
  }
});

test('an empty account works everywhere', async () => {
  for (const path of ['/me', '/overview', '/calendar', '/receipts', '/filters', '/budgets', '/bills', '/goals', '/debts', '/trips', '/categories', '/rules', '/household', '/tax', '/prices?item=milk', '/me/data']) {
    assert.equal(await status(user, 'GET', path), 200, path);
  }
  assert.equal((await download({ format: 'xlsx' })).status, 404);
});

// ── Planning ─────────────────────────────────────────────────────────────────

test('bills: add, pay, skip, pause, delete', async () => {
  const bill = await api('POST', '/bills', { merchant: 'Gym', amount: 500, frequency: 'monthly', nextDue: day(2), category: 'health' });
  assert.deepEqual([bill.nextDue, bill.active], [day(2), true]);
  const paid = await api('POST', `/bills/${bill.id}/pay`, { amount: 520 });
  assert.deepEqual([paid.entry.total, paid.bill.priceChange], [520, { from: 500, to: 520 }]);
  const before = (await api('GET', '/bills')).bills[0].nextDue;
  assert.notEqual((await api('POST', `/bills/${bill.id}/skip`)).nextDue, before);
  assert.equal((await api('PATCH', `/bills/${bill.id}`, { active: false })).active, false);
  assert.equal((await api('GET', '/bills')).upcoming.length, 0);
  await api('DELETE', `/bills/${bill.id}`);
  assert.equal((await api('GET', '/receipts')).total, 1, 'the payment stays');
});

test('budgets, goals, debts, trips and categories', async () => {
  const budget = await api('PUT', '/budgets', { category: 'groceries', amount: 1000 });
  await create({ amount: 850 });
  assert.deepEqual((await api('GET', '/budgets')).budgets.map(b => [b.spent, b.percent, b.remaining]), [[850, 85, 150]]);
  await api('DELETE', `/budgets/${budget.id}`);

  const goal = await api('POST', '/goals', { name: 'Car', target: 1000, deadline: day(200) });
  assert.equal((await api('POST', `/goals/${goal.id}/entries`, { amount: 1000 })).justCompleted, true);
  assert.equal(await status(user, 'POST', `/goals/${goal.id}/entries`, { amount: -5000 }), 400);

  const entry = await create({ merchant: 'Ocean Basket', amount: 300, category: 'dining' });
  assert.deepEqual(await api('POST', `/receipts/${entry.id}/split`, { people: ['Sam', 'Thandi'] }), { shares: [{ person: 'Sam', amount: 100 }, { person: 'Thandi', amount: 100 }] });
  await api('POST', '/debts/settle', { person: 'sam' });
  assert.deepEqual((await api('GET', '/debts')).people.map(p => [p.person, p.amount]), [['Thandi', 100]]);

  await api('POST', '/trips', { km: 100, origin: 'Office', destination: 'Sandton', reason: 'Client' });
  await api('POST', '/odometer', { reading: 50000 });
  const book = await api('GET', '/trips');
  assert.deepEqual([book.businessKm, book.trips.length, book.readings.length], [100, 1, 1]);

  await api('POST', '/categories', { name: 'Kids & school', emoji: '🧒' });
  const kids = await create({ category: 'kids-school', merchant: 'Toy Kingdom' });
  assert.equal(kids.category, 'kids-school');
  assert.equal((await api('DELETE', '/categories/kids-school?moveTo=gifts')).moved, 1);
  assert.equal((await api('GET', `/receipts/${kids.id}`)).category, 'gifts');
});

test('a category of their own is added once, and can get another emoji', async () => {
  const add = body => app.api(user, 'POST', '/categories', body);
  assert.equal((await add({ name: 'Stokvel' })).status, 201);
  const again = await add({ name: 'stokvel ' });
  assert.deepEqual([again.status, again.data.error], [409, '"Stokvel" already exists.']);
  assert.equal((await add({ name: 'Stokvel', emoji: '🏆' })).status, 201);
  const own = (await api('GET', '/categories')).categories.filter(c => c.custom);
  assert.deepEqual(own.map(c => [c.key, c.emoji]), [['stokvel', '🏆']]);
});

test('search finds an amount: spent or refunded, on the slip or in rand, and the whole of a divided slip', async () => {
  await create({ merchant: "Nando's", amount: 215 });
  await create({ merchant: 'Edgars', amount: -215.5 });
  await create({ merchant: 'Hotel', amount: 40, currency: 'USD' });
  await create({ merchant: 'Bakery', amount: 21.5, note: 'table 40' });
  await create({ merchant: 'Rent', amount: 8500 });
  const makro = await create({ merchant: 'Makro', amount: 850 });
  await api('POST', `/receipts/${makro.id}/parts`, { parts: [{ amount: 300, category: 'gifts' }] });
  const found = async search => (await api('GET', `/receipts?search=${encodeURIComponent(search)}`)).entries.map(e => e.merchant).sort().join(' ');
  for (const [search, merchants] of Object.entries({
    215: "Edgars Nando's", '215.00': "Nando's", 'R 215,50': 'Edgars', 21.5: 'Bakery', 40: 'Bakery Hotel', $40: 'Hotel', 720: 'Hotel', 850: 'Makro Makro', 300: 'Makro',
    '8 500': 'Rent', '8,500': 'Rent', R8500: 'Rent', 85: '', '1.2.3': '', '300 rand': '', 0: 'Bakery', // for the note "table 40"
  })) assert.equal(await found(search), merchants, search);
  // Each part of a divided slip is an entry, and the list says so.
  assert.deepEqual([(await api('GET', '/receipts')).total, (await api('GET', '/receipts')).dividedSlips], [7, 1]);
  assert.equal((await api('GET', '/receipts?search=300')).dividedSlips, 0);
});

test('rules can fix the past', async () => {
  await create({ merchant: 'Builders', category: 'other' });
  assert.equal((await api('POST', '/rules', { merchant: 'Builders', category: 'home', applyToPast: true })).changed, 1);
  assert.equal(await status(user, 'POST', '/rules', { merchant: 'Builders', category: 'salary' }), 400);
});

test('a household through the web', async () => {
  const partner = await app.user({ name: 'Thandi' });
  const { household } = await api('POST', '/household', { name: 'Home' });
  assert.equal((await app.api(partner, 'POST', '/household/join', { code: household.inviteCode })).data.household.members.length, 2);
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  const shared = await create();
  const secret = await create({ merchant: 'Gift', isPrivate: true });
  assert.equal((await app.api(partner, 'GET', '/receipts')).data.total, 1);
  assert.equal((await app.api(partner, 'GET', `/receipts/${shared.id}`)).data.isMine, false);
  assert.equal(await status(partner, 'GET', `/receipts/${secret.id}`), 404);
  assert.equal(await status(partner, 'PATCH', `/receipts/${shared.id}`, { total: 1 }), 404);
  assert.equal(await status(partner, 'DELETE', `/household/members/${user.id}`), 403, 'only the owner removes people');
  assert.equal(await status(partner, 'POST', '/household/code'), 403);
  await api('DELETE', `/household/members/${partner.id}`);
  assert.equal((await app.api(partner, 'GET', '/receipts')).data.total, 0);
  assert.equal(await status(partner, 'POST', '/household/join', { code: household.inviteCode }), 404, 'the old code no longer works');
});

// ── Import and export ────────────────────────────────────────────────────────

test('importing 3 000 rows from the web', async () => {
  const lines = ['Date,Description,Amount', ...Array.from({ length: 3000 }, (_, i) => `2026-0${1 + i % 9}-1${i % 9},POS PURCHASE SHOP NUMBER ${i} WITH A FAIRLY LONG DESCRIPTION,-${(i % 500) + 1}.50`)];
  const preview = await api('POST', '/import/preview', Buffer.from(lines.join('\n')), { 'Content-Type': 'text/csv' });
  assert.equal(preview.rows.length, 3000);
  const { count, batchId } = await api('POST', '/import/commit', { rows: preview.rows });
  assert.equal(count, 3000);
  // Exports read the entries in pages: none may be missing, doubled or out of order.
  const csv = (await download({ format: 'csv', from: '2026-01-01', to: '2026-12-31' })).buffer.toString('utf8').trim().split(/\r?\n/).slice(1);
  assert.equal(csv.length, 3000);
  assert.equal(new Set(csv.map(line => line.match(/NUMBER (\d+)/i)[1])).size, 3000);
  const dates = csv.map(line => line.match(/\d{4}-\d\d-\d\d/)[0]);
  assert.deepEqual(dates, [...dates].sort());
  assert.equal((await api('DELETE', `/batches/${batchId}`)).removed, 3000);
});

test('an import with bad rows saves nothing', async () => {
  assert.equal(await status(user, 'POST', '/import/commit', { rows: [{ date: day(0), amount: 5, merchant: 'A' }, { date: 'nope', amount: 5 }] }), 400);
  assert.equal(await status(user, 'POST', '/import/commit', { rows: 'x' }), 400);
  assert.equal((await api('GET', '/receipts')).total, 0);
});

test('Excel: opens as a valid workbook with the right numbers', async () => {
  await create({ merchant: 'Checkers & <Sons>', amount: 115, tax: 15, isBusiness: true, items: [{ name: 'Milk "2L"', quantity: 1, unitPrice: 115 }] });
  await create({ merchant: '=HYPERLINK("http://evil")', amount: 20 });
  const file = await download({ format: 'xlsx', month: day(0).slice(0, 7) });
  assert.match(file.type, /spreadsheetml/);
  const parts = unzipSync(new Uint8Array(file.buffer));
  const names = [...strFromU8(parts['xl/workbook.xml']).matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names, ['Expenses', 'By category', 'Items', 'VAT (business)', 'For SARS']);
  const sheet = strFromU8(parts['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /Checkers &amp; &lt;Sons&gt;/);
  assert.doesNotMatch(sheet, /<f>/, 'nothing is stored as a formula');
  assert.match(sheet, /<v>115<\/v>/);
  for (const [name, bytes] of Object.entries(parts).filter(([n]) => n.includes('worksheets'))) {
    for (const [, value] of strFromU8(bytes).matchAll(/<v>([^<]*)<\/v>/g)) assert.ok(Number.isFinite(Number(value)), `${name}: ${value}`);
  }
});

test('a download for the accountant has every deduction, not only business', async () => {
  await create({ merchant: 'Laptop', amount: 9000, isBusiness: true });
  await create({ merchant: 'SPCA', amount: 500, taxCategory: 'donation' });
  await create({ merchant: 'Coffee', amount: 45 });
  assert.deepEqual((await api('GET', '/receipts?tax=true')).entries.map(e => e.merchant).sort(), ['Laptop', 'SPCA']);
  const file = await download({ format: 'csv', tax: true, taxyear: String((await api('GET', '/tax')).year) });
  assert.match(file.name, /expenses-for-tax-\d{4}-tax-year\.csv/);
  assert.deepEqual([/Laptop/, /SPCA/, /Coffee/].map(name => name.test(file.buffer.toString())), [true, true, false]);
});

test('the PDF for tax lists each kind of deduction, with its proof', async () => {
  const { year } = await api('GET', '/tax');
  await create({ merchant: 'Makro', amount: 1150, tax: 150, isBusiness: true, note: 'Two office chairs and a desk lamp for the new consultant in Durban' });
  await create({ merchant: 'Dr Naidoo', amount: 640, category: 'health', taxCategory: 'medical', claimFrom: 'Medical aid', claimAmount: 480 });
  await create({ merchant: 'Woolworths', amount: 77 });
  await api('POST', '/trips', { date: day(0), km: 40, origin: 'Office', destination: 'Sandton', reason: 'Client meeting' });
  const texts = pdfTexts((await download({ format: 'pdf', tax: true, taxyear: year })).buffer);
  const text = texts.join(' | ');
  assert.match(text, /^Records for tax \| /);
  assert.match(text, /Business expense: R 1,150\.00 \|/);
  assert.match(text, /Medical \(out of pocket\): R 160\.00, without the R 480\.00 that others pay back/);
  assert.match(text, /Other deductions \|.*R 160\.00.*Work travel.*40 km.*With a slip.*0 of 2/);
  assert.match(text, /Business travel: 40 km/);
  assert.doesNotMatch(text, /Woolworths/);
  // A long reason runs over several lines, and nothing of it is lost.
  const from = texts.findIndex(t => t.startsWith('Two office'));
  assert.ok(texts.slice(from, from + 3).join(' ').startsWith('Two office chairs and a desk lamp for the new consultant in Durban'), text);
  // The chat sends the same.
  const buttons = (await app.say(user, 'tax'))[0].buttons;
  const [sent] = await app.tap(user, buttons.find(b => /PDF/.test(b.title)).id);
  assert.match(sent.document.filename, /^expenses-for-tax-\d{4}-tax-year\.pdf$/);
  assert.match(sent.text, /For tax, \d{4} tax year: 2 expenses/);
});

test('a report about one category has no trips in it', async () => {
  await api('POST', '/trips', { date: day(0), km: 40, origin: 'Office', destination: 'Sandton', reason: 'Client meeting' });
  await create({ merchant: 'Woolworths', amount: 77 });
  const text = async body => pdfTexts((await download({ format: 'pdf', month: day(0).slice(0, 7), ...body })).buffer).join(' | ');
  assert.match(await text({}), /Business travel: 40 km/);
  assert.doesNotMatch(await text({ category: 'groceries' }), /travel/);
});

test('for work, and "business" as the tax use, are one thing', async () => {
  const { id } = await create({ merchant: 'Makro', amount: 100 });
  const change = async patch => {
    const { entry } = await api('PATCH', `/receipts/${id}`, patch);
    return [entry.isBusiness, entry.taxCategory];
  };
  assert.deepEqual(await change({ taxCategory: 'business' }), [true, 'business']);
  assert.deepEqual(await change({ taxCategory: null }), [true, 'business']);
  assert.deepEqual(await change({ taxCategory: 'travel' }), [true, 'travel']);
  assert.deepEqual(await change({ isBusiness: false, taxCategory: 'business' }), [false, null]);
  assert.deepEqual(await change({ isBusiness: true }), [true, 'business']);
  assert.deepEqual(await change({ isBusiness: false }), [false, null]);
  assert.deepEqual(await change({ taxCategory: 'medical' }), [false, 'medical']);
  const made = await create({ merchant: 'Makro', amount: 200, taxCategory: 'business' });
  assert.deepEqual([made.isBusiness, made.taxCategory], [true, 'business']);
});

test('Excel in a household: everybody\'s spending, but only your own tax sheets', async () => {
  const home = await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'ABCDEFGH', ownerId: user.id } });
  const partner = await app.user({ name: 'Thandi', householdId: home.id });
  user = await app.prisma.user.update({ where: { id: user.id }, data: { householdId: home.id } });
  await app.api(partner, 'POST', '/receipts', { merchant: 'Partner Tools', amount: 230, isBusiness: true, category: 'shopping' });
  await create({ merchant: 'My Groceries', amount: 50 });
  const read = async () => {
    const parts = unzipSync(new Uint8Array((await download({ format: 'xlsx', month: day(0).slice(0, 7) })).buffer));
    const names = [...strFromU8(parts['xl/workbook.xml']).matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);
    return Object.fromEntries(names.map((name, i) => [name, strFromU8(parts[`xl/worksheets/sheet${i + 1}.xml`])]));
  };
  let sheets = await read();
  assert.deepEqual(Object.keys(sheets), ['Expenses', 'By category']);
  assert.match(sheets.Expenses, /Partner Tools/);
  await create({ merchant: 'My Laptop', amount: 1150, isBusiness: true });
  sheets = await read();
  for (const name of ['VAT (business)', 'For SARS']) {
    assert.match(sheets[name], /My Laptop/, name);
    assert.doesNotMatch(sheets[name], /Partner Tools/, name);
  }
});

test('CSV: formulas are defused, special characters survive', async () => {
  await create({ merchant: '=1+1', note: 'a "quoted", note' });
  const file = await download({ format: 'csv', from: day(-1), to: day(0) });
  const text = file.buffer.toString('utf8');
  assert.match(text, /'=1\+1/);
  assert.match(text, /"a ""quoted"", note"/);
});

test('PDF and zip downloads', async () => {
  await app.photo(user, slip({ date: day(0) }), { buffer: jpeg('the photo') });
  const pdf = await download({ format: 'pdf' });
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
  const zip = await download({ format: 'zip' });
  const parts = unzipSync(new Uint8Array(zip.buffer));
  const slipName = Object.keys(parts).find(n => n.startsWith('slips/'));
  assert.match(slipName, /Checkers 50\.03\.jpg$/);
  assert.match(strFromU8(parts[slipName], true), /the photo$/);
  assert.ok(Object.keys(parts).some(n => n.endsWith('.xlsx')));
});

test('an archive of many slips is complete, and one that is too long is refused', async () => {
  const add = count => app.prisma.receipt.createMany({ data: Array.from({ length: count }, (_, i) => {
    app.state.files.set(`many-${i}.jpg`, { body: Buffer.alloc(200_000, i), type: 'image/jpeg' });
    return { userId: user.id, merchant: 'Shop', date: new Date(day(0)), total: 5, homeTotal: 5, category: 'other', imageUrl: `many-${i}.jpg` };
  }) });
  await add(40);
  const slips = Object.entries(unzipSync(new Uint8Array((await download({ format: 'zip' })).buffer))).filter(([name]) => name.startsWith('slips/'));
  assert.equal(slips.length, 40);
  assert.equal(new Set(slips.map(([, bytes]) => bytes[0])).size, 40);
  assert.ok(slips.every(([, bytes]) => bytes.length === 200_000));

  await app.prisma.receipt.createMany({ data: Array.from({ length: 1500 }, (_, i) => ({ userId: user.id, merchant: 'Shop', date: new Date(day(0)), total: 5, homeTotal: 5, category: 'other', imageUrl: `more-${i}.jpg` })) });
  const refused = await download({ format: 'zip' });
  assert.equal(refused.status, 413);
  assert.match(refused.buffer.toString(), /more than 1.500 slips\. Please choose a shorter period/);
});

test('an archive says which slips are missing in it', async () => {
  const add = (merchant, imageUrl) => app.prisma.receipt.create({ data: { userId: user.id, merchant, date: new Date(day(0)), total: 5, homeTotal: 5, category: 'other', imageUrl } });
  app.state.files.set('there.jpg', { body: jpeg('there'), type: 'image/jpeg' });
  await add('Spar', 'there.jpg');
  const whole = unzipSync(new Uint8Array((await download({ format: 'zip' })).buffer));
  assert.ok(!Object.keys(whole).some(name => /missing/i.test(name)));
  await add('Checkers', 'gone.jpg');
  const parts = unzipSync(new Uint8Array((await download({ format: 'zip' })).buffer));
  assert.equal(Object.keys(parts).filter(name => name.startsWith('slips/')).length, 1);
  assert.match(strFromU8(parts['MISSING SLIPS.txt']), /^1 of 2 slips could not be read[\s\S]*Checkers {2}5\.00/);
});

test('"my data" is complete, however much there is', async () => {
  await app.prisma.receipt.createMany({ data: Array.from({ length: 2000 }, (_, i) => ({ userId: user.id, merchant: `Shop ${i}`, date: new Date(day(0)), total: i, homeTotal: i, category: 'other', rawJson: '{"é":"“”"}' })) });
  const data = await api('GET', '/me/data');
  assert.equal(new Set(data.entries.map(e => e.merchant)).size, 2000);
  assert.equal(data.entries[1999].rawJson, '{"é":"“”"}');
  assert.equal(data.profile.id, user.id);
  await app.prisma.receipt.deleteMany();
  assert.deepEqual((await api('GET', '/me/data')).entries, []);
});

test('a download link works once and only for a minute', async t => {
  await create();
  const first = await download({ format: 'csv' });
  assert.equal(first.status, 200);
  assert.equal((await fetch(app.base + first.url)).status, 410);
  const { url } = await api('POST', '/exports', { format: 'csv' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  assert.equal((await fetch(app.base + url)).status, 410);
  assert.equal((await fetch(`${app.base}/download/guess`)).status, 410);
});

test('exports contain only what the person may see', async () => {
  const other = await app.user();
  await create({ merchant: 'Mine' });
  await create({ merchant: 'Theirs' }, other);
  const text = (await download({ format: 'csv' })).buffer.toString();
  assert.match(text, /Mine/);
  assert.doesNotMatch(text, /Theirs/);
});

// ── Bad input and too much of it ─────────────────────────────────────────────

test('nonsense gets a clear answer instead of a server error', async () => {
  const { id } = await create();
  const requests = [
    ['GET', '/receipts?sort=constructor'], ['GET', '/receipts?sort[]=x&page[]=2'], ['GET', '/receipts/%00'], ['GET', '/receipts?search=%00'],
    ['GET', '/receipts?from=0001-01-01&to=9999-12-31'], ['GET', '/overview?from=0001-01-01&to=9999-12-31'], ['GET', '/overview?month[]=1'],
    ['GET', '/tax?year=-5'], ['GET', '/tax?year=99999'], ['GET', '/trips?year=x'], ['GET', '/budgets?month=2026-13'],
    ['POST', '/receipts', { merchant: 'X', amount: 5, currency: ['USD'] }], ['POST', '/receipts', { merchant: ['X'], amount: '5', items: [null, 5, 'x'], tags: { a: 1 } }],
    ['POST', '/receipts', { merchant: 'X', amount: { a: 1 } }], ['PATCH', `/receipts/${id}`, { note: { a: 1 }, items: 5 }],
    ['PATCH', `/receipts/${id}`, { category: { startsWith: 'g' } }], ['POST', '/import/commit', { rows: [null] }], ['POST', '/import/commit', { rows: 'x' }],
    ['PUT', '/budgets', { category: { a: 1 }, amount: 5 }], ['POST', '/bills', { merchant: 'X', amount: 5, remaining: 'x', nextDue: 5 }],
    ['POST', '/goals', { name: ['x'], target: 'x' }], ['POST', '/debts', { person: 'Nul\u0000l', amount: 5 }], ['POST', '/debts/settle', {}],
    ['POST', '/trips', { km: [] }], ['POST', '/odometer', { reading: 'x' }], ['POST', '/categories', { name: 5 }], ['POST', '/rules', { merchant: 5, category: [] }],
    ['POST', '/household/join', { code: {} }], ['POST', '/receipts/bulk', { ids: [{ a: 1 }], action: 'delete' }], ['PATCH', '/me', { name: ['x'], timezone: 5 }],
    ['POST', '/exports', { format: 'xlsx', category: { a: 1 }, search: ['x'] }], ['POST', '/bills/suggestions', { key: { a: 1 } }],
  ];
  for (const [method, path, body] of requests) {
    const code = await status(user, method, path, body);
    assert.ok(code < 500, `${method} ${path} ${JSON.stringify(body) || ''} → ${code}`);
  }
  const broken = await fetch(`${app.base}/api/receipts`, { method: 'POST', body: '{"a":', headers: { Authorization: `Bearer ${user.dashboardToken}`, 'Content-Type': 'application/json' } });
  assert.equal(broken.status, 400);
});

test('only people with access can make the server read a request', async () => {
  const huge = JSON.stringify({ rows: 'x'.repeat(1_000_000) });
  assert.equal((await fetch(`${app.base}/api/import/commit`, { method: 'POST', body: huge, headers: { 'Content-Type': 'application/json' } })).status, 401);
  assert.equal(await status(user, 'POST', '/goals', { name: 'x'.repeat(300_000), target: 5 }), 413);
});

test('a script gets no further than 120 changes a minute', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Math.ceil(Date.now() / 60_000) * 60_000 + 1000 });
  const codes = [];
  for (let i = 0; i < 122; i++) codes.push(await status(user, 'DELETE', '/goals/none'));
  assert.deepEqual([codes[119], codes[120]], [404, 429]);
  assert.equal(await status(user, 'GET', '/goals'), 200, 'looking still works');
  assert.equal(await status(await app.user(), 'DELETE', '/goals/none'), 404, 'and so does everyone else');
  t.mock.timers.tick(60_000);
  assert.equal(await status(user, 'DELETE', '/goals/none'), 404);
});

test('an account is full at 50,000 entries', async () => {
  await app.prisma.$executeRaw`INSERT INTO "Receipt" (id, "userId", merchant, date, total, "homeTotal", category) SELECT 'full-' || n, ${user.id}, 'Shop', '2020-01-01', 1, 1, 'other' FROM generate_series(1, 49999) n`;
  const rows = [1, 2].map(n => ({ date: day(0), merchant: 'Spar', amount: n, type: 'expense', category: 'groceries' }));
  assert.equal(await status(user, 'POST', '/import/commit', { rows }), 409);
  assert.equal((await create()).total, 100);
  assert.equal(await status(user, 'POST', '/receipts', { merchant: 'Spar', amount: 5 }), 409);
});

test('a PDF of thousands of entries does not hold up other people', async () => {
  const long = 'A very long description of a shop that does not fit in the column at all, not even nearly';
  await app.prisma.receipt.createMany({ data: Array.from({ length: 5000 }, (_, i) => ({ userId: user.id, merchant: `${long} ${i}`, date: new Date(day(0)), total: 5, homeTotal: 5, category: 'other' })) });
  const pdf = download({ format: 'pdf' });
  let slowest = 0;
  for (let i = 0; i < 20; i++) {
    const from = performance.now();
    await fetch(`${app.base}/livez`);
    slowest = Math.max(slowest, performance.now() - from);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal((await pdf).buffer.subarray(0, 5).toString(), '%PDF-');
  assert.ok(slowest < 500, `another request waited ${Math.round(slowest)} ms`);
  await create();
  const refused = await download({ format: 'pdf' });
  assert.equal(refused.status, 413);
  assert.match(refused.buffer.toString(), /5,000 entries for a PDF.*or Excel/);
});

// ── Account ──────────────────────────────────────────────────────────────────

test('settings, a new link, and deleting the account', async () => {
  const saved = await api('PATCH', '/me', { name: 'Samuel', monthlyIncome: 25000, summaries: false });
  assert.deepEqual([saved.user.name, saved.user.monthlyIncome, saved.user.summaries, saved.user.reminders], ['Samuel', 25000, false, true]);
  const { token } = await api('POST', '/me/reset-token');
  assert.equal(await status(user, 'GET', '/me'), 401);
  user = { ...user, dashboardToken: token };
  await app.photo(user, slip({ date: day(0) }));
  assert.equal(await status(user, 'DELETE', '/me', {}), 400, 'needs a confirmation');
  assert.equal(await status(user, 'DELETE', '/me', { confirm: 'delete' }), 200);
  assert.equal(await app.prisma.user.count({ where: { id: user.id } }), 0);
  assert.equal(app.state.files.size, 0);
});
