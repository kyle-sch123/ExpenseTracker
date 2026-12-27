// Two people who live together pay each other back, and often both write it down.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';

const app = await startApp();
const { deliverNotices } = await import('../src/services/notifications.js');

let sam, lerato;
const fresh = user => app.prisma.user.findUnique({ where: { id: user.id } });
const call = async (who, method, path, body) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path} answered ${status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
};
/** Sam and Lerato share a household, have R 5,000 in the bank each, and Lerato owes Sam R 300 for dinner. */
beforeEach(async () => {
  await app.reset();
  [sam, lerato] = [await app.user({ name: 'Sam Smith' }), await app.user({ name: 'Lerato M' })];
  const { household } = await call(sam, 'POST', '/household', { name: 'Home' });
  await call(lerato, 'POST', '/household/join', { code: household.inviteCode });
  [sam, lerato] = [await fresh(sam), await fresh(lerato)];
  for (const who of [sam, lerato]) await call(who, 'POST', '/accounts', { name: 'FNB', balance: 5000 });
  await app.talk(sam, [['dinner 600 split with Lerato', 'Lerato owes you *R 300.00*']]);
});
after(() => app.stop());

/** What waits for someone, sent at ten in the morning. */
async function notices(who) {
  const now = new Date(new Date().setUTCHours(8, 0, 0, 0));
  await app.prisma.user.update({ where: { id: who.id }, data: { lastInboundAt: now } });
  const before = app.state.sent.length;
  await deliverNotices(await fresh(who), { now });
  return app.state.sent.slice(before);
}
const bank = async who => (await call(who, 'GET', '/accounts')).accounts[0].current;
const openWith = async who => (await call(who, 'GET', '/debts')).people.map(p => p.amount);
const spent = async who => (await call(who, 'GET', '/overview?view=all')).totals.spent;
/** What is left to pay, what is in the two banks (Sam paid 600 for dinner), and that it stays one dinner. */
async function isRight(left, paid) {
  assert.deepEqual([await openWith(sam), await bank(sam), await bank(lerato)], [left ? [left] : [], 4400 + paid, 5000 - paid]);
  assert.deepEqual([await spent(sam), await spent(lerato)], [600, 600]);
}

test('a payment that both write down is one payment, whoever is first', async () => {
  // The one who paid first, and the other one confirms, or types it too.
  await app.talk(lerato, [['paid Sam 100', '*R 100.00* paid back to Sam Smith', 'no new spending, because Dinner counted already', 'I will ask Sam Smith']]);
  const [question] = await notices(sam);
  assert.match(question.text, /\*Lerato M\* says they paid you back \*R 100\.00\*\. Did you get it\?/);
  await app.tap(sam, question.buttons[0].id);
  await isRight(200, 100);
  await app.talk(lerato, [['paid Sam 50', 'I will ask Sam Smith']]);
  assert.equal((await app.say(sam, 'Lerato paid me 50')).length, 1, 'there is nothing left to ask');
  await isRight(150, 150);

  // The one who got it first. That counts for everything, also when nothing is open any more.
  await app.talk(sam, [['Lerato paid me 50', 'Still open with Lerato: R 100.00']]);
  await app.talk(lerato, [['paid Sam 50', '*R 50.00* paid back to Sam Smith, who has ticked it off', 'no new spending', 'R 4,800.00']]);
  await isRight(100, 200);
  await app.talk(sam, [['Lerato paid', 'All settled']]);
  await app.talk(lerato, [['paid Sam R 100', 'who has ticked it off']]);
  await isRight(0, 300);
  assert.deepEqual([await notices(sam), await notices(lerato)], [[], []]);

  // From here on it is money that stays in the house, unless they say what it was for.
  await app.talk(lerato, [['paid Sam 100', '🔁 *R 100.00* to Sam Smith. It stays in your household, so it does not count as spent', 'R 4,600.00'], ['undo', 'did not move'], ['paid Sam 100 for a haircut', '✅ *Sam*: *R 100.00*']]);
});

