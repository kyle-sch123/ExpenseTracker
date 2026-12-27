// A message from the bank that is pasted into the chat. The numbers in these are made up.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { readBankMessage } = await import('../src/bot/bankMessages.js');
const { nameBankLine } = await import('../src/services/importer.js');
const { default: prisma } = await import('../src/db.js');

const TODAY = '2026-11-14';
let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const get = async path => (await app.api(user, 'GET', path)).data;
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total, e.category]).sort();
const talk = (...lines) => app.talk(user, lines);

const SHOPS = [
  ['FNB:-) R120.00 reserved for purchase @ Checkers Hyper from cheque a/c..123456 using card..1234. Avail R5000.45. 12Nov 10:45', 120, '2026-11-12', 'Card', 'Checkers', 'groceries'],
  ['FNB :-) N$110.00 reserved for purchase @ Ccn*Kaiser Shop from cheq a/c..123456 using card..123.', 110, TODAY, 'Card', 'Kaiser Shop', null],
  ['FNB:-) R200 prepaid electricity bought from cheq a/c..123456 @ Smartapp. Avail R800. 12Nov 10:45', 200, '2026-11-12', 'EFT', 'Prepaid electricity', 'utilities'],
  ['Absa: CHEQ1234, Pur, 12/11/26 CHECKERS SANDTON, R300.00, Available R1,250.10. Help 0860000000; SMITHJ 12', 300, '2026-11-12', 'Card', 'Checkers', 'groceries'],
  ['Absa: CHEQ 1234, Aankoop, 12/11/26 PICK N PAY MENLYN, R300.00, Beskikbaar R1,250.10. Hulp 0860000000', 300, '2026-11-12', 'Card', 'Pick n Pay', 'groceries'],
  ['Capitec: Purchase -R45.00 from SAVINGS ACCOUNT; Ref SPAR CAPE TOWN; Avail R1200.33; 12-Nov.', 45, '2026-11-12', 'Card', 'Spar', 'groceries'],
  ['Nedbank: R89.90 purchase at Netflix.com on card ending 1234, 12 Nov. Available balance R3,400.00', 89.9, '2026-11-12', 'Card', 'Netflix', 'subscriptions'],
  ['Standard Bank: R250.00 paid from Acc..1234 at ENGEN N1 CITY. 2026-11-12. Avail balance R2,300.00', 250, '2026-11-12', 'EFT', 'Engen', 'gas'],
  ['Your Capitec account was debited with R199.00 for DSTV on 12 Nov 2026. Balance R3400.50', 199, '2026-11-12', null, 'DStv', 'subscriptions'],
  ['TymeBank: You spent R85.00 at KAUAI ROSEBANK with your card ending 1234. Available balance: R900.00', 85, TODAY, 'Card', 'Kauai', 'dining'],
  ['Investec: R1 200.00 purchase at TAKEALOT.COM using card 1234 on 12 Nov. Available balance R20 000.00', 1200, '2026-11-12', 'Card', 'Takealot', 'shopping'],
];
for (const [message, amount, date, method, merchant, category] of SHOPS) {
  test(`from the bank: ${message.slice(0, 60)}`, () => {
    const read = readBankMessage(message, TODAY);
    const { currency, isIn, isBack, isCash, moveTo } = read;
    assert.deepEqual([read.amount, read.date, read.method, isIn, isBack, isCash, moveTo], [amount, date, method, false, false, false, null]);
    assert.equal(currency, message.includes('N$') ? 'NAD' : 'ZAR');
    assert.deepEqual(nameBankLine(read.name, -amount, []), { merchant, category });
  });
}

test('from the bank: what came in, came back, only moved, or did not go through', () => {
  const read = text => readBankMessage(text, TODAY);
  const salary = read('FNB:-) R25 000.00 paid to cheque a/c..123456 @ Eft. Avail R29 500.00. Ref.Acme salary. 25Oct 06:01');
  assert.deepEqual([salary.isIn, salary.amount, salary.name, salary.date, salary.method], [true, 25000, 'Acme salary', '2026-10-25', null]);
  assert.equal(read('Capitec: Payment Received +R500.00 to SAVINGS ACCOUNT; Ref Sam lunch; Avail R1200; 12-Nov.').isIn, true);
  assert.equal(read('Your account 1234567 was credited with R900.00 on 12 Nov 2026. Ref: ACME. Balance R27,000.00').isIn, true);
  const back = read('FNB:-) R120.00 reversed @ Checkers Hyper to cheq a/c..123456. Avail R5000.45. 12Nov 10:45');
  assert.deepEqual([back.isBack, back.isIn, back.amount], [true, false, 120]);
  assert.equal(read('FNB:-) R500.00 withdrawn from cheq a/c..123456 using card..1234 @ Engen Rivonia. Avail R2000. 12Nov 11:02').isCash, true);
  assert.equal(read('FNB:-) R500.00 t/fer from cheq a/c..123456 to savings a/c..7890 @ Online Banking. Avail R2000. 12Nov 11:02').moveTo, 'savings');
  for (const failed of ['FNB:-) R500.00 declined @ Takealot from cheq a/c..123456 using card..1234. 12Nov 11:02', 'Nedbank: insufficient funds. R605.00 debit order from acc 1234 unpaid. Balance R20']) {
    assert.deepEqual(read(failed), { isDeclined: true }, failed);
  }
  const none = [
    'FNB:-) Your OTP is 123456 for purchase of R500 @ Takealot. Never share it.', 'A debit order of R605.00 will be collected from your Capitec account 1234 on 1 Jan 2027. Balance R900',
    'FNB:-) R85.00 and R20.00 something @ Kauai from cheque a/c..123456 using card..1234. Avail R4915.45. 12Nov 13:45', // which of the two?
    'fnb balance 12000', 'absa: fees 120', 'fnb 450', 'capitec credit card 2000', 'balance credit card R3500', 'My card 1234 available R500 paid', 'coffee 45', 'paid R500 to sam', '',
  ];
  for (const text of none) assert.equal(read(text), null, text);
});

