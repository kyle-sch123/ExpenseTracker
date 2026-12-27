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

test('chat: a deposit for something is paid, and money that goes to an account of theirs only moves', async () => {
  const talk = (...lines) => app.talk(user, lines);
  await talk(
    ['balance 12000'], ['balance cash 800', '*Cash*: R 800.00'],
    ['deposit 5000 for the hall', '✅ *Deposit for the Hall*: *R 5,000.00*', '*Bank account*: R 7,000.00'], ['deposit 100 hall', '✅'],
    ['deposited 300', '*R 300.00* from Cash to Bank account', '*Cash*: R 500.00', '*Bank account*: R 7,200.00'], ['banked 100 cash', '*R 100.00* from Cash to Bank account'],
    ['put 50 in the bank', '*R 50.00*', 'to Bank account'], ['paid 400 into my savings account', '*R 400.00* from Bank account to Savings', 'Moving money is not spending it'],
  );
  const bought = await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } });
  assert.deepEqual(bought.map(e => e.total), [5000, 100], 'only the deposits for the hall are spent');
  // Somebody else's account, and what they owe at a shop, are no accounts of theirs.
  await talk(['paid 507 into the school account', '✅', '*R 507.00*'], ['paid 508 into my truworths account', 'Truworths', '*R 508.00*'], ['paid my edgars account 250', 'Edgars', '*R 250.00*']);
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

  const { kept, ...gone } = await call('DELETE', `/batches/${batchId}`);
  assert.deepEqual(gone, { removed: 3, moved: 3 });
  assert.deepEqual(await balances(), { Cheque: 9600, Cash: 0, 'Holiday savings': 412, Visa: -3000 });
});

test('a move on a statement is a move, whatever else cost the same', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Savings', kind: 'savings' });
  await add({ merchant: 'School fees', amount: 2000 });
  const { rows } = await call('POST', '/import/preview', Buffer.from(`Date,Amount,Description\n${day(0)},-2000.00,TRANSFER TO SAVINGS`));
  assert.deepEqual(rows.map(r => [r.moveName, r.include, r.duplicateOf]), [['Savings', true, undefined]]);
});

// ── A statement after it was already told in the chat ────────────────────────

const statement = (...lines) => Buffer.from(['Date,Amount,Description', ...lines.map(([amount, text, offset = 0]) => `${day(offset)},${amount.toFixed(2)},${text}`)].join('\n'));
const preview = async (lines, query = '') => (await call('POST', `/import/preview${query}`, statement(...lines))).rows;
const commit = async (rows, body = {}) => call('POST', '/import/commit', { rows: rows.filter(r => r.include), ...body });
const told = async (...texts) => { for (const text of texts) await app.say(user, text); };

test('a statement does not count again what was told in the chat', async () => {
  await told('balance 10000', 'balance credit card 5000', 'paid credit card 3000', 'withdrew 500', 'moved 400 to savings', 'lent Sam 200', 'doctor 800 claim from Discovery', 'Discovery paid', 'lent Jo 90', 'borrowed 1000 from Themba');
  const before = await balances();
  const rows = await preview([
    [-3000, 'CREDIT CARD PAYMENT'], [-500, 'ATM WITHDRAWAL SANDTON'], [-400, 'TRANSFER TO SAVINGS'], [-200, 'PAYSHAP SAM NKOSI'],
    [-800, 'DR VISIT'], [800, 'DISCOVERY HEALTH CLAIM'], [-90, 'J MOLEFE'], [1000, 'T DUBE PAYSHAP'], [-90, 'CHECKERS SANDTON'],
  ]);
  assert.deepEqual(rows.map(r => [r.description.split(' ')[0], r.include, r.duplicateOf?.sure]), [
    ['CREDIT', false, true], ['ATM', false, true], ['TRANSFER', false, true], ['PAYSHAP', false, true], ['DR', false, false], ['DISCOVERY', false, true],
    ['J', false, false], ['T', false, false], // a person can have another name at the bank, so this is a question
    ['CHECKERS', true, undefined], // a shop is no person
  ]);
  await commit(rows);
  assert.deepEqual(await balances(), { ...before, 'Bank account': before['Bank account'] - 90 });
});

