// Accounts, claims and divided slips, the way people talk about them.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, slip, startApp } from './helpers/app.js';

const app = await startApp();

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const get = async path => (await app.api(user, 'GET', path)).data;
const balances = async () => Object.fromEntries((await get('/accounts')).accounts.map(a => [a.name, a.current]));
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total, e.category]);
const spent = async () => (await get('/overview')).totals.spent;

const talk = (...lines) => app.talk(user, lines);

// ── Accounts ─────────────────────────────────────────────────────────────────

test('a balance they give once stays up to date', async () => {
  await talk(
    ['balance', "I don't know your balance yet", '*balance 12000*'],
    ['balance 12000', '🏦 *Bank account*: R 12,000.00'],
    ['coffee 45', '✅ *Coffee*: *R 45.00*', '🏦 *Bank account*: R 11,955.00'],
    ['salary 25000', '🏦 *Bank account*: R 36,955.00'],
    ['balance', '🏦 *Bank account*: R 36,955.00'],
    ['my balance is 36955', '👍 That is exactly what I had.'],
    ['balance: R36 000', 'R 955.00 less* than I had, so something was not logged'],
    ['[Count as spent]', '*Forgotten expenses*: *R 955.00*'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 36000 }, 'it had left the account already');
  assert.equal(await spent(), 1000);
  await talk(['balance 36100', 'R 100.00 more* than I had'], ['[Count as received]', '💰 *Money in*: *R 100.00*']);
  assert.deepEqual(await balances(), { 'Bank account': 36100 });
  assert.equal((await get('/overview')).totals.income, 25100);
});

test('a balance is taken back with undo, and corrected with a new amount', async () => {
  await talk(['balance 12000'], ['undo', 'Removed the account Bank account']);
  assert.deepEqual(await balances(), {});
  await talk(['balance 12000'], ['balance 9000'], ['undo', '🏦 *Bank account*: R 12,000.00'], ['balance savings 500'], ['it was 5000', '🐷 *Savings*: R 5,000.00']);
  assert.deepEqual(await balances(), { 'Bank account': 12000, Savings: 5000 });
  await talk(['overdrawn by 500', '-R 500.00'], ['remove account savings', 'Remove the account *Savings*?'], ['[Remove it]', 'What you logged stays']);
  assert.deepEqual(await balances(), { 'Bank account': -500 });
});

test('without accounts, moving money is not logged as spending', async () => {
  for (const text of ['moved 500 to savings', 'transferred 500 from savings to fnb', 'withdrew 500', '500 cash withdrawal', 'drew 500 at the atm', 'atm 500']) {
    await talk([text, 'is not spending it', 'I logged nothing']);
  }
  assert.deepEqual(await entries(), []);
  await talk(['withdrew 300 for petrol', 'I logged nothing'], ['[Count as spent]', '*Petrol*: *R 300.00*', 'Cash']);
  assert.deepEqual(await entries(), [['Petrol', 300, 'gas']]);
});

test('with accounts, moving money changes both sides', async () => {
  await talk(
    ['balance 12000'], ['balance savings 5000'],
    ['moved 500 to savings', '*R 500.00* from Bank account to Savings', 'R 11,500.00', 'R 5,500.00'],
    ['it was 600', 'R 11,400.00', 'R 5,600.00'],
    ['that was yesterday', 'Do you mean *moved 600 to savings*?'],
    ['undo', 'Back to how it was', '*R 500.00* from Bank account to Savings', 'R 11,500.00'],
    ['undo', 'R 500.00 did not move'],
    ['savings 400', 'from Bank account to Savings'],
    ['paid 100 into savings', 'from Bank account to Savings'],
    ['took 200 out of savings', 'from Savings to Bank account'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 11700, Savings: 5300 });
  await talk(['drew 500 yesterday', 'That was before you gave me the balance, so it stays the same']);
  assert.deepEqual(await balances(), { 'Bank account': 11700, Savings: 5300 });
  assert.deepEqual(await entries(), []);
  await talk(['moved 100 to savings'], ['[Count as spent]', '*Savings*: *R 100.00*']);
  assert.deepEqual(await balances(), { 'Bank account': 11600, Savings: 5400 }, 'counted once');
});

test('cash is an account of its own', async () => {
  await talk(
    ['balance 1000'], ['i have 50 cash', '💵 *Cash*: R 50.00'],
    ['withdrew 300 at the atm', 'from Bank account to Cash', 'R 700.00', 'R 350.00'],
    ['taxi 30 cash', '💵 *Cash*: R 320.00'],
    ['took 20 from my wallet for airtime', '*Airtime*: *R 20.00*', '💵 *Cash*: R 300.00'],
    ['how much cash do i have?', '💵 *Cash*: R 300.00'],
    ['balance cash 0', 'R 300.00 less'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 700, Cash: 0 });
});

