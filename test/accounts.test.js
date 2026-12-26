// Accounts with a balance, and money that only moves between them.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { slip, startApp } from './helpers/app.js';

const app = await startApp();
const { accountFor, findAccount, payOff } = await import('../src/services/accounts.js');

let user;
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
  assert.ok(status >= 400 && status < 500, `${method} ${path} answered ${status}: ${JSON.stringify(data).slice(0, 200)}`);
  return data.error;
};
const account = async (fields, who = user) => {
  const { id, accounts } = await call('POST', '/accounts', fields, who);
  return accounts.find(a => a.id === id);
};
const add = async (fields = {}, who = user) => (await call('POST', '/receipts', { merchant: 'Spar', amount: 100, ...fields }, who)).entry;
const balances = async (who = user) => Object.fromEntries((await call('GET', '/accounts', undefined, who)).accounts.map(a => [a.name, a.current]));

test('what is logged after the balance was said moves it, and nothing else does', async () => {
  await add({ amount: 999 }); // before there was a balance: already gone from it
  const bank = await account({ name: 'FNB', kind: 'bank', balance: 12000 });
  assert.deepEqual([bank.isMain, bank.current, bank.setOn], [true, 12000, day(0)]);
  const entry = await add({ amount: 45.5 });
  assert.equal(entry.accountId, bank.id);
  await add({ amount: -20.25, merchant: 'Takealot' }); // money back
  await add({ type: 'income', amount: 500, merchant: 'Gift' });
  await add({ amount: 10, currency: 'USD' }); // R 18 to the dollar in the tests
  await add({ amount: 77, date: day(-1) }); // forgotten yesterday: the bank knew
  assert.deepEqual(await balances(), { FNB: 12294.75 });

  await call('PATCH', `/receipts/${entry.id}`, { total: 145.5 });
  assert.deepEqual(await balances(), { FNB: 12194.75 });
  await call('DELETE', `/receipts/${entry.id}`);
  assert.deepEqual(await balances(), { FNB: 12340.25 });
});

test('saying the balance again puts it right and shows what was missed', async () => {
  const bank = await account({ name: 'Bank', balance: 1000 });
  await add({ amount: 100 });
  const { difference, accounts } = await call('PATCH', `/accounts/${bank.id}`, { balance: 850.5 });
  assert.deepEqual([difference, accounts[0].current, accounts[0].moved], [-49.5, 850.5, 0]);
  await add({ amount: 50.5 });
  assert.deepEqual(await balances(), { Bank: 800 });
  const { difference: none } = await call('PATCH', `/accounts/${bank.id}`, { balance: 800 });
  assert.equal(none, 0);
});

test('each way of paying has its own account', async () => {
  const cash = await account({ name: 'Wallet', kind: 'cash', balance: 300 });
  assert.equal(cash.isMain, true, 'the only one there is');
  const bank = await account({ name: 'Capitec', balance: 5000 });
  const card = await account({ name: 'Visa', kind: 'card', balance: -1500 });
  await account({ name: 'Savings', kind: 'savings', balance: 20000 });
  const { accounts, total } = await call('GET', '/accounts');
  assert.deepEqual(accounts.map(a => [a.name, a.isMain, a.payments]), [
    ['Capitec', true, []], ['Wallet', false, ['Cash']], ['Visa', false, ['Credit card']], ['Savings', false, []],
  ]);
  assert.equal(total, 23800);

  assert.equal((await add({ amount: 20, paymentMethod: 'Cash' })).accountId, cash.id);
  assert.equal((await add({ amount: 200, paymentMethod: 'Card' })).accountId, bank.id);
  assert.equal((await add({ amount: 400, paymentMethod: 'Credit card' })).accountId, card.id);
  assert.equal((await add({ amount: 100, paymentMethod: 'Voucher' })).accountId, null, 'a voucher is not money from the bank');
  assert.deepEqual(await balances(), { Capitec: 4800, Wallet: 280, Visa: -1900, Savings: 20000 });

  // Everything they tap goes on the credit card: "Card" moves there.
  await call('PATCH', `/accounts/${card.id}`, { payments: ['Credit card', 'Card'] });
  assert.equal((await add({ paymentMethod: 'Card' })).accountId, card.id);
  assert.deepEqual((await call('GET', '/me')).paymentMethods, ['Cash', 'Card', 'Online', 'EFT', 'Credit card']);
  await call('PATCH', `/accounts/${bank.id}`, { payments: ['Card'] });
  assert.deepEqual((await call('GET', '/accounts')).accounts.map(a => a.payments), [['Card'], ['Cash'], ['Credit card'], []]);
});

