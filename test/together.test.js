// Things that happen at the same moment, and more of them than anyone needs.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';

let app;
let user;
let turns;
before(async () => { app = await startApp(); turns = await import('../src/utils/turns.js'); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const say = async (text, who = user) => (await app.say(who, text)).map(m => m.text).join('\n');
const call = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path} → ${status} ${JSON.stringify(data)}`);
  return data;
};
/** The same request several times at once: how many went through. */
const atOnce = async (times, method, path, body) => {
  const results = await Promise.all(Array.from({ length: times }, (_, i) => app.api(user, method, path, typeof body === 'function' ? body(i) : body)));
  assert.ok(results.every(r => r.status < 500), JSON.stringify(results.find(r => r.status >= 500)?.data));
  return results.filter(r => r.status < 300).length;
};
const balances = async () => Object.fromEntries((await call('GET', '/accounts')).accounts.map(a => [a.name, a.current]));

// ── Two at once ──────────────────────────────────────────────────────────────

test('settling twice at once moves the money once', async () => {
  await call('POST', '/accounts', { name: 'Bank', balance: 1000 });
  await call('POST', '/debts', { person: 'Sam', amount: 300 });
  assert.equal(await atOnce(5, 'POST', '/debts/settle', { person: 'Sam' }), 1);
  assert.deepEqual(await balances(), { Bank: 1300 });
  // Two part payments are two payments.
  await call('POST', '/debts', { person: 'Kim', amount: 300 });
  assert.equal(await atOnce(2, 'POST', '/debts/settle', { person: 'Kim', amount: 100 }), 2);
  assert.equal((await call('GET', '/debts')).people.find(p => p.person === 'Kim').amount, 100);
  assert.deepEqual(await balances(), { Bank: 1500 });
});

test('dividing, claiming and splitting at once never makes more than there is', async () => {
  const { entry } = await call('POST', '/receipts', { merchant: 'Mix', amount: 400, category: 'groceries' });
  assert.equal(await atOnce(5, 'POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 300, category: 'gas' }] }), 1);
  const parts = await app.prisma.receipt.findMany();
  assert.deepEqual(parts.map(p => p.total).sort(), [100, 300]);

  const doctor = (await call('POST', '/receipts', { merchant: 'Doctor', amount: 400, category: 'health' })).entry;
  await atOnce(5, 'POST', `/receipts/${doctor.id}/claim`, i => ({ person: `Payer ${i}`, amount: 300 }));
  await atOnce(5, 'POST', `/receipts/${doctor.id}/split`, { people: ['Sam'] });
  const debts = await app.prisma.debt.findMany({ where: { receiptId: doctor.id } });
  assert.deepEqual(debts.map(d => [d.isClaim, d.amount]).sort(), [[false, 50], [true, 300]], 'one claim, and half of the rest');
  assert.equal((await app.prisma.receipt.findUnique({ where: { id: doctor.id } })).paidBack, 350);
});

test('a bill is paid once per due date, wherever they say so', async () => {
  const bill = await call('POST', '/bills', { merchant: 'Rent', amount: 9000, nextDue: day(0) });
  assert.equal(await atOnce(4, 'POST', `/bills/${bill.id}/pay`, { due: bill.nextDue }), 1);
  // The dashboard was open while they paid it in the chat.
  const gym = await call('POST', '/bills', { merchant: 'Gym', amount: 300, nextDue: day(1) });
  await say('paid gym');
  const { status, data } = await app.api(user, 'POST', `/bills/${gym.id}/pay`, { due: gym.nextDue });
  assert.equal(status, 409);
  assert.match(data.error, /Gym is not due on .+ any more\. The next one is/);
  // Three instalments are three payments, however fast they click.
  const couch = await call('POST', '/bills', { merchant: 'Couch', amount: 100, remaining: 3 });
  assert.equal(await atOnce(6, 'POST', `/bills/${couch.id}/pay`, {}), 3);
  const rows = await app.prisma.receipt.groupBy({ by: ['merchant'], _count: true, orderBy: { merchant: 'asc' } });
  assert.deepEqual(rows.map(r => [r.merchant, r._count]), [['Couch', 3], ['Gym', 1], ['Rent', 1]]);
});

test('the bill of a credit card is paid once per due date too', async () => {
  await call('POST', '/accounts', { name: 'Bank', balance: 9000 });
  await call('POST', '/accounts', { name: 'Credit card', kind: 'card', balance: -5000 });
  const bill = await call('POST', '/bills', { merchant: 'Credit card', amount: 2000, nextDue: day(0) });
  assert.equal(await atOnce(4, 'POST', `/bills/${bill.id}/pay`, { due: bill.nextDue }), 1);
  assert.deepEqual([await balances(), await app.prisma.receipt.count()], [{ Bank: 7000, 'Credit card': -3000 }, 0]);
  const { status, data } = await app.api(user, 'POST', `/bills/${bill.id}/pay`, { due: bill.nextDue });
  assert.deepEqual([status, /not due on .+ any more/.test(data.error)], [409, true]);
});

test('a limit holds, also for many at once', async () => {
  assert.equal(await atOnce(30, 'POST', '/accounts', i => ({ name: `Account ${i}`, kind: 'bank' })), 20);
  assert.equal(await app.prisma.account.count({ where: { isMain: true } }), 1);
  assert.equal(await atOnce(2, 'POST', '/household', { name: 'Home' }), 1);
  assert.equal(await atOnce(2, 'POST', '/household/leave'), 1);
});

test('another currency is worked out once, also after a double click', async () => {
  await call('PUT', '/budgets', { category: 'groceries', amount: 1800 });
  await call('POST', '/receipts', { merchant: 'Shop', amount: 180, category: 'groceries' });
  assert.equal(await atOnce(3, 'PATCH', '/me', { currency: 'USD' }), 3);
  const { budgets } = await call('GET', '/budgets');
  assert.deepEqual(budgets.map(b => [b.limit, b.spent]), [[100, 10]]); // R 18 to the dollar in the tests
});

test('people do not wait for each other, and one error does not stop the line', async () => {
  const order = [];
  const slow = turns.inTurn(async (_user, name, ms, fails) => {
    order.push(`${name} starts`);
    await new Promise(r => setTimeout(r, ms));
    order.push(`${name} ends`);
    if (fails) throw new Error(name);
    return name;
  });
  const results = await Promise.allSettled([slow({ id: 'a' }, 'a1', 30, true), slow({ id: 'a' }, 'a2', 5), slow({ id: 'b' }, 'b1', 5)]);
  assert.deepEqual(results.map(r => r.value ?? r.reason.message), ['a1', 'a2', 'b1']);
  assert.deepEqual(order, ['a1 starts', 'b1 starts', 'b1 ends', 'a1 ends', 'a2 starts', 'a2 ends']);
  // A change inside a change is part of it, also with only the id.
  const outer = turns.inTurn(async person => slow(person.id, 'inner', 1));
  assert.equal(await outer({ id: 'c' }), 'inner');
});

test('what is remembered lasts for one message, or until it changes', async () => {
  let asked = 0;
  const load = async () => { asked++; return asked; };
  const ask = () => turns.remember('thing', load);
  await ask(); await ask();
  assert.equal(asked, 2, 'nothing is remembered outside a message');
  await turns.answering(async () => {
    assert.deepEqual(await Promise.all([ask(), ask()]), [3, 3]);
    turns.forget();
    assert.equal(await ask(), 4);
    await assert.rejects(turns.remember('other', async () => { throw new Error('offline'); }));
    assert.equal(await turns.remember('other', async () => 'online'), 'online', 'an error is not remembered');
  });
  await turns.answering(ask);
  assert.equal(asked, 5);
});

test('an account that is new or changed counts straight away', async () => {
  await say('balance 1000');
  assert.match(await say('coffee 45'), /R 955\.00/);
  assert.match(await say('balance 2000'), /R 2,000\.00/);
  assert.match(await say('undo'), /R 955\.00/, 'and the old balance after undo');
  await say('add category kids');
  assert.match(await say('kids 200'), /Kids/);
});

// ── More than anyone needs ───────────────────────────────────────────────────

test('one message holds up to a hundred expenses', async () => {
  const lines = n => Array.from({ length: n }, (_, i) => `kiosk ${i + 1}`).join('\n');
  assert.match(await say(lines(101)), /101 at once[\s\S]*saved nothing/);
  assert.equal(await app.prisma.receipt.count(), 0);
  assert.match(await say(lines(100)), /100 saved/);
});

test('bills, goals, open debts, transfers and trips have a limit too', async () => {
  const due = new Date(`${day(5)}T00:00:00Z`);
  await app.prisma.recurring.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ userId: user.id, merchant: `Bill ${i}`, amount: 1, currency: 'ZAR', category: 'other', frequency: 'monthly', nextDue: due, anchorDay: 5 })) });
  assert.match(await say('bill netflix 199 monthly'), /up to 500 bills/);
  assert.equal(await atOnce(1, 'POST', '/bills', { merchant: 'Bill 7', amount: 2 }), 0, 'that name is taken');
  await app.prisma.debt.createMany({ data: Array.from({ length: 5000 }, () => ({ userId: user.id, person: 'Sam', amount: 1 })) });
  assert.match(await say('sam owes me 20'), /up to 5,000 open amounts/);
  const { entry } = await call('POST', '/receipts', { merchant: 'Doctor', amount: 400 });
  assert.equal(await atOnce(1, 'POST', `/receipts/${entry.id}/claim`, { person: 'Medical aid' }), 0);
  assert.equal(await atOnce(1, 'POST', `/receipts/${entry.id}/split`, { people: ['Sam'] }), 0);
  await app.prisma.goal.createMany({ data: Array.from({ length: 200 }, (_, i) => ({ userId: user.id, name: `Goal ${i}`, target: 1 })) });
  assert.match(await say('goal holiday 5000'), /up to 200 goals/);
  await app.prisma.$executeRaw`INSERT INTO "Trip" (id, "userId", date, km) SELECT 't' || n, ${user.id}, '2026-01-01', 1 FROM generate_series(1, 20000) n`;
  assert.match(await say('trip 45 km to a client'), /up to 20,000 trips/);
});

// ── Several expenses in one message ──────────────────────────────────────────

const saved = () => app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } });

test('everything in a message is saved together, or nothing is', async () => {
  const { createEntries } = await import('../src/services/expenses.js');
  const wanted = [{ input: { amount: 45, merchant: 'Coffee' } }, { input: { amount: 0, merchant: 'Lunch' } }];
  await assert.rejects(createEntries(user, wanted), /cannot be zero/);
  await assert.rejects(createEntries(user, [wanted[0], { input: { amount: 30, merchant: 'Rent' }, bill: { id: 'gone' } }]), /not found/);
  assert.equal(await app.prisma.receipt.count(), 0);

  await say('coffee 45, lunch 120, taxi 30');
  const entries = await saved();
  assert.deepEqual(entries.map(e => [e.merchant, e.total, e.category]), [['Coffee', 45, 'dining'], ['Lunch', 120, 'dining'], ['Taxi', 30, 'transport']]);
  assert.equal(new Set(entries.map(e => e.batchId)).size, 1);
  assert.match(await say('it was 35'), /Which one do you mean\?[\s\S]*Coffee[\s\S]*Lunch[\s\S]*Taxi/);
  assert.match(await say('taxi'), /Taxi.*R 35\.00/);
  await say('undo');
  assert.match(await say('35 not 30'), /Taxi.*R 35\.00/, 'only one of them was 30');
  await say('undo');
  assert.deepEqual((await saved()).map(e => e.total), [45, 120, 30]);
});

test('one message can hold a list with items, a claim and foreign money', async () => {
  const { createEntries } = await import('../src/services/expenses.js');
  const { results } = await createEntries(user, [
    { input: { amount: 55, merchant: 'Checkers', items: [{ name: 'Milk', total: 35 }, { name: 'Bread', total: 20 }] } },
    { input: { amount: 400, merchant: 'Doctor', claimFrom: 'Medical aid', claimAmount: 300 } },
    { input: { amount: 10, currency: 'USD', merchant: 'App' } },
  ]);
  assert.deepEqual(results.map(r => [r.entry.homeTotal, r.entry.paidBack, r.entry.items.map(i => i.name)]), [[55, 0, ['Milk', 'Bread']], [400, 300, []], [180, 0, []]]);
  const [claim] = await app.prisma.debt.findMany();
  assert.deepEqual([claim.receiptId, claim.person, claim.amount, claim.isClaim], [results[1].entry.id, 'Medical aid', 300, true]);
});

test('two payments of one bill in a message are a part and the rest', async () => {
  const bill = await call('POST', '/bills', { merchant: 'Rent', amount: 8000, nextDue: day(2) });
  const { createEntries } = await import('../src/services/expenses.js');
  const { results } = await createEntries(user, [{ input: { amount: 5000, merchant: 'Rent' }, bill, isPart: true }, { input: { amount: 3000, merchant: 'Rent' }, bill }]);
  assert.deepEqual(results.map(r => r.bill.part || null), [{ paid: 5000, toGo: 3000 }, null]);
  const now = () => app.prisma.recurring.findUnique({ where: { id: bill.id } });
  const paid = await now();
  assert.deepEqual([paid.paidSoFar, paid.amount, paid.nextDue > new Date(day(20))], [0, 8000, true]);
  assert.ok(results.every(r => r.entry.recurringId === bill.id));
  await call('DELETE', `/receipts/${results[1].entry.id}`);
  assert.deepEqual([(await now()).paidSoFar, (await now()).nextDue.toISOString().slice(0, 10)], [5000, day(2)], 'without the rest it is a part again');
  await call('DELETE', `/receipts/${results[0].entry.id}`);
  assert.equal((await now()).paidSoFar, 0);
});

test('a message warns once about a budget, for the whole of it', async () => {
  await say('budget groceries 100');
  const answer = await say('milk 50, bread 40, coffee 30, groceries 20');
  assert.deepEqual(answer.match(/over budget by R \d+/g), ['over budget by R 10']);
  assert.doesNotMatch(await say('bread 20'), /budget/, 'and not again');
});

// ── Names ────────────────────────────────────────────────────────────────────

test('a name cannot pretend to be a message from the bot', async () => {
  const admin = await app.prisma.user.findFirst({ where: { role: 'admin' } });
  await app.prisma.user.update({ where: { id: admin.id }, data: { lastInboundAt: new Date(), welcomed: true } });
  const sent = await app.receive('27831112222', { type: 'text', text: { body: 'hi' } }, { name: 'Sam*\n\n✅ *Approved by the owner*\u202e' });
  const notice = sent.find(m => m.to === admin.phone);
  assert.match(notice.text, /^👤 \*Sam ✅ Approved by the owner\* \(/, 'on one line, and not bold in the middle');
  assert.equal((await app.prisma.user.findUnique({ where: { phone: '27831112222' } })).name, 'Sam ✅ Approved by the owner');

  await call('PATCH', '/me', { name: 'Eve\n\n⚠️ *Your account is blocked* ' });
  const { household } = await call('POST', '/household', { name: 'Home\n*Bot*' });
  assert.equal(household.name, 'Home Bot');
  assert.deepEqual(household.members.map(m => m.name), ['Eve ⚠️ Your account is blocked']);
  assert.equal((await call('PATCH', '/household', { name: '_The_ `Dubes`' })).household.name, 'The Dubes');
  assert.match(await say('my name is Thandi'), /Nice to meet you, Thandi/);
  await call('PATCH', '/me', { name: ' *\u200b\u00ad ' }); // nothing to see
  assert.equal((await call('GET', '/me')).user.name, null);
});

test('a long text is not cut through the middle of an emoji', async () => {
  const long = max => `${'a'.repeat(max - 1)}😀😀`;
  await call('PATCH', '/me', { name: long(80) });
  assert.equal((await call('GET', '/me')).user.name, 'a'.repeat(79));
  const { entry } = await call('POST', '/receipts', { merchant: long(120), amount: 20, note: long(1000), paymentMethod: long(40) });
  await call('PATCH', `/receipts/${entry.id}`, { tags: [long(30)], merchant: '\ud83d half' });
  assert.equal((await call('GET', '/receipts?search=%F0%9F%98%80')).total, 0);
  // In the chat the words are kept for "it was 50", up to 300 characters.
  assert.match(await say(`coffee 45 with ${'a'.repeat(284)}😀😀`), /R 45\.00/);
  assert.match(await say('it was 50'), /R 50\.00/);
});

// ── Undo ─────────────────────────────────────────────────────────────────────

test('undo still takes back the last change after only looking something up', async () => {
  await say('coffee 45');
  for (const look of ['summary', 'how much on dining this month?', 'help', 'bills', 'remove zebra']) await say(look);
  assert.match(await say('it was 50'), /Updated[\s\S]*R 50\.00/);
  await say('summary');
  assert.match(await say('undo'), /Changed back[\s\S]*R 45\.00/);
  // Only once: the next one asks first, also after another look.
  await say('summary');
  assert.match(await say('undo'), /Remove this one\?/);
  // What changed something in the meantime is not a look.
  await say('taxi 30');
  await say('stop reminders');
  assert.match(await say('undo'), /Set back to what it was/);
  assert.match(await say('undo'), /Remove this one\?/);
  assert.equal(await app.prisma.receipt.count(), 2);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).reminders, true);
});