test('paying off a credit card or a loan is not spending', async () => {
  await talk(
    ['balance 10000'], ['balance credit card 3500', '💳 *Credit card*: R 3,500.00 owed'],
    ['shoes 900 credit card', '💳 *Credit card*: R 4,400.00 owed'],
    ['paid 2000 on my credit card', 'already counted', 'R 8,000.00', 'R 2,400.00 owed'],
    ['i owe 90000 on my car loan', '📄 *Car loan*: R 90,000.00 owed'],
    ['paid car loan 2500', 'You owe that much less now', 'R 87,500.00 owed'],
    ['accounts', 'Together: *-R 84,400.00*'],
  );
  assert.equal(await spent(), 900);
});

test('paying off a card that is no account here counts once', async () => {
  // Whoever says nothing about what they buy with it: then the payment is what they spent.
  await talk(['paid my credit card 3000 yesterday', '✅ *Credit card payment*: *R 3,000.00*', 'Yesterday', 'counts it twice'], ['undo', 'Removed']);
  await talk(
    ['shoes 900 credit card'], ['paid credit card 3000', 'already counted, so I logged nothing'],
    ['[Count as spent]', '*Credit card payment*: *R 3,000.00*', 'Fees & debt'], ['undo', 'Removed'],
    ['balance 10000'], ['credit card payment 3000', 'from Bank account to Credit card', '*Bank account*: R 7,000.00', 'balance credit card 5000'], ['undo', 'did not move'],
  );
  assert.deepEqual([await spent(), await balances()], [900, { 'Bank account': 10000 }]);
  // On the list of bills it is a bill, also when it was put there just now.
  await talk(['bill credit card 3000 monthly'], ['paid credit card', 'Counts as your Credit Card bill']);
});

test('a card that is also a bill gets its reminder moved on, a loan that is a bill is spending', async () => {
  await talk(
    ['balance 10000'], ['balance credit card 3500'], ['bill credit card 2000 monthly', '*Credit Card*: R 2,000.00 monthly'],
    ['paid credit card 2000', 'from Bank account to Credit card', 'Counts as your Credit Card bill. Next one'],
    ['undo', 'R 2,000.00 did not move'], ['bills', 'due today'],
    ['i owe 90000 on my car loan'], ['bill car loan 2500 monthly'],
    ['paid car loan', '✅ *Car Loan*: *R 2,500.00*'],
  );
  assert.equal(await spent(), 2500);
});

test('a part of the credit card bill is a part, wherever it was paid', async () => {
  await talk(
    ['balance 10000'], ['balance credit card 5000'], ['bill credit card 3000 monthly on the 28th'],
    ['paid credit card 100', 'R 100.00 of your Credit Card bill so far, *R 2,900.00* to go'], ['bills', 'R 2,900.00 still to pay'],
  );
  const { transfers } = await get('/accounts');
  assert.equal((await app.api(user, 'DELETE', `/transfers/${transfers[0].id}`)).status, 200);
  const [bill] = (await get('/bills')).bills;
  assert.deepEqual([bill.paidSoFar, bill.toPay], [0, 3000], 'also when it is deleted on the dashboard');
});

test('a loan that is on the list of bills gets smaller with each payment', async () => {
  await talk(
    ['balance 10000'], ['i owe 100000 on my car loan'], ['bill car loan 3500 monthly'],
    ['paid car loan 3500', 'Counts as your Car Loan bill', '*Bank account*: R 6,500.00', '*Car loan*: R 96,500.00 owed'],
    ['it was 3600', '*Bank account*: R 6,400.00', '*Car loan*: R 96,400.00 owed'],
    ['undo', 'Changed back'], ['undo', 'Remove this one?'], ['[Remove]', 'Removed'],
  );
  assert.deepEqual([await balances(), await spent()], [{ 'Bank account': 10000, 'Car loan': -100000 }, 0]);
});

test('a second plan for the same thing says what it replaces', async () => {
  await talk(
    ['couch 6000 over 3 months', 'R 6,000.00 in 3 payments'], ['couch 9000 over 6 months', 'It takes the place of the plan you had for it: R 2,000.00 monthly, 3 payments left', '*second couch*'],
    ['undo', 'Couch is back as it was'], ['bills', '*Couch*: R 2,000.00 monthly', '3 payments left'],
    ['second couch 9000 over 6 months', 'R 9,000.00 in 6 payments'], ['bills', 'R 3,500 a month'],
  );
  const [, bill] = [await talk(['gym 400 monthly']), await talk(['gym 450 monthly', 'was R 400.00 monthly'])];
  assert.doesNotMatch(bill[0].text, /takes the place/, 'a bill that costs more now is the same bill');
});

