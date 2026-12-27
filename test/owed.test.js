// What somebody owes and pays off each month: to a person, on a store account, on a loan or a credit card. What is paid
// must count once, what is owed must get smaller, and "undo" must put back all of it.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');
const { listAccounts } = await import('../src/services/accounts.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const all = () => stored(app.prisma, todayIn('Africa/Johannesburg'));
/** What each account holds now: { 'Bank account': 8650 } */
const balances = async () => Object.fromEntries((await listAccounts(user)).map(a => [a.name, a.current]));
const spent = async () => (await app.prisma.receipt.findMany({ where: { userId: user.id, type: 'expense' } })).reduce((n, e) => n + e.homeTotal, 0);

/** Sends each message to somebody new, and compares what is stored afterwards. */
async function each(list) {
  for (const [message, ...expected] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await all(), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('what is owed, with what is paid off each month', async () => {
  await each([
    ['i owe sam 2400 and pay him 350 a month', 'bill Sam 350 monthly', 'Sam -2400 open'],
    ['i owe my brother 2400 and pay him 200 a month', 'bill Brother 200 monthly', 'My brother -2400 open'],
    ['i owe truworths 2400 and pay 350 a month', 'bill Truworths account 350 monthly', 'account Truworths account -2400'],
    ['i owe capitec 12000 and pay 900 a month', 'bill Capitec Loan 900 monthly', 'account Capitec loan -12000'],
    ['i owe african bank 35000, i pay them 1200 a month', 'bill African Bank Loan 1200 monthly', 'account African bank loan -35000'],
    ['my bond is 950000 and i pay 9800 a month', 'bill Bond 9800 monthly', 'account Bond -950000'],
    ['i have a bond of 950000, i pay 9800 every month on the 1st', 'bill Bond 9800 monthly', 'account Bond -950000'],
    ['my salary is 32000, i have a car loan of 180000 and pay 4200 a month', 'bill Car Loan 4200 monthly', 'account Car loan -180000', 'earns 32000'],
    // A card has a day of its own on which it must be paid.
    ['my credit card is 15000 and i pay 2000 a month', 'account Credit card -15000'],
    // A thing that is paid off in so many times is a bill with that many payments.
    ['i owe 5400 on the fridge and pay 450 a month on the 1st', 'bill Fridge 450 monthly 12 times'],
    ['i owe sam 3000 (he wants 900 interest)', 'Sam -3000 open'],
  ]);
  // That many payments would not come to what is owed, so nothing is made up.
  await newUser();
  await app.say(user, 'i owe 2500 on my phone and pay 200 a month');
  assert.deepEqual(await all(), []);
  // What it is for goes with the debt, and one "undo" takes back both.
  await newUser();
  await talk(['i owe sam 2400 for the couch and pay 200 a month', 'Noted: the couch. You owe Sam *R 2,400.00*', '*Sam*: R 200.00 monthly'], ['undo', 'Taken off the list', 'no longer tracked']);
  assert.deepEqual(await all(), []);
});

test('what they pay each month can come in the next message', async () => {
  for (const [first, then, ...expected] of [
    ['i owe sam 2400', 'i pay him 350 a month', 'bill Sam 350 monthly', 'Sam -2400 open'],
    ['i owe sam 2400', 'i pay 350 a month', 'bill Sam 350 monthly', 'Sam -2400 open'],
    ['i owe truworths 2400', 'i pay 350 a month on it on the 1st', 'bill Truworths account 350 monthly', 'account Truworths account -2400'],
    ['i owe capitec 12000', 'i pay 900 a month', 'bill Capitec Loan 900 monthly', 'account Capitec loan -12000'],
    ['balance car loan 180000', 'i pay 4200 a month on it', 'bill Car Loan 4200 monthly', 'account Car loan -180000'],
    ['balance 12000', 'i pay 4200 a month', 'account Bank account 12000'], // for what?
  ]) {
    await newUser();
    await talk([first], [then]);
    assert.deepEqual(await all(), expected, `${first}; ${then}`);
  }
});

test('the day of the payment, and a question about the rest, are kept', async () => {
  const due = async () => (await app.prisma.recurring.findMany({ orderBy: { createdAt: 'asc' } })).map(b => [b.merchant, b.anchorDay]);
  await talk(['i have a bond of 950000, i pay 9800 every month on the 1st', /\*Bond\*: R 9,800\.00 monthly\nNext due: [^\n]*\b1 [A-Z]/]);
  await talk(['i owe sam 2400'], ['i pay him 350 a month on the 5th']);
  assert.deepEqual(await due(), [['Bond', 1], ['Sam', 5]]);
  // The rent is asked about last, so that "every month" is the answer to that.
  await newUser();
  await talk(['my salary is 32000, i have a car loan of 180000 and pay 4200 a month, rent 8500', /\*Car Loan\*: R 4,200\.00 monthly[\s\S]*Did you pay this, or does it come back every month\?\n• Rent 8500$/], ['every month']);
  assert.deepEqual(await all(), ['bill Car Loan 4200 monthly', 'bill Rent 8500 monthly', 'account Car loan -180000', 'earns 32000']);
  // What Sam owes them is not what they pay off.
  await newUser();
  await talk(['sam owes me 200'], ['i pay 350 a month', 'What is the *R 350.00* monthly for?']);
  assert.deepEqual(await all(), ['Sam 200 open']);
});

test('several debts and loans at once', async () => {
  await each([
    ['my debts: sam 200, car loan 180000, truworths 2400', 'Sam -200 open', 'account Car loan -180000', 'account Truworths account -2400'],
    ['my store accounts: truworths 2400, edgars 1800', 'account Truworths account -2400', 'account Edgars account -1800'],
    ['i have loans at african bank 35000 and capitec 12000', 'account African bank loan -35000', 'account Capitec loan -12000'],
    ['loans: car 180000, capitec 35000', 'account Car loan -180000', 'account Capitec loan -35000'],
    ['i owe 1800 on my truworths account', 'account Truworths account -1800'],
    ['i owe 2400 on my account at edgars', 'account Edgars account -2400'],
    ['i owe 5000 on my capitec card', 'account Capitec credit card -5000'],
    ['my vodacom account is 900'], // paid, or every month?
  ]);
  await newUser();
  await talk(['loans: car 4200, capitec 900', 'Did you pay these, or do they come back every month?', '• Car loan 4200\n• Capitec loan 900']);
  await newUser();
  await talk(['my store accounts: truworths 2400, edgars 1800'], ['paid edgars 500', 'You owe that much less now', '*Edgars account*: R 1,300.00 owed']);
});

test('a bill to pay somebody back is no spending, and makes the debt smaller', async () => {
  await talk(
    ['i owe sam 2400'], ['remind me to pay sam 350 every month', '*Sam*: R 350.00 monthly'],
    ['paid sam', 'Still open with Sam: R 2,050.00', 'Counts as your Sam bill'],
  );
  assert.deepEqual([await spent(), (await all()).filter(line => line.includes('open'))], [0, ['Sam -2050 open']]);
  await talk(['undo', 'Open again with Sam'], ['bills', '*Sam*: R 350.00 monthly, due today']);
  assert.deepEqual((await all()).filter(line => line.includes('Sam -')), ['Sam -2400 open']);

  // The button does the same, also together with a bill that is spending. One "undo" is for both.
  await talk(['bill rent 8500 monthly'], ['paid', 'Which did you pay?'], ['[✅ Both]', '*Rent*: *R 8,500.00*', 'Still open with Sam: R 2,050.00'], ['[↩️ Undo all]', 'Open again with Sam']);
  assert.deepEqual([await spent(), await all()], [0, ['bill Sam 350 monthly', 'bill Rent 8500 monthly', 'Sam -2400 open']]);
});

test('the last of a debt is less than the bill, so they are asked which of the two it was', async () => {
  await talk(['i owe sam 300'], ['bill sam 350 monthly'], ['paid sam', 'You still owe Sam *R 300.00*. Did you pay that, or the bill of *R 350.00*?'], ['[🤝 The R 300.00]', 'All settled with Sam']);
  assert.deepEqual([await spent(), await all()], [0, ['bill Sam 350 monthly', 'Sam -300 settled']]);
  await newUser();
  await talk(['i owe sam 300'], ['bill sam 350 monthly'], ['paid sam'], ['[🔁 The bill]', '*Sam*: *R 350.00*']);
  assert.equal(await spent(), 350);
  // With an amount, or together with another bill, nothing is asked: that much was paid.
  await newUser();
  await talk(['i owe sam 300'], ['bill sam 350 monthly'], ['bill rent 8500 monthly'], ['paid', 'Which did you pay?'], ['[✅ Both]', '2 saved: R 8,850.00']);
  assert.deepEqual([await spent(), (await all()).at(-1)], [8850, 'Sam -300 open']);
  // Once nothing is open any more, they are asked whether the reminder stops too.
  await newUser();
  await talk(['i owe sam 350'], ['bill sam 350 monthly'], ['paid sam', 'All settled with Sam', 'Does the bill of R 350.00 stop too?'], ['[🛑 Stop the bill]', 'Stopped tracking Sam']);
  assert.deepEqual(await all(), ['Sam -350 settled']);
});

test('what is bought on a store account counts then, and what was open at first counts when it is paid', async () => {
  await talk(['balance 9000'], ['i owe truworths 2400 and pay 350 a month']);
  await talk(['shoes 450 on my truworths account', '*Truworths*: *R 450.00*', '📝 shoes', 'R 2,850.00 owed']);
  await talk(['paid 350 on my truworths account', '*Truworths account*: *R 350.00*', 'Counts as your Truworths account bill', 'R 2,500.00 owed'], ['paid truworths 2050', 'R 450.00 owed']);
  assert.equal(await spent(), 450 + 2400);
  // All that is left was bought since, and counted already.
  await talk(['paid truworths 350', 'What you bought with it already counted', 'R 100.00 owed']);
  assert.deepEqual([await spent(), await balances()], [450 + 2400, { 'Bank account': 6250, 'Truworths account': -100 }]);
  // Once they say again what is open, nobody knows what that was for: it counts when it is paid.
  await newUser();
  await talk(['i owe truworths 2400 and pay 350 a month'], ['shoes 450 on my truworths account'], ['balance truworths account 400'], ['paid truworths 350', 'R 50.00 owed']);
  assert.equal(await spent(), 450 + 350);
  // Without an amount for each month, what they pay is no spending until they say so.
  await newUser();
  await talk(['i owe truworths 2400'], ['paid 350 on my truworths account', 'You owe that much less now', 'R 2,050.00 owed']);
  assert.equal(await spent(), 0);
});

test('what is bought at a shop is no instalment of what they owe there', async () => {
  const NOT_PAID_OFF = ['R 1,850.00 owed']; // as at the start
  for (const text of ['perfume at edgars 260', 'bought perfume at edgars 260 cash', 'perfume 250 edgars', 'dress 240 from edgars', 'edgars shoes 250']) {
    await newUser();
    await talk(['balance 9000'], ['i owe edgars 1850 and pay 250 a month'], [text, '*Edgars*'], ['how much do i owe edgars', ...NOT_PAID_OFF]);
    assert.equal(await app.prisma.receipt.count({ where: { recurringId: { not: null } } }), 0, `${text} paid the bill`);
  }
  // Only this pays it off, in whatever way it is said.
  for (const text of ['edgars account 250', 'edgars 250', 'paid edgars 250', 'paid 250 on my edgars account', 'edgars instalment 250', 'paid edgars account']) {
    await newUser();
    await talk(['balance 9000'], ['i owe edgars 1850 and pay 250 a month'], [text, 'Counts as your Edgars account bill', 'R 1,600.00 owed', '*Bank account*: R 8,750.00']);
  }
});

test('bought on account: it adds to what they owe at that shop, however they call it', async () => {
  await talk(['balance 9000'], ['i owe woolies 3200 and pay 400 a month', '*Woolworths account*: R 3,200.00 owed']);
  await talk(
    ['milk 30 on my woolies account', 'R 3,230.00 owed'], ['groceries 350 woolies on account', 'R 3,580.00 owed'], ['jacket 900 woolworths on credit', 'R 4,480.00 owed'],
    ['paid woolies 400', 'Counts as your Woolworths account bill', 'R 4,080.00 owed', '*Bank account*: R 8,600.00'],
    // Said afterwards. The bank gets it back.
    ['bread 25 at woolies', '*Bank account*: R 8,575.00', 'reply *on account*'], ['on account', 'Store account', '*Bank account*: R 8,600.00', 'R 4,105.00 owed'],
    ['undo', 'Changed back'], ['put it on my woolies account', 'R 4,105.00 owed'], ['cash', 'R 4,080.00 owed'],
  );
  // At a shop where nothing is open yet it does not come out of the bank either.
  await talk(['bought a fridge on credit 6500 at game', '*Game*: *R 6,500.00*', 'Store account', '*i owe game 6500*'], ['i owe game 6500', '*Game account*: R 6,500.00 owed'], ['kettle 300 at game on account', 'R 6,800.00 owed']);
  assert.deepEqual(await balances(), { 'Bank account': 8600, 'Woolworths account': -4080, 'Game account': -6800 });
  // A credit card is no account at a shop.
  await talk(['shoes 500 on credit card', 'Credit card'], ['petrol 300 with credit', '· Card', '*Bank account*: R 8,300.00']);
});

test('what they say they owe at a shop is all of it, unless it comes on top', async () => {
  await talk(['i owe edgars 1850'], ['i owe edgars 2000', 'R 2,000.00 owed', 'R 150.00 more to pay back'], ['i owe edgars another 300', 'R 2,300.00 owed']);
  await talk(['i owe edgars 500 for a jacket', 'Is *R 500.00* all that you owe there now, or does it come on top of the R 2,300.00 on your Edgars account?'], ['[➕ It comes on top]', 'R 2,800.00 owed']);
  await talk(['i owe edgars 500 for a jacket'], ['that is all of it', 'R 500.00 owed']);
  assert.deepEqual(await all(), ['account Edgars account -500']);
  // Zara is a name as well, but not on an account.
  await newUser();
  await talk(['i owe zara 200', 'You owe Zara *R 200.00*'], ['i owe 300 on my zara account', '*Zara account*: R 300.00 owed']);
  await each([
    ['woolies store card owing R3 200', 'account Woolworths account -3200'], ['truworths account balance 2400', 'account Truworths account -2400'], ['credit card owing 6200', 'account Credit card -6200'],
    ['2400 outstanding on my truworths account', 'account Truworths account -2400'], ['my car loan is owing 54000', 'account Car loan -54000'], ['i owe 700 to mr price', 'account Mr Price account -700'],
    ['i owe cape union mart 900', 'account Cape Union Mart account -900'], ['edgars account 1850, i pay 250 pm', 'bill Edgars account 250 monthly', 'account Edgars account -1850'],
  ]);
});

test('"edgars account 1850" and "fnb 18400" can be what is there, or what was paid', async () => {
  await talk(['edgars account 1850', 'Is *R 1,850* what you still owe on your edgars account, or what you pay?'], ['i still owe it', '*Edgars account*: R 1,850.00 owed']);
  await talk(['edgars account 250', 'You owe that much less now', 'R 1,600.00 owed']);
  await newUser();
  await talk(['fnb 18400', 'Is *R 18,400* what is in your FNB account, or what you paid?'], ['[🏦 It is in there]', '*FNB*: R 18,400.00'], ['fnb 120'], ['i paid it', 'Fnb Bank Charges', 'R 18,280.00']);
  await newUser();
  await talk(['gift card balance 200', 'Is *Gift card* an account that holds R 200.00, or is that what you paid?']);
  assert.deepEqual(await all(), []);
});

test('several balances, one after the other', async () => {
  await talk(['FNB account has 18400 in it', '*FNB*: R 18,400.00'], ['savings 15000', '*Savings*: R 15,000.00'], ['and 250 in cash', '*Cash*: R 250.00'], ['credit card 6200', 'R 6,200.00 owed'], ['paid credit card 1000', '*R 1,000.00* from FNB to Credit card']);
  assert.deepEqual(await balances(), { FNB: 17400, Savings: 15000, Cash: 250, 'Credit card': -5200 });
  // What was bought is an expense.
  await newUser();
  await talk(['balance 9000'], ['coffee 45', '*Coffee*: *R 45.00*', 'R 8,955.00']);
});

test('"how much do I owe" is about loans, cards and shops too', async () => {
  await talk(['balance credit card 6200'], ['balance car loan 180000'], ['i owe edgars 1850'], ['lent sam 200']);
  const ALL = ['*Sam* owes you R 200.00', '*Loans, cards and store accounts*', '*Credit card*: R 6,200.00 owed', '*Car loan*: R 180,000.00 owed', '*Edgars account*: R 1,850.00 owed', 'Together: *R 188,050.00*'];
  for (const text of ['how much do i owe', 'what are my debts', 'my loans', 'owed']) await talk([text, ...ALL]);
  for (const text of ['how much do i still owe edgars', 'how much do i owe on my edgars account']) await talk([text, /^📄 \*Edgars account\*: R 1,850\.00 owed/]);
  const [{ text }] = await app.say(user, 'who owes me money');
  assert.ok(text.includes('*Sam* owes you') && !text.includes('Credit card'), text);
  await talk(['how much do i owe foschini', 'I have nothing there that you owe']);
});

test('the bill of a credit card is no spending, however it is paid', async () => {
  const start = [['balance 12000'], ['balance credit card 5000'], ['bill credit card 2000 monthly']];
  const PAID = ['*R 2,000.00* from Bank account to Credit card', 'What you bought with it already counted', 'R 3,000.00 owed', 'Counts as your Credit Card bill'];
  for (const [answer, ...expected] of [
    ['[✅ Paid today]', ...PAID], ['paid credit card', ...PAID], ['paid my credit card', ...PAID], ['credit card is paid', ...PAID], ['paid 2000 on my credit card', ...PAID], ['eft 2000 to credit card', ...PAID],
    ['paid half of the credit card', '*R 1,000.00* from Bank account', 'R 4,000.00 owed', '*R 1,000.00* to go'],
  ]) {
    await newUser();
    await talk(...start, [answer, ...expected]);
    await talk(['undo', 'did not move']);
    assert.deepEqual([await spent(), await balances(), (await all())[0]], [0, { 'Bank account': 12000, 'Credit card': -5000 }, 'bill Credit Card 2000 monthly'], answer);
  }
  // From another place
  await talk(['balance cash 900'], ['paid credit card 300 cash', '*R 300.00* from Cash to Credit card', 'R 4,700.00 owed'], ['paid the rest of the credit card from savings', '*R 1,700.00* from Savings', 'Counts as your Credit Card bill']);
  assert.deepEqual([await spent(), await balances()], [0, { 'Bank account': 12000, Cash: 600, 'Credit card': -3000 }]);
  // Together with paying somebody back: nothing of it is spending.
  await newUser();
  await talk(...start, ['i owe sam 2400'], ['bill sam 350 monthly'], ['paid', 'Which did you pay?'], ['[✅ Both]', ...PAID, 'Still open with Sam: R 2,050.00'], ['bills', 'Credit Card*: R 2,000.00 monthly']);
  assert.deepEqual([await spent(), await balances()], [0, { 'Bank account': 9650, 'Credit card': -3000 }]);
  await talk(['paid sam 350'], ['undo', 'Open again with Sam']);
  // Together with a bill that is spending
  await newUser();
  await talk(...start, ['bill rent 8500 monthly'], ['paid', 'Which did you pay?'], ['[✅ Both]', '*Rent*: *R 8,500.00*', ...PAID], ['[↩️ Undo all]', 'did not move']);
  assert.deepEqual([await spent(), await balances()], [0, { 'Bank account': 12000, 'Credit card': -5000 }]);
});

test('the only card is meant by "credit card", also when it has the name of a bank', async () => {
  for (const [account, bill, said, name] of [
    ['fnb credit card', 'credit card', 'paid credit card', 'FNB credit card'], ['fnb credit card', 'credit card', 'paid my fnb credit card', 'FNB credit card'], ['credit card', 'fnb credit card', 'paid fnb credit card', 'Credit card'],
  ]) {
    await newUser();
    await talk([`balance ${account} 5000`], [`bill ${bill} 2000 monthly`], [said, `*R 2,000.00* to ${name}`, 'Counts as your'], [said, 'already logged']);
    assert.deepEqual([await spent(), await balances()], [0, { [name]: -3000 }], said);
  }
  // "Paid it with" is how the last thing was bought.
  await newUser();
  await talk(['balance credit card 5000'], ['coffee 45'], ['paid it with my credit card', '*Coffee*', 'R 5,045.00 owed']);
  // With two cards the name tells which.
  await newUser();
  await talk(['balance fnb credit card 5000'], ['balance absa credit card 3000'], ['bill absa credit card 1000 monthly'], ['paid absa credit card', '*R 1,000.00* to Absa credit card'], ['paid my credit card', 'Which one do you mean']);
  // Bought with it, it is how something was paid.
  await talk(['bill netflix 199 monthly'], ['paid netflix with my absa credit card', '*Netflix*: *R 199.00*', 'R 2,199.00 owed']);
  assert.equal(await spent(), 199);
});