test('paying the same amount twice is two payments', async () => {
  await app.talk(lerato, [['paid Sam 100', 'I will ask'], ['paid sam 100', 'You told me that already: R 100.00 paid back to Sam Smith, who still has to tick it off']]);
  await app.talk(sam, [['owed'], ['[Yes, tick it off]', 'Still open with Lerato: R 200.00']]);
  await app.talk(lerato, [['paid Sam 100', 'I will ask Sam Smith']]);
  assert.equal(await bank(lerato), 4800);

  // While the first one is not confirmed yet, they can say so.
  await app.talk(lerato, [['paid Sam 50', 'I will ask'], ['paid Sam 50', 'You told me that already'], ['[Another payment]', '*R 50.00* paid back']]);
  await app.talk(lerato, [['owed', 'You owe *Sam Smith* R 200.00 (Dinner). You paid it, once Sam Smith confirms that'], ['paid Sam', 'You told me that already: R 200.00']]);
  await app.talk(lerato, [['paid Sam another 70', 'Nothing more is open with Sam Smith, so what were the *R 70.00* for?'], ['undo', 'Open again']]);
  const { asked } = (await call(sam, 'GET', '/debts')).people[0];
  assert.deepEqual(asked.map(q => q.amount), [100, 50, 50]);
  for (const { id } of asked) await call(sam, 'POST', '/debts/answer', { question: id, isRight: true });
  await isRight(0, 300);
});

test('all of it is all that they did not mention yet, also on another day', async () => {
  await app.talk(lerato, [['paid Sam 100', 'R 100.00'], ['paid Sam', '*R 200.00* paid back']]);
  await app.prisma.notice.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
  await app.prisma.debt.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
  await app.talk(lerato, [['paid Sam', 'You told me that already: R 300.00']]);
  assert.equal(await bank(lerato), 4700);
  // A new expense is not what they paid for.
  await app.talk(sam, [['groceries 100 split with Lerato']]);
  const [card] = (await call(lerato, 'GET', '/debts')).atHome;
  assert.deepEqual([card.person, card.amount, card.waiting], ['Sam Smith', 350, 300]);
  await app.talk(lerato, [['paid Sam 100 for dinner', 'more* than was open'], ['undo'], ['paid Sam', '*R 50.00* paid back']]);

  // An expense that is gone leaves a question about nothing. It must not stand in the way of the next one.
  await call(sam, 'POST', '/debts/settle', { person: 'Lerato' });
  await app.talk(sam, [['lunch 200 split with Lerato']]);
  await app.talk(lerato, [['paid Sam', '*R 100.00* paid back']]);
  await app.prisma.receipt.deleteMany({ where: { merchant: 'Lunch' } });
  await app.talk(sam, [['pizza 160 split with Lerato']]);
  await app.talk(lerato, [['paid Sam', '*R 80.00* paid back']]);
});

test('a question is answered once', async () => {
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  const [{ buttons: [yes, no] }] = await notices(sam);
  await app.tap(sam, yes.id);
  assert.match((await app.tap(sam, yes.id))[0].text, /ticked off already, or taken back\. Lerato still owes you \*R 200\.00\*/);
  assert.match((await app.tap(sam, no.id))[0].text, /answered that one already/);
  await isRight(200, 100);

  // Typed first, or taken back.
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  const [{ buttons: [typed] }] = await notices(sam);
  await app.talk(sam, [['Lerato paid me 100', 'Still open with Lerato: R 100.00']]);
  assert.match((await app.tap(sam, typed.id))[0].text, /ticked off already/);
  await isRight(100, 200);
  await app.talk(lerato, [['paid Sam 60', 'I will ask']]);
  const [{ buttons: [takenBack] }] = await notices(sam);
  await app.talk(lerato, [['undo', 'Open again with Sam Smith'], ['owed', 'R 100.00 (Dinner)\n']]);
  assert.match((await app.tap(sam, takenBack.id))[0].text, /or taken back\. Lerato still owes you \*R 100\.00\*/);
  await app.talk(sam, [['Lerato paid', 'All settled']]);
  assert.match((await app.tap(sam, takenBack.id))[0].text, /not open any more/);
  assert.deepEqual([await openWith(sam), await bank(lerato)], [[], 4800]);
});