test('instalments: more or less than one, and what is left', async () => {
  await talk(
    ['school fees 18000 in 10 payments', 'R 18,000.00 in 10 payments'],
    ['paid school fees 2500', 'Counts as your School Fees bill', 'R 15,500.00 is left to pay, in 9 payments'],
    ['bills', '9 payments left'],
    ['paid school fees 16000', 'last payment', 'R 500.00 more than was left to pay'],
  );
});

test('with several accounts they can say which one', async () => {
  await talk(
    ['balance capitec 12000'], ['balance fnb cheque 3000', '🏦 *FNB cheque*: R 3,000.00'],
    ['coffee 45', '*Capitec*: R 11,955.00'],
    ['coffee 45 fnb', '*FNB cheque*: R 2,955.00'],
    ['shoes 900 with my fnb card', '*FNB cheque*: R 2,055.00'],
    ['from capitec', '*Capitec*: R 11,055.00\n🏦 *FNB cheque*: R 2,955.00'],
    ['undo', 'Changed back'],
    ['salary 25000 into fnb', '*FNB cheque*: R 27,055.00'],
  );
  assert.deepEqual(await balances(), { Capitec: 11955, 'FNB cheque': 27055 });
  assert.deepEqual((await entries()).map(e => e[0]), ['Salary', 'Shoes', 'Coffee', 'Coffee']);
  await talk(['lunch 100'], ['[Edit]'], ['[Payment]', 'The name of an account works too'], ['fnb', '*FNB cheque*: R 26,955.00']);
});

test('a balance or a purchase: it asks when that is not clear', async () => {
  await talk(['balance bike 900', 'Is *Bike* an account that holds R 900.00, or is that what you paid?'], ['[I paid it]', '*Balance Bike*: *R 900.00*']);
  await talk(['balance easy equities 5000'], ['[It is an account]', '*Easy equities*: R 5,000.00'], ['moved 500 to easy equities', 'R 5,500.00']);
});

test('what only sounds like an account is still an expense', async () => {
  await talk(['balance 1000'], ['balance savings 100']);
  const spending = ['new balance shoes 1200', 'sent 500 to Thabo', 'transferred 500 to Thabo', 'atm fee 10', 'savings book 80', 'credit card holder 150', 'paid 200 for a cash box'];
  for (const text of spending) await talk([text, '✅']);
  assert.equal((await entries()).length, spending.length);
  assert.equal(await app.prisma.transfer.count(), 0);
  assert.equal((await balances()).Savings, 100);
});

test('money that is lent leaves the account, a debt that is only noted does not', async () => {
  await talk(
    ['balance 1000'], ['lent Sam 200', 'Sam owes you *R 200.00*', '*Bank account*: R 800.00'],
    ['Sam paid 50', 'Still open with Sam: R 150.00', '*Bank account*: R 850.00'], ['undo', 'Open again'],
    ['Alex owes me 300', 'Alex owes you *R 300.00*'], ['i owe 100 to kim', 'You owe Kim *R 100.00*'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 800 });
  await talk(['lent Pat 100'], ['undo', 'Taken off the list']);
  assert.deepEqual(await balances(), { 'Bank account': 800 });
});

// ── Claims ───────────────────────────────────────────────────────────────────

test('a loan is money that has to go back', async () => {
  await talk(
    ['balance 10000'],
    ['got a loan of 5000 from capitec', '🤝 Noted: loan. You owe Capitec *R 5,000.00*.', '🏦 *Bank account*: R 15,000.00'],
    ['paid 500 on my loan', '✅ Noted R 500.00. Still open with Capitec: R 4,500.00.', '🏦 *Bank account*: R 14,500.00'],
    ['took out a personal loan of 8000 from standard bank for a car', 'Noted: loan for a car', 'You owe Standard bank *R 8,000.00*'],
    ['took a loan 3000', 'Who is the loan of *R 3,000.00* from?'],
    ['my brother', 'You owe My brother *R 3,000.00*'],
    ['loan 1500 from Sam', 'You owe Sam *R 1,500.00*'],
    ['took a loan of 700 from FNB', 'You owe FNB *R 700.00*'], ['paid FNB 700 for the loan', 'All settled with FNB'],
  );
  assert.deepEqual([await entries(), await spent()], [[], 0]);
  assert.deepEqual(await balances(), { 'Bank account': 27000 });
  // An answer that is no name is a message of its own.
  await talk(['took a loan 3000', 'Who is the loan'], ['coffee 45', '✅ *Coffee*: *R 45.00*']);
  await talk(['loan 900', '✅ *Loan*: *R 900.00*']);
});

