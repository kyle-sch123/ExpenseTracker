// The price of a thing and what was paid of it are not two purchases: what was paid counts, and the rest can get a reminder.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { formatDay, nearestMonthDay, todayIn } = await import('../src/utils/dates.js');
const { readBalance, readFromSavings, readPartPaid } = await import('../src/bot/partPaid.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const today = () => todayIn('Africa/Johannesburg');
const talk = (...lines) => app.talk(user, lines);
const all = () => stored(app.prisma, today());

test('what is the price, what was paid, and what is left', () => {
  const read = text => { const part = readPartPaid(text, '2026-11-11'); return part && [part.what, part.paid, part.total, part.rest, ...(part.when || part.over ? [part.when || part.over] : [])]; };
  for (const [text, ...expected] of [
    ['school trip 1500, paid 750 so far', 'school trip', '750', 1500, 750],
    ['venue 3000, 500 deposit paid', 'venue', '500', 3000, 2500],
    ['paid 750 of the 1500 for the school trip', 'school trip', '750', 1500, 750],
    ['paid half of the school trip 750, other half due 20 nov', 'school trip', '750', 1500, 750, '20 nov'],
    ['paid 500 deposit for the venue, total is 3000', 'venue', '500', 3000, 2500],
    ['couch 6000, paid half now and half on the 25th', 'couch', '3000', 6000, 3000, 'on the 25th'],
    ['couch 6000, paid 2000, rest over 4 months', 'couch', '2000', 6000, 4000, '4 months'],
    ['plumber 1700, still owe him 700', 'plumber', '1000', 1700, 700],
    ['dentist 1200, paid 400, 800 outstanding', 'dentist', '400', 1200, 800],
    ['dress R1 500, paid R500 and the rest on payday', 'dress', 'R500', 1500, 1000, 'on payday'],
    ['lay by shoes 899, deposit 300', 'shoes', '300', 899, 599],
    ['haircut 180, paid 180', 'haircut', '180', 180, 0],
  ]) assert.deepEqual(read(text), expected, text);
  // The parts have to make the price, and other sentences with two amounts say something else.
  for (const text of ['dentist 1200, paid 400, 900 outstanding', 'coffee 45, lunch 120', 'groceries 500, 300 cash, 200 card', 'coffee 45, balance 12000', 'paid the plumber 500, balance 350',
    'dinner 640, sam paid 300', 'dinner 640, my half 320', 'salary 25000, paid 3000 rent', 'budget groceries 3000, 500 left', 'groceries 500, 200 left', 'taxi 30 now, 25 later', 'petrol 600, paid cash',
    'rent 8500, 450 on the 5th', 'car loan 200000, paid 150000 so far', 'spar 340, rest of the slip is for sam', 'fridge 6000, 12 payments of 550']) assert.equal(read(text), null, text);
  assert.deepEqual(readFromSavings('microwave 1200, taking 200 from savings'), { bought: 'microwave 1200', sum: '200', from: 'savings' });
  assert.equal(readFromSavings('moved 200 from savings'), null);
  assert.equal(readFromSavings('groceries 850 and petrol 600 from savings'), null, 'two things, and both are paid from there');
  assert.deepEqual(readFromSavings('dinner 640 at spur, 300 from savings'), { bought: 'dinner 640 at spur', sum: '300', from: 'savings' });
});

test('only what was paid counts, and the bot asks when the rest must be paid', async () => {
  await talk(
    ['school trip 1500, paid 750 so far', '*School Trip*: *R 750.00*', '750 of 1500', 'When must the other *R 750.00* be paid?'],
    ['friday', '🔔 *School Trip*: R 750.00 once'],
    ['paid the rest of the school trip', '*School Trip*: *R 750.00*', 'School Trip is off your list'],
  );
  assert.deepEqual((await all()).filter(line => !line.startsWith('bill')), ['School Trip 750 education "750 of 1500"', 'School Trip 750 education']);
  assert.equal(app.state.aiRequests.length, 0);
});

test('"no reminder" leaves only this one, and "yes" asks for the day', async () => {
  await talk(['mechanic 3500, paid 2000 so far', 'When must the other *R 1,500.00* be paid?'], ['no reminder', 'OK, I left it']);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).reminders, true, 'the other reminders go on');
  assert.deepEqual(await all(), ['Mechanic 2000 transport "2000 of 3500"']);
  await newUser();
  // It may have been a discount.
  await talk(['tv 5000, paid 4500', 'Is the other *R 500.00* still to be paid?'], ['it was on special', 'OK, I left it']);
  assert.deepEqual(await all(), ['Tv 4500 shopping "4500 of 5000"']);
  await newUser();
  await talk(['tv 5000, paid 4500', 'still to be paid?'], ['yes', 'On which day?'], ['tomorrow', '🔔 *Tv*: R 500.00 once']);
});

