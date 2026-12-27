// One slip divided over several categories: the parts together must stay exactly
// what the slip was, for totals, VAT, shares, bills, bank statements and exports.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { jpeg, slip, startApp } from './helpers/app.js';

let app;
let user;
before(async () => { app = await startApp(); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const call = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path} answered ${status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
};
const refused = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status >= 400 && status < 500, `${method} ${path} answered ${status}`);
  return data.error;
};
const add = async (fields = {}) => (await call('POST', '/receipts', { merchant: 'Checkers', amount: 850, category: 'groceries', date: day(0), ...fields })).entry;
const divide = (id, ...parts) => call('POST', `/receipts/${id}/parts`, { parts });
const get = id => call('GET', `/receipts/${id}`);
const list = async () => (await call('GET', '/receipts')).entries;
const total = (entries, key = 'total') => Math.round(entries.reduce((n, e) => n + e[key], 0) * 100) / 100;

test('part of an amount goes to another category, and nothing is lost', async () => {
  const entry = await add({ tax: 100.01, tip: 5, paymentMethod: 'Card', tags: ['durban'] });
  const { entry: rest, parts: [gift] } = await divide(entry.id, { amount: 200, category: 'gifts' });
  assert.deepEqual([rest.id, rest.total, rest.category], [entry.id, 650, 'groceries']);
  assert.deepEqual([gift.total, gift.category, gift.merchant, gift.date, gift.paymentMethod, gift.tags], [200, 'gifts', 'Checkers', entry.date, 'Card', ['durban']]);
  assert.deepEqual([total([rest, gift], 'tax'), total([rest, gift], 'tip'), total([rest, gift], 'homeTotal')], [100.01, 5, 850]);
  assert.equal(gift.tax, 23.53, 'its share of the VAT');

  const overview = await call('GET', '/overview');
  assert.deepEqual([overview.totals.spent, overview.totals.count, overview.totals.average], [850, 1, 850], 'one purchase, not two');
  assert.deepEqual(overview.byCategory.map(c => [c.key, c.total]), [['groceries', 650], ['gifts', 200]]);
  assert.deepEqual(overview.byMerchant.map(m => [m.label, m.count]), [['Checkers', 1]]);

  const ask = async text => (await app.say(user, text))[0].text;
  assert.match(await ask('how many expenses this month?'), /\*1\* expense,/);
  assert.match(await ask("what's my biggest expense this month?"), /Checkers: R 850\.00/);
  assert.match(await ask('average expense this month?'), /R 850\.00/);

  const detail = await get(gift.id);
  assert.equal(detail.slipTotal, 850);
  assert.deepEqual(detail.parts.map(p => [p.id, p.category, p.total]), [[entry.id, 'groceries', 650], [gift.id, 'gifts', 200]]);
  assert.deepEqual((await list()).map(e => e.id), [entry.id, gift.id], 'the parts stand together');
});

test('lines of the slip go along, and their sum is the amount', async () => {
  const entry = await add({ items: [{ name: 'Milk', total: 40 }, { name: 'Doll', total: 150 }, { name: 'Card', total: 50 }, { name: 'Rice', total: 610 }] });
  const { items } = await get(entry.id);
  const id = name => items.find(i => i.name === name).id;
  const { entry: rest, parts: [gift] } = await divide(entry.id, { items: [id('Doll'), id('Card'), 'nonsense'], category: 'gifts' });
  assert.deepEqual([rest.total, gift.total], [650, 200]);
  assert.deepEqual((await get(rest.id)).items.map(i => i.name), ['Milk', 'Rice']);
  assert.deepEqual((await get(gift.id)).items.map(i => i.name), ['Doll', 'Card']);
  // A discount on the whole slip: the amount can differ from the lines.
  const again = await divide(rest.id, { items: [id('Rice')], amount: 600, category: 'pets', note: 'for the dogs' });
  assert.deepEqual([again.entry.total, again.parts[0].total, again.parts[0].note, again.parts[0].slipTotal], [50, 600, 'for the dogs', 850]);
  assert.equal((await get(gift.id)).parts.length, 3);
});