test('what is paid back to somebody, whichever way round it is said', async () => {
  await talk(
    ['borrowed 500 from Sam', 'You owe Sam *R 500.00*'],
    ['paid 200 to sam', 'Still open with Sam: R 300.00'],
    ['gave 50 back to sam', 'Still open with Sam: R 250.00'],
    ['paid sam 100', 'Still open with Sam: R 150.00'],
    ['paid 100 to Thabo', '✅ *Thabo*: *R 100.00*'], // nothing is open with them
    ['paid 80 to sam for lunch', '*R 80.00*', '🍽️ Eating out'],
  );
  assert.equal(await spent(), 180);
});

test('an amount with a space, and names of one, two or four words', async () => {
  await talk(
    ['I owe Sam R 200', 'You owe Sam *R 200.00*'], ['paid Sam R 50', 'Still open with Sam: R 150.00'], ['paid Sam cash 50', 'Still open with Sam: R 100.00'],
    ['paid Sam another 40', 'Still open with Sam: R 60.00'], ['paid Sam in full', 'All settled with Sam (R 60.00)'],
    ['lent R 200 to Kim', 'Kim owes you *R 200.00*'], ['Kim has paid me R 50', 'Still open with Kim: R 150.00'], ['Kim finally paid me 50 rand', 'Still open with Kim: R 100.00'],
    ['Kim still owes me 300', 'Kim owes you *R 300.00*, R 200.00 more than before'], ['Kim paid me everything', 'All settled with Kim (R 300.00)'],
    ['borrowed R 200 from Alex', 'You owe Alex *R 200.00*'], ['sent Alex the R 200', 'All settled with Alex'],
  );
  await talk(
    ['lent Jan van der Merwe 500', 'Jan van der Merwe owes you *R 500.00*'], ['Jan van der Merwe paid 100', 'Still open with Jan van der Merwe: R 400.00'], ['Jan paid me 100', 'Still open with Jan van der Merwe: R 300.00'],
    ['lent André 80', 'André owes you *R 80.00*'], ['Andre paid', 'All settled with André'], ["my mom's friend owes me 70", "friend owes you *R 70.00*"],
  );
  await talk(['lent Sam Smith 100'], ['lent Sam Jones 30', 'Sam Jones owes you *R 30.00*'], ['Sam Jones paid', 'All settled with Sam Jones (R 30.00)'], ['owed', '*Sam Smith* owes you R 100.00']);
  await talk( // "Sam" is the one Sam on the list, and with two of them it asks
    ['lent Sam 10', 'Sam Smith owes you *R 110.00*'], ['lunch 80 split with sam', 'Sam Smith owes you *R 40.00*'], ['Sam paid 20', 'Still open with Sam Smith: R 130.00'],
    ['I owe Sam Jones 70', 'You owe Sam Jones *R 70.00*'], ['paid sam 30', 'Still open with Sam Jones: R 40.00'], ['Sam paid 30', 'Still open with Sam Smith: R 100.00'],
    ['settle sam', 'Which Sam?', '*Sam Jones*', '*Sam Smith*'], ['[Sam Smith]', 'All settled with Sam Smith (R 100.00)'], ['settle sam', 'All settled with Sam Jones (R 40.00)'],
  );
  assert.deepEqual(await entries(), [['Lunch', 80, 'dining']], 'none of the rest was spent or earned');
});

test('"last night" and "accidentally" are not people, and "she" has a name', async () => {
  await talk(
    ['last night paid 300 for dinner', '✅ *Dinner*: *R 300.00*'], ['accidentally paid 50 for parking', '✅ *Parking*: *R 50.00*'], ['finally paid 500 for the plumber', '✅ *Plumber*: *R 500.00*'],
    ['she paid 300 for dinner', 'Who paid?', '*I owe Sam 300 for dinner*', '*dinner 300*'], ['it was 320', 'Who paid?', '*dinner 320*'], ['undo'],
    ['school fees paid 4000', '✅ *School Fees*: *R 4,000.00*'], ['the gardener paid 350', '✅ *Gardener*: *R 350.00*'],
  );
});