test('a day, a plan, a bill that is known, and other things around it', async () => {
  const [answer] = await app.say(user, 'mechanic 3500, paid 2000 cash rest next month');
  for (const part of ['*Mechanic*: *R 2,000.00*', 'Cash', '🔔 *Mechanic*: R 1,500.00 once']) assert.ok(answer.text.includes(part), answer.text);
  assert.ok(!answer.text.includes('off your list'), 'the reminder is for the rest, and not for what was paid just now');

  await newUser();
  await talk(['couch 6000, paid 2000, rest over 4 months', '*Couch deposit*: *R 2,000.00*', '*Couch*: R 1,000.00 monthly', 'R 4,000.00 in 4 payments']);
  await newUser();
  await talk(['bill rent 5500 monthly on the 1st'], ['rent 5500, paid 3000 so far', 'R 3,000.00 of your Rent bill so far, *R 2,500.00* to go']);
  await newUser();
  await talk(['coffee 45, school trip 1500, paid 750 so far', '*2 saved: R 795.00*', 'When must the other *R 750.00* be paid?']);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'School Trip 750 education "750 of 1500"']);
  await newUser();
  await talk(['petrol 600, lent sam 200, tv 5000 deposit 1000', 'Sam owes you *R 200.00*', 'When must the other *R 4,000.00* be paid?'], ['[↩️ Undo all]']);
  assert.deepEqual(await all(), []);
});

test('a part of it out of the savings is moved, and all of it is spent', async () => {
  await talk(['balance savings 5000, balance 8000'], ['microwave 1200, taking 200 from savings', '*Microwave*: *R 1,200.00*', '*R 200.00* from Savings to Bank account', '*Savings*: R 4,800.00', '*Bank account*: R 7,000.00']);
  await newUser();
  await talk(['microwave 1200, taking 200 from savings', '*Microwave*: *R 1,200.00*', '200 from savings']);
  assert.deepEqual(await all(), ['Microwave 1200 home "200 from savings"']);
});

test('what it came to with the tip or the delivery is no second purchase', async () => {
  for (const [text, says, line] of [
    ['dinner 300 with tip 330', 'incl. R 30.00 tip', 'Dinner 330 dining'], ['tv 5000, with delivery 5250', 'incl. 250 delivery', 'Tv 5250 shopping "incl. 250 delivery"'],
    ['doctor 650 claim from medical aid 500', '*Medical Aid* pays back *R 500.00* of it', 'Doctor 650 health'], ['doctor 650, claiming 500 from medical aid', 'The other R 150.00 counts as spent', 'Doctor 650 health'],
    ['paid a deposit of 1000 for the tv', '*Deposit*: *R 1,000.00*', 'Deposit 1000 shopping "tv"'],
  ]) {
    await newUser();
    await talk([text, says]);
    assert.equal((await all())[0], line, text);
  }
});

test('"paid cash" belongs to what is in front of it, and behind a list to all of it', async () => {
  const how = async text => { await newUser(); await app.say(user, text); return (await app.prisma.receipt.findMany({ orderBy: { total: 'asc' } })).map(e => `${e.merchant} ${e.paymentMethod}`); };
  assert.deepEqual(await how('groceries 850, paid cash, petrol 600'), ['Petrol null', 'Groceries Cash']);
  assert.deepEqual(await how('groceries 500, petrol 600, paid by card'), ['Groceries Card', 'Petrol Card']);
  assert.deepEqual(await how('rent 8500, paid. gym 450, paid'), ['Gym null', 'Rent null']);
});

test('"on payday" is the day of the salary on the list', async () => {
  const payday = nearestMonthDay(25, today(), true);
  const next = payday > today() ? payday : nearestMonthDay(25, `${today().slice(0, 7)}-28`, true);
  const due = `Due: ${formatDay(next, { today: today() })}`.slice(0, 7);
  await talk(['salary 25000 monthly on the 25th'], ['must pay the couch 3000 on payday', '🔔 *Couch*: R 3,000.00 once', due], ['tv 5000, paid 1000 deposit', 'When must the other'], ['payday', '🔔 *Tv*: R 4,000.00 once', due]);
  await newUser();
  await talk(['must pay the couch 3000 on payday', "I don't know when your payday is"], ['the 25th', '🔔 *Couch*: R 3,000.00 once']);
});

