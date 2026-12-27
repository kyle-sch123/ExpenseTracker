// What was logged turns out to be different: a payment that did not go off, a bill on another day, a correction that
// was wrong, an account that goes, somebody who moves out. Everything that hangs on it must follow.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { addDays, addMonths, todayIn } = await import('../src/utils/dates.js');
const { planPayment, recount } = await import('../src/services/recurring.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => { assert.equal(app.state.aiRequests.length, 0); return app.stop(); });

const talk = (...lines) => app.talk(user, lines);
const today = todayIn('Africa/Johannesburg');
const ymd = date => date && new Date(date).toISOString().slice(0, 10);
const call = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path}: ${status} ${JSON.stringify(data)}`);
  return data;
};
const bill = async (name = 'Rent') => { const b = await app.prisma.recurring.findFirst({ where: { merchant: { equals: name, mode: 'insensitive' } } }); return b && [ymd(b.nextDue), b.amount, b.paidSoFar, b.remaining, b.active]; };
const logged = async () => (await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } })).map(e => `${e.merchant} ${e.total}`);
const balances = async () => (await call('GET', '/accounts')).accounts.map(a => `${a.name} ${a.current}`);
const dayOf = date => `the ${Number(date.slice(8))}th`;

// ── The payments of a bill ───────────────────────────────────────────────────

test('whatever is changed or deleted, and in whatever order: a bill and an instalment plan add up', () => {
  let seed = 11;
  const random = max => { seed = (seed * 48271) % 2147483647; return seed % max; };
  const pick = list => list[random(list.length)];
  const day = date => new Date(`${date}T00:00:00Z`);
  const asKept = record => JSON.parse(JSON.stringify(record));
  for (let round = 0; round < 1500; round++) {
    const remaining = pick([null, null, 3, 6]);
    const start = {
      id: 'b', type: 'expense', merchant: 'Rent', category: 'home', amount: 8000, currency: 'ZAR', frequency: pick(['monthly', 'weekly']), interval: pick([1, 2]),
      anchorDay: 1, nextDue: day('2027-01-01'), lastPaidAt: null, paidSoFar: 0, remaining, planLeft: remaining && pick([null, 8000 * remaining]), active: true, createdAt: day('2026-12-26'),
    };
    let now = { ...start };
    let payments = [];
    const change = (id, to) => {
      const { data, records } = recount(now, payments, new Map([[id, to]]));
      now = { ...now, ...data };
      payments = payments.filter(p => to || p.id !== id).map(p => ({ ...p, ...(p.id === id && to), record: asKept(records.get(p.id) || p.record) }));
    };
    let date = '2026-12-27';
    for (let i = 0; i < 6; i++) {
      const what = pick(['pay', 'pay', 'pay', 'delete', 'change']);
      if (what === 'pay' && now.remaining !== 0) {
        date = addDays(date, random(25));
        const payment = { id: `p${i}`, total: pick([8000, 8000, 4000, 1000]), currency: 'ZAR', ymd: date };
        const { data, record } = planPayment(now, payment);
        now = { ...now, ...data };
        payments.push({ ...payment, record: asKept(record) });
      } else if (what !== 'pay' && payments.length) {
        const { id, ymd: on } = pick(payments);
        change(id, what === 'delete' ? null : { total: pick([8000, 2000]), currency: 'ZAR', ymd: on });
      }
      if (start.planLeft) {
        const left = Math.max(0, start.planLeft - payments.reduce((sum, p) => sum + p.total, 0));
        assert.deepEqual([now.planLeft, now.remaining === 0, now.active], [left, left === 0, left > 0], `the plan in round ${round}`);
      }
    }
    while (payments.length) change(pick(payments).id, null);
    assert.deepEqual(now, start, `nothing is left of it in round ${round}`);
  }
});

test('the first of two part payments goes, and then the second is a part', async () => {
  await talk(['bill rent 8500 monthly'], ['paid 4000 for rent', '*R 4,500.00* to go'], ['paid 4500 for rent', 'Counts as your Rent bill. Next one']);
  await talk(['delete 4000', 'Delete this one?'], ['[Delete]', '🔁 Rent is due on', 'again, with R 4,000.00 to go']);
  assert.deepEqual((await bill()).slice(0, 3), [today, 8500, 4500]);
  await talk(['bring it back', 'Counts as your Rent bill again. Next one']);
  assert.deepEqual((await bill()).slice(0, 3), [addMonths(today, 1), 8500, 0]);
});

test('an instalment that comes back after it was paid again is not one too many', async () => {
  await talk(['couch 6000 over 3 months'], ['paid couch', 'R 4,000.00 is left to pay, in 2 payments'], ['undo'], ['paid couch'], ['paid couch 2000', 'R 2,000.00 is left to pay, in 1 payment'], ['bring it back', 'Back again']);
  assert.deepEqual((await bill('Couch')).slice(2), [0, 0, false], 'all three are paid');
  await talk(['bills', 'No bills yet']);
  assert.deepEqual(await logged(), ['Couch 2000', 'Couch 2000', 'Couch 2000']);
});

test('what was done to a bill can be undone, and the undo too', async () => {
  await talk(['bill rent 8500 monthly']);
  for (const [text, again] of [['skip rent', '🔁 Rent is changed again: R 8,500.00 monthly, next one'], ['cancelled rent', '🛑 Rent is off your list again.'], [`change rent to ${dayOf(addDays(today, 3))}`, 'Rent is changed again']]) {
    const before = await bill();
    await talk([text]);
    const after = await bill();
    await talk(['undo', '↩️ Rent is back as it was.']);
    assert.deepEqual(await bill(), before, text);
    await talk(['bring it back', again]);
    assert.deepEqual(await bill(), after, text);
    await talk(['undo', 'back as it was'], ['[Bring it back]', again], ['undo', 'back as it was']);
  }
});

test('a bill moves to the day nearest to when it is due', async () => {
  await talk(['bill rent 8500 monthly']);
  await talk(['paid rent', 'Counts as your Rent bill']);
  const due = addMonths(today, 1);
  for (const date of [addDays(due, -3), addDays(due, 4), due]) {
    await talk([`change rent to ${dayOf(date)}`, 'Rent']);
    assert.equal((await bill())[0], date);
  }
  // Every two weeks on a friday, and not from today.
  await talk(['bill cleaner 350 every 2 weeks on fridays', 'every 2 weeks', 'Next due']);
  const [next] = await bill('Cleaner');
  assert.equal(new Date(next).getUTCDay(), 5);
  assert.ok(next >= today && next < addDays(today, 7));
  // Another day of the same week for a weekly bill, and a yearly one stays in its month.
  await talk(['bill gym 100 weekly on fridays'], ['change gym to thursday']);
  assert.equal(new Date((await bill('Gym'))[0]).getUTCDay(), 4);
  await talk(['bill car licence 800 yearly on 1 june'], ['change car licence to the 15th']);
  assert.equal((await bill('Car licence'))[0].slice(5), '06-15');
});

test('a payment that did not go off can go again, however they say it', async () => {
  await talk(['balance 50000'], ['bill rent 8500 monthly'], ['bill netflix 199 monthly'], ['paid rent']);
  const ASKS = ['Remove this one?', '*Rent*: R 8,500.00', 'Then it is still to be paid'];
  for (const words of [
    'rent is not paid yet', "rent wasn't paid", "i didn't pay rent yet", 'i have not paid the rent yet', "rent didn't go off", 'the rent debit order bounced', 'rent has not gone off yet',
    'rent is not paid yet, delete rent', "rent didn't go through, please remove it", 'it bounced', 'the debit order bounced',
  ]) {
    await talk([words, ...ASKS], ['no', 'left it as it is']);
  }
  assert.deepEqual(await logged(), ['Rent 8500'], 'and nothing got another name');
  await talk(['netflix is not paid yet', '*Netflix*: R 199.00 monthly', 'Next due: today'], ['rent bounced'], ['[Remove]', '🗑️ Removed: 🏠 *Rent*', 'Rent is due on']);
  assert.deepEqual([await logged(), await balances()], [[], ['Bank account 50000']]);
  // What the bank did not pay can be anything. "Not paid" is said about bills, and about people.
  await talk(['coffee 45'], ['coffee bounced', 'Remove this one?', '*Coffee*: R 45.00'], ['no'], ['lent sam 200'], ["sam didn't pay me"], ['owed', 'Sam* owes you R 200.00']);
});

// ── A correction that was wrong itself ───────────────────────────────────────

test('undo after a correction goes back to what they said first', async () => {
  const shown = async path => JSON.stringify(await call('GET', path)).replace(/"(?:id|createdAt|updatedAt|date|nextDue|\w+Id|\w+At)":(?:"[^"]*"|null),?/g, '');
  for (const [first, correction, path] of [
    [['i owe Kim 250'], 'it was 80', '/debts'], [['lent Sam 200'], 'it was 250', '/debts'], [['lent Sam 200'], 'it was Lebo', '/debts'],
    [['budget groceries 2000'], 'it was 3500', '/budgets'], [['balance 5000'], 'it was 5500', '/accounts'], [['balance 9000', 'moved 500 to savings'], 'it was 600', '/accounts'],
    [['goal holiday 10000'], 'it was 12000', '/goals'], [['bill gym 450 monthly'], 'it was 480', '/bills'], [['drove 45 km to a client'], 'it was 54 km', '/trips'], [['i owe capitec 12000'], 'i pay 900 a month', '/debts'],
  ]) {
    await talk(...first.map(text => [text]));
    const before = await shown(path);
    await talk([correction]);
    assert.notEqual(await shown(path), before, `"${correction}" changes ${first.at(-1)}`);
    await talk(['undo', 'Back to how it was']);
    assert.equal(await shown(path), before, `"${correction}" and undo after ${first.at(-1)}`);
    await talk(['undo'], ['undo']);
    for (const table of ['debt', 'budget', 'transfer', 'account', 'goalEntry', 'goal', 'recurring', 'trip']) await app.prisma[table].deleteMany();
  }
});

// ── Bought on account ────────────────────────────────────────────────────────

test('what is bought on the account of a shop does not come out of the bank', async () => {
  await talk(['balance 9000']);
  await talk(['shoes 450 on my truworths account', '✅ *Truworths*: *R 450.00*', 'Store account', '📝 shoes', 'did not come out of your bank account', '*i owe truworths 450*']);
  for (const text of ['bought shoes 450 on my edgars account', 'shoes 450 edgars account', 'jeans 600 on the mr price account', 'shoes 450 on account at truworths', 'shoes 450 on my clothing account', 'a tv 6000 on the furniture account']) await talk([text, 'Store account']);
  assert.deepEqual(await balances(), ['Bank account 9000']);
  // Points on a loyalty card, and paying off what they owe there, do leave the bank.
  await talk(['milk 30 with my checkers card', 'R 8,970.00'], ['panado 70 with my clicks card', 'R 8,900.00'], ['woolworths gift card 500', 'R 8,400.00'], ['i owe truworths 2400'], ['paid truworths 400', 'R 8,000.00', 'R 2,000.00']);
  assert.deepEqual(await balances(), ['Bank account 8000', 'Truworths account -2000']);
});

// ── An account that goes ─────────────────────────────────────────────────────

const links = async () => ({
  accounts: (await app.prisma.account.findMany({ orderBy: { id: 'asc' } })).map(({ updatedAt, ...account }) => account),
  entries: (await app.prisma.receipt.findMany({ orderBy: { id: 'asc' } })).map(e => [e.merchant, e.accountId, e.loanId]),
  moves: (await app.prisma.transfer.findMany({ orderBy: { id: 'asc' } })).map(t => [t.amount, t.fromId, t.toId]),
});

test('an account comes back with everything that went through it', async () => {
  await talk(['balance 12000'], ['balance savings 5000'], ['balance credit card 3000'], ['petrol 400 on credit card'], ['coffee 45'], ['moved 500 to savings'], ['credit card payment 1000']);
  const [before, sums] = [await links(), await balances()];
  await talk(['remove account credit card'], ['[Remove it]', 'Removed the account Credit card. What you logged stays'], ['undo', '↩️ *Back again*', 'Credit card']);
  assert.deepEqual([await links(), await balances()], [before, sums]);
  // From the dashboard, also the main account.
  const { accounts } = await call('GET', '/accounts');
  for (const { id, name } of accounts) {
    const { kept } = await call('DELETE', `/accounts/${id}`);
    assert.equal((await call('GET', '/accounts')).accounts.length, accounts.length - 1);
    const { removed } = await call('GET', '/removed');
    assert.equal(removed.find(r => r.id === kept).account.name, name);
    await call('POST', `/removed/${kept}/restore`);
    assert.deepEqual([await links(), await balances()], [before, sums], name);
  }
});

test('an account does not come back next to one with the same name', async () => {
  await talk(['balance 12000'], ['balance savings 5000'], ['remove account savings'], ['[Remove it]'], ['balance savings 700'], ['bring back savings', /already|other|another/i]);
  assert.deepEqual(await balances(), ['Bank account 12000', 'Savings 700']);
});

// ── Somebody who moves out ───────────────────────────────────────────────────

test('when a housemate leaves, their half is no longer spent at home', async () => {
  const mate = await app.user({ name: 'Naledi' });
  const { household } = await call('POST', '/household', { name: 'Home' });
  await call('POST', '/household/join', { code: household.inviteCode }, mate);
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  await talk(['dinner 600 split with Naledi', 'R 300.00'], ['total', '*R 600.00*']);
  const them = await app.prisma.user.findUnique({ where: { id: mate.id } });
  await app.talk(them, [['leave household'], ['[Leave]', 'You left']]);
  await talk(['total', '*R 300.00*'], ['owed', '*Naledi* owes you R 300.00'], ['Naledi paid me 100'], ['total', '*R 300.00*']);
  assert.equal((await call('GET', '/overview')).totals.spent, 300);
});