test('"no" stays on the list, and the other one hears about it', async () => {
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  const [{ buttons: [, no] }] = await notices(sam);
  assert.match((await app.tap(sam, no.id))[0].text, /It stays on the list, and I will tell Lerato M/);
  const [told] = await notices(lerato);
  assert.match(told.text, /\*Sam Smith\* did not tick off the \*R 100\.00\* you paid back/);
  assert.deepEqual([await openWith(sam), (await call(lerato, 'GET', '/debts')).atHome[0].waiting], [[300], 0]);

  // From the dashboard. Nobody answers for somebody else, or anything but a question.
  await app.talk(lerato, [['paid Sam 80', 'I will ask']]);
  const [{ id }] = (await call(sam, 'GET', '/debts')).people[0].asked;
  for (const [who, question] of [[lerato, id], [sam, 'got:x'], [sam, undefined], [sam, { a: 1 }], [sam, `repaid:${sam.id}:80:x`]]) {
    for (const right of [true, false]) assert.equal((await app.api(who, 'POST', '/debts/answer', { question, isRight: right })).status, 404);
  }
  assert.deepEqual(await call(sam, 'POST', '/debts/answer', { question: id, isRight: false }), { settled: 0, left: null });
  assert.equal((await app.api(sam, 'POST', '/debts/answer', { question: id, isRight: true })).status, 404);
  assert.match((await notices(lerato))[0].text, /R 80\.00/);
});

test('undo puts back what was asked, and what was noted', async () => {
  // Sam confirms by mistake.
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  const [{ buttons: [yes] }] = await notices(sam);
  await app.tap(sam, yes.id);
  await app.talk(sam, [['undo', 'Open again with Lerato'], ['owed', 'Lerato says they paid you back *R 100.00*'], ['[Yes, tick it off]', 'R 200.00'], ['undo'], ['Lerato paid me 100', 'R 200.00']]);
  await isRight(200, 100);
  await app.talk(lerato, [['undo', 'Sam Smith has ticked that off, so it stays']]);
  await isRight(200, 100);

  // Sam notes it, and it was not so: then Lerato's own note is a new one.
  await app.talk(sam, [['Lerato paid me 50', 'R 150.00'], ['undo', 'Open again']]);
  await app.talk(lerato, [['paid Sam 50', 'I will ask Sam Smith'], ['it was 60', '*R 60.00* paid back'], ['undo', 'Back to how it was', '*R 50.00* paid back'], ['undo', 'Open again']]);
  assert.deepEqual([await notices(sam), await bank(lerato)], [[], 4900]);

  // Lerato takes back what Sam had noted first. It can be noted again.
  await app.talk(sam, [['Lerato paid me 50', 'R 150.00']]);
  await app.talk(lerato, [['paid Sam 50', 'has ticked it off'], ['undo', 'Open again'], ['paid Sam 50', 'has ticked it off']]);
  await isRight(150, 150);
});

test('another amount than the one they noted themselves gets a warning', async () => {
  await app.talk(sam, [['Lerato paid me 120', 'R 180.00']]);
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  assert.match((await notices(sam))[0].text, /Did you get it\?\n_You noted R 120\.00 from them already \(today\)\. Only say yes if this is another payment\._/);
  // A payment from last week is another one.
  await app.prisma.notice.updateMany({ where: { dedupeKey: { startsWith: 'got:' } }, data: { createdAt: new Date(Date.now() - 6 * 86_400_000) } });
  await app.talk(lerato, [['paid Sam 80', 'I will ask']]);
  assert.match((await notices(sam))[0].text, /R 80\.00\*\. Did you get it\?$/);
});

test('a housemate is one person, and somebody else with that name is not', async () => {
  await app.talk(sam, [
    ['pizza 100 split with lerato m'], ['owed', '*Lerato m* owes you R 350.00'],
    ['taxi 80 split with Lerato Khumalo'], ['owed', '*Lerato Khumalo* owes you R 40.00'],
  ]);
  await app.talk(lerato, [['owed', 'R 350.00 (Pizza and Dinner)'], ['paid Sam Jones 200', '✅ *Sam Jones*: *R 200.00*'], ['undo'], ['paid Sam', '*R 350.00*']]);
  await app.talk(sam, [['Lerato paid', 'All settled with Lerato m (R 350.00)'], ['owed', /^((?!Lerato m).)*Lerato Khumalo\* owes you R 40\.00/s]]);
  // What a friend pays back comes from outside, so the household spent less.
  assert.equal(await spent(sam), 740);
  await call(sam, 'PATCH', '/me', { name: 'Sâm Smith' });
  await app.talk(lerato, [['bread 20 split with sam'], ['owed', '*Sam* owes you R 10.00']]);
  await app.talk(sam, [['owed', 'You owe *Lerato M* R 10.00 (Bread)']]);
});