/** "24Dec" */
const daysAgo = n => new Date(Date.now() + 2 * 3_600_000 - n * 86_400_000);
const bankDay = n => `${daysAgo(n).getUTCDate()}${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][daysAgo(n).getUTCMonth()]}`;
const bought = (amount, shop, n = 1) => `FNB:-) R${amount}.00 reserved for purchase @ ${shop} from cheque a/c..123456 using card..1234. Avail R5000.45. ${bankDay(n)} 10:45`;

test('a message from the bank is saved with its shop, day and card, without the AI, and its numbers are not kept', async () => {
  await talk([bought(120, 'Checkers Hyper'), '✅ *Checkers*: *R 120.00*', '🛒 Groceries · Yesterday · Card']);
  const [entry] = (await get('/receipts')).entries;
  assert.equal(entry.date.slice(0, 10), daysAgo(1).toISOString().slice(0, 10));
  assert.equal(app.state.aiRequests.length, 0);
  const kept = JSON.stringify([await prisma.session.findMany(), await prisma.receipt.findMany()]);
  for (const secret of ['123456', '5000.45']) assert.ok(!kept.includes(secret), `${secret} is kept`);
  await talk(['it was 130', '*Checkers*: *R 130.00*'], ['undo', '*R 120.00*'], ['undo', 'Remove this one?'], ['yes', 'Removed']);
  assert.deepEqual(await entries(), []);
});

test('the same message again, or what they typed themselves, is asked about', async () => {
  await talk(
    [bought(120, 'Checkers Hyper'), '✅ *Checkers*'],
    [bought(120, 'Checkers Hyper'), '*Is this a duplicate?* You already have Checkers for R 120.00'], ['[🗑️ Remove this one]', 'Removed the duplicate'],
    ['lunch 85 yesterday'], [bought(85, 'Kauai'), 'You already have Lunch for R 85.00'], ['keep both', 'Kept both'],
    ['salary 25000'], [`FNB:-) R25000 paid to cheque a/c..123456 @ Eft. Avail R29500. Ref.Acme salary. ${bankDay(0)} 06:01`, 'You already have Salary for R 25,000.00'], ['yes', 'Removed the duplicate'],
  );
  assert.deepEqual(await entries(), [['Checkers', 120, 'groceries'], ['Kauai', 85, 'dining'], ['Lunch', 85, 'dining'], ['Salary', 25000, 'salary']]);
});