test('"for lunch" pays back the lunch that was noted, and is something new when it was not', async () => {
  await talk(
    ['balance 1000'], ['i owe Kim 100 for the lunch', 'You owe Kim *R 100.00*'],
    ['paid Kim 60 for lunch', 'Still open with Kim: R 40.00', 'Did you log lunch already?', 'R 940.00'], ['[Count as spent]', '*Lunch*: *R 60.00*', 'Eating out'],
    ['paid Kim 25 for tyres', '✅ *Kim*: *R 25.00*', 'tyres', 'R 915.00'],
    ['paid kim for airtime 5', '*R 5.00*', 'Airtime', 'R 910.00'],
    ['paid kim for lunch 40', 'All settled with Kim', 'R 870.00'],
    // Exactly what is open is that, whatever they call it. In another currency it is not.
    ['i owe Kim 30'], ['paid Kim $30 for the food', '✅ *Kim*'], ['sent Kim 30 for the food', 'All settled with Kim'],
    ['lent Sam 250 for the concert'], ['sam paid me 100 for the concert', 'Still open with Sam: R 150.00'], ['Sam paid me 90 for petrol', '💰 *Sam*: *R 90.00*'],
    ['Sam paid 150 for the fridge', '*I owe Sam 150 for fridge*'], ['Sam paid me 150 for the fridge', 'All settled with Sam'],
  );
  // Only what they owed for something is asked about, and nothing that was logged.
  for (const [note, paid] of [['i owe Zed 50', 'paid Zed'], ['loan 80 from Zed', 'paid Zed 80 for the loan']]) assert.doesNotMatch((await talk([note], [paid, 'All settled']))[0].text, /Did you log/);
  await talk(['refund 40 at spar'], ['split with Zed', 'you owe Zed *R 20.00*']);
  assert.doesNotMatch((await talk(['paid Zed 20', 'All settled']))[0].text, /Did you log/);
});

test('"my car loan" is the loan, when that is the only one', async () => {
  await talk(
    ['balance 10000'], ['balance loan 5000', '📄 *Loan*: R 5,000.00 owed'],
    ['paid 3150 on my car loan', 'to Loan', 'does not count as spent', '📄 *Loan*: R 1,850.00 owed'],
  );
  assert.equal(await spent(), 0);
  await talk(['balance home loan 900000', '*Home loan*'], ['paid 100 on my car loan', '✅ *Car Loan*: *R 100.00*']);
});

test('a loan from somebody goes down with "my loan", and with "my car loan" only when it is one', async () => {
  await talk(
    ['got a loan of 5000 from Capitec', 'You owe Capitec *R 5,000.00*'], ['paid 2000 on my car loan', '✅ *Car Loan*: *R 2,000.00*'],
    ['paid 500 on my loan', 'Still open with Capitec: R 4,500.00'], ['paid 300 off my personal loan', 'R 4,200.00'], ['paid 200 on my capitec loan', 'R 4,000.00'],
    ['got a car loan of 90000 from Wesbank', 'Noted: car loan'], ['paid 1000 on my car loan', 'Still open with Wesbank: R 89,000.00'], ['owed', 'You owe *Capitec* R 4,000.00'],
  );
});

test('what someone else pays back does not count as spent', async () => {
  await talk(
    ['claims', 'Nothing to claim back'],
    ['flight 3500 claim from Acme', '✅ *Flight*: *R 3,500.00*', '*Acme* pays back all of it'],
    ['doctor 800, claim 600 from my medical aid', '*Doctor*: *R 800.00*', '*Medical Aid* pays back *R 600.00* of it. The other R 200.00 counts as spent'],
    ['summary', 'Spent: *R 200.00*', 'Not counted: R 4,100.00 that others pay back'],
    ['claims', 'Still to be paid back: R 4,100.00', '*Acme*: R 3,500.00 for 1 expense', '*Medical Aid*: R 600.00'],
    ['Acme paid', 'All settled with Acme (R 3,500.00)'],
    ['Medical aid paid 250', 'Still open with Medical Aid: R 350.00'],
  );
  assert.equal(await spent(), 200);
});

test('a part of a claim that is paid, and what that leaves', async () => {
  await talk(
    ['doctor 800 claim from Discovery'], ['Discovery paid 600', 'Still open with Discovery: R 200.00'],
    ['claims', 'Still to be paid back: R 200.00', '*Discovery*: R 200.00 for 1 expense'],
    ['owed', 'Discovery* owes you R 200.00'],
    ['Discovery paid 50', 'Still open with Discovery: R 150.00'], ['undo', 'Open again with Discovery'],
    ['claims', '*Discovery*: R 200.00 for 1 expense'],
    ['Discovery paid', 'All settled with Discovery (R 200.00)'], ['claims', 'Nothing to claim back'],
  );
  assert.equal(await spent(), 0);
  const [{ id }] = (await get('/receipts')).entries;
  await app.api(user, 'DELETE', `/receipts/${id}`);
  await talk(['owed', 'Nobody owes anybody']);
});