test('an entry follows its payment method, unless they chose the account', async () => {
  const bank = await account({ name: 'Bank', balance: 1000 });
  const cash = await account({ name: 'Cash', kind: 'cash', balance: 100 });
  const savings = await account({ name: 'Savings', kind: 'savings', balance: 5000 });
  const entry = await add({ amount: 50 });
  const change = async patch => (await call('PATCH', `/receipts/${entry.id}`, patch)).entry.accountId;
  assert.equal(await change({ paymentMethod: 'Cash' }), cash.id);
  assert.deepEqual(await balances(), { Bank: 1000, Cash: 50, Savings: 5000 });
  assert.equal(await change({ paymentMethod: 'EFT' }), bank.id);
  assert.equal(await change({ accountId: savings.id }), savings.id);
  assert.equal(await change({ paymentMethod: 'Online' }), savings.id, 'they chose it');
  assert.equal(await change({ note: 'x' }), savings.id);
  assert.equal(await change({ accountId: null }), null);
  assert.deepEqual(await balances(), { Bank: 1000, Cash: 100, Savings: 5000 });
  assert.equal((await add({ accountId: savings.id, paymentMethod: 'Cash' })).accountId, savings.id);
  assert.match(await refused('POST', '/receipts', { merchant: 'X', amount: 1, accountId: 'nope' }), /account was not found/);
  assert.equal((await call('GET', `/receipts?account=${savings.id}`)).total, 1);
});

test('moving money is not spending', async () => {
  const bank = await account({ name: 'Bank', balance: 5000 });
  const cash = await account({ name: 'Cash', kind: 'cash' });
  const card = await account({ name: 'Visa', kind: 'card', balance: -2000 });
  const { id } = await call('POST', '/transfers', { from: bank.id, to: cash.id, amount: 500, note: 'ATM' });
  await call('POST', '/transfers', { from: bank.id, to: card.id, amount: 2000 });
  await call('POST', '/transfers', { to: bank.id, amount: 100.5, date: day(0) }); // from outside
  await call('POST', '/transfers', { from: bank.id, to: cash.id, amount: 70, date: day(-3) }); // before the balance was said
  assert.deepEqual(await balances(), { Bank: 2600.5, Cash: 500, Visa: 0 });
  assert.equal((await call('GET', '/overview')).totals.spent, 0);
  const { transfers } = await call('GET', '/accounts');
  assert.deepEqual(transfers.map(t => [t.from, t.to, t.amount, t.date, t.note]), [
    [null, 'Bank', 100.5, day(0), null], ['Bank', 'Visa', 2000, day(0), null], ['Bank', 'Cash', 500, day(0), 'ATM'], ['Bank', 'Cash', 70, day(-3), null],
  ]);
  await call('DELETE', `/transfers/${id}`);
  assert.deepEqual(await balances(), { Bank: 3100.5, Cash: 0, Visa: 0 });

  for (const [body, text] of [[{ amount: 5 }, /which account/], [{ from: bank.id, to: bank.id, amount: 5 }, /two different/], [{ from: bank.id, to: 'x', amount: 5 }, /not found/],
    [{ from: bank.id, to: cash.id, amount: -5 }, /how much/], [{ from: bank.id, to: cash.id, amount: 'x' }, /valid amount/], [{ from: bank.id, to: cash.id, amount: 5, date: '2026-02-30' }, /valid date/]]) {
    assert.match(await refused('POST', '/transfers', body), text);
  }
});