test('without accounts, what was paid back is known too', async () => {
  await told('doctor 800 claim from Discovery', 'Discovery paid 300', 'Discovery paid', 'i owe Sam 250', 'paid Sam back');
  const rows = await preview([[300, 'DISCOVERY HEALTH CLAIM'], [500, 'DISCOVERY HEALTH CLAIM'], [-250, 'PAYMENT SAM'], [500, 'SALARY PART']]);
  assert.deepEqual(rows.map(r => r.include), [false, false, false, true]);
});

test('one transfer on two lines is one of them', async () => {
  await told('balance 10000', 'withdrew 500');
  const rows = await preview([[-500, 'ATM WITHDRAWAL'], [-500, 'ATM WITHDRAWAL', -1], [-500, 'ATM WITHDRAWAL', -9]]);
  assert.deepEqual(rows.map(r => r.include).sort(), [false, true, true]);
});

test('the instalment of a loan is spent, in the chat and on a statement', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Car loan', kind: 'loan', balance: -100000 });
  await call('POST', '/bills', { merchant: 'Car loan', amount: 3500, nextDue: day(0), category: 'transport' });
  const rows = await preview([[-3500, 'WESBANK CAR LOAN DEBIT ORDER']]);
  assert.deepEqual(rows.map(r => [r.merchant, r.category, r.moveWith, r.include]), [['Car loan', 'transport', undefined, true]]);
  const { batchId, bills } = await commit(rows);
  assert.deepEqual([bills, await balances()], [['Car loan'], { Cheque: 6500, 'Car loan': -96500 }]);
  const [bill] = (await call('GET', '/bills')).bills;
  assert.equal(bill.lastPaidAt, day(0));
  assert.equal((await call('GET', '/overview')).totals.spent, 3500);

  // Undoing the import, or deleting the entry, puts all of it back. Another name for it does not.
  await call('DELETE', `/batches/${batchId}`);
  assert.deepEqual([await balances(), (await call('GET', '/bills')).bills[0].nextDue], [{ Cheque: 10000, 'Car loan': -100000 }, day(0)]);
  const { entry } = await call('POST', `/bills/${bill.id}/pay`, {});
  assert.deepEqual(await balances(), { Cheque: 6500, 'Car loan': -96500 });
  await call('PATCH', `/receipts/${entry.id}`, { merchant: 'WesBank' });
  assert.deepEqual(await balances(), { Cheque: 6500, 'Car loan': -96500 });
  await call('DELETE', `/receipts/${entry.id}`);
  assert.deepEqual(await balances(), { Cheque: 10000, 'Car loan': -100000 });
});

test('a loan that is not a bill is paid off by moving money', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Car loan', kind: 'loan', balance: -100000 });
  const rows = await preview([[-3500, 'WESBANK CAR LOAN DEBIT ORDER']]);
  assert.equal(rows[0].moveName, 'Car loan');
  await commit(rows);
  assert.deepEqual([await balances(), (await call('GET', '/overview')).totals.spent], [{ Cheque: 6500, 'Car loan': -96500 }, 0]);
});

test('paying the credit card settles its bill, also on a statement', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Credit card', kind: 'card', balance: -5000 });
  await call('POST', '/bills', { merchant: 'Credit card', amount: 3000, nextDue: day(2) });
  const { batchId, moved, bills } = await commit(await preview([[-1000, 'PAYMENT TO CREDIT CARD']]));
  const bill = async () => { const [{ paidSoFar, toPay, nextDue }] = (await call('GET', '/bills')).bills; return [paidSoFar, toPay, nextDue]; };
  assert.deepEqual([moved, bills, await bill()], [1, ['Credit card'], [1000, 2000, day(2)]]);
  await call('DELETE', `/batches/${batchId}`);
  assert.deepEqual(await bill(), [0, 3000, day(2)]);
});

test('a card that is also a bill is not taken off the money that is left twice', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  await account({ name: 'Credit card', kind: 'card', balance: -3000 });
  await add({ type: 'income', amount: 30000, merchant: 'Salary' });
  await add({ amount: 1200, paymentMethod: 'Credit card' });
  const { left, forecast } = await call('GET', '/overview');
  await call('POST', '/bills', { merchant: 'Credit card', amount: 3000, nextDue: day(0) });
  const after = await call('GET', '/overview');
  assert.deepEqual([after.left.left, after.left.comingBills, after.forecast?.total], [left.left, 0, forecast?.total]);
  await call('POST', '/bills', { merchant: 'Rent', amount: 100, nextDue: day(0) });
  assert.equal((await call('GET', '/overview')).left.comingBills, 100);
});