test('what the bank does not say is asked, and what did not go through is not saved', async () => {
  await talk(
    [`Capitec: Debit Order -R605.00 from SAVINGS ACCOUNT; Ref PM8+AB1 02CD AC628AB 18335; Avail R24; ${bankDay(1).replace(/(\d+)/, '$1-')}.`, 'What was the *R 605.00* for?'], ['gym', '✅ *Gym*: *R 605.00*', 'Yesterday · Debit order'],
    [`FNB:-) R500.00 declined @ Takealot from cheq a/c..123456 using card..1234. ${bankDay(0)} 11:02`, 'That payment did not go through, so I saved nothing.'],
    ['A debit order of R605.00 will be collected from your Capitec account 1234 on 1 Jan 2027. Balance R900', "looks like a message from your bank, but I can't tell what was paid"],
    ['FNB:-) Your OTP is 123456 for purchase of R500 @ Takealot. Never share it.', 'PIN or a code'],
  );
  assert.deepEqual(await entries(), [['Gym', 605, 'health']]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('what an app or a shop confirms is read too, without its balance and its warnings', async () => {
  await talk(
    ['You spent R45.00 at SPAR CAPE TOWN. Available: R1 234.56', '✅ *Spar*: *R 45.00*'], ['Your Vodacom airtime purchase of R50 was successful. Balance R52.10', '*Vodacom*: *R 50.00*', 'Airtime'],
    ['Your payment of R500 to Discovery was successful. Never share your OTP or PIN with anyone.', '*Discovery*: *R 500.00*'], ['Your order of R640 from Checkers Sixty60 is on its way', '*Checkers Sixty60*: *R 640.00*'],
    ['You bought 1GB data for R85.00. It expires on 5 Jan.', '*1GB data*: *R 85.00*', 'Airtime & data · Today'], ['You have received R250.00 from T MOKOENA. Balance R1 250.00', '💰 *T Mokoena*: *R 250.00*'],
  );
  assert.deepEqual(await get('/accounts').then(({ accounts }) => accounts), [], 'nobody asked to keep a balance');
  assert.equal(app.state.aiRequests.length, 0);
});

test('a payment that is due becomes a reminder, and what is still owed no expense', async () => {
  const [year, month] = [new Date().getUTCFullYear() + 1, 'Mar'];
  await talk(
    [`African Bank loan 12345678: instalment R1500 due 5 ${month} ${year}. Outstanding balance R24 000.`, '🔔 *African Bank*: R 1,500.00 once'], [`Your ABSA credit card payment of R500 is due on 5 ${month} ${year}`, '*ABSA Credit Card*: R 500.00 once'],
    [`MTN: Your bill of R599 is due on 1 ${month} ${year}. Pay via the app.`, '*MTN*: R 599.00 once'], [`Outsurance: Your premium of R899.00 is due on 2 ${month} ${year}. Balance R0.00`, '*OUTsurance*: R 899.00 once'],
  );
  assert.deepEqual(await entries(), []);
  assert.equal((await get('/bills')).bills.length, 4);
});

test('several messages at once, with one that only moved money and one that is not clear', async () => {
  const cash = `FNB:-) R500.00 withdrawn from cheq a/c..123456 using card..1234 @ Engen Rivonia. Avail R4415. ${bankDay(1)} 14:02`;
  await talk([[bought(120, 'Checkers Hyper'), bought(85, 'Kauai'), cash].join('\n'), '2 saved: R 205.00', '*Checkers*: R 120.00', '*Kauai*: R 85.00', 'I left out one that only moved money'], ['undo', 'Removed']);
  const unclear = `FNB:-) R85.00 and R20.00 something @ Kauai from cheque a/c..123456 using card..1234. Avail R4915.45. ${bankDay(1)} 13:45`;
  await talk([`${bought(120, 'Checkers Hyper')}\n${unclear}`, '✅ *Checkers*: *R 120.00*', "I couldn't read 1 of them"]);
  // One message that was cut into lines
  await talk([`FNB:-)\nR45.00 reserved for purchase @ Steers\nfrom cheque a/c..123456 using card..1234.\nAvail R5000.45. ${bankDay(1)} 10:45`, '✅ *Steers*: *R 45.00*']);
  assert.deepEqual(await entries(), [['Checkers', 120, 'groceries'], ['Steers', 45, 'dining']]);
});

test('money that moved is a transfer, and it is taken from the account at that bank', async () => {
  await talk(
    ['fnb balance 12000'], ['capitec balance 3000'],
    [`Capitec: Purchase -R45.00 from SAVINGS ACCOUNT; Ref SPAR CAPE TOWN; Avail R1200.33; ${bankDay(0).replace(/(\d+)/, '$1-')}.`, '✅ *Spar*: *R 45.00*', '*Capitec*: R 2,955.00'],
    [`FNB:-) R500.00 withdrawn from cheq a/c..123456 using card..1234 @ Engen Rivonia. Avail R2000. ${bankDay(0)} 11:02`, '*R 500.00* from FNB to cash', '*FNB*: R 11,500.00'],
    [`FNB:-) R500.00 t/fer from cheq a/c..123456 to savings a/c..7890 @ Online Banking. Avail R2000. ${bankDay(0)} 11:02`, '*R 500.00* from FNB to Savings'], ['undo'],
  );
  const { accounts } = await get('/accounts');
  assert.deepEqual(accounts.map(a => [a.name, a.current ?? a.balance]).sort(), [['Capitec', 2955], ['FNB', 11500]]);
});

test('money from somebody who owes them settles that', async () => {
  await talk(['sam owes me 200 for tickets'], [`FNB:-) R200.00 paid to cheq a/c..123456 @ Eft. Avail R29500. Ref.Sam. ${bankDay(0)} 06:01`, 'Sam owes you *R 200.00*. Is this about that?'], ['yes', 'All settled with Sam']);
  assert.deepEqual(await entries(), []);
});

test('what they type themselves about a bank or a card is no message from the bank', async () => {
  await talk(
    ['balance credit card 3500', '💳 *Credit card*: R 3,500.00 owed'], ['fnb balance 12000', '*FNB*: R 12,000.00'], ['absa: fees 120', '*Absa Fees*: *R 120.00*'],
    ['my capitec card ending 1234 is lost', "didn't get that"],
  );
});
