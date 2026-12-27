// Budgets, bills, goals, debts, trips, tax and sharing, as used in chat.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

let app;
let user;
before(async () => { app = await startApp(); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const say = async (text, who = user) => (await app.say(who, text)).map(m => m.text).join('\n');
const fresh = who => app.prisma.user.findUnique({ where: { id: who.id } });
const button = (message, title) => {
  const found = [...message.buttons, ...message.rows].find(b => b.title.includes(title));
  assert.ok(found, `no "${title}" in ${JSON.stringify(message.buttons)}`);
  return found.id;
};
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const add = (data, who = user) => app.prisma.receipt.create({
  data: { userId: who.id, merchant: 'X', category: 'other', total: 1, homeTotal: data.total ?? 1, date: new Date(`${day(0)}T00:00:00Z`), householdId: who.householdId, ...data },
});

// ── Budgets ──────────────────────────────────────────────────────────────────

test('a budget warns once at 80% and once at 100%', async () => {
  await say('budget groceries 1000');
  assert.doesNotMatch(await say('groceries 700'), /🟠|🔴/);
  assert.match(await say('groceries 150'), /🟠.*Groceries.*85%/);
  assert.doesNotMatch(await say('groceries 20'), /🟠|🔴/);
  assert.match(await say('groceries 200'), /🔴.*over budget by R 70/);
  assert.doesNotMatch(await say('groceries 10'), /🟠|🔴/);
});

test('over by a few cents is said in cents', async () => {
  await say('budget dining 100');
  await say('lunch 50.03');
  assert.match(await say('dinner 50.03'), /over budget by R 0\.06 \(R 100\.06 of R 100\.00\)/);
  assert.match(await say('coffee 20'), /Coffee/);
  assert.match(await say('budgets'), /over budget by R 20 \(R 120 of R 100\)/);
});

test('jumping past 100% gives one warning, not two', async () => {
  await say('budget groceries 1000');
  const text = await say('groceries 1500');
  assert.equal(text.match(/🔴|🟠/g).length, 1);
});

test('the total budget, and expenses outside this month', async () => {
  await say('budget total 1000');
  await add({ total: 5000, date: new Date('2026-01-15T00:00:00Z') });
  assert.match(await say('budgets'), /Total spending.*0%/);
  assert.match(await say('coffee 850'), /Total spending.*85%/);
});

test('a rollover budget carries over what was left', async () => {
  await say('budget groceries 1000 with rollover');
  const [y, m] = day(0).split('-').map(Number);
  const lastMonth = new Date(Date.UTC(y, m - 2, 10));
  await app.prisma.budget.updateMany({ data: { carryFrom: lastMonth.toISOString().slice(0, 10) } });
  await add({ category: 'groceries', total: 600, date: lastMonth });
  const text = await say('budgets');
  assert.match(text, /R 1,400 used/);
  assert.match(text, /\+R 400 from before/);

  // Whether what is left of a month moves on, as the dashboard shows it.
  const carries = async when => (await app.api(user, 'GET', `/budgets?month=${when.toISOString().slice(0, 7)}`)).data.budgets.map(b => b.carries);
  assert.deepEqual([await carries(new Date()), await carries(lastMonth), await carries(new Date(Date.UTC(y, m - 3, 10)))], [[true], [true], [false]]);
  await say('budget groceries 1000 without rollover');
});

test('removing a budget', async () => {
  await say('budget groceries 1000');
  assert.match(await say('remove groceries budget'), /Removed the budget/);
  assert.equal(await app.prisma.budget.count(), 0);
});

test('several budgets in one message are each set, and undo takes all of them back', async () => {
  const budgets = async () => (await app.prisma.budget.findMany({ orderBy: { category: 'asc' } })).map(b => [b.category, b.amount]);
  await say('budget transport 400');
  for (const message of ['budget groceries 3000, petrol 1500', 'budget: groceries 3000, petrol 1500', 'budget groceries 3000 and petrol 1500', 'budget groceries 3000\npetrol 1500']) {
    assert.match(await say(message), /\*2 budgets set\*[^]*Groceries[^]*Fuel/, message);
    assert.deepEqual(await budgets(), [['gas', 1500], ['groceries', 3000], ['transport', 400]], message);
    assert.match(await say('undo'), /2 budgets are as they were before/);
    assert.deepEqual(await budgets(), [['transport', 400]], `undo ${message}`);
  }
  assert.match(await say('budget transport 500, groceries 3000'), /2 budgets set/);
  await say('undo');
  assert.deepEqual(await budgets(), [['transport', 400]], 'one that was there goes back to what it was');
  assert.match(await say('budget transport and fuel 2000'), /A budget is for one category, and transport and fuel can be \*Transport\* or \*Fuel\*/);
  assert.match(await say('budget transport and nonsense 2000'), /don't have a category called "transport and nonsense"/);
  assert.match(await say('budget personal care 300'), /Budget set[^]*Personal care/);
});

test('a budget is taken away by its name, with or without "the"', async () => {
  for (const message of ['delete the groceries budget', 'remove budget for groceries', 'remove my groceries budget']) {
    await say('budget groceries 1000');
    assert.match(await say(message), /Removed the budget for Groceries/, message);
    assert.equal(await app.prisma.budget.count(), 0, message);
  }
  assert.match(await say('delete the groceries budget'), /could not find that budget/);
});

// ── Bills ────────────────────────────────────────────────────────────────────

test('paying a bill logs it, moves the due date and notices a new price', async () => {
  await say(`netflix 199 monthly on the ${Number(day(2).slice(8))}`);
  const text = await say('paid netflix 229');
  assert.match(text, /Counts as your Netflix bill/);
  assert.match(text, /went from R 199\.00 to R 229\.00/);
  const bill = await app.prisma.recurring.findFirst();
  assert.equal(bill.amount, 229);
  assert.ok(bill.nextDue > new Date(`${day(20)}T00:00:00Z`));
  // Undo puts the bill back as well.
  await say('undo');
  assert.equal(await app.prisma.receipt.count(), 0);
  const back = await app.prisma.recurring.findFirst();
  assert.equal(back.nextDue.toISOString().slice(0, 10), day(2));
  assert.equal(back.lastPaidAt, null);
});

test('an ordinary expense or slip counts as the bill too, a different amount does not', async () => {
  await say('gym 500 monthly');
  assert.match(await say('gym 500'), /Counts as your Gym bill/);
  assert.doesNotMatch(await say('gym 90'), /Counts as/);
});

test('instalments end by themselves', async () => {
  await say('bill couch 500 monthly for 2 payments');
  await say('paid couch');
  assert.match(await say('paid couch'), /already logged Couch for today/);
  assert.match(await say('paid couch 500'), /last payment for Couch/);
  assert.equal((await app.prisma.recurring.findFirst()).active, false);
});

test('the paid button works once per due date', async () => {
  const [saved] = await app.say(user, 'gym 500 monthly');
  await app.tap(user, button(saved, 'Paid today'));
  const [again] = await app.tap(user, button(saved, 'Paid today'));
  assert.match(again.text, /already logged Gym/);
  assert.equal(await app.prisma.receipt.count(), 1);
});

test('changing the day through the button', async () => {
  const [saved] = await app.say(user, 'gym 500 monthly');
  await app.tap(user, button(saved, 'Change day'));
  assert.match(await say('the 25th'), /Gym[^]*Next due/);
  const bill = await app.prisma.recurring.findFirst();
  assert.deepEqual([bill.anchorDay, bill.nextDue.getUTCDate()], [25, 25]);
});

test('the 31st stays the 31st after a short month', async () => {
  const { shiftDue } = await import('../src/services/recurring.js');
  const bill = { frequency: 'monthly', anchorDay: 31 };
  const dates = ['2027-01-31'];
  for (let i = 0; i < 3; i++) dates.push(shiftDue(bill, dates.at(-1)));
  assert.deepEqual(dates, ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
});

test('expenses that repeat are recognised, once', async () => {
  for (const back of [92, 61, 31, 1]) await add({ merchant: 'Showmax', category: 'subscriptions', total: 99, date: new Date(`${day(-back)}T00:00:00Z`) });
  const { suggestRecurring, answerSuggestion } = await import('../src/services/recurring.js');
  const [found] = await suggestRecurring(user, day(0));
  assert.deepEqual([found.merchant, found.frequency, found.amount], ['Showmax', 'monthly', 99]);
  await answerSuggestion(user, found.key, false, day(0));
  assert.equal((await suggestRecurring(user, day(0))).length, 0);
});

// ── Goals, debts, money left ─────────────────────────────────────────────────

test('saving towards a goal until it is reached', async () => {
  await say('goal holiday 1000');
  assert.match(await say('save 400 holiday'), /R 400 of R 1,000 \(40%\)/);
  assert.match(await say('save 600 holiday'), /🎉/);
  assert.match(await say('take 100 from holiday'), /R 900 of R 1,000/);
  assert.equal((await app.prisma.goal.findFirst()).completedAt, null);
});

test('money used from a goal comes out of it, and is not made up as an expense', async () => {
  await say('goal holiday 10000');
  await say('save 2000 holiday');
  assert.match(await say('used 500 of the holiday money'), /Took out R 500\.00[^]*R 1,500 of R 10,000[^]*not counted as spent yet/);
  assert.match(await say('undo'), /Holiday stands at R 2,000/);
  assert.match(await say('spent 300 from my holiday fund'), /Took out R 300\.00[^]*R 1,700 of R 10,000/);
  assert.equal(await app.prisma.receipt.count(), 0);
  assert.match(await say('used 50 of my airtime'), /R 50\.00/); // no goal of that name: an expense as before
  assert.deepEqual([(await app.prisma.goal.findFirst()).saved, await app.prisma.receipt.count()], [1700, 1]);
});

test('a goal that is due within a month says what is still to go, not an amount a month', async () => {
  const soon = day(20);
  await app.prisma.goal.create({ data: { userId: user.id, name: 'Holiday', target: 10000, deadline: new Date(`${soon}T00:00:00Z`) } });
  const text = await say('goals');
  if (soon.slice(0, 7) === day(0).slice(0, 7)) assert.match(text, /R 10,000 to go by /);
  assert.doesNotMatch(text, /R 10,000 a month/);
  await app.prisma.goal.create({ data: { userId: user.id, name: 'Car', target: 10000, deadline: new Date(`${day(150)}T00:00:00Z`) } });
  assert.match(await say('goals'), /R 2,[05]00 a month to get there by/);
});

test('"put 1000 in savings" goes to the savings account when no goal is called that', async () => {
  await say('balance 5000');
  await say('balance savings 5000');
  assert.match(await say('put 1000 in savings'), /\*R 1,000\.00\* from Bank account to Savings/);
  assert.deepEqual((await app.prisma.transfer.findMany()).map(t => t.amount), [1000]);
});

test('splitting, part payments and settling', async () => {
  await say('dinner 300 split with Sam and Thandi');
  assert.match(await say('owed'), /Sam.*R 100\.00[\s\S]*Thandi.*R 100\.00/);
  await say('settle Sam 40');
  assert.match(await say('owed'), /Sam.*R 60\.00/);
  await say('borrowed 500 from Thandi');
  assert.match(await say('owed'), /owe Thandi R 400\.00|you owe \*?Thandi\*? R 400\.00/i);
  await say('settle Thandi');
  assert.doesNotMatch(await say('owed'), /Thandi/);
});

test('splitting while logging: names, a day, a shop and what it was for', async () => {
  const debts = async () => (await app.prisma.debt.findMany({ orderBy: [{ createdAt: 'asc' }, { person: 'asc' }], include: { receipt: true } }))
    .map(d => [d.person, d.amount, d.receipt.merchant, d.receipt.date.toISOString().slice(0, 10)]);
  const cases = {
    'dinner 600 split with Lerato yesterday': [['Lerato', 300, 'Dinner', day(-1)]],
    "dinner 600 split with Sam and Thabo at Nando's": [['Sam', 200, "Nando's", day(0)], ['Thabo', 200, "Nando's", day(0)]],
    'split 300 with Sam for pizza yesterday': [['Sam', 150, 'Pizza', day(-1)]],
    'uber 90 shared with Sam': [['Sam', 45, 'Uber', day(0)]],
    'dinner 600 half with my brother': [['Brother', 300, 'Dinner', day(0)]],
    'lunch 300 split between Sam, Lebo and me': [['Lebo', 100, 'Lunch', day(0)], ['Sam', 100, 'Lunch', day(0)]],
  };
  for (const [text, want] of Object.entries(cases)) {
    await say(text);
    assert.deepEqual((await debts()).slice(-want.length), want, text);
    await app.prisma.debt.deleteMany();
  }
  for (const text of ['dinner 600 split 3 ways', 'dinner 600 split between 3 people', 'split 600 with 2 friends', 'split 600 between 3']) {
    assert.match(await say(text), /Split 3 ways, so R 200\.00 each\. Who with\?/, text);
    await say('no');
    await app.prisma.receipt.deleteMany(); // the same dinner once more is about the one of just now
  }
  const before = await app.prisma.receipt.count();
  app.state.answerAi = () => heard({ intent: 'other' });
  assert.match(await say('dinner 600 split with Sam 200'), /Sam owes you \*R 200\.00\*/, 'the sum behind a name is what they pay');
  await app.prisma.debt.deleteMany();
  await say('dinner 600 split with Sam 60%');
  assert.deepEqual([await app.prisma.receipt.count(), await debts()], [before + 1, []], 'a part in percent: better nothing than a guess');
});

test('what is left to spend subtracts bills and goals', async () => {
  await say('my income is 20000');
  user = await fresh(user);
  await say('rent 8000 monthly');
  await say('coffee 1000');
  assert.match(await say('left'), /R 11,000 left to spend/);
});

// ── Trips and tax ────────────────────────────────────────────────────────────

test('the travel logbook: trips, odometer and value', async () => {
  const text = await say('trip 100km from office to Sandton for client meeting');
  assert.match(text, /100 km.*business/);
  await say('private trip 20km');
  await say('odometer 50000');
  const trips = await app.prisma.trip.findMany({ orderBy: { km: 'desc' } });
  assert.deepEqual(trips.map(t => [t.km, t.isBusiness, t.origin, t.destination, t.reason]), [
    [100, true, 'office', 'Sandton', 'client meeting'], [20, false, null, null, null],
  ]);
  assert.equal((await app.prisma.odometer.findFirst()).reading, 50000);
  const [book] = await app.say(user, 'export logbook');
  assert.match(book.document.filename, /travel-logbook/);
});

test('a trip is only for business when it says so: otherwise it asks, and remembers the place', async () => {
  const trips = async () => (await app.prisma.trip.findMany({ orderBy: { createdAt: 'asc' } })).map(t => [t.km, t.isBusiness, t.origin, t.destination, t.reason]);
  const talk = (...lines) => app.talk(user, lines, { single: true });
  for (const message of ['trip 30km to church', 'drove 30km to church', '30km church', 'trip 80km']) await talk([message, 'was that for business, or private?']);
  assert.deepEqual(await trips(), [], 'nothing is saved before the answer');
  await talk(
    ['trip 30km to church', 'was that for business, or private?'], ['[Private]', '*30 km* private'], ['undo', 'Trip removed'],
    ['drove 31km to church yesterday'], ['private', '*31 km* private (Yesterday)'],
    ['trip 32km to church', '*32 km* private', 'like your last trip there'],
    ['30km site visit'], ['it was business', '*30 km* for business', 'site visit'],
    ['33km site visit', '*33 km* for business', 'like your last trip there'],
  );
  // What the words say is kept. Home to work is private for SARS.
  await talk(
    ['trip 12km to work', '*12 km* private', 'Driving between home and work is private for SARS'],
    ['trip 14km from the office to home', '*14 km* private'],
    ['drove to pretoria for work 62km', '*62 km* for business'],
    ['from home to client 45km', '*45 km* for business', 'home → client'],
    ['work trip 20km to midrand', '*20 km* for business'],
    ['business trip 9km to church', '*9 km* for business'],
    ['trip 8km to the mall private', '*8 km* private'],
  );
  assert.deepEqual(await trips(), [
    [31, false, null, 'church', null], [32, false, null, 'church', null], [30, true, null, null, 'site visit'], [33, true, null, null, 'site visit'],
    [12, false, null, 'work', null], [14, false, 'the office', 'home', null], [62, true, null, 'pretoria', 'work'], [45, true, 'home', 'client', null],
    [20, true, null, 'midrand', null], [9, true, null, 'church', null], [8, false, null, 'the mall', null],
  ]);
  // The question is not an expense: the next "private" is about what came after it.
  await talk(['trip 5km to gym'], ['coffee 45'], ['private', 'Coffee']);
  assert.equal(await app.prisma.trip.count(), 11);
});

test('the tax overview adds up what was kept for tax', async () => {
  await say('donation 500 to SPCA');
  await say('tax donation');
  await say('laptop stand 600');
  await say('for work');
  const text = await say('tax');
  assert.match(text, /R 500/);
  assert.match(text, /R 600/);
  assert.match(text, /2 of these have no slip attached/);
});

test('one expense for work without a slip is one', async () => {
  await say('laptop 6000 for work');
  assert.match(await say('tax'), /1 of these has no slip attached\.\n⚠️ 1 above R 5,000 lacks a VAT or invoice number/);
});

test('a time in which more came back than was spent', async () => {
  await say('refund 200 at spar');
  await say('lunch 180');
  const text = await say('this week');
  assert.match(text, /\*R 20\.00 more came back\* than you spent/);
  assert.match(text, /Eating out: R 180\.00/);
  assert.match(text, /Groceries: -R 200\.00$/m);
});

// ── Household ────────────────────────────────────────────────────────────────

async function makeHousehold() {
  const text = await say('create household The Dube family');
  const code = text.match(/\b[A-Z2-9]{8}\b/)[0];
  const partner = await app.user({ name: 'Thandi' });
  await say(`join ${code}`, partner);
  user = await fresh(user);
  return { partner: await fresh(partner), code };
}

test('a household shares expenses, except private ones', async () => {
  const { partner } = await makeHousehold();
  await say('coffee 45');
  assert.match(await say('gift for Thandi 500'), /Thandi can see this\. Send \*private\* to hide it/);
  assert.doesNotMatch(await say('private'), /can see this/);
  await say('petrol 700', partner);
  const mine = await say('summary');
  assert.match(mine, /R 1,245\.00/);
  assert.match(mine, /👪 .*Thandi R 700.*you R 545/);
  assert.match(await say('summary', partner), /R 745\.00/);
  assert.match(await say('my summary'), /R 545\.00/);
});

test('what is marked private while it is logged is never seen by the others', async () => {
  const { partner } = await makeHousehold();
  const inHousehold = await say('coffee 45');
  assert.doesNotMatch(inHousehold, /🔒/);
  for (const text of ['ring 9000 private', 'private: flowers 300', 'lingerie 800 #private', "gift 350, don't tell Thandi", 'dinner 600 split with Alex, private']) assert.match(await say(text), /🔒 Private/, text);
  assert.match(await say('taxi 80, perfume 700 private'), /Taxi.*R 80\.00 \(Today\)\n.*Perfume.*R 700\.00 \(Today\) 🔒/);
  assert.match(await say('410 private'), /What was the \*R 410\.00\* 🔒 for/);
  assert.match(await say('necklace'), /Necklace.*🔒 Private/s);
  assert.match(await say('420'), /What was the \*R 420\.00\* for/);
  assert.match(await say('keep it private'), /\*R 420\.00\* 🔒 for/);
  assert.match(await say('earrings'), /Earrings.*🔒 Private/s);

  const secrets = /\b(?:ring|flowers|lingerie|gift|dinner|perfume|necklace|earrings)\b|R (?:9.?000|300|800|350|600|700|410|420)\b/i;
  for (const text of ['recent 20', 'summary', 'search gift', 'search ring', 'how much on gifts this month', "what's my biggest expense", 'household', 'what did Sam spend this month']) {
    // Without the words of their own question, and without the example in the household text.
    assert.doesNotMatch((await say(text, partner)).replace(/"[^"]*"|Gifts & giving|\*gift 350 private\*/g, ''), secrets, text);
  }
  const { entries } = (await app.api(partner, 'GET', '/receipts?view=all')).data;
  assert.deepEqual(entries.map(e => e.merchant).sort(), ['Coffee', 'Taxi']);
  assert.equal((await app.api(partner, 'GET', '/overview?view=all')).data.totals.spent, 125);
  assert.match(await say('recent'), /Earrings.*🔒/);

  assert.match(await say('netflix 199 monthly private'), /reply \*private\* to the payment/);
});

test('private can be taken back, and means nothing without a household', async () => {
  await say('coffee 45');
  assert.match(await say('private'), /Only you see your expenses/);
  const { partner } = await makeHousehold();
  await say('gift 350 private');
  assert.doesNotMatch(await say('recent', partner), /Gift/);
  assert.doesNotMatch(await say('not private'), /🔒/);
  assert.match(await say('recent', partner), /Gift/);
  assert.match(await say('undo'), /🔒 Private/);
  assert.doesNotMatch(await say('recent', partner), /Gift/);
  assert.match(await say('gift 90 not private'), /\*Gift\*: \*R 90\.00\*\n(?!.*🔒)/);
});

test('members cannot change what someone else logged', async () => {
  const { partner } = await makeHousehold();
  await say('coffee 45');
  const entry = await app.prisma.receipt.findFirst();
  await app.tap(partner, `ed:${entry.id}:delete`);
  await app.tap(partner, `setcat:${entry.id}:groceries`);
  assert.equal((await app.prisma.receipt.findFirst()).category, 'dining');
});

test('a shared budget counts everyone and tells the others', async () => {
  const { partner } = await makeHousehold();
  assert.match(await say('budget groceries 1000'), /for the household/);
  await say('groceries 500');
  assert.match(await say('groceries 400', partner), /🟠.*shared.*90%/);
  // The other member hears about it with their next message.
  assert.match(await say('coffee 10'), /———[\s\S]*Groceries.*90%/);
});

test('a budget that is "just for me" is not shared with the household', async () => {
  const { partner } = await makeHousehold();
  for (const message of ['budget petrol 1000 just for me', 'my budget transport 500', 'budget pets 200 private']) assert.match(await say(message), /Budget set, only for you/, message);
  assert.deepEqual((await app.prisma.budget.findMany({ orderBy: { amount: 'desc' } })).map(b => [b.category, b.amount, b.householdId]), [['gas', 1000, null], ['transport', 500, null], ['pets', 200, null]]);
  assert.match(await say('budgets', partner), /No budgets yet/);
});

test('leaving takes your own expenses along and closes an empty household', async () => {
  const { partner, code } = await makeHousehold();
  await say('coffee 45');
  await say('petrol 700', partner);
  const { householdId } = await fresh(partner);
  const [ask] = await app.say(partner, 'leave household');
  assert.match(ask.text, /become private\. The shared budgets stay with the others/);
  await app.tap(partner, ask.buttons[1].id);
  assert.equal((await fresh(partner)).householdId, householdId, 'they changed their mind');
  assert.match((await app.tap(partner, ask.buttons[0].id))[0].text, /You left/);
  assert.equal((await fresh(partner)).householdId, null);
  assert.match(await say('undo', partner), /To come back you need a new code/);
  assert.match(await say('summary'), /R 45\.00/);
  assert.match((await app.tap(partner, ask.buttons[0].id))[0].text, /no longer in that household/, 'an old button');
  const [askMe] = await app.say(user, 'leave household');
  await app.tap(user, askMe.buttons[0].id);
  assert.equal(await app.prisma.household.count(), 0);
  assert.equal(await app.prisma.receipt.count(), 2);
  assert.match(await say(`join ${code}`, partner), /does not work/);
  assert.match(await say('leave household'), /You are not in a household/);
});

test('the last one out of a household keeps its budgets', async () => {
  const { partner } = await makeHousehold();
  await say('budget groceries 6000');
  await say('budget total 20000');
  await say('my budget total 9000');
  const leave = async who => (await app.tap(who, (await app.say(who, 'leave household'))[0].buttons[0].id))[0].text;
  assert.match(await leave(partner), /The shared budgets stay with the others/);
  assert.match(await say('budgets', partner), /no budgets|budget groceries/i);
  assert.match(await leave(user), /Its budgets are yours now/);
  const budgets = await app.prisma.budget.findMany({ orderBy: { category: 'asc' } });
  assert.deepEqual(budgets.map(b => [b.category, b.amount, b.userId]), [['groceries', 6000, user.id], ['total', 9000, user.id]]);
});

test('a household says what is shared and what is not', async () => {
  assert.match(await say('household'), /Bills, accounts, goals and who owes you stay yours alone/);
  const { partner } = await makeHousehold();
  assert.match(await say('household'), /Bills, accounts, goals and who owes you stay yours alone/);
  await say('bill rent 9000 monthly');
  assert.match(await say('bills', partner), /No bills yet[\s\S]*keeps their own bills/);
});

test('an invite code works until someone leaves, and the owner hears who joins', async () => {
  const { partner, code } = await makeHousehold();
  assert.match(await say('coffee 45'), /———\n👋 \*Thandi\* joined The Dube family/);
  const [ask] = await app.say(partner, 'leave household');
  await app.tap(partner, ask.buttons[0].id);
  assert.match(await say(`join ${code}`, partner), /does not work/);
  assert.equal(await app.prisma.household.count(), 1);
});

test('a wrong invite code, and joining twice', async () => {
  assert.match(await say('join AAAA2222'), /does not work/);
  const { code } = await makeHousehold();
  assert.match(await say(`join ${code}`), /already in a household/);
});

// ── Account ──────────────────────────────────────────────────────────────────

test('settings: summaries, reminders and currency', async () => {
  await say('stop summary');
  await say('stop reminders');
  let row = await fresh(user);
  assert.deepEqual([row.summaries, row.reminders], [false, false]);
  await say('start summary');
  await add({ total: 180, homeTotal: 180 });
  await say('currency USD');
  row = await fresh(user);
  assert.deepEqual([row.summaries, row.currency], [true, 'USD']);
  assert.equal((await app.prisma.receipt.findFirst()).homeTotal, 10); // R180 at 18
});

test('a new dashboard link stops the old one', async () => {
  const before = user.dashboardToken;
  await say('reset dashboard link');
  assert.notEqual((await fresh(user)).dashboardToken, before);
  assert.equal((await app.api(user, 'GET', '/me')).status, 401);
});

test('exports arrive as files', async () => {
  await say('coffee 45');
  for (const [text, name] of [['export', /\.xlsx$/], ['report', /\.pdf$/], ['my data', /\.(xlsx|json|zip|pdf)$/]]) {
    const sent = await app.say(user, text);
    const file = sent.find(m => m.document);
    if (text === 'my data' && !file) { assert.match(sent[0].text + (sent[0].link || ''), /dashboard|http/); continue; }
    assert.match(file.document.filename, name, text);
  }
});

test('an export says what is in it: the period, the category, the shop or the tag', async () => {
  await add({ merchant: 'Old', total: 70, category: 'groceries', date: new Date('2020-05-05T00:00:00Z') });
  for (const message of ['groceries 300', 'coffee 40 #braai', 'checkers 90']) await say(message);
  const sent = async text => { const [m] = await app.say(user, text); return m.document?.caption || m.text; };
  assert.match(await sent('export'), /: 3 entries/);
  assert.match(await sent('export everything'), /^📤 Everything: 4 entries/);
  assert.match(await sent('export all'), /Everything: 4 entries/);
  assert.match(await sent('export groceries'), /^📤 Groceries, .*: 2 entries/);
  assert.match(await sent('export all groceries'), /Groceries, everything: 3 entries/);
  assert.match(await sent('export checkers'), /Checkers, .*: 1 entry/);
  assert.match(await sent('export #braai'), /#braai, everything: 1 entry/);
  assert.match(await sent('export week'), /This week: 3 entries/);
  assert.match(await sent('export csv'), /3 entries.*This is an Excel file, because a chat cannot carry a CSV/);
  const [slips] = await app.say(user, 'export my slips');
  assert.match(slips.text, /cannot send the slips themselves here/);
  assert.ok(slips.link, 'with the way to the dashboard');
  assert.match(await sent('export my data'), /Everything you logged/);
  assert.match(await sent('export unicorns'), /didn't get that/);
});

test('the list of warranties says what the thing is, and not only the shop', async () => {
  await say('tv 8000 at makro');
  await say('warranty 2 years');
  assert.match(await say('warranties'), /\*Makro\*, tv \(R 8,000\.00\): warranty until/);
});

test('a month with only money coming in has no "0 expenses"', async () => {
  await say('salary 20000');
  const text = await say('summary');
  assert.match(text, /Spent: nothing yet\nReceived: R 20,000\.00/);
  assert.doesNotMatch(`${text}${await say('tax')}`, /0 expenses/);
});

test('erasing everything needs the exact words and removes all traces', async () => {
  const { partner } = await makeHousehold();
  await app.photo(user, { document_type: 'receipt', readable: true, merchant: 'Checkers', total: 50, items: [{ name: 'Milk', quantity: 1, unit_price: 50, total: 50 }], currency: 'ZAR', date: day(0), category: 'groceries', payment_method: 'Card', is_refund: false, unsure: [] });
  await say('budget total 5000');
  await say('netflix 199 monthly');
  await say('goal holiday 1000');
  await say('lent Sam 200');
  await say('trip 45km to client');
  await say('delete my data');
  assert.match(await say('yes'), /./);
  assert.ok(await fresh(user), '"yes" is not enough');
  await say('delete my data');
  assert.match(await say('erase everything'), /Everything is erased/);
  assert.equal(await fresh(user), null);
  for (const model of ['receipt', 'receiptItem', 'recurring', 'goal', 'debt', 'trip', 'messageRef', 'merchantRule']) {
    assert.equal(await app.prisma[model].count(), 0, model);
  }
  assert.equal(app.state.files.size, 0);
  assert.equal(await app.prisma.session.count({ where: { phone: user.phone } }), 0);
  assert.ok((await fresh(partner)).householdId, 'the other member keeps the household');
});