test('paying the bill of a card in the dashboard moves money, and is no spending', async () => {
  await account({ name: 'Cheque', balance: 10000 });
  const card = await account({ name: 'FNB credit card', kind: 'card', balance: -5000 });
  assert.ok(!('isOnlyCard' in card), 'only for the app itself');
  const { id } = await call('POST', '/bills', { merchant: 'Credit card', amount: 2000, nextDue: day(0) });
  // So close to all of it that it would be another price, if they had not said that it is a part.
  const part = await call('POST', `/bills/${id}/pay`, { amount: 1900, isPart: true });
  assert.deepEqual([part.entry, part.transfer.from, part.transfer.to, part.transfer.amount, part.bill.toPay], [undefined, 'Cheque', 'FNB credit card', 1900, 100]);
  for (const amount of [0, -5, 'abc']) await refused('POST', `/bills/${id}/pay`, { amount });
  await call('POST', `/bills/${id}/pay`, {}); // the rest
  assert.deepEqual([await balances(), (await call('GET', '/overview')).totals.spent], [{ Cheque: 8000, 'FNB credit card': -3000 }, 0]);
  assert.equal((await call('GET', '/bills')).bills[0].lastPaidAt, day(0));
  const { transfers } = await call('GET', '/accounts');
  await call('DELETE', `/transfers/${transfers[0].id}`);
  const [bill] = (await call('GET', '/bills')).bills;
  assert.deepEqual([bill.paidSoFar, bill.toPay, bill.nextDue, await balances()], [1900, 100, day(0), { Cheque: 8100, 'FNB credit card': -3100 }]);

  // With two cards nobody can tell which one "Credit card" is, so that bill is spending, as it is without any card.
  await account({ name: 'Absa credit card', kind: 'card', balance: -100 });
  assert.equal((await call('POST', `/bills/${id}/pay`, {})).entry.merchant, 'Credit card');
});