test('someone who pays more than was open', async () => {
  await talk(
    ['balance 10000'], ['acme owes me 2450'],
    ['acme paid me back 3000', 'All settled with Acme (R 2,450.00)', '*R 550.00 more* than was open', '*Bank account*: R 13,000.00'],
    ['[I owe it back]', 'You owe Acme *R 550.00*'],
    ['paid acme back 600', 'All settled with Acme (R 550.00)', '*R 50.00 more*', '*Bank account*: R 12,400.00'],
    ['[Count as spent]', '*Acme*: *R 50.00*'],
  );
  assert.deepEqual([await balances(), await spent()], [{ 'Bank account': 12400 }, 50]);
  await talk(['sam owes me 100'], ['sam paid 130', '*R 30.00 more*'], ['[Money received]', '💰 *Sam*: *R 30.00*']);
  assert.equal((await balances())['Bank account'], 12530, 'it went into the account with the rest');
});

test('money that comes back while nothing is open', async () => {
  await talk(
    ['medical aid paid 600 back', '💰 *Medical Aid*: *R 600.00*', 'nothing open with Medical Aid'],
    ['boet paid me back 100', '💰 *Boet*: *R 100.00*'], ['sam paid back 300 for lunch', '💰 *Sam*: *R 300.00*', 'lunch'],
    ['Acme paid me 5000', '💰 *Acme*: *R 5,000.00*'], ['sars paid me back 3400', '💰 *SARS*: *R 3,400.00*'],
    ['checkers paid 60 back', '*Checkers*: *-R 60.00*'], ['takealot reimbursed me 250', '*Takealot*: *-R 250.00*'],
  );
  assert.equal(await spent(), -310);
  // One person, whatever way they are called.
  await talk(['lent my boet 200', 'My boet owes you'], ['boet paid me back 100', 'Still open with My boet: R 100.00'], ['boet paid me back 100', 'All settled']);
});

test('an expense is claimed, changed and taken back afterwards', async () => {
  await talk(
    ['hotel 1200'], ['claim this', 'Who pays *Hotel* back?'], ['Khanya Consulting 800', '*Khanya Consulting* pays back *R 800.00* of it'],
    ['claim 900 from Discovery', '*Discovery* pays back *R 900.00*'], ['undo', 'Khanya Consulting pays back R 800.00'],
    ['claim 700 from Discovery'], ['[Undo]', 'Khanya Consulting pays back R 800.00'],
    ['claim it back', '*Khanya Consulting* pays back all of it'], ['[Undo]', 'pays back R 800.00'],
    ['not a claim', 'counts as your own spending'], ['undo', 'Khanya Consulting pays back R 800.00'],
    ['it was 1500', '*R 1,500.00*', 'R 800.00 is paid back by others'],
  );
  assert.equal(await spent(), 700);
  await talk(['claim 5000 from Acme', '⚠️'], ['claim this'], ['never mind'], ['hello']);
  assert.equal(await spent(), 0, '"claim this" is all of it, by whoever paid last');
});

test('undo puts shares back to the cent, and every reply says what each of them owes', async () => {
  await talk(
    ['dinner 200 at Spur'], ['claim 50 from Acme', 'The other R 150.00 counts as spent'], ['split with Bob', 'Bob owes you *R 75.00*'],
    ['it was 300', 'Bob owes you *R 125.00* now', 'R 175.00 is paid back by others'], ['undo', 'Changed back', 'R 125.00 is paid back by others'],
    ['it was 40', 'Acme owes you *R 40.00* now', 'All of it'], ['undo', 'R 125.00 is paid back by others'],
    ['owed', '*Bob* owes you R 75.00', '*Acme* owes you R 50.00'],
  );
  assert.equal(await spent(), 75);
  await talk(
    ['lunch 300'], ['split with Sam, Alex and Kim', 'Sam, Alex and Kim each owe you *R 75.00*'],
    ['Sam paid 50'], ['lunch should be 400', 'Sam owes you *R 50.00*, Alex *R 100.00* and Kim *R 100.00* now'],
  );
  // What is left of it is what nobody pays back.
  await talk(['supper 220'], ['split with Sam', '*R 110.00*'], ['claim 50 from Acme', '*R 50.00* of it. The other R 60.00 counts as spent'], ['claim from Acme', '*R 110.00* of it. Nothing of it counts as your spending now']);
  await talk(['taxi 90 claim 40 from Acme split with Sam', 'Sam owes you *R 25.00*', '*Acme* pays back *R 40.00* of it.']);
});

