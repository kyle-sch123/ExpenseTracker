// Money that was borrowed or lent, and how it is paid back: "borrowed 5000 from Capitec, pay back 650 a month",
// "lent Sam 500 until friday". Also "him" and "her", when nobody was named.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { extractDate, formatDay, todayIn, toYmd } = await import('../src/utils/dates.js');
const { eachTime, owedAndPaid } = await import('../src/bot/owed.js');
const { canBeName } = await import('../src/bot/names.js');
const { inPlainWords } = await import('../src/bot/plainWords.js');

const today = todayIn('Africa/Johannesburg');
const friday = extractDate('friday', today, { future: true }).date;
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, today);
const each = async (texts, check) => { for (const text of texts) { await newUser(); await check(text); } };
const dueOn = async () => toYmd((await app.prisma.recurring.findFirst()).nextDue);

// ── Paid back in parts ───────────────────────────────────────────────────────

test('borrowed, and paid back every month or week', async () => {
  await each([
    'borrowed 5000 from sam, pay back 500 a month', 'borrowed 5000 from sam, paying it back at 500 a month', 'borrowed 5000 from sam and i pay him 500 every month',
    'borrowed 5000 from sam, repayments of 500 a month', 'i owe sam 5000 and pay him 500 a month', 'borrowed 5000 from sam, i must pay back 500 a month',
  ], async text => {
    await app.talk(user, [[text, 'You owe Sam *R 5,000.00*', '🔁 *Sam*: R 500.00 monthly']]);
    assert.deepEqual(await all(), ['bill Sam 500 monthly', 'Sam -5000 open'], text);
  });
  await newUser();
  await app.talk(user, [['borrowed 5000 from capitec, pay back 650 a month', 'You owe Capitec *R 5,000.00*', '🔁 *Capitec*: R 650.00 monthly']]);
  // What is paid then was borrowed, and is not spent.
  await app.talk(user, [['paid capitec', 'Noted R 650.00. Still open with Capitec: R 4,350.00']]);
  assert.equal(await app.prisma.receipt.count(), 0);
  await newUser();
  await app.talk(user, [['borrowed 5000 from sam for the car, pay back 500 a week', 'Noted: the car', '🔁 *Sam*: R 500.00 weekly']]);
});

test('how it is paid back, in the next message', async () => {
  await each(['i pay him 500 a week', 'paying back 500 a week', 'repayments of 500 weekly'], async text => {
    await app.talk(user, [['borrowed 5000 from sam', 'You owe Sam'], [text, '🔁 *Sam*: R 500.00 weekly']]);
    assert.deepEqual(await all(), ['bill Sam 500 weekly', 'Sam -5000 open'], text);
  });
  assert.deepEqual(eachTime('i pay him 350 a month on the 1st'), { paid: '350', when: ' monthly on the 1st' });
  assert.deepEqual(eachTime('must pay back 350 a week'), { paid: '350', when: ' weekly' });
  assert.equal(eachTime('i pay dstv 350 a month'), null);
  assert.deepEqual(owedAndPaid('i owe edgars 2400 and pay 350 a week', canBeName).lines, ['i owe 2400 on Edgars account', 'bill Edgars account 350 weekly']);
});

test('what somebody pays back each month is no income, and the first sum is what they got', async () => {
  await each(['lent sam 5000, he pays back 500 a month', 'lent sam 5000, paying me back 500 a month', 'lent sam 5000, she will pay me back 500 a month'], async text => {
    await app.talk(user, [[text, 'Sam owes you *R 5,000.00*', 'send *Sam paid me 500*'], ['sam paid me 500', 'Still open with Sam: R 4,500.00']]);
    assert.deepEqual(await all(), ['Sam 500 settled', 'Sam 4500 open'], text);
  });
  await newUser();
  await app.talk(user, [['lent sam 5000, paying 500 a month for dstv', 'Sam owes you *R 5,000.00*', '🔁 *DStv*: R 500.00 monthly']]);
  await newUser();
  await app.talk(user, [['sam owes me 1,200, he pays 100 a week', 'Noted: he pays 100 a week', 'Sam owes you *R 1,200.00*']]);
});

// ── Paid back on a day ───────────────────────────────────────────────────────

test('borrowed until a day: a reminder, and paying it makes both right', async () => {
  await each([
    'borrowed 500 from sam, pay back on friday', 'borrowed 500 from sam, will pay him back on friday', 'borrowed 500 from sam until friday',
    'borrowed 500 from sam, must pay it back by friday', 'i owe sam 500, must pay him on friday', 'i owe sam 500 by friday',
  ], async text => {
    await app.talk(user, [[text, 'You owe Sam *R 500.00*', '🔔 *Sam*: R 500.00 once']]);
    assert.deepEqual([await all(), await dueOn()], [['bill Sam 500 once', 'Sam -500 open'], friday], text);
  });
  await app.talk(user, [['paid sam', 'All settled with Sam (R 500.00)', 'Sam is off your list']]);
  assert.deepEqual(await all(), ['Sam -500 settled']);
  await newUser();
  await app.talk(user, [['borrowed 500 from sam, must pay it back by the 5th', '🔔 *Sam*: R 500.00 once']]); // and not every month
  await newUser();
  await app.talk(user, [['i owe sam 500', 'You owe Sam'], ['remind me on friday', '🔔 *Sam*: R 500.00 once']]);
  await newUser();
  await app.talk(user, [['borrowed 5000 from sam, must pay back 5500 on friday', 'You owe Sam *R 5,000.00*', '🔔 *Sam*: R 5,500.00 once'], ['paid sam', 'Did you pay that, or the bill of *R 5,500.00*?']]);
});