test('accounts are checked, and deleting one leaves its entries', async () => {
  const bank = await account({ name: 'Bank', balance: 1000 });
  const other = await account({ name: 'Second bank', balance: 10 });
  const cash = await account({ name: 'Cash', kind: 'cash', balance: 50 });
  assert.deepEqual([bank.isMain, other.isMain], [true, false]);
  assert.match(await refused('POST', '/accounts', { name: 'BANK' }), /already have/);
  assert.match(await refused('POST', '/accounts', { name: 'X', kind: 'crypto' }), /what kind/);
  assert.match(await refused('POST', '/accounts', { name: 'X', balance: 'much' }), /valid amount/);
  assert.match(await refused('PATCH', `/accounts/${bank.id}`, { name: ' ' }), /a name/);
  assert.match(await refused('PATCH', '/accounts/nope', { balance: 5 }), /not found/);
  const stranger = await app.user();
  assert.match(await refused('PATCH', `/accounts/${bank.id}`, { balance: 5 }, stranger), /not found/);
  assert.match(await refused('DELETE', `/accounts/${bank.id}`, undefined, stranger), /not found/);
  assert.match(await refused('POST', '/transfers', { from: bank.id, amount: 5 }, stranger), /not found/);

  await call('PATCH', `/accounts/${other.id}`, { isMain: true });
  assert.deepEqual((await call('GET', '/me')).accounts.map(a => [a.name, a.isMain]), [['Second bank', true], ['Bank', false], ['Cash', false]]);
  const entry = await add({ amount: 5 });
  assert.equal(entry.accountId, other.id);
  await call('POST', '/transfers', { from: other.id, to: cash.id, amount: 1 });
  await call('POST', '/transfers', { from: other.id, amount: 1 });
  const { accounts, transfers } = await call('DELETE', `/accounts/${other.id}`);
  assert.deepEqual(accounts.map(a => [a.name, a.isMain, a.current]), [['Bank', true, 1000], ['Cash', false, 51]]);
  assert.deepEqual(transfers.map(t => [t.from, t.to]), [[null, 'Cash']]);
  assert.equal((await call('GET', `/receipts/${entry.id}`)).accountId, null);
});

test('a divided slip leaves the account as it was', async () => {
  const bank = await account({ name: 'Bank', balance: 1000 });
  const savings = await account({ name: 'Savings', kind: 'savings' });
  const entry = await add({ amount: 850, category: 'groceries' });
  const { parts: [gift] } = await call('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 200, category: 'gifts' }] });
  assert.equal(gift.accountId, bank.id);
  assert.deepEqual(await balances(), { Bank: 150, Savings: 0 });
  await call('PATCH', `/receipts/${gift.id}`, { accountId: savings.id }); // paid from there: the whole slip was
  assert.deepEqual(await balances(), { Bank: 1000, Savings: -850 });
  await call('DELETE', `/receipts/${gift.id}/parts`);
  assert.deepEqual(await balances(), { Bank: 1000, Savings: -850 });
});

test('slips and bills go through the right account too', async () => {
  const bank = await account({ name: 'Bank', balance: 1000 });
  const cash = await account({ name: 'Cash', kind: 'cash', balance: 100 });
  await app.photo(user, slip({ date: day(0), total: 50, payment_method: 'Cash', items: [] }));
  const bill = await call('POST', '/bills', { merchant: 'Netflix', amount: 199, category: 'subscriptions', nextDue: day(0) });
  await call('POST', `/bills/${bill.id}/pay`, {});
  assert.deepEqual(await balances(), { Bank: 801, Cash: 50 });
  assert.equal((await call('GET', `/receipts?account=${cash.id}`)).entries[0].merchant, 'Checkers');
  assert.equal(bank.isMain, true);
});

test('money that is paid back comes into the main account', async () => {
  await call('POST', '/debts', { person: 'Sam', amount: 200 });
  const { transfer } = await call('POST', '/debts/settle', { person: 'Sam', amount: 50 });
  assert.equal(transfer, undefined, 'nothing to keep track of yet');
  await account({ name: 'Bank', balance: 1000 });
  assert.deepEqual((await call('POST', '/debts/settle', { person: 'Sam' })).transfer.note, 'Sam paid back');
  await call('POST', '/debts', { person: 'James', amount: -300 });
  await call('POST', '/debts/settle', { person: 'James', amount: 100 });
  assert.deepEqual(await balances(), { Bank: 1050 });

  // Lending is only money that moved when they say so; "Sam owes me for lunch" is not.
  await call('POST', '/debts', { person: 'Lerato', amount: 400, moved: true });
  assert.deepEqual(await balances(), { Bank: 650 });
  await call('POST', '/debts', { person: 'Lerato', amount: 80 });
  assert.deepEqual(await balances(), { Bank: 650 });
  await call('POST', '/debts/settle', { person: 'Lerato' });
  assert.deepEqual(await balances(), { Bank: 1130 });
});

test('a bank statement: withdrawals and transfers move money, the rest is spent or received', async () => {
  const bank = await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Cash', kind: 'cash' });
  const savings = await account({ name: 'Holiday savings', kind: 'savings' });
  await account({ name: 'Visa', kind: 'card', balance: -3000 });
  await call('POST', '/transfers', { from: bank.id, to: savings.id, amount: 400 });
  const csv = ['Date,Amount,Description',
    `${day(0)},-500.00,ATM CASH WITHDRAWAL SANDTON`, `${day(0)},-9.50,CASH WITHDRAWAL FEE`, `${day(0)},-2000.00,PAYMENT TO CREDIT CARD`,
    `${day(0)},-400.00,TRANSFER TO SAVINGS`, `${day(0)},250.00,CASH DEPOSIT`, `${day(0)},-120.00,POS PURCHASE CHECKERS`, `${day(0)},900.00,J DLAMINI`].join('\n');
  const preview = await call('POST', '/import/preview', Buffer.from(csv));
  assert.deepEqual(preview.rows.map(r => [r.amount, r.moveName || null, r.include]), [
    [500, 'Cash', true], [9.5, null, true], [2000, 'Visa', true], [400, 'Holiday savings', false], [250, 'Cash', true], [120, null, true], [900, null, true],
  ]);
  assert.deepEqual([preview.spent, preview.received, preview.duplicates], [129.5, 900, 1]);
  const { count, moved, batchId } = await call('POST', '/import/commit', { rows: preview.rows.filter(r => r.include) });
  assert.deepEqual([count, moved], [3, 3]);
  assert.deepEqual(await balances(), { Cheque: 10000 - 400 - 500 - 9.5 - 2000 + 250 - 120 + 900, Cash: 250, 'Holiday savings': 400, Visa: -1000 });
  assert.equal((await call('GET', '/overview')).totals.spent, 129.5);

  // The statement of the savings account has the same transfer, from the other side.
  const other = `Date,Amount,Description\n${day(0)},400.00,TRANSFER FROM CHEQUE\n${day(0)},12.00,INTEREST`;
  const second = await call('POST', `/import/preview?account=${savings.id}`, Buffer.from(other));
  assert.deepEqual(second.rows.map(r => [r.amount, r.moveName || null, r.include]), [[400, 'Cheque', false], [12, null, true]]);
  await call('POST', '/import/commit', { rows: second.rows.filter(r => r.include), accountId: savings.id });
  assert.equal((await balances())['Holiday savings'], 412);

  assert.deepEqual(await call('DELETE', `/batches/${batchId}`), { removed: 3, moved: 3 });
  assert.deepEqual(await balances(), { Cheque: 9600, Cash: 0, 'Holiday savings': 412, Visa: -3000 });
});

test('a move on a statement is a move, whatever else cost the same', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Savings', kind: 'savings' });
  await add({ merchant: 'School fees', amount: 2000 });
  const { rows } = await call('POST', '/import/preview', Buffer.from(`Date,Amount,Description\n${day(0)},-2000.00,TRANSFER TO SAVINGS`));
  assert.deepEqual(rows.map(r => [r.moveName, r.include, r.duplicateOf]), [['Savings', true, undefined]]);
});