test('a claim is sent on as a report', async () => {
  await talk(['taxi 250 claim from Acme'], ['hotel 1200 claim from Acme'], ['lunch 90']);
  const [claims] = await app.say(user, 'claims');
  const [file] = await app.tap(user, claims.buttons.find(b => b.title === '📄 Acme').id);
  assert.match(file.document.filename, /^expenses-to-claim-from-acme-all-time\.pdf$/);
  assert.match(file.text, /For Acme: 2 expenses, R 1,450\.00 open/);
  const [xlsx] = await app.say(user, 'export claim acme');
  assert.match(xlsx.document.filename, /^expenses-to-claim-from-acme-all-time\.xlsx$/);
  await talk(['report claim Thandi', 'Nothing is open with Thandi. I have claims for *Acme*']);
  for (const name of ['A', 'B', 'C']) await app.say(user, `parking 20 claim from Khanya Consulting Group ${name}`);
  assert.deepEqual((await app.say(user, 'claims'))[0].buttons.map(b => b.title), ['📄 Acme', '📄 Khanya Consulting'], 'titles must differ');
});

test('a slip with a caption is claimed or divided at once', async () => {
  const items = [{ name: 'Milk', quantity: 1, unit_price: 650, total: 650 }, { name: 'BARBIE DOLL', quantity: 1, unit_price: 200, total: 200 }];
  const send = async (caption, total = 850) => (await app.photo(user, slip({ date: day(0), total, items }), { caption }))[0].text;
  assert.match(await send('claim from Acme'), /\*Acme\* pays back all of it/);
  assert.match(await send('the doll was a gift', 851), /Groceries: \*R 651\.00\*\n🎁 Gifts & giving: \*R 200\.00\*/);
  assert.match(await send('100 of it was for work', 852), /Groceries \(for work\): \*R 100\.00\*/);
  assert.match(await send('move the wine to gifts', 853), /can't find "wine" on this slip/);
  assert.match(await send('claim 9999 from Acme', 854), /\*Checkers\*: \*R 854\.00\*[^]*(?:more|than)/);
  assert.equal(await app.prisma.receipt.count({ where: { userId: user.id } }), 7);
});

// ── Dividing ─────────────────────────────────────────────────────────────────

test('part of an expense goes to another category', async () => {
  await talk(
    ['checkers 850'], ['200 of that was gifts', 'divided:\n🛒 Groceries: *R 650.00*\n🎁 Gifts & giving: *R 200.00*'],
    ['undo', 'Together again.\n🛒 *Checkers*: R 850.00'],
    ['move 200 to gifts'], ['100 of it was for work', 'Groceries: *R 550.00*\n🎁 Gifts & giving: *R 200.00*\n🛒 Groceries (for work): *R 100.00*'],
    ['300 of that was unicorns', `I don't have a category called "unicorns"`],
  );
  assert.deepEqual((await entries()).map(e => [e[1], e[2]]).sort(), [[100, 'groceries'], [200, 'gifts'], [550, 'groceries']]);
  await talk(['spar 400'], ['400 of that was gifts', '✏️ *Updated*', 'Gifts & giving'], ['[Edit]']);
  await talk(['makro 900'], ['[Category]'], ['R 150 gifts', 'Groceries: *R 750.00*\n🎁 Gifts & giving: *R 150.00*']);
});

test('one message says it all', async () => {
  await talk(['yesterday checkers 900 of which 200 gifts and 100 pets', '*Checkers*, R 900.00 (Yesterday) divided', '*R 600.00*', '*R 200.00*', 'Pets: *R 100.00*']);
  assert.equal((await entries()).length, 3);
  await talk(['undo', 'Removed 3 entries, R 900.00 in total']);
  await talk(['makro 1200, 300 of it was for work', 'Groceries: *R 900.00*\n🛒 Groceries (for work): *R 300.00*']);
});

test('a line of the slip, by its name', async () => {
  const items = [{ name: 'Milk 2L', quantity: 1, unit_price: 650, total: 650 }, { name: 'BARBIE DOLL 30CM', quantity: 1, unit_price: 200, total: 200 }];
  await app.photo(user, slip({ date: day(0), total: 850, items }));
  await talk(
    ['the doll was a gift', '🎁 Gifts & giving: *R 200.00*'], ['undo', 'Together again'],
    ['move the wine to gifts', `I can't find "wine" on that slip`, '*150 of that was gifts & giving*'],
    ['move the milk and the doll to gifts', '✏️ *Updated*', 'Gifts & giving'],
    ['lunch 120'], ['the lunch was for work', '💼 Business'],
  );
});

test('undo of a split brings back what it cost', async () => {
  await talk(['pizza 300'], ['split with Sam and Alex'], ['summary', 'Spent: *R 100.00*']);
  await talk(['split with Alex'], ['undo', 'shared the way it was before'], ['owed', '*Alex* owes you R 100.00', '*Sam* owes you R 100.00']);
  assert.equal(await spent(), 100);
  await talk(['taxi 60'], ['split with Sam'], ['undo', 'Nobody owes you for it']);
  assert.equal(await spent(), 160, 'the taxi is all theirs again');
  await talk(['split 90 lunch with Sam', 'Sam owes you *R 45.00*'], ['undo', 'Removed: 🍽️ *Lunch*']);
  assert.equal(await spent(), 160);
});

// ── Budgets ──────────────────────────────────────────────────────────────────

test('dollars and euros are turned into their own money, wherever a sum is noted', async () => {
  await talk( // 18 rand to the dollar, 20 to the euro
    ['lent Sam $50', 'Sam owes you *R 900.00*', '$50.00 is about R 900.00 now'],
    ['Sam paid me back $20', '✅ Noted R 360.00. Still open with Sam: R 540.00.', '$20.00 is about R 360.00 now'],
    ['I owe Kim €20 for the taxi', 'taxi. You owe Kim *R 400.00*'],
    ['Thabo paid for lunch $20', '*I owe Thabo 20 USD for lunch*', '*lunch 20 USD*'],
    ['budget groceries $100', 'of R 1,800 used', '$100.00 is about R 1,800.00 now'],
    ['budget groceries $100 a week', 'of R 7,800 used', 'I turned R 1,800 a week into this'],
    ['goal trip 2000 EUR by december', '*Trip*: R 0 of R 40,000'],
    ['saved 100 EUR for trip', '✅ Added R 2,000.00', 'R 2,000 of R 40,000'],
    ['my income is $2000', 'set to *R 36,000*'],
    ['invoiced Acme $900', '*Acme*: $900.00 once', '*acme paid me 900 USD*'], ['undo'],
    ['i have $300 in the bank', '🏦 *Bank account*: R 5,400.00', '$300.00 is about R 5,400.00 now'],
    ['balance savings $500', '🐷 *Savings*: R 9,000.00'],
    ['moved $100 to savings', '🔁 *R 1,800.00* from Bank account to Savings', '$100.00 is about R 1,800.00 now', 'R 10,800.00'],
    ['balance credit card $100', '💳 *Credit card*: R 1,800.00 owed'],
    ['credit card limit $1000', '*R 16,200.00* of R 18,000.00 left to use'],
    ['paid $50 on my credit card', '🔁 *R 900.00*', 'R 900.00 owed'],
  );
  assert.deepEqual(await balances(), { 'Bank account': 2700, Savings: 10800, 'Credit card': -900 });
  assert.equal(await spent(), 0);
  await talk(['lent Sam 20 CHF', '⚠️', "can't get the exchange rate for CHF", 'send the amount in ZAR']);
});

test('a corrected amount keeps its currency', async () => {
  await talk(
    ['lent Sam $50', '*R 900.00*'], ['it was 60', 'Sam owes you *R 1,080.00*'], ['it was R70', 'Sam owes you *R 70.00*'],
    ['netflix $10 monthly', '$10.00 monthly'], ['it was 12', '$12.00 monthly'],
  );
});

test('a claim is in the currency of the expense, unless they say another', async () => {
  const back = async () => (await get('/debts')).people.flatMap(p => p.entries.map(e => e.amount));
  for (const [text, want] of Object.entries({
    'hotel $200, claim from Acme': 3600, 'hotel $200 acme pays 80 back': 1440, 'hotel $200 acme pays R900 back': 900, 'hotel $200 acme pays €50 back': 1000, 'flight 3500 acme pays 800 back': 800,
  })) {
    await app.say(user, text);
    assert.deepEqual(await back(), [want], text);
    await app.prisma.debt.deleteMany();
  }
  await app.say(user, 'flight $300');
  for (const [text, want] of Object.entries({ 'claim $100 from Acme': 1800, 'claim 50 from Acme': 900, 'claim R700 from Acme': 700, 'claim €20 from Acme': 400, 'claim from Acme': 5400 })) {
    await app.say(user, text);
    assert.deepEqual(await back(), [want], text);
  }
  await talk(['hotel 200 CHF claim from Acme', 'no exchange rate for this expense yet']);
});

test('budgets in everyday words', async () => {
  await talk(
    ['my budget is 15000', '*Total spending*', 'R 15,000'],
    ['budget groceries 500 a week', 'of R 2,167', 'Budgets run by the month, so I turned R 500 a week into this'],
    ['budget 5000 for december', 'R 5,000', 'It holds for every month'],
    ['budget entertainment 0', 'send *remove budget entertainment*'],
  );
});
