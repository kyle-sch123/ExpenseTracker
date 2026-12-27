// The bank, card or savings that something was paid from, also when it is not kept here as an account. A bank that is named is
// where the money came from or went to, and never the shop, unless it is about its fees, a loan, insurance or the card itself.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');
const { parseQuickAdd } = await import('../src/bot/quickAdd.js');

const today = todayIn('Africa/Johannesburg');
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const talk = (...lines) => app.talk(user, lines);
const all = () => stored(app.prisma, today);

const FNB = { id: 'fnb', name: 'FNB', kind: 'bank' };
const CAPITEC = { id: 'capitec', name: 'Capitec', kind: 'bank' };
const MAIN = { id: 'main', name: 'Bank account', kind: 'bank' };
const SAVED = { id: 'saved', name: 'Savings', kind: 'savings' };
/** In short: "Coffee 45 Card <fnb> (FNB card)". An account in <> was meant, "no account" means that it is none of theirs. */
const read = (text, accounts = []) => (parseQuickAdd(text, { today, accounts }) || []).map(e => [
  e.type === 'income' && 'income', e.merchant, e.amount, e.paymentMethod, e.accountId ? `<${e.accountId}>` : e.accountId === null && 'no account', e.note && `(${e.note})`,
].filter(Boolean).join(' ')).join(' | ');

test('a bank says where the money came from', () => {
  for (const [text, wanted] of [
    ['coffee 45 from fnb', 'Coffee 45 (FNB)'], ['coffee 45 capitec', 'Coffee 45 (Capitec)'], ['petrol 600 absa card', 'Petrol 600 Card (Absa card)'],
    ['paid 450 with my nedbank card at checkers', 'Checkers 450 Card (Nedbank card)'], ['jeans 899 on my absa credit card', 'Jeans 899 Credit card (Absa credit card)'],
    ['coffee 45 with my fnb card ending 1234', 'Coffee 45 Card (FNB card)'], ['rent 8500 from my standard bank account', 'Rent 8500 (Standard Bank account)'],
    ['got petrol 600 from my fnb account', 'Petrol 600 (FNB account)'], ['coffee 45 paid with capitec pay', 'Coffee 45 Capitec Pay'],
    ['salary 25000 into my fnb account', 'income Salary 25000 (FNB account)'], ['salary 25000 into my savings account', 'income Salary 25000 no account (into savings)'],
  ]) assert.equal(read(text), wanted, text);
});

test('and is the shop when it is about the bank', () => {
  for (const [text, wanted] of [
    ['bank charges 86 from fnb', 'Fnb 86 (bank charges)'], ['absa fees 121', 'Absa Fees 121'], ['absa: fees 120', 'Absa Fees 120'], ['insurance 300 from absa', 'Absa 300'],
    ['new fnb card 150', 'New Fnb Card 150'], ['got 500 from capitec', 'income Capitec 500'], ['cashback 40 from fnb', 'income Fnb 40 (cashback)'],
    ['interest 34 from absa', 'income Absa 34 (interest)'], ['interest 400 on my home loan', 'Interest on my Home Loan 400'],
  ]) assert.equal(read(text), wanted, text);
  assert.equal(read('my capitec card ending 1234 is lost'), '');
});

test('of the accounts they keep it is the one that was meant', () => {
  for (const [text, accounts, wanted] of [
    ['coffee 45 capitec', [FNB, CAPITEC], 'Coffee 45 <capitec>'], ['coffee 45 absa', [FNB, CAPITEC], 'Coffee 45 no account (Absa)'], ['coffee 45 absa', [MAIN], 'Coffee 45 <main> (Absa)'],
    ['coffee 45 absa', [MAIN, SAVED], 'Coffee 45 <main> (Absa)'], ['shoes 700 from my absa savings account', [MAIN, SAVED], 'Shoes 700 <saved> (Absa savings account)'],
    ['coffee 45 from savings', [MAIN], 'Coffee 45 no account (from savings)'], ['coffee 45 from savings', [MAIN, SAVED], 'Coffee 45 <saved>'],
    ['interest 38 on my savings', [MAIN, SAVED], 'income Interest 38 <saved>'], ['interest 38 on my savings', [MAIN], 'income Interest 38 no account (into savings)'],
    ['bonus 5000 into savings', [MAIN], 'income Bonus 5000 no account (into savings)'],
  ]) assert.equal(read(text, accounts), wanted, `${text}, with ${accounts.map(a => a.name)}`);
});