test('only the business part of a slip counts for work', async () => {
  const entry = await add({ amount: 6000, tax: 782.61, vatNumber: '4123456789' });
  const { parts: [work] } = await divide(entry.id, { amount: 2000, isBusiness: true });
  assert.deepEqual([work.category, work.isBusiness, work.taxCategory, work.tax], ['groceries', true, 'business', 260.87]);
  const tax = await call('GET', '/tax');
  assert.equal(tax.business.total, 2000);
  assert.equal(tax.withoutInvoice, 1, 'the slip as a whole is above R 5,000, so it needs a full invoice');
  assert.equal((await call('GET', '/receipts?invoice=false')).total, 1);
});

test('what cannot be divided is refused, and nothing changes', async () => {
  const entry = await add();
  const other = await app.user();
  assert.match(await refused('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 850, category: 'gifts' }] }), /whole amount/);
  assert.match(await refused('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 500, category: 'gifts' }, { amount: 400, category: 'pets' }] }), /more than the R 850\.00/);
  assert.match(await refused('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 100, category: 'groceries' }] }), /another category/);
  for (const parts of [undefined, 'x', [], [null], [{ category: 'gifts' }], [{ amount: 0, category: 'gifts' }], [{ amount: 'x', category: 'gifts' }],
    [{ amount: 100, category: 'nope' }], [{ amount: 100, category: 'salary' }], Array(21).fill({ amount: 1, category: 'gifts' })]) {
    await refused('POST', `/receipts/${entry.id}/parts`, { parts });
  }
  assert.match(await refused('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 100, category: 'gifts' }] }, other), /not found/);
  assert.match(await refused('DELETE', `/receipts/${entry.id}/parts`), /not divided/);
  assert.deepEqual((await list()).map(e => [e.total, e.slipId]), [[850, null]]);
});

test('putting it back together gives exactly what it was', async () => {
  await app.photo(user, slip({ date: day(0), total: 850, vat: 100.01, items: [{ name: 'Milk', quantity: 1, unit_price: 650, total: 650 }, { name: 'Doll', quantity: 1, unit_price: 200, total: 200 }] }));
  const [entry] = await list();
  const original = await get(entry.id);
  await call('POST', `/receipts/${entry.id}/split`, { people: ['Lerato', 'James'] });
  const { parts: [gift, pets] } = await divide(entry.id, { amount: 200, category: 'gifts', items: [original.items[1].id] }, { amount: 33.33, category: 'pets', note: 'treats' });
  const owed = async () => (await call('GET', '/debts')).people.map(p => [p.person, p.amount]).sort();
  assert.deepEqual(await owed(), [['James', 283.33], ['Lerato', 283.33]], 'nobody owes more or less than before');

  const { entry: joined } = await call('DELETE', `/receipts/${pets.id}/parts`);
  assert.equal(joined.id, entry.id);
  const again = await get(entry.id);
  for (const key of ['total', 'homeTotal', 'tax', 'category', 'slipId', 'slipTotal', 'hasFile', 'merchant', 'date']) assert.equal(again[key], original[key], key);
  assert.deepEqual(again.items, original.items);
  assert.equal(again.note, 'treats');
  assert.deepEqual(again.debts.map(d => [d.person, d.amount]).sort(), [['James', 283.33], ['Lerato', 283.33]]);
  assert.equal((await list()).length, 1);
  assert.equal(app.state.files.size, 1, 'the photo is still there');
  assert.equal((await app.api(user, 'GET', `/receipts/${gift.id}`)).status, 404);
});

test('shares follow the parts', async () => {
  const entry = await add({ amount: 800 });
  await call('POST', `/receipts/${entry.id}/split`, { people: ['Sam'] });
  const { parts: [gift] } = await divide(entry.id, { amount: 200, category: 'gifts' });
  const owed = async () => (await call('GET', '/debts')).people[0]?.amount;
  await call('PATCH', `/receipts/${gift.id}`, { total: 300 });
  assert.equal(await owed(), 450, 'half of 600 and half of 300');
  await call('DELETE', `/receipts/${gift.id}`);
  assert.equal(await owed(), 300);
});

test('shop, date and payment are the same for all parts; the amount and category are not', async () => {
  const entry = await add();
  const { parts: [gift] } = await divide(entry.id, { amount: 200, category: 'gifts' });
  await call('PATCH', `/receipts/${gift.id}`, { merchant: 'Checkers Hyper', date: day(-1), paymentMethod: 'Cash' });
  const rest = await get(entry.id);
  assert.deepEqual([rest.merchant, rest.date, rest.paymentMethod, rest.total, rest.category], ['Checkers Hyper', day(-1), 'Cash', 650, 'groceries']);
  await call('PATCH', `/receipts/${entry.id}`, { total: 700, category: 'home', learn: false });
  assert.deepEqual((await list()).map(e => [e.total, e.category, e.slipTotal]), [[700, 'home', 900], [200, 'gifts', 900]]);
  // Another currency: each part gets its own value in rand.
  await call('PATCH', `/receipts/${entry.id}`, { currency: 'USD' });
  assert.deepEqual((await list()).map(e => [e.currency, e.homeTotal, e.fxRate]), [['USD', 12600, 18], ['USD', 3600, 18]]);
});

test('a refund and foreign money can be divided too', async () => {
  const refund = await add({ amount: -300, tax: -39.13 });
  const { entry: rest, parts: [part] } = await divide(refund.id, { amount: 100, category: 'gifts' });
  assert.deepEqual([rest.total, part.total, total([rest, part], 'tax')], [-200, -100, -39.13]);
  const abroad = await add({ merchant: 'Amazon', amount: 33.33, currency: 'USD' });
  const { entry: left, parts } = await divide(abroad.id, { amount: 11.11, category: 'gifts' });
  assert.deepEqual([left.total, parts[0].total, parts[0].homeTotal, total([left, parts[0]], 'homeTotal')], [22.22, 11.11, 199.98, abroad.homeTotal]);
});

test('without an exchange rate every part is put up for repair', async () => {
  const entry = await add({ merchant: 'Kiosk', amount: 50, currency: 'XYZ' });
  assert.deepEqual(entry.reviewReasons, ['no-rate']);
  const { parts: [part] } = await divide(entry.id, { amount: 20, category: 'gifts' });
  assert.deepEqual([part.homeTotal, part.reviewReasons, part.needsReview], [0, ['no-rate'], true]);
});

test('the photo stays until the last part is gone', async () => {
  await app.photo(user, slip({ date: day(0), total: 850, items: [] }));
  const [entry] = await list();
  const { parts: [gift] } = await divide(entry.id, { amount: 200, category: 'gifts' });
  assert.equal(gift.hasFile, true);
  await call('DELETE', `/receipts/${entry.id}`);
  assert.equal(app.state.files.size, 1);
  assert.deepEqual((await get(gift.id)).parts, undefined, 'a single part is no division');
  await call('DELETE', `/receipts/${gift.id}`);
  assert.equal(app.state.files.size, 1, 'both can still come back');
  const { eraseRemoved } = await import('../src/services/removed.js');
  const [first, last] = await app.prisma.removed.findMany({ orderBy: { createdAt: 'asc' } });
  await eraseRemoved({ id: first.id });
  assert.equal(app.state.files.size, 1);
  await eraseRemoved({ id: last.id });
  assert.equal(app.state.files.size, 0);
});

test('a divided slip is recognised when it is sent again', async () => {
  const buffer = jpeg('one and only');
  await app.photo(user, slip({ date: day(0), total: 850, items: [] }), { buffer });
  const [entry] = await list();
  await divide(entry.id, { amount: 200, category: 'gifts' });
  await app.photo(user, [], { buffer });
  assert.equal((await list()).length, 2, 'the same file');
  await app.photo(user, slip({ date: day(0), total: 850, items: [] }));
  const again = (await list()).find(e => !e.slipId);
  assert.deepEqual([again.total, again.needsReview, (await get(again.id)).duplicateOf.slipTotal], [850, true, 850], 'another photo of it');
  await app.photo(user, slip({ date: day(0), total: 200, items: [] }));
  assert.equal((await list()).find(e => !e.slipId && e.total === 200).needsReview, false, 'R 200 was never a purchase by itself');
});

test('on a bank statement a divided slip is one payment', async () => {
  const entry = await add({ date: day(-3) });
  await divide(entry.id, { amount: 200, category: 'gifts' }, { amount: 50, category: 'pets' });
  const csv = ['Date,Amount,Description', `${day(-2)},-850.00,POS PURCHASE CHECKERS SANDTON`, `${day(-2)},-200.00,POS PURCHASE CHECKERS SANDTON`, `${day(-1)},-45.00,VIDA E CAFFE`].join('\n');
  const { rows } = await call('POST', '/import/preview', Buffer.from(csv));
  assert.deepEqual(rows.map(r => [r.amount, r.include, r.duplicateOf?.id]), [[850, false, entry.id], [200, true, undefined], [45, true, undefined]]);
});

test('a bill is paid by the slip as a whole', async () => {
  const bill = await call('POST', '/bills', { merchant: 'Landlord', amount: 7300, category: 'home', nextDue: day(1) });
  const entry = await add({ merchant: 'Landlord', amount: 7300, category: 'home' });
  const { parts: [power] } = await divide(entry.id, { amount: 800, category: 'utilities' });
  const now = async () => { const { bills } = await call('GET', '/bills'); return bills.find(b => b.id === bill.id); };
  const paid = await now();
  assert.ok(paid.nextDue > day(20), 'still paid');
  assert.equal((await app.prisma.recurring.count()), 1);
  // The electricity turns out higher: that is what the bill costs now.
  const { bill: changed } = await call('PATCH', `/receipts/${power.id}`, { total: 900 });
  assert.deepEqual([changed.amount, (await now()).amount, (await now()).nextDue], [7400, 7400, paid.nextDue]);
  assert.deepEqual((await call('GET', '/overview')).insights.filter(i => i.kind === 'largest'), []);
  await call('DELETE', `/receipts/${entry.id}`);
  assert.equal((await now()).nextDue, day(1), 'without the rent it is open again');
});

test('a payment that is divided every month looks like one bill', async () => {
  for (const back of [92, 61, 30]) {
    const entry = await add({ merchant: 'Kleine Skool', amount: 3000, category: 'education', date: day(-back) });
    await divide(entry.id, { amount: 500, category: 'dining' });
  }
  const { suggestions } = await call('GET', '/bills');
  assert.deepEqual(suggestions.map(s => [s.merchant, s.amount, s.frequency]), [['Kleine Skool', 3000, 'monthly']]);
});

test('a budget speaks up when a part takes it over the limit', async () => {
  await call('PUT', '/budgets', { category: 'gifts', amount: 150 });
  const entry = await add();
  const { alerts } = await divide(entry.id, { amount: 200, category: 'gifts' });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Gifts & giving.*over budget by R 50/);
});

test('exports have a line per part and one copy of the photo', async () => {
  await app.photo(user, slip({ date: day(0), total: 850, items: [] }));
  const [entry] = await list();
  await divide(entry.id, { amount: 200, category: 'gifts' });
  const download = async format => {
    const { url } = await call('POST', '/exports', { format, month: day(0).slice(0, 7) });
    return new Uint8Array(await (await fetch(`${app.base}${new URL(url, app.base).pathname}`)).arrayBuffer());
  };
  const csv = Buffer.from(await download('csv')).toString();
  assert.match(csv, /Checkers[",;]+Groceries[",;]+650/);
  assert.match(csv, /Checkers[",;]+Gifts & giving[",;]+200/);
  const slips = Object.keys(unzipSync(await download('zip'))).filter(name => name.startsWith('slips/'));
  assert.equal(slips.length, 1);
  assert.match(slips[0], /Checkers 850\.00\.jpg$/);
});

test('the slip reader points out what belongs elsewhere', async () => {
  const items = [
    { name: 'Milk', quantity: 1, unit_price: 560, total: 560, other_category: 'none' },
    { name: 'Doll', quantity: 1, unit_price: 150, total: 150, other_category: 'gifts' },
    { name: 'Balloons', quantity: 1, unit_price: 50, total: 50, other_category: 'gifts' },
    { name: 'Soap', quantity: 1, unit_price: 30, total: 30, other_category: 'personal' }, // too little to ask about
    { name: 'Bread', quantity: 1, unit_price: 60, total: 60, other_category: 'groceries' }, // the same as the slip
  ];
  await app.photo(user, slip({ date: day(0), total: 850, items }));
  const [{ id }] = await list();
  const { suggestedParts } = await get(id);
  assert.deepEqual(suggestedParts.map(p => [p.category, p.amount, p.names]), [['gifts', 200, ['Doll', 'Balloons']]]);
  const { entry, parts } = await divide(id, ...suggestedParts);
  assert.deepEqual([entry.total, parts[0].total, (await get(id)).suggestedParts], [650, 200, []]);
});

test('undoing the second division leaves the first alone', async () => {
  const entry = await add();
  const { parts: [gift] } = await divide(entry.id, { amount: 200, category: 'gifts' });
  const { parts: [pets] } = await divide(entry.id, { amount: 100, category: 'pets' });
  const { joinParts } = await import('../src/services/parts.js');
  await joinParts(user, entry.id, [pets.id]);
  assert.deepEqual((await list()).map(e => [e.id, e.total, e.slipTotal]), [[entry.id, 650, 850], [gift.id, 200, 850]]);
});

// ── In the chat ──────────────────────────────────────────────────────────────

const strayItems = [
  { name: 'Milk', quantity: 1, unit_price: 650, total: 650, other_category: 'none' },
  { name: 'Doll', quantity: 1, unit_price: 150, total: 150, other_category: 'gifts' },
  { name: 'Balloons', quantity: 1, unit_price: 50, total: 50, other_category: 'gifts' },
];
const button = (message, title) => {
  const found = message.buttons.find(b => b.title.includes(title));
  assert.ok(found, `no "${title}" in ${JSON.stringify(message.buttons)}`);
  return found.id;
};

test('chat: a slip with strays is divided with one tap, and put back with another', async () => {
  const [reply] = await app.photo(user, slip({ date: day(0), total: 850, items: strayItems }));
  assert.match(reply.text, /Not all groceries\?\*\n🎁 Doll and Balloons: R 200\.00, looks like \*Gifts & giving\*/);
  assert.deepEqual(reply.buttons.map(b => b.title), ['↩️ Undo', '➗ Move R 200.00', '✏️ Edit']);
  const [divided] = await app.tap(user, button(reply, 'Move'));
  assert.equal(divided.text, '➗ *Checkers*, R 850.00 divided:\n🛒 Groceries: *R 650.00*\n🎁 Gifts & giving: *R 200.00*');
  assert.deepEqual((await list()).map(e => [e.category, e.total]), [['groceries', 650], ['gifts', 200]]);
  const [again] = await app.tap(user, button(reply, 'Move'));
  assert.match(again.text, /already divided/);

  const [together] = await app.tap(user, button(divided, 'Undo'));
  assert.match(together.text, /Together again\.\n🛒 \*Checkers\*: R 850\.00/);
  assert.deepEqual((await list()).map(e => [e.total, e.slipId]), [[850, null]]);
  const [gone] = await app.tap(user, button(divided, 'Undo'));
  assert.match(gone.text, /not divided/);
  // The first Undo is about the slip, however it is divided.
  await app.tap(user, button(reply, 'Move'));
  await app.tap(user, button(reply, 'Undo'));
  assert.equal((await list()).length, 0);
});

test('chat: a possible duplicate is asked about first, with the amount of the whole slip', async () => {
  const buffer = jpeg('the same again');
  const [first] = await app.photo(user, slip({ date: day(0), total: 850, items: strayItems }), { buffer });
  await app.tap(user, button(first, 'Move'));
  assert.match((await app.photo(user, [], { buffer }))[0].text, /already sent this slip\.\n🛒 \*Checkers\*: R 850\.00/);
  const [reply] = await app.photo(user, slip({ date: day(0), total: 850, items: strayItems }));
  assert.match(reply.text, /duplicate\?\* You already have Checkers for R 850\.00/);
  assert.doesNotMatch(reply.text, /Not all/);
});

test('in a household the others see the parts but cannot change them', async () => {
  const partner = await app.user({ name: 'Alex' });
  const { inviteCode } = (await call('POST', '/household', { name: 'Home' })).household ?? await call('GET', '/household');
  await call('POST', '/household/join', { code: inviteCode }, partner);
  const entry = await call('POST', '/receipts', { merchant: 'Makro', amount: 900, category: 'groceries' }).then(r => r.entry);
  const { parts: [pets] } = await divide(entry.id, { amount: 300, category: 'pets' });
  const seen = await call('GET', `/receipts/${pets.id}`, undefined, partner);
  assert.deepEqual(seen.parts.map(p => p.total), [600, 300]);
  await refused('DELETE', `/receipts/${pets.id}/parts`, undefined, partner);
  // Private is for the whole slip.
  await call('PATCH', `/receipts/${pets.id}`, { isPrivate: true });
  assert.equal((await app.api(partner, 'GET', `/receipts/${entry.id}`)).status, 404);
});