// ── What is left on a card, or in the bank ───────────────────────────────────

const each = async (texts, check) => { for (const text of texts) { await newUser(); await check(text); } };

test('the balance behind a purchase', () => {
  for (const [text, ...expected] of [
    ['airtime 50, balance 52', 'airtime 50', 52, false], ['data 99, balance 1.2gb', 'data 99', null, false], ['electricity 200, balance 45 units', 'electricity 200', null, false],
    ['petrol 600, balance 0', 'petrol 600', 0, false], ['petrol 600 bank balance 5400', 'petrol 600', 5400, true], ['petrol 600 balance is now 5 400', 'petrol 600', 5400, false],
  ]) {
    const { bought, amount, isBank } = readBalance(text) || {};
    assert.deepEqual([bought, amount, Boolean(isBank)], expected, text);
  }
  for (const text of ['balance 12000', 'coffee 45', 'coffee 45, savings balance 12000', 'balance savings 5000, balance 8000', 'new balance 1200', 'paid the balance 4500']) assert.equal(readBalance(text), null, text);
});

test('what is left on the meter or the card is a note', async () => {
  await each([['airtime 50, balance 52', 'balance 52'], ['electricity 200 balance 45.6 kwh left', 'balance 45.6 kwh'], ['myciti 50 balance 23', 'balance 23'], ['gift card 500, balance 150', 'balance 150']], async ([text, note]) => {
    await talk([text, '✅', `📝 ${note}`]);
    assert.deepEqual((await app.prisma.receipt.findMany()).map(e => e.note), [note], text);
    assert.equal(await app.prisma.account.count(), 0, text);
  });
});

test('what is in the bank after it', async () => {
  await each([['petrol 600, balance 5400', 5400], ['850 groceries, balance 11150', 11_150], ['petrol 600, balance 0', 0], ['paid the plumber 500 available balance 5400', 5400]], async ([text, balance]) => {
    await talk([text, '✅', '🏦 *Bank account*']);
    assert.deepEqual((await app.prisma.account.findMany()).map(a => a.balance), [balance], text);
  });
  // It is about what they have there: then it is no other sum, whatever was bought.
  await newUser();
  await talk(['balance 12000', '🏦'], ['paid the plumber 500, balance 11500', '✅ *Plumber*: *R 500.00*', 'exactly what I had', 'R 11,500.00']);
});

test('still to be paid, or in the bank: it asks', async () => {
  const [question, line] = ['Is the *R 350.00* what you still have to pay, or what is in your bank?', 'paid the plumber 500, balance 350'];
  await talk([line, '✅ *Plumber*: *R 500.00*', question], ['[🔔 Still to pay]', 'When must the other *R 350.00* be paid?'], ['friday', '🔔 *Plumber*: R 350.00 once']);
  assert.deepEqual(await all(), ['Plumber 500 home', 'bill Plumber 350 once']);
  await newUser();
  await talk([line, question], ['[🏦 In my bank]', '🏦 *Bank account*: R 350.00']);
  await each(['leave it out', 'no', 'neither', 'none of them', 'never mind'], async answer => {
    await talk([line, question], [answer, 'I left it as it is']);
    assert.deepEqual(await all(), ['Plumber 500 home'], answer);
  });
  // With 11 500 in the bank it is still not clear, and the plumber was paid from there.
  await newUser();
  await talk(['balance 12000', '🏦'], [line, 'R 11,500.00', question]);
  await each(['rent 8500, balance 3400', 'paid school fees 2000 balance 6000', 'loan 500 balance 3500', 'coffee 45, paid the plumber 500, balance 350'], text => talk([text, '✅', 'what you still have to pay, or what is in your bank?']));
});

test('the rest is paid: the name is not "Balance"', async () => {
  await each([
    'paid the remaining balance 4500 to the photographer', 'paid the balance of 4500 for the photographer', 'paid the photographer the balance of 4500', 'paid the photographer the remaining balance 4500',
    'paid the remaining 4500 to the photographer', 'paid the rest 4500 to the photographer',
  ], async text => {
    await talk([text, '✅ *Photographer*: *R 4,500.00*']);
    assert.deepEqual(await all(), ['Photographer 4500 other'], text);
  });
});