test('a bank above a list is what all of it was paid from', () => {
  const list = 'Capitec:\n- bread 20\n- milk 35\nFNB:\n- petrol 600';
  assert.equal(read(list), 'Bread 20 (Capitec) | Milk 35 (Capitec) | Petrol 600 (FNB)');
  assert.equal(read(list, [FNB, CAPITEC]), 'Bread 20 <capitec> | Milk 35 <capitec> | Petrol 600 <fnb>');
  assert.equal(read('fnb card: lunch 95, coffee 45'), 'Lunch 95 Card (FNB card) | Coffee 45 Card (FNB card)');
  assert.equal(read('fnb: groceries 850'), 'Groceries 850 (FNB)');
  assert.equal(read('absa\nlunch 95\ncoffee 45', [FNB]), 'Lunch 95 no account (Absa) | Coffee 45 no account (Absa)');
});

test('the answer says how to follow what is not kept here yet', async () => {
  await talk(
    ['coffee 45 from capitec', '*Coffee*: *R 45.00*', '📝 Capitec'],
    ['fnb balance 5000', '*FNB*: R 5,000.00'], ['coffee 46 from fnb', '*FNB*: R 4,954.00'],
    ['coffee 47 from capitec', '📝 Capitec', 'To follow your Capitec account too, send *balance capitec 5000*'],
    ['coffee 48 from savings', '📝 from savings', 'did not come out of your bank account', '*balance savings 5000*'],
    ['salary 25000 into my savings', '📝 into savings', 'did not go into your bank account', '*balance savings 5000*'],
    ['balance', '*FNB*: R 4,954.00'],
    ['groceries 850 and petrol 600 from savings', '2 saved: R 1,450.00'],
  );
});

test('how it was paid can be said afterwards, and another bank takes its place', async () => {
  await talk(
    ['fnb balance 5000'], ['balance capitec 2000'],
    ['petrol 610 absa card', '📝 Absa card', 'balance absa 5000'], ['from capitec', '*Petrol*: *R 610.00*', '*Capitec*: R 1,390.00'],
    ['undo', 'Changed back', '📝 Absa card'], ['paid cash', '*Petrol*: *R 610.00*', 'Cash'],
    ['lunch 80', '*FNB*: R 4,920.00'], ['with my capitec card', '*Lunch*: *R 80.00*', '*Capitec*: R 1,920.00'],
    ['bread 20 fnb', '*Bread*'], ['from savings', '📝 from savings', '*FNB*: R 5,000.00', 'did not come out of your bank account'],
  );
  assert.deepEqual(await all(), ['Petrol 610 gas Cash', 'Lunch 80 dining Card', 'Bread 20 groceries "from savings"', 'account FNB 5000', 'account Capitec 2000']);
});

test('"paid with my FNB card" is about the last expense, unless a bill was just asked about', async () => {
  await talk(
    ['bill rent 8500 monthly', '*Rent*'],
    ['bread 23'], ['paid with my fnb card', '*Bread*: *R 23.00*', 'Card', '📝 FNB card'],
    ['bread 24'], ['paid from my absa account', '*Bread*: *R 24.00*', '📝 Absa account'],
    ['bread 25'], ['paid cash', '*Bread*: *R 25.00*', 'Cash'],
    ['rent 8500 from absa', '*Rent*: *R 8,500.00*', '📝 Absa', 'Counts as your Rent bill'],
    ['refund 120 from absa', '*Absa*: *-R 120.00*'], // and nothing that has "Absa" in its note
  );
});

test('what is in the bank, and what goes in there', async () => {
  await talk(
    ['bank 12000', 'what is in your bank, or what you paid?'], ['[🏦 It is in there]', '*Bank account*: R 12,000.00'],
    ['got 500 into my savings', 'Where did the *R 500.00* come from?'], ['mom', '*Mom*: *R 500.00*'],
    ['put 500 in the bank', '*R 500.00* to Bank account', '*Bank account*: R 12,500.00'],
  );
});

test('questions about one bank', async () => {
  await talk(
    ['coffee 45 from fnb'], ['petrol 600 fnb card'], ['groceries 850'],
    ['how much from fnb this month', '*R 645.00*', '2 expenses'], ['what did i pay from fnb', '2 expenses, R 645.00', 'Petrol: R 600.00', 'Coffee: R 45.00'],
    ['how much by card', '*R 600.00*', 'paid by Card'],
    ['balance fnb 5000'], ['coffee 46', '*FNB*: R 4,954.00'], ['how much did i spend with my fnb card', '*R 691.00*', 'from FNB', '3 expenses'],
    ['how much did i spend on groceries from fnb', 'Nothing found', 'Groceries', 'from FNB'],
  );
});