test('chat: a statement says what only moves, and undo takes that back too', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Savings', kind: 'savings' });
  const send = lines => app.receive(user, { type: 'document', document: { id: app.file(Buffer.from(`Date,Amount,Description\n${lines.join('\n')}\n`), 'text/csv'), filename: 's.csv', mime_type: 'text/csv' } });
  const [preview] = await send([`${day(0)},-120.00,POS PURCHASE CHECKERS`, `${day(0)},-400.00,TRANSFER TO SAVINGS`]);
  assert.match(preview.text, /🔁 to Savings: R 400\.00[^]*🔁 1 of these moves between your own accounts/);
  assert.match((await app.say(user, 'yes'))[0].text, /Saved 1 transaction and 1 transfer between your accounts/);
  assert.deepEqual(await balances(), { Cheque: 9480, Savings: 400 });
  assert.match((await app.say(user, 'undo'))[0].text, /Removed 1 entry, R 120\.00 in total, and 1 transfer between your accounts/);
  assert.deepEqual(await balances(), { Cheque: 10000, Savings: 0 });
  await send([`${day(0)},-400.00,TRANSFER TO SAVINGS`]);
  assert.match((await app.say(user, 'yes'))[0].text, /✅ Saved 1 transfer between your accounts/);
  assert.match((await app.say(user, 'undo'))[0].text, /Removed 1 transfer between your accounts\./);
});