test('what is coming up has the credit card in it, but not as a bill', async () => {
  const card = await account({ kind: 'card', balance: -500, dueDay: Number(day(5).slice(8)) });
  await call('POST', '/bills', { merchant: 'Netflix', amount: 199, nextDue: day(9) });
  const { upcoming, perMonth, bills } = await call('GET', '/bills');
  assert.deepEqual(upcoming.filter(u => u.date < day(20)).map(u => [u.merchant, u.type, u.date, u.amount]), [['Credit card', 'card', day(5), 500], ['Netflix', 'expense', day(9), 199]]);
  assert.equal(perMonth, 199);
  const overview = await call('GET', '/overview');
  assert.deepEqual(overview.upcoming.slice(0, 2).map(u => u.id), [card.id, bills[0].id]);
  assert.ok(overview.left.comingBills <= 199, 'what was bought with the card is counted already');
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
  assert.match((await app.say(user, 'undo undo'))[0].text, /Back again\*: 1 entry, R 120\.00 in total[^]*🔁 1 transfer between your accounts/);
  assert.deepEqual(await balances(), { Cheque: 9480, Savings: 400 });
  assert.match((await app.say(user, 'undo'))[0].text, /Removed 1 entry, R 120\.00 in total, and 1 transfer/);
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

// ── Credit cards ─────────────────────────────────────────────────────────────

// The statement of a card depends on the day, so these run on fixed days.
const { withCards } = await import('../src/services/accounts.js');
const { fromYmd } = await import('../src/utils/dates.js');
const theCard = async (fields = {}) => {
  const card = await app.prisma.account.create({ data: {
    userId: user.id, name: 'Credit card', kind: 'card', payments: ['Credit card'], balance: -3000, balanceAt: new Date('2026-12-05T10:00:00Z'), balanceDay: fromYmd('2026-12-05'), statementDay: 15, dueDay: 10, creditLimit: 20000, ...fields,
  } });
  const move = (amount, date) => app.prisma.transfer.create({ data: { userId: user.id, ...(amount > 0 ? { toId: card.id } : { fromId: card.id }), amount: Math.abs(amount), date: fromYmd(date) } });
  const buy = (amount, date) => app.prisma.receipt.create({ data: { userId: user.id, accountId: card.id, merchant: 'Takealot', category: 'shopping', total: amount, homeTotal: amount, date: fromYmd(date) } });
  const { listAccounts } = await import('../src/services/accounts.js');
  const on = async today => (await withCards(await listAccounts(user), today))[0];
  return { card, move, buy, on };
};

test('a card says what to pay by when, and keeps the next statement apart', async () => {
  const { move, buy, on } = await theCard();
  await buy(500, '2026-12-15'); // on the day it closes: still on this statement
  await buy(250, '2026-12-16');
  let { statement, free } = await on('2026-12-20');
  assert.deepEqual(statement, { closedOn: '2026-12-15', nextOn: '2027-01-15', dueOn: '2027-01-10', owed: 3500, paid: 0, left: 3500, since: 250, isLate: false });
  assert.equal(free, 16250);

  await move(2000, '2026-12-22');
  ({ statement, free } = await on('2027-01-05'));
  assert.deepEqual([statement.owed, statement.paid, statement.left, free], [3500, 2000, 1500, 18250]);
  assert.equal((await on('2027-01-11')).statement.isLate, true);
  await move(1500, '2027-01-08');
  ({ statement } = await on('2027-01-11'));
  assert.deepEqual([statement.left, statement.isLate, statement.nextOn], [0, false, '2027-01-15']);
  // The next one closes: only what was bought after the last one.
  ({ statement } = await on('2027-01-16'));
  assert.deepEqual([statement.closedOn, statement.dueOn, statement.owed, statement.left], ['2027-01-15', '2027-02-10', 250, 250]);
});

test('the days of a card may fall in one month, at its end, or be half known', async () => {
  const { card, on } = await theCard({ statementDay: 5, dueDay: 31 });
  assert.deepEqual([(await on('2026-12-05')).statement.closedOn, (await on('2026-12-06')).statement.closedOn], ['2026-11-05', '2026-12-05'], 'closed once the day is over');
  assert.equal((await on('2027-02-10')).statement.dueOn, '2027-02-28');
  const change = data => app.prisma.account.update({ where: { id: card.id }, data });
  await change({ statementDay: null });
  assert.deepEqual((await on('2026-12-20')).statement, { closedOn: null, nextOn: null, dueOn: '2026-12-31', owed: 3000, paid: 0, left: 3000, since: 0, isLate: false });
  await change({ dueDay: null });
  assert.equal((await on('2026-12-20')).statement, null);
  await change({ statementDay: 1, dueDay: 4 });
  const { left, isLate } = (await on('2026-12-20')).statement;
  assert.deepEqual([left, isLate], [0, false], 'the balance came after the due date, so nothing is known to be late');
});

test('a card in credit has nothing to pay, and a full one is over its limit', async () => {
  const { card, buy, on } = await theCard({ balance: 200 });
  assert.deepEqual([(await on('2026-12-20')).statement.owed, (await on('2026-12-20')).free], [0, 20200]);
  await buy(20500, '2026-12-10');
  assert.deepEqual([(await on('2026-12-20')).statement.owed, (await on('2026-12-20')).free], [20300, -300]);
  await app.prisma.account.update({ where: { id: card.id }, data: { creditLimit: null } });
  assert.equal((await on('2026-12-20')).free, null);
});

test('the limit and the days of a card are checked, and only a card has them', async () => {
  const card = await account({ kind: 'card', balance: -500, creditLimit: 20000, statementDay: 15, dueDay: 10 });
  assert.deepEqual([card.isMain, card.creditLimit, card.statementDay, card.dueDay, card.free], [false, 20000, 15, 10, 19500]);
  assert.equal(card.statement.left, 500);
  assert.match(await refused('PATCH', `/accounts/${card.id}`, { dueDay: 32 }), /1 to 31/);
  assert.match(await refused('PATCH', `/accounts/${card.id}`, { statementDay: 2.5 }), /1 to 31/);
  assert.match(await refused('PATCH', `/accounts/${card.id}`, { creditLimit: -1 }), /limit/);
  const [same] = (await call('PATCH', `/accounts/${card.id}`, { dueDay: '', creditLimit: '' })).accounts;
  assert.deepEqual([same.creditLimit, same.statementDay, same.dueDay], [null, 15, null]);
  const [bank] = (await call('PATCH', `/accounts/${card.id}`, { kind: 'bank' })).accounts;
  assert.deepEqual([bank.statementDay, 'statement' in bank], [null, false]);
});

test('a card alone does not take every payment', async () => {
  const card = await account({ kind: 'card', balance: -500 });
  assert.equal((await add({ amount: 45 })).accountId, null);
  assert.equal((await add({ amount: 45, paymentMethod: 'Credit card' })).accountId, card.id);
});

const say = async text => (await app.say(user, text)).map(m => m.text).join('\n');
const cards = async () => (await app.prisma.account.findMany({ where: { kind: 'card' }, orderBy: { createdAt: 'asc' } })).map(a => [a.name, a.balance, a.creditLimit, a.statementDay, a.dueDay]);

test('chat: a card is set up in a few words, in any order', async () => {
  assert.match(await say('credit card limit 20000'), /how much do you owe on your credit card right now/);
  assert.match(await say('credit card due on the 10th'), /how much do you owe/, 'the limit is remembered');
  assert.match(await say('3500'), /R 3,500\.00 owed\n   Pay \*R 3,500\.00\* by [^]*\*R 16,500\.00\* of R 20,000\.00 left to use[^]*three days before/);
  assert.deepEqual(await cards(), [['Credit card', -3500, 20000, null, 10]]);
  await say('my credit card closes on the 15th and is due on the 5th');
  assert.deepEqual(await cards(), [['Credit card', -3500, 20000, 15, 5]]);
  assert.match(await say('undo'), /Back as it was/);
  assert.deepEqual(await cards(), [['Credit card', -3500, 20000, null, 10]]);
  assert.equal(await app.prisma.receipt.count(), 0);
});

// [message, limit, statement day, due day]
const SETTINGS = [
  ['credit card limit R25k, statement 25th, due last day of the month', 25000, 25, 31],
  ['my credit card limit is now R 30 000', 30000, null, null],
  ['credit card limit increased from 20000 to 15000', 15000, null, null],
  ['credit card 5000 limit', 5000, null, null],
  ['credit limit 12000', 12000, null, null],
  ['kredietkaart limiet 8000', 8000, null, null],
  ['credit card statement date is the 1st', null, 1, null],
  ['my credit card statement comes out on the 20th of every month', null, 20, null],
  ['due date for my credit card is the 7th', null, null, 7],
  ['pay my credit card by the 7th', null, null, 7],
  ['my cc must be paid on the 7th', null, null, 7],
  ['remind me to pay my credit card on the 7th', null, null, 7],
];
for (const [message, ...expected] of SETTINGS) {
  test(`chat: sets up a card: "${message}"`, async () => {
    await account({ kind: 'card', balance: -500 });
    await say(message);
    assert.deepEqual((await cards())[0].slice(2), expected);
    assert.equal(await app.prisma.receipt.count() + await app.prisma.recurring.count(), 0);
  });
}

test('chat: what is bought or paid on a card is no setting', async () => {
  await account({ kind: 'card', balance: -500 });
  for (const message of ['credit card limit increase fee 200', 'credit card interest 250', 'credit card fee 57', 'takealot 500 credit card', 'due credit card lunch 90']) await say(message);
  assert.deepEqual((await cards())[0].slice(2), [null, null, null]);
  assert.equal(await app.prisma.receipt.count(), 5);
});

test('chat: when is it due, how much is left, and paying it', async () => {
  await account({ name: 'Bank', kind: 'bank', balance: 9000 });
  assert.match(await say('when is my credit card due?'), /don't know your credit card yet[^]*balance credit card 3500/);
  await account({ kind: 'card', balance: -3500 });
  assert.match(await say('when is my credit card due?'), /By when must you pay it\?/);
  await say('credit card due on the 10th');
  for (const question of ['when is my credit card due?', 'how much must I pay on my credit card', 'credit card', 'credit card due date', 'how much credit do i have left?', 'accounts', 'bills', 'what must i pay this month']) {
    assert.match(await say(question), /Pay \*R 3,500\.00\* by/, question);
  }
  await say('coffee 45');
  assert.match(await say('paid credit card'), /Updated[^]*Coffee[^]*Credit card/, 'how the coffee was paid');
  assert.match(await say('paid 2000 on my credit card'), /from Bank to Credit card[^]*Pay \*R 1,545\.00\* by/);
  assert.match(await say('paid my credit card'), /\*R 1,545\.00\* from Bank to Credit card/);
  assert.match(await say('paid my credit card'), /nothing to pay on it now/);
  assert.deepEqual(await balances(), { Bank: 5455, 'Credit card': 0 });
  assert.equal(await app.prisma.receipt.count(), 1);
});

test('chat: a statement with an amount may be owed or paid, so it asks', async () => {
  await account({ kind: 'card', balance: -500 });
  const [asked] = await app.say(user, 'credit card statement 3500');
  assert.match(asked.text, /Is R 3,500\.00 what you still owe on \*Credit card\*, or is that what you paid\?/);
  await app.tap(user, asked.buttons[0].id);
  assert.deepEqual(await balances(), { 'Credit card': -3500 });
  assert.match((await app.tap(user, asked.buttons[1].id))[0].text, /R 3,500\.00\* to Credit card/);
  assert.deepEqual(await balances(), { 'Credit card': 0 });
});

test('chat: two cards are told apart by name', async () => {
  await account({ name: 'FNB Aspire', kind: 'card', balance: -500 });
  await account({ name: 'Absa Gold', kind: 'card', balance: -900 });
  assert.match(await say('credit card limit 20000'), /Which one do you mean: \*FNB Aspire\* or \*Absa Gold\*\?/);
  await say('absa gold is due on the 3rd');
  await say('fnb aspire limit 7000');
  assert.deepEqual((await cards()).map(c => [c[0], c[2], c[4]]), [['FNB Aspire', 7000, null], ['Absa Gold', null, 3]]);
  assert.match(await say('credit cards'), /FNB Aspire[^]*Absa Gold/);
});

test('chat: a limit that is nearly used up is told', async () => {
  await account({ kind: 'card', balance: 0, creditLimit: 1000 });
  assert.doesNotMatch(await say('shoes 800 credit card'), /left to use/);
  assert.match(await say('lunch 120 credit card'), /\*R 80\.00\* of R 1,000\.00 left to use/);
  assert.match(await say('taxi 100 credit card'), /⚠️ \*R 20\.00\* over the limit/);
});

test('another main currency converts the limit too', async () => {
  await account({ kind: 'card', balance: -1800, creditLimit: 18000 });
  await call('PATCH', '/me', { currency: 'USD' });
  assert.deepEqual((await cards()).map(c => c.slice(1, 3)), [[-100, 1000]]);
});

test('chat: a balance without a name is the bank, and never the card, the loan or the savings they keep alone', async () => {
  const alone = async (first, expected) => {
    await app.reset(); user = await app.user();
    await app.talk(user, [[first], ['balance 12000', '🏦 *Bank account*: R 12,000.00', 'From now on what you log moves it']], { single: true });
    assert.deepEqual(await balances(), { 'Bank account': 12000, ...expected }, first);
    await app.talk(user, [['undo', 'Removed the account Bank account']]);
    assert.deepEqual(await balances(), expected, `undo after ${first}`);
  };
  await alone('balance credit card 3000', { 'Credit card': -3000 });
  await alone('balance home loan 900000', { 'Home loan': -900000 });
  await alone('balance savings 5000', { Savings: 5000 });

  // Cash they pay from may be meant, so it asks, and each button does one of the two.
  await app.reset(); user = await app.user();
  await app.talk(user, [
    ['balance cash 500'], ['i have 450', '💵 *Cash*: R 450.00'], ['overdrawn 200', '🏦 *Bank account*: -R 200.00'], ['undo'],
    ['balance 12000', 'what you have in *cash*, or what is in your bank?'], ['[In cash]', '💵 *Cash*: R 12,000.00', '*R 11,550.00 more*'],
    ['accounts', 'Send *balance cash 5000*'], ['undo', '💵 *Cash*: R 450.00'],
    ['balance 12000'], ['[In the bank]', '🏦 *Bank account*: R 12,000.00'], ['balance 11000', '🏦 *Bank account*: R 11,000.00', '*R 1,000.00 less*'],
  ], { single: true });
  assert.deepEqual(await balances(), { 'Bank account': 11000, Cash: 450 });
});