test('their own note and the one of the housemate are paid together', async () => {
  const own = ['I owe Sam 100 for lunch', 'You owe Sam *R 100.00*'];
  await app.talk(lerato, [
    own, ['paid Sam 300', '*R 300.00* paid back to Sam Smith'], ['undo'],
    ['paid Sam 100', 'All settled with Sam (R 100.00)', 'Did you log lunch already?'], ['undo'],
    ['paid Sam 50 for dinner', '*R 50.00* paid back to Sam Smith'], ['undo'], ['paid Sam 50 for lunch', 'Still open with Sam: R 50.00'], ['undo'],
    ['paid Sam 350', 'What you noted yourself is settled (R 100.00)', '*R 250.00* paid back to Sam Smith', 'I will ask Sam Smith'],
  ]);
  assert.equal(await bank(lerato), 4650);
  await app.talk(lerato, [['undo', 'Open again'], ['owed', 'You owe *Sam* R 100.00', 'You owe *Sam Smith* R 300.00 (Dinner)\n']]);
  assert.equal(await bank(lerato), 5000);
  await app.talk(lerato, [['paid Sam', '(R 100.00)', '*R 300.00* paid back']]);
  assert.deepEqual([await bank(lerato), (await notices(sam)).map(n => /R 300\.00/.test(n.text))], [4600, [true]]);
});

test('someone who left can still have their payment confirmed', async () => {
  await app.talk(lerato, [['paid Sam 100', 'I will ask']]);
  await call(lerato, 'POST', '/household/leave', {});
  const { buttons: [yes] } = (await notices(sam)).find(n => n.buttons.length);
  assert.match((await app.tap(sam, yes.id))[0].text, /Still open with Lerato: R 200\.00/);
});

// ── One of them leaves ───────────────────────────────────────────────────────

const listOf = async who => (await call(who, 'GET', '/debts')).people.map(p => [p.person, p.amount]);

test('whoever leaves takes along what they still owe', async () => {
  await app.talk(lerato, [['paid Sam 100', 'I will ask Sam Smith'], ['leave household', 'Leave *Home*?'], ['yes', 'You left *Home*', 'You still owe Sam Smith *R 200.00* (Dinner). That is on your own list now']]);
  assert.deepEqual([await listOf(lerato), await listOf(sam)], [[['Sam Smith', -200]], [['Lerato', 300]]]);
  const [left, question] = await notices(sam);
  assert.match(left.text, /\*Lerato M\* is no longer in \*Home\*, and what they logged went with them\.\nWhat they owe you stays on your list\./);
  assert.match(question.text, /says they paid you back \*R 100\.00\*/);
  await app.tap(sam, question.buttons[0].id);
  assert.deepEqual(await listOf(sam), [['Lerato', 200]]);
  await app.talk(lerato, [['paid Sam 200', 'All settled with Sam Smith']]);
  assert.deepEqual(await listOf(lerato), []);
});

test('who stays keeps what they still owe the one who left', async () => {
  await call(sam, 'POST', '/household/leave');
  assert.match((await notices(lerato))[0].text, /\*Sam Smith\* is no longer in \*Home\*[\s\S]*You still owe Sam Smith \*R 300\.00\* \(Dinner\)\. That is on your own list now/);
  assert.deepEqual([await listOf(lerato), await listOf(sam)], [[['Sam Smith', -300]], [['Lerato', 300]]]);
});

test('what they wrote down themselves is not written down twice', async () => {
  await app.talk(lerato, [['I owe Sam 300 for dinner', 'You owe Sam *R 300.00*']]);
  await call(sam, 'POST', '/household/leave');
  assert.deepEqual(await listOf(lerato), [['Sam', -300]]);
  assert.doesNotMatch((await notices(lerato))[0].text, /You still owe/);
});

test('another debt that they wrote down does not take the place of this one', async () => {
  await app.talk(lerato, [['I owe Sam 100 for airtime', 'You owe Sam *R 100.00*']]);
  await call(lerato, 'POST', '/household/leave');
  assert.deepEqual((await app.prisma.debt.findMany({ where: { userId: lerato.id }, orderBy: { amount: 'asc' } })).map(d => [d.person, d.amount, d.note]), [['Sam Smith', -300, 'Dinner'], ['Sam', -100, 'airtime']]);
});

test('somebody who is taken out of the household hears about it', async () => {
  await call(sam, 'DELETE', `/household/members/${lerato.id}`);
  assert.match((await notices(lerato))[0].text, /\*Sam Smith\* took you out of \*Home\*\. Your own expenses came with you[\s\S]*You still owe Sam Smith \*R 300\.00\*/);
  assert.equal((await fresh(lerato)).householdId, null);
  assert.equal((await app.api(lerato, 'DELETE', `/household/members/${sam.id}`)).status, 404);
});