test('lent until a day: the note says which day', async () => {
  const day = formatDay(friday, { today, weekday: true });
  await app.talk(user, [['lent sam 500 until friday', `Noted: until ${day}`, 'Sam owes you *R 500.00*']]);
  await newUser();
  await app.talk(user, [['lent sam 500, he pays back on friday', `Noted: he pays back on ${day}`]]);
  await newUser();
  await app.talk(user, [['lent sam 500, he will pay me back 550 on friday', `550 on ${day}`, 'Sam owes you *R 500.00*']]);
  await newUser();
  await app.talk(user, [['sam owes me 200 for friday drinks', 'Noted: friday drinks.']]); // no day on which it is paid back
  await newUser();
  await app.talk(user, [['lent sam 200 yesterday', '🤝 Noted. Sam owes you *R 200.00*']]);
});

test('a loan is borrowed, and no expense', async () => {
  await each([
    ['took a loan of 5000 from capitec', 'loan'], ['got a personal loan at capitec for 5000', 'loan'], ['took a 5000 loan from capitec', 'loan'], ['took out a car loan of 5000 with capitec', 'car loan'],
    ['got a 5000 car loan from capitec', 'car loan'],
  ], async ([text, note]) => {
    await app.talk(user, [[text, `Noted: ${note}. You owe Capitec *R 5,000.00*`], [`paid 500 on my ${note}`, 'Still open with Capitec: R 4,500.00']]);
  });
  await newUser();
  await app.talk(user, [['took a loan of 5000 from capitec, paying 650 a month', 'You owe Capitec *R 5,000.00*', '🔁 *Capitec*: R 650.00 monthly']]);
  assert.equal(inPlainWords('i got a loan of 5000 from capitec and pay 650 a month'), 'balance capitec loan 5000\nbill capitec loan 650 monthly');
  await newUser();
  await app.talk(user, [['borrowed 50 usd from sam', 'You owe Sam', '$50.00']]);
});

// ── "Him" and "her" ──────────────────────────────────────────────────────────

test('nobody is called Him', async () => {
  await app.talk(user, [['gave her 100', 'What was the *R 100.00* for?'], ['naledi', '✅ *Naledi*: *R 100.00*']]);
  assert.deepEqual(await all(), ['Naledi 100 other']);
  await newUser();
  await app.talk(user, [['paid him 500 for the garden', '✅ *Garden*: *R 500.00*']]);
  await newUser();
  await app.talk(user, [['i pay her 350 a week', 'What is the *R 350.00* weekly for?'], ['naledi', '🔁 *Naledi*: R 350.00 weekly']]);
  await newUser();
  await app.talk(user, [['must pay him back 500 on friday', 'Who do you mean?'], ['naledi', '🔔 *Naledi*: R 500.00 once']]);
  assert.equal(await dueOn(), friday);
  await newUser();
  await app.talk(user, [['must pay him back 500 on friday', 'Who do you mean?'], ['never mind', 'nothing saved']]);
  assert.deepEqual(await all(), []);
});

test('half was hers: whose?', async () => {
  await each(["half was naledi's", "half of it was naledi's", 'half was for naledi'], async text => {
    await app.talk(user, [['dinner 640', '✅'], [text, 'R 320.00 of *Dinner* was for Naledi. Do you get that back?'], ['yes', 'Naledi owes you *R 320.00*']]);
  });
  await each([['half was hers', 'R 320.00'], ['200 was hers', 'R 200.00'], ['his part is 200', 'R 200.00']], async ([text, sum]) => {
    await app.talk(user, [['dinner 640', '✅'], [text, 'Who do you mean?'], ['it was naledi', '*Dinner*', `Naledi owes you *${sum}*`]]);
  });
  // Something else in place of the name
  await newUser();
  await app.talk(user, [['dinner 640', '✅'], ['half was hers', 'Who do you mean?'], ['never mind', 'I left it as it is'], ['undo', 'Removed']]);
  await newUser();
  await app.talk(user, [['dinner 640', '✅'], ['half was hers', 'Who do you mean?'], ['coffee 45', '✅ *Coffee*']]);
  assert.deepEqual(await all(), ['Dinner 640 dining', 'Coffee 45 dining']);
  await newUser();
  await app.talk(user, [['dinner 640', '✅'], ['half was groceries', 'divided']]);
  await newUser();
  await app.talk(user, [['half was hers', 'Who do you mean?'], ['naledi', 'Half of how much?']]);
});