test('without accounts a statement is read as before', async () => {
  const csv = `Date,Amount,Description\n${day(0)},-500.00,ATM CASH WITHDRAWAL\n${day(0)},-400.00,TRANSFER TO SAVINGS`;
  const { rows } = await call('POST', '/import/preview', Buffer.from(csv));
  assert.deepEqual(rows.map(r => [r.moveWith, r.include]), [[undefined, true], [undefined, false]]);
});

test('accounts stay private in a household, and are part of what someone takes along', async () => {
  const partner = await app.user({ name: 'Alex' });
  const { household } = await call('POST', '/household', { name: 'Home' });
  await call('POST', '/household/join', { code: household.inviteCode }, partner);
  const bank = await account({ name: 'Bank', balance: 1000 });
  const entry = await add({ amount: 100 });
  const seen = await call('GET', `/receipts/${entry.id}`, undefined, partner);
  assert.equal('accountId' in seen, false);
  assert.equal((await call('GET', '/accounts', undefined, partner)).accounts.length, 0);
  assert.equal((await call('GET', `/receipts?account=${bank.id}`, undefined, partner)).total, 0);
  await refused('POST', '/receipts', { merchant: 'X', amount: 1, accountId: bank.id }, partner);

  await call('POST', '/transfers', { from: bank.id, amount: 10 });
  const mine = await call('GET', '/me/data');
  assert.deepEqual([mine.accounts.length, mine.transfers.length], [1, 1]);
  await call('DELETE', '/me', { confirm: 'delete' });
  assert.deepEqual([await app.prisma.account.count(), await app.prisma.transfer.count()], [0, 0]);
});

test('another main currency converts balances and transfers', async () => {
  const bank = await account({ name: 'Bank', balance: 1800 });
  await account({ name: 'Car', kind: 'loan', balance: -18000, monthly: 900, interest: 12 });
  await call('POST', '/transfers', { from: bank.id, amount: 180 });
  await add({ amount: 90 });
  await call('PATCH', '/me', { currency: 'USD' });
  assert.deepEqual(await balances(), { Bank: 85, Car: -1000 });
  const car = (await call('GET', '/accounts')).accounts.find(a => a.name === 'Car');
  assert.deepEqual([car.monthly, car.interest], [50, 12]);
});

// ── Without a database ───────────────────────────────────────────────────────

test('when a debt is paid off', () => {
  const on = (owed, interest, monthly) => payOff({ current: -owed, interest, monthly }, '2027-01-15');
  assert.deepEqual(on(1000, null, 100), { months: 10, on: '2027-11-15', interest: 0 });
  assert.deepEqual(on(1050, 0, 100), { months: 11, on: '2027-12-15', interest: 0 });
  // 100,000 at 12% with 5,000 a month: n = -ln(1 - 0.01 × 20) / ln(1.01) = 22.4 months.
  const loan = on(100_000, 12, 5000);
  assert.deepEqual([loan.months, loan.on], [23, '2028-12-15']);
  assert.ok(Math.abs(loan.interest - 12_100) < 100, `${loan.interest}`);
  assert.deepEqual(on(100_000, 12, 1000), { never: true, atLeast: 1000 });
  assert.equal(on(100, 12, null), null);
  assert.equal(payOff({ current: 50, monthly: 10 }, '2027-01-15'), null);
});

test('finding an account by what people call it', () => {
  const list = [
    { id: 1, name: 'FNB Cheque', kind: 'bank', payments: [], isMain: true }, { id: 2, name: 'Cash', kind: 'cash', payments: ['Cash'] },
    { id: 3, name: 'Emergency savings', kind: 'savings', payments: [] }, { id: 4, name: 'Capitec', kind: 'bank', payments: ['Capitec Pay'] }, { id: 5, name: 'Discovery Card', kind: 'card', payments: ['Credit card'] },
  ];
  for (const [name, id] of [['fnb', 1], ['FNB cheque', 1], ['cash', 2], ['savings', 3], ['emergency', 3], ['capitec', 4], ['credit card', 5], ['bank', undefined], ['', undefined], ['loan', undefined]]) {
    assert.equal(findAccount(list, name)?.id, id, name);
  }
  for (const [payment, id] of [['Cash', 2], ['Capitec Pay', 4], ['Credit card', 5], ['EFT', 1], [null, 1], ['Voucher', undefined]]) {
    assert.equal(accountFor(list, payment)?.id, id, String(payment));
  }
  assert.equal(accountFor(list.filter(a => a.kind !== 'cash'), 'Cash'), null, 'cash does not come out of the bank');
});
