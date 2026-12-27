// Typed messages and buttons: saving, correcting, undoing, editing.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

let app;
let user;
before(async () => { app = await startApp(); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const entries = (where = {}) => app.prisma.receipt.findMany({ where, orderBy: { createdAt: 'asc' } });
const only = async () => { const list = await entries(); assert.equal(list.length, 1); return list[0]; };
const say = async text => (await app.say(user, text)).map(m => m.text).join('\n');
const button = (message, title) => {
  const found = [...message.buttons, ...message.rows].find(b => b.title.includes(title));
  assert.ok(found, `no "${title}" in ${JSON.stringify([...message.buttons, ...message.rows].map(b => b.title))}`);
  return found.id;
};
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

test('a typed expense is saved with shop, category, date and payment', async () => {
  const [answer] = await app.say(user, 'R250 petrol at Engen yesterday, card #trip');
  const entry = await only();
  assert.deepEqual(
    [entry.type, entry.merchant, entry.total, entry.category, entry.paymentMethod, entry.date.toISOString().slice(0, 10), entry.tags],
    ['expense', 'Engen', 250, 'gas', 'Card', day(-1), ['trip']],
  );
  assert.match(answer.text, /Engen.*R 250\.00/);
  assert.equal(answer.to, user.phone);
});

test('several expenses in one message are undone together', async () => {
  const [answer] = await app.say(user, 'coffee 45, lunch 120 and taxi 30');
  assert.equal((await entries()).length, 3);
  assert.match(answer.text, /3 saved.*R 195\.00/);
  const [removed] = await app.tap(user, button(answer, 'Undo all'));
  assert.match(removed.text, /Removed 3 entries/);
  assert.equal((await entries()).length, 0);
});

test('an amount alone is asked about', async () => {
  assert.match(await say('120'), /What was the \*R 120\.00\* for/);
  await say("lunch at Nando's");
  const entry = await only();
  assert.deepEqual([entry.merchant, entry.total, entry.category], ["Nando's", 120, 'dining']);
});

test('a question left open does not swallow the next expense', async () => {
  await say('120');
  await say('coffee 45');
  const entry = await only();
  assert.deepEqual([entry.merchant, entry.total], ['Coffee', 45]);
});

test('a word without an amount is looked up, and a number right after it completes it', async () => {
  assert.match(await say('coffee'), /Nothing found: .*Eating out, this month\.\n\nTo log one now, just send the amount/);
  assert.match(await say('45 cash'), /Coffee.*R 45\.00/);
  const total = await say('coffee');
  assert.match(total, /R 45\.00/);
  assert.doesNotMatch(total, /To log one/);
  await say('it was 50'); // not an amount for a new one: the bot had not asked
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total, e.paymentMethod]), [['Coffee', 50, 'Cash']]);
  await say('coffee');
  await say('30');
  assert.deepEqual((await entries()).map(e => e.total), [50, 30]);
  assert.match(await say('fuel last month'), /Nothing found: .*Fuel/);
  assert.match(await say('60'), /What was the/);
});

test('an empty period says so, now and in the past', async () => {
  assert.match(await say('summary'), /Nothing logged yet\. Send me something like/);
  assert.match(await say('last week'), /Nothing was logged then\./);
});

test('money in is kept apart from money out', async () => {
  await say('salary 25000');
  await say('coffee 45');
  const [salary, coffee] = await entries();
  assert.deepEqual([salary.type, salary.category, coffee.type], ['income', 'salary', 'expense']);
  const text = await say('summary');
  assert.match(text, /Spent: \*R 45\.00\*/);
  assert.match(text, /Received: R 25,000\.00/);
});

test('foreign money is converted and both amounts are kept', async () => {
  const text = await say('hotel $100');
  const entry = await only();
  assert.deepEqual([entry.total, entry.currency, entry.fxRate, entry.homeTotal], [100, 'USD', 18, 1800]);
  assert.match(text, /\$100\.00 \(about R 1,800\.00\)/);
});

test('without an exchange rate the entry is flagged, and repaired later', async t => {
  const { rates } = app.state;
  t.after(() => { app.state.rates = rates; });
  app.state.rates = {};
  await say('hotel $100');
  assert.deepEqual((await only()).reviewReasons, ['no-rate']);
  app.state.rates = rates;
  const { repairExchangeRates } = await import('../src/services/expenses.js');
  assert.equal(await repairExchangeRates(), 1);
  const entry = await only();
  assert.deepEqual([entry.homeTotal, entry.needsReview], [1800, false]);
});

test('corrections change the last expense', async () => {
  await say('coffee 45');
  for (const [text, expected] of [
    ['it was 50', { total: 50 }],
    ['actually yesterday', { date: new Date(`${day(-1)}T00:00:00Z`) }],
    ['paid cash', { paymentMethod: 'Cash' }],
    ['#work #client', { tags: ['work', 'client'] }],
    ['for work', { isBusiness: true, taxCategory: 'business' }],
    ['note: with Thandi', { note: 'with Thandi' }],
    ['at Vida', { merchant: 'Vida e Caffè' }],
    ['warranty 1 year', {}],
  ]) {
    await say(text);
    const entry = await only();
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(entry[key], value, `${text}: ${key}`);
  }
  assert.ok((await only()).warrantyUntil);
});

test('a reply changes the expense it answers, not the last one', async () => {
  const [first] = await app.say(user, 'coffee 45');
  const firstMessage = app.lastId;
  await say('petrol 700');
  const { messageId } = await app.prisma.messageRef.findFirst({ where: { NOT: { messageId: firstMessage } }, orderBy: { createdAt: 'asc' } });
  await app.replyTo(user, messageId, '50');
  assert.deepEqual((await entries()).map(e => e.total), [50, 700]);
  // Replying to their own message works too.
  await app.replyTo(user, firstMessage, 'it was 55');
  assert.deepEqual((await entries()).map(e => e.total), [55, 700]);
  await app.replyTo(user, messageId, 'delete');
  assert.deepEqual((await entries()).map(e => e.total), [700]);
  assert.ok(first);
});

test('a reply to an unknown message never touches another expense', async () => {
  await say('coffee 45');
  const [answer] = await app.replyTo(user, 'wamid.unknown', 'it was 99');
  assert.match(answer.text, /can't tell which expense/);
  await app.replyTo(user, 'wamid.unknown', 'undo');
  assert.equal((await only()).total, 45);
});

test('undo takes back the last action, one at a time', async () => {
  await say('coffee 45');
  await say('it was 50');
  await say('undo');
  assert.equal((await only()).total, 45);
  // A second undo would be a guess, so it asks.
  const [ask] = await app.say(user, 'undo');
  assert.match(ask.text, /Remove this one\?/);
  assert.equal((await entries()).length, 1);
  await app.tap(user, button(ask, 'Remove'));
  assert.equal((await entries()).length, 0);
});

test('a correction that changes nothing says so, and undo means the one before it', async () => {
  await say('R250 petrol at Engen');
  await say('it was 50');
  assert.match(await say('category fuel'), /says that already/);
  assert.match(await say('undo'), /Changed back[\s\S]*R 250\.00/);
  assert.equal((await only()).total, 250);
});

test('undo after a bill, goal, budget, trip or debt leaves expenses alone', async () => {
  await say('coffee 45');
  for (const [text, model] of [
    ['netflix 199 monthly', 'recurring'], ['goal holiday 10000', 'goal'], ['budget groceries 3000', 'budget'],
    ['trip 45km from office to Sandton for meeting', 'trip'], ['lent Sam 200', 'debt'],
  ]) {
    await say(text);
    assert.equal(await app.prisma[model].count(), 1, text);
    await say('undo');
    assert.equal(await app.prisma[model].count(), 0, `undo ${text}`);
    assert.equal((await entries()).length, 1, text);
  }
});

test('undo puts an updated bill, budget or settled debt back', async () => {
  await say('netflix 199 monthly on the 5th');
  await say('netflix 229 monthly');
  await say('undo');
  const bill = await app.prisma.recurring.findFirst();
  assert.deepEqual([bill.amount, bill.anchorDay], [199, 5]);
  await say('budget groceries 3000');
  await say('budget groceries 4000');
  await say('undo');
  assert.equal((await app.prisma.budget.findFirst()).amount, 3000);
  await say('lent Sam 200');
  await say('settle Sam');
  await say('undo');
  assert.equal((await app.prisma.debt.findFirst()).settledAt, null);
});

test('a changed category is remembered for the shop, and undo forgets it', async () => {
  await say('Builders 300');
  const [answer] = await app.say(user, 'category gifts');
  assert.match(answer.text, /From now on I file Builders/);
  await say('Builders 200');
  assert.deepEqual((await entries()).map(e => e.category), ['gifts', 'gifts']);
  await say('category home');
  await say('undo');
  assert.equal((await app.prisma.merchantRule.findFirst()).category, 'gifts');
});

test('"fix older ones too" and "only this one"', async () => {
  await say('Builders 300');
  await say('Builders 400');
  const [answer] = await app.say(user, 'category gifts');
  await app.tap(user, button(answer, 'Fix older'));
  assert.deepEqual((await entries()).map(e => e.category), ['gifts', 'gifts']);

  await say('Takealot 100');
  const [second] = await app.say(user, 'category gifts');
  await app.tap(user, button(second, 'Only this one'));
  await say('Takealot 120');
  assert.deepEqual((await entries({ merchant: 'Takealot' })).map(e => e.category), ['gifts', 'shopping']);
});

test('the category menu: pages, picking and typing', async () => {
  const [saved] = await app.say(user, 'coffee 45');
  const [menu] = await app.tap(user, button(saved, 'Category'));
  assert.equal(menu.rows.length, 10);
  const [page2] = await app.tap(user, button(menu, 'More'));
  assert.ok(page2.rows.length > 1);
  await app.tap(user, page2.rows[0].id);
  assert.equal((await only()).category, page2.rows[0].id.split(':')[2]);
  await app.tap(user, button(saved, 'Category'));
  await say('groceries');
  assert.equal((await only()).category, 'groceries');
});

test('every field in the edit menu', async () => {
  const [saved] = await app.say(user, 'coffee 45');
  const open = async title => {
    const [menu] = await app.tap(user, button(saved, 'Edit'));
    return app.tap(user, button(menu, title));
  };
  for (const [title, answer, check] of [
    ['Amount', '52.50', e => e.total === 52.5],
    ['Shop', 'Bootlegger', e => e.merchant === 'Bootlegger'],
    ['Date', 'yesterday', e => e.date.toISOString().slice(0, 10) === day(-1)],
    ['Payment', 'eft', e => e.paymentMethod === 'EFT'],
    ['Note', 'before the meeting', e => e.note === 'before the meeting'],
    ['Warranty', '6 months', e => e.warrantyUntil],
  ]) {
    await open(title);
    await say(answer);
    assert.ok(check(await only()), title);
  }
  await open('Split');
  await say('Sam and Thandi');
  assert.equal(await app.prisma.debt.count(), 2);
  await open('Mark as business');
  assert.equal((await only()).isBusiness, true);
  const [bill] = await open('Happens monthly');
  assert.match(bill.text, /is now a bill: R [\d,.]+ monthly\. Next one: /);
  assert.deepEqual(bill.buttons.map(b => b.title), ['📅 Change day', '↩️ Undo']);
  assert.equal(await app.prisma.recurring.count(), 1);
  assert.match((await app.say(user, 'undo'))[0].text, /is no longer tracked/);
  assert.equal(await app.prisma.recurring.count(), 0);
  assert.equal((await entries()).length, 1);
  const [removed] = await open('Delete');
  assert.match(removed.text, /Removed/);
  assert.equal((await entries()).length, 0);
  assert.equal(await app.prisma.debt.count(), 0);
});

test('buttons under something that is gone say so', async () => {
  const [saved] = await app.say(user, 'coffee 45');
  await app.tap(user, button(saved, 'Undo'));
  for (const title of ['Undo', 'Category', 'Edit']) {
    const [answer] = await app.tap(user, button(saved, title));
    assert.match(answer.text, /no longer there/, title);
  }
  for (const id of ['nonsense', 'bill:paid:x', 'bill:del:x', 'trip:del:x', 'suggest:yes:x', 'past:x', 'ok:x', 'setcat:x:groceries', 'import:yes', 'revert:x', '']) {
    const answers = await app.tap(user, id);
    assert.equal(answers.length, 1, `"${id}" gets one answer`);
  }
});

test('nobody can touch the entries of someone else', async () => {
  const [saved] = await app.say(user, 'coffee 45');
  const other = await app.user();
  for (const title of ['Undo', 'Category', 'Edit']) await app.tap(other, button(saved, title));
  const entry = await only();
  await app.tap(other, `setcat:${entry.id}:groceries`);
  await app.tap(other, `ed:${entry.id}:delete`);
  await app.tap(other, `ok:${entry.id}`);
  await app.replyTo(other, (await app.prisma.messageRef.findFirst()).messageId, 'it was 1');
  assert.deepEqual([(await only()).total, (await only()).category], [45, 'dining']);
});

test('sentences the parser cannot read go to Gemini', async () => {
  app.state.aiAnswers.push(heard({
    entries: [{ type: 'expense', amount: 250, currency: null, merchant: 'Checkers', category: 'groceries', date: null, payment_method: null, note: 'braai meat', repeats: 'none' }],
  }));
  await say('so we went and I ended up spending two hundred and fifty rand on braai meat at checkers');
  const entry = await only();
  assert.deepEqual([entry.merchant, entry.total, entry.category, entry.note], ['Checkers', 250, 'groceries', 'braai meat']);
  assert.match(JSON.stringify(app.state.aiRequests[0].request), /spending 250 rand on braai meat/);
});

test('small talk costs no AI call, and AI being down gives a clear answer', async () => {
  assert.match(await say('zebra'), /didn't get that/);
  assert.equal(app.state.aiRequests.length, 0);
  app.state.aiAnswers.push({ status: 429, error: 'quota' }, { status: 429, error: 'quota' });
  assert.match(await say('what a day it was with all of that 5'), /can't read that right now|didn't get that|short messages/i);
  assert.equal((await entries()).length, 0);
});

test('a long list is saved line by line, and nothing of it gets lost', async () => {
  const list = Array.from({ length: 80 }, (_, i) => `- coffee  at   Kiosk X${String.fromCharCode(65 + i % 26)}${String.fromCharCode(65 + i / 26)}\t${40 + i}`).join('\n\n');
  const [answer] = await app.say(user, list);
  assert.equal(app.state.aiRequests.length, 0);
  assert.match(answer.text, /80 saved/);
  assert.ok(answer.text.length <= 4096);
  const saved = await entries();
  assert.equal(saved.reduce((n, e) => n + e.total, 0), 80 * 40 + 80 * 79 / 2);
  assert.ok(saved.every(e => e.category === 'dining'));
});

test('a whole newsletter is not worth an AI call', async () => {
  assert.match(await say('10 tips to save money. '.repeat(300)), /more than I can read in one go/);
  assert.equal(app.state.aiRequests.length, 0);
});

test('a long sentence with a loose number gets a second opinion', async () => {
  const text = 'please tell me something about the 7 dwarfs';
  app.state.aiAnswers.push(heard({ intent: 'other' }));
  assert.match(await say(text), /didn't get that/);
  assert.equal((await entries()).length, 0);
  // Without Gemini, our own reading counts: it can still be undone.
  app.state.aiAnswers.push({ status: 429 }, { status: 429 });
  await say('paid the guy who fixed the gate 450');
  assert.equal((await only()).total, 450);
});

test('AI use is limited per person per day', async t => {
  process.env.MAX_AI_MESSAGES_PER_DAY = '1';
  t.after(() => { delete process.env.MAX_AI_MESSAGES_PER_DAY; });
  app.state.aiAnswers.push(heard({ intent: 'other' }), heard({ intent: 'other' }));
  await say('please tell me something about the seven dwarfs');
  await say('please tell me something about the seven dwarfs');
  assert.equal(app.state.aiRequests.length, 1);
});

test('a correction after a message that came to nothing is about that message', async () => {
  app.state.answerAi = () => heard({ intent: 'other' });
  await say('coffee 45');
  await say('lunch 0');
  assert.match(await say('it was 50'), /Lunch.*R 50\.00/);
  assert.match(await say('budget groceries 0'), /more than zero/);
  assert.match(await say('undo'), /Remove this one\?/, 'there is nothing to undo, so it asks first');
  await say('budget groceries 0');
  assert.match(await say('it was yesterday'), /Do you mean \*budget groceries 0\*\? Nothing was saved/);
  assert.match(await say('it was 500'), /Budget set/);
  await say('moved 500 to zanzibar');
  assert.match(await say('it was 600'), /don't know \*Zanzibar\*/);
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total]), [['Coffee', 45], ['Lunch', 50]], 'nothing else changed');
  // Without an amount it was only chatter in between.
  await say('taxi 30');
  await say('hello there');
  assert.match(await say('it was 35'), /Taxi.*R 35\.00/);
  delete app.state.answerAi;
});

test('when it goes wrong after saving, nobody is told to send it again, and a correction changes what was saved', async () => {
  app.state.mayCrash = true;
  app.state.failSends = 1;
  assert.match(await say('coffee 45'), /I had saved it already\. Send \*recent\* to check/);
  await say('it was 50');
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total]), [['Coffee', 50]]);
});

test('a split that is not possible yet leaves the expense, and says so', async () => {
  const text = await say('lunch 20 CHF split with Sam');
  assert.match(text, /\*Lunch\*: \*CHF 20\.00\*[\s\S]*⚠️ Not split\. There is no exchange rate/);
  await say('it was 30');
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total, e.currency]), [['Lunch', 30, 'CHF']]);
});

test('a message that is too long leaves the open question open', async () => {
  assert.match(await say('45'), /for\?/);
  assert.match(await say('and then we had lunch '.repeat(200)), /shorter parts/);
  assert.match(await say('coffee'), /Coffee.*R 45\.00/);
});

test('odd input never crashes the bot', async () => {
  const samples = [
    '0', '-5', 'coffee 0', 'coffee -45', 'coffee 999999999999', 'R', '....', '💸💸', 'coffee 45 '.repeat(50), 'a'.repeat(4000), '1e9 coffee',
    'budget', 'budget 0', 'budget -5', 'goal', 'goal 5', 'bill', 'save', 'save 5', 'trip', 'trip 0km', 'split', 'owed', 'settle', 'lent', 'search', 'search %', 'price',
    'export yesterday', 'report 1999', 'tax 1800', 'last 0 days', 'recent 0', 'recent 999', 'add category', 'add category 💥', 'delete category other', 'currency', 'currency XXX', 'my income is',
    'join', 'join 12345', 'leave', 'invite', 'household', 'review', 'undo', 'cancel', 'note:', 'it was', 'category', 'split with', 'paid', 'skip', 'stop', 'auto', "'; DROP TABLE \"User\"; --",
  ];
  app.state.answerAi = () => heard({ intent: 'other' });
  for (const text of samples) {
    const answers = await app.say(user, text);
    assert.ok(answers.length >= 1 || !text.trim(), `no answer to ${JSON.stringify(text.slice(0, 40))}`);
    assert.doesNotMatch(answers.map(a => a.text).join(), /Something went wrong|undefined|NaN|null/, text.slice(0, 40));
  }
  delete app.state.answerAi;
});

// ── What a message means ─────────────────────────────────────────────────────

const debts = () => app.prisma.debt.findMany({ where: { settledAt: null }, orderBy: { createdAt: 'asc' } });
const amounts = async () => (await entries()).map(e => [e.type === 'income' ? '+' : '', e.merchant, e.total].join(''));

test('a bare year after a category is an amount, and "in 2026" still asks', async () => {
  await say('groceries 2000');
  await say('rent 2050');
  assert.deepEqual(await amounts(), ['Groceries2000', 'Rent2050']);
  assert.match(await say('groceries in 2026'), /R 2,000\.00.*2026/s);
  assert.match(await say('summary 2026'), /2026/);
  assert.equal((await entries()).length, 2);
});

test('a list under a shop is one visit with its items', async () => {
  assert.match(await say('Checkers\nmilk 35\nbread 20\ntotal 55'), /Checkers.*R 55\.00/);
  const entry = await only();
  const items = await app.prisma.receiptItem.findMany({ where: { receiptId: entry.id }, orderBy: { total: 'desc' } });
  assert.deepEqual([entry.merchant, entry.total, items.map(i => [i.name, i.total])], ['Checkers', 55, [['Milk', 35], ['Bread', 20]]]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('a list without a shop is saved line by line, and the total line is not one of them', async () => {
  await say('milk 35\nbread 20\ntotal 55');
  assert.deepEqual(await amounts(), ['Milk35', 'Bread20']);
});

test('PINs, codes and phone numbers are not saved and not sent to AI', async () => {
  for (const text of ['my pin is 1234', 'otp 482913', 'the code is 482913']) assert.match(await say(text), /looks like a PIN or a code/, text);
  assert.match(await say('call me on 082 555 0100'), /a phone or account number there, but no amount/);
  assert.equal(app.state.aiRequests.length, 0);
  assert.equal((await entries()).length, 0);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).name, 'Sam');
});

test('small talk with a number is not an expense', async () => {
  const talk = ['see you at 5', 'meeting at 3', 'turning 30 tomorrow', '12 Main Road Sandton', 'room 12', '5 stars', 'bafana won 2-0',
    'I wish I had 1000000', 'can you lend me 200', 'I need 200 for taxi', 'bread is now R20', 'call me later', '3 more days till payday'];
  for (const text of talk) {
    app.state.aiAnswers.push(heard({ intent: 'other' }));
    await say(text);
    app.state.aiAnswers.length = 0;
  }
  assert.equal((await entries()).length, 0);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).name, 'Sam');
});

test('plans become goals, budgets and bills, not spending', async () => {
  assert.match(await say('i want to save 10000 for a holiday by december'), /Goal set.*Holiday.*R 10,000/s);
  assert.match(await say('saving for a car 80000'), /Goal set.*Car.*R 80,000/s);
  assert.match(await say('i want to spend max 2000 on groceries'), /Budget set.*Groceries.*R 2,000/s);
  assert.match(await say('limit transport to 1 500'), /Budget set.*Transport.*R 1,500/s);
  assert.match(await say('remind me to pay 6500 rent on the 1st'), /Rent.*R 6,500\.00 monthly/s);
  assert.equal((await app.prisma.recurring.findFirst()).anchorDay, 1);
  assert.equal((await entries()).length, 0);
});

test('saving towards a goal that does not exist explains how to start one', async () => {
  assert.match(await say('save 500 holiday'), /no goal called "holiday".*\*goal holiday 10000\*/s);
  app.state.aiAnswers.push(heard({ intent: 'other' }), heard({ intent: 'other' }));
  await say('saved 200 on groceries');
  await say('if I save 500 a month for 12 months');
  assert.equal((await entries()).length, 0);
  assert.equal(await app.prisma.goal.count(), 0);
});

test('a story with several amounts is read by Gemini; ours is kept only when Gemini is down', async () => {
  const story = 'went to the mall and bought shoes for 800 then had lunch for 150';
  app.state.aiAnswers.push(heard({ entries: [
    { type: 'expense', amount: 800, currency: null, merchant: 'Shoes', category: 'shopping', date: null, payment_method: null, note: null, repeats: 'none' },
    { type: 'expense', amount: 150, currency: null, merchant: 'Lunch', category: 'dining', date: null, payment_method: null, note: null, repeats: 'none' },
  ] }));
  await say(story);
  assert.deepEqual(await amounts(), ['Shoes800', 'Lunch150']);
  app.state.aiAnswers.push({ status: 500, error: 'down' }, { status: 500, error: 'down' }, { status: 500, error: 'down' });
  await say('unleaded 95 for 800 at 3 garages');
  assert.equal((await entries()).length, 3);
});

test('money that comes in is income', async () => {
  for (const text of ['sassa grant 2180', 'pension 4200', 'mom sent me 500', 'got R500 from mom', 'tips 320', 'pay day 15000', 'Sam paid me back 200']) await say(text);
  const list = await entries();
  assert.deepEqual(list.map(e => e.type), Array(7).fill('income'));
  assert.deepEqual(list.map(e => e.total), [2180, 4200, 500, 500, 320, 15000, 200]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('a refund from a shop is spending that came back, and a tip belongs to the meal', async () => {
  await say('got 350 back from takealot');
  await say('lunch 120, R50 tip');
  const [refund, lunch] = await entries();
  assert.deepEqual([refund.type, refund.total, refund.merchant], ['expense', -350, 'Takealot']);
  assert.deepEqual([lunch.type, lunch.total, lunch.tip, lunch.merchant], ['expense', 170, 50, 'Lunch']);
});

test('"my brother" and "the bank" are people one can owe', async () => {
  assert.match(await say('lent my brother 1000'), /My brother owes you \*R 1,000\.00\*/);
  assert.match(await say('borrowed 500 from my mom'), /You owe My mom \*R 500\.00\*/);
  assert.match(await say('I owe the bank 50000'), /You owe The bank/);
  assert.match(await say('lent 500 to my sister for school shoes'), /school shoes.*My sister owes you/s);
  assert.match(await say('my brother owes me 200'), /My brother owes you \*R 1,200\.00\*/);
  assert.deepEqual((await debts()).map(d => [d.person, d.amount]), [['My brother', 1000], ['My mom', -500], ['The bank', -50000], ['My sister', 500], ['My brother', 200]]);
  assert.equal((await entries()).length, 0);
});

test('the dashboard, however they ask for it', async () => {
  for (const ask of ['dashboard', 'my dashboard', 'open the dashboard', 'send me the link', 'show my website']) assert.match(await say(ask), /Your private dashboard/, ask);
});

test('who paid for it: they ask when it was somebody else, and "just" is nobody', async () => {
  for (const [text, saved] of Object.entries({
    'just paid for lunch 150': 'Lunch150', 'also paid for parking 20': 'Parking20', 'already paid for petrol 300': 'Petrol300', 'yesterday paid for lunch 90': 'Lunch90', 'then paid 40 for bread': 'Bread40',
  })) { await say(text); assert.equal((await amounts()).at(-1), saved, text); }
  const before = (await amounts()).length;
  const [asked] = await app.say(user, 'my brother paid 500 for the fridge');
  assert.match(asked.text, /\*I owe my brother 500 for fridge\*[\s\S]*\*fridge 500\*/);
  assert.equal((await amounts()).length, before);
  const tap = title => app.tap(user, asked.buttons.find(b => b.title.includes(title)).id);
  assert.match((await tap('I owe'))[0].text, /You owe My brother \*R 500\.00\*/);
  assert.match((await tap('My own'))[0].text, /\*Fridge\*: \*R 500\.00\*/);
  for (const text of ['just lent Sam 200', 'I have lent 50 to Sam', 'we also owe Kim 90']) assert.match(await say(text), /Noted/, text);
  assert.match(await say('already paid kim 90'), /All settled with Kim/);
});

test('who paid for it: a shop or a card is no person, and two things are owed together', async () => {
  await app.talk(user, [
    ['Spar paid 200 for milk', '*Spar*: *R 200.00*'], ['credit card paid 90 for petrol', '*Petrol*: *R 90.00*', 'Credit card'],
    ['Sam paid 90 for petrol and 40 for parking', '*I owe Sam 130 for petrol and parking*', '*90 for petrol and 40 for parking*'], ['[My own money]', '2 saved: R 130.00'],
    ['Sam paid $20 for the taxi yesterday', '*I owe Sam 20 USD for taxi yesterday*'], ['[My own money]', '*Taxi*: *$20.00 (about R 360.00)*', 'Yesterday'],
  ]);
  assert.equal((await entries()).length, 5);
});

test('paid together: half each, or one of them owes the other half', async () => {
  const ask = 'did you each pay half, or did you or Sam pay all of it?';
  await app.talk(user, [
    ['Sam and I paid 300 for dinner', 'R 300.00 for dinner', ask], ['[Half each]', '*Dinner*: *R 150.00*'], ['owed', 'Nobody owes anybody'],
    ['me and Sam paid R85.55 for the taxi', 'R 85.55 for taxi', ask], ['[I paid it all]', '*Taxi*: *R 85.55*', 'Sam owes you *R 42.7'],
    ['settle Sam', 'All settled'], ['Sam and I paid for lunch 200', ask], ['[They paid it all]', 'You owe Sam *R 100.00*'],
    ['Sam and I paid 80', 'R 80.00 for shared expense'],
  ]);
  assert.deepEqual(await amounts(), ['Dinner150', 'Taxi85.55']);
});

test('a payment settles a debt only in the right direction, and not for something else', async () => {
  await say('lent Sam 200');
  await say('paid Sam 300 for the tyres');
  assert.deepEqual(await amounts(), ['Sam300']);
  assert.match(await say('Sam paid for lunch 150'), /\*I owe Sam 150 for lunch\*/);
  await say('paid Sam 50'); // I owe Sam nothing, so this is an expense
  assert.deepEqual((await debts()).map(d => d.amount), [200]);
  assert.match(await say('Sam paid 100'), /Still open with Sam: R 100\.00/);
  assert.match(await say('got 100 back from Sam'), /All settled with Sam/);
  assert.deepEqual(await amounts(), ['Sam300', 'Sam50']);
  await say('borrowed 300 from Lerato');
  assert.match(await say('gave Lerato her 300'), /All settled with Lerato/);
});

test('someone who paid, without a debt, gets a second opinion', async () => {
  app.state.aiAnswers.push(heard({ intent: 'other' }));
  await app.talk(user, [['Thabo paid 500', 'Thabo paid *R 500.00*. Did you get that money, or was it for something of yours?'], ['i got it', '💰 *Thabo*: *R 500.00*']]);
  assert.equal(app.state.aiRequests.length, 1);
});

test('a split by head count saves the expense and asks for the names', async () => {
  assert.match(await say('split 1200 rent with 2 housemates'), /Split 3 ways, so R 400\.00 each\. Who with\?/);
  assert.match(await say('Sam and Alex'), /Sam and Alex each owe you \*R 400\.00\*/);
  assert.match(await say('we split 600 4 ways'), /Split 4 ways, so R 150\.00 each/);
  assert.match(await say('Thandi'), /Thandi owes you \*R 150\.00\*/);
  assert.match(await say('split the bill 600 with 3 friends'), /Split 4 ways/);
  assert.match(await say('coffee 45'), /Coffee/); // not taken for a name
  assert.deepEqual(await amounts(), ['Rent1200', 'Shared expense600', 'Shared expense600', 'Coffee45']);
  assert.deepEqual((await debts()).map(d => [d.person, d.amount]), [['Sam', 400], ['Alex', 400], ['Thandi', 150]]);
});

test('"remove 45" finds the entry with that amount and asks first', async () => {
  await say('coffee 45');
  await say('lunch 80');
  const [question] = await app.say(user, 'remove 45');
  assert.match(question.text, /Delete this one\?\n.*Coffee/);
  assert.equal((await entries()).length, 2);
  await app.tap(user, button(question, 'Delete'));
  assert.deepEqual(await amounts(), ['Lunch80']);
  assert.match(await say('remove 999'), /can't find an expense of R 999\.00/);
});

test('corrections with both numbers change the last expense', async () => {
  await say('coffee 45');
  for (const [text, total] of [['was 50 not 45', 50], ['50 should be 54', 54], ['i meant 55', 55], ['nee dit was 50', 50], ['ag sorry it was 54', 54], ['it was 60 for 2', 60]]) {
    await say(text);
    assert.equal((await only()).total, total, text);
  }
  assert.equal(app.state.aiRequests.length, 0);
});

test('a refund stays one when its amount is corrected, until they say that it was none', async () => {
  await say('refund 100 at spar');
  assert.match(await say('it was 200'), /\*Spar\*: \*-R 200\.00\*/);
  assert.match(await say('it was not a refund'), /\*Spar\*: \*R 200\.00\*[\s\S]*Groceries/);
  await say('undo');
  assert.equal((await only()).total, -200);
  assert.match(await say('it was a refund of 150'), /\*Spar\*: \*-R 150\.00\*/);
  const [menu] = await app.say(user, 'edit');
  await app.tap(user, button(menu, 'Amount'));
  await say('175');
  assert.equal((await only()).total, -175);
  await say('salary 5000');
  assert.match(await say('that was a refund'), /-R 5,000\.00/);
  const last = (await entries()).pop();
  assert.deepEqual([last.type, last.category], ['expense', 'other'], 'nor is it earned');
});

test('"not that" asks what it was, and files nothing under what it was not', async () => {
  await say('spar 100');
  const asks = async (text, question, answer, want) => {
    assert.match(await say(text), question, text);
    await say(answer);
    const { total, category, paymentMethod, merchant } = await only();
    assert.deepEqual({ total, category, paymentMethod, merchant }, { total: 100, category: 'groceries', paymentMethod: null, merchant: 'Spar', ...want }, text);
    await say('undo');
  };
  await asks('it was not a gift', /Which category for \*Spar\*/, 'clothes', { category: 'shopping' });
  await asks("it wasn't 50", /\*Spar\*: R 100\.00[\s\S]*What was the amount/, '70', { total: 70 });
  await asks('it was not cash', /How did you pay/, 'card', { paymentMethod: 'Card' });
  await asks('wrong shop', /What is the shop/, 'the corner cafe', { merchant: 'The corner cafe', category: 'dining' });
  assert.match(await say("that's wrong"), /What should change\?\n.*Spar/);
  for (const text of ["I didn't buy coffee 45", 'we never paid 500', 'i have not paid the plumber 500', "supper wasn't 80"]) {
    app.state.aiAnswers.push(heard({ intent: 'other' }));
    await say(text);
  }
  assert.deepEqual(await amounts(), ['Spar100']);
  await say('budget groceries 3000');
  assert.match(await say("that's wrong"), /Do you mean \*budget groceries 3000\*/);
});

test('the edit menu can be answered in words, and "undo" still means what was done before it', async () => {
  const menu = async () => (await app.say(user, 'edit coffee'))[0];
  await say('coffee 45');
  await say('lunch 80');
  const coffee = () => app.prisma.receipt.findFirst({ where: { merchant: 'Coffee' } });
  await menu();
  assert.match(await say('50'), /\*Coffee\*: \*R 50\.00\*/);
  await menu();
  assert.match(await say('the amount'), /\*Coffee\*[\s\S]*What was the amount/);
  assert.match(await say('undo'), /Changed back[\s\S]*\*Coffee\*: \*R 45\.00\*/, 'the change before the question');
  await menu();
  assert.match(await say('it was yesterday'), /\*Coffee\*[\s\S]*Yesterday/);
  await menu();
  assert.match(await say('never mind'), /left it as it is/);
  await menu();
  await say('tea 20'); // a new one
  assert.deepEqual([(await coffee()).total, await amounts()], [45, ['Coffee45', 'Lunch80', 'Tea20']]);
  await menu();
  assert.match(await say('today'), /Today/i, 'a question in between is answered');
  assert.match(await say('undo'), /Removed.*Tea/s, 'and what was done last is taken back');
  const [updated] = await app.say(user, 'lunch should be 90');
  await app.tap(user, button(updated, 'Edit'));
  assert.match((await app.tap(user, button(updated, 'Undo')))[0].text, /Changed back[\s\S]*R 80\.00/);
  await menu();
  await say('the note');
  assert.match(await say('delete it'), /Removed.*Coffee/s);
  assert.deepEqual(await amounts(), ['Lunch80']);
});

test('another shop, another category, unless they chose the one it has', async () => {
  await say('spar 100');
  await say('it was at engen');
  assert.deepEqual([(await only()).merchant, (await only()).category], ['Engen', 'gas']);
  await say('undo');
  assert.deepEqual([(await only()).merchant, (await only()).category], ['Spar', 'groceries']);
  await say('gift 200 at spar');
  await say('it was at engen');
  const last = (await entries()).pop();
  assert.deepEqual([last.merchant, last.category], ['Engen', 'gifts']);
});

test('an amount with a minus is what was spent, and "refund" by itself is about the last expense', async () => {
  assert.match(await say('coffee -45'), /\*Coffee\*: \*R 45\.00\*[\s\S]*Did you get this money back\? Reply \*refund\*/);
  assert.match(await say('refund'), /Updated[\s\S]*\*Coffee\*: \*-R 45\.00\*/);
  assert.equal((await only()).total, -45);
  assert.doesNotMatch(await say('lunch 80'), /money back/);
});

test('things that are bought are not corrections', async () => {
  await say('coffee 45');
  for (const text of ['shop 450', 'name tag 30', 'note book 45', 'tip 20', 'cat food 120', 'wait lunch 80']) await say(text);
  assert.deepEqual(await amounts(), ['Coffee45', 'Shop450', 'Name Tag30', 'Note Book45', 'Tip20', 'Cat Food120', 'Lunch80']);
  await say('shop: Spar');
  await say('total was 90');
  const last = (await entries()).pop();
  assert.deepEqual([last.merchant, last.total], ['Spar', 90]);
});

test('"it was 3500" changes what was just set, not the last expense', async () => {
  await say('coffee 45');
  assert.match(await say('budget groceries 3000'), /R 3,000/);
  assert.match(await say('it was 3500'), /Budget set.*R 3,500/s);
  assert.equal((await app.prisma.budget.findFirst()).amount, 3500);

  await say('goal holiday 10000');
  assert.match(await say('sorry it was 12000'), /Goal set.*R 12,000/s);
  assert.deepEqual((await app.prisma.goal.findMany()).map(g => g.target), [12000]);
  await say('save 500 holiday');
  assert.match(await say('it was 400'), /Added R 400\.00/);
  assert.equal((await app.prisma.goal.findFirst()).saved, 400);

  await say('lent Sam 200');
  assert.match(await say('it was 250'), /Sam owes you \*R 250\.00\*/);
  assert.deepEqual((await debts()).map(d => d.amount), [250]);

  await say('trip 45km to client');
  assert.match(await say('it was 54'), /54 km/);
  assert.deepEqual((await app.prisma.trip.findMany()).map(t => t.km), [54]);

  await say('bill netflix 199 monthly');
  assert.match(await say('it was 229'), /Netflix.*R 229\.00 monthly/s);
  assert.deepEqual((await app.prisma.recurring.findMany()).map(b => b.amount), [229]);

  assert.deepEqual(await amounts(), ['Coffee45']);
  await say('lunch 80');
  await say('it was 90');
  assert.deepEqual(await amounts(), ['Coffee45', 'Lunch90']);
});

test('an open question can be closed, corrected or answered in parts', async () => {
  for (const word of ['cancel', 'never mind', 'nothing', 'no', 'i dont know', 'stop']) {
    await say('45');
    assert.match(await say(word), /OK, nothing saved/, word);
  }
  assert.equal((await entries()).length, 0);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).summaries, true);

  await say('45');
  assert.match(await say('it was 60'), /What was the \*R 60\.00\* for\?/);
  assert.match(await say('50'), /What was the \*R 50\.00\* for\?/);
  assert.match(await say('yesterday'), /What was the \*R 50\.00\* for\?/);
  assert.match(await say('cash'), /What was the \*R 50\.00\* for\?/);
  await say('2 coffees');
  const entry = await only();
  assert.deepEqual([entry.merchant, entry.total, entry.paymentMethod, entry.date.toISOString().slice(0, 10)], ['2 Coffees', 50, 'Cash', day(-1)]);
});

test('a question while one is open is answered, and the open one stays', async () => {
  await say('coffee 30');
  await say('45');
  assert.match(await say('how much did I spend this month'), /R 30\.00/);
  await say('lunch');
  assert.deepEqual(await amounts(), ['Coffee30', 'Lunch45']);
});

test('"expense" walks through it: what, then how much', async () => {
  await say('expense');
  assert.match(await say('cancel'), /OK, nothing saved/);
  await say('expense');
  assert.match(await say('lunch'), /How much was the lunch\?/);
  assert.match(await say('120'), /Lunch.*R 120\.00/);
  await say('expense');
  assert.match(await say('taxi'), /How much was the taxi\?/);
  assert.match(await say('it was 18'), /Taxi.*R 18\.00/);
  assert.deepEqual(await amounts(), ['Lunch120', 'Taxi18']);
});

test('"stop" outside a question still stops the summaries', async () => {
  assert.match(await say('stop'), /only answer when you write/);
});

test('questions about loans, savings and what is left go to the right place', async () => {
  await say('lent Sam 200');
  assert.match(await say('how much does Sam owe me'), /Sam\* owes you R 200\.00/);
  assert.match(await say('how much do I owe'), /Who owes what/);
  assert.match(await say('how much have I saved'), /No savings goals yet/);
  assert.match(await say('how much money do I have'), /my income is 25000/);
  assert.equal(app.state.aiRequests.length, 0);
});

test('questions by day, since a day, by payment, for work and for two categories', async () => {
  await say('taxi 20 yesterday cash');
  await say('petrol 500 card for work');
  await say('lunch 120');
  assert.match(await say('what did I spend yesterday'), /R 20\.00/);
  assert.match(await say('how much since yesterday'), /R 640\.00/);
  assert.match(await say('how much on transport and fuel'), /R 520\.00.*Transport and .*Fuel/s);
  assert.match(await say('how much cash did I spend'), /R 20\.00.*paid by Cash/s);
  assert.match(await say('how much for work'), /R 500\.00.*for business/s);
  assert.match(await say('how many times did I eat out'), /\*1\* expense.*Eating out/s);
  assert.match(await say("what's my biggest expense"), /Biggest expenses.*Petrol/s);
  assert.equal(app.state.aiRequests.length, 0);
  app.state.aiAnswers.push(heard({ intent: 'other' }));
  assert.match(await say('how much did I spend on unicorn rides'), /didn't get that/); // unknown words are for Gemini, not a search
  assert.equal(app.state.aiRequests.length, 1);
});

test('a bill knows its day: the 1st, the 31st, month end', async () => {
  const due = async text => { await say(text); const bill = await app.prisma.recurring.findFirst({ orderBy: { createdAt: 'desc' } }); return [bill.frequency, bill.anchorDay]; };
  assert.deepEqual(await due('bill rent 6500 on the 1st'), ['monthly', 1]);
  assert.deepEqual(await due('bill insurance 890 on the 31st'), ['monthly', 31]);
  assert.deepEqual(await due('bill car insurance 1200 debit order 3rd'), ['monthly', 3]);
  assert.deepEqual(await due('bill levy 1800 month end'), ['monthly', 31]);
  assert.deepEqual(await due('bill loan 2500 on the last day of the month'), ['monthly', 31]);
  assert.equal((await app.prisma.recurring.findFirst({ where: { merchant: 'Rent' } })).nextDue.getUTCDate(), 1);
  assert.equal((await entries()).length, 0);
});

test('"month end" answers when a bill is due', async () => {
  const [saved] = await app.say(user, 'gym 500 monthly');
  await app.tap(user, button(saved, 'Change day'));
  assert.match(await say('month end'), /Gym[^]*Next due/);
  assert.equal((await app.prisma.recurring.findFirst()).anchorDay, 31);
});

test('a time of day is not a monthly bill, a shop or the amount', async () => {
  await say('gym at 6 pm 50');
  await say('car wash 120 at 3pm');
  await say('haircut 180 at 5');
  assert.deepEqual(await amounts(), ['Gym50', 'Car Wash120', 'Haircut180']);
  assert.equal(await app.prisma.recurring.count(), 0);
});

test('commands need the whole message to fit', async () => {
  await say('5km run entry 150');
  await say('10 km taxi 30');
  assert.equal(await app.prisma.trip.count(), 0);
  assert.deepEqual(await amounts(), ['5km Run Entry150', '10 Km Taxi30']);
  assert.match(await say('my name is Thandi'), /Nice to meet you, Thandi/);
  app.state.aiAnswers.push(heard({ intent: 'other' }));
  await say('my name is Sipho and I spent 200 on taxi');
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).name, 'Thandi');
});

test('"cancel gym membership 300" asks before it stops the bill', async () => {
  await say('bill gym 599 monthly');
  const [question] = await app.say(user, 'cancel gym membership 300');
  assert.match(question.text, /Stop tracking \*Gym\*/);
  assert.equal((await app.prisma.recurring.findFirst()).active, true);
  await app.tap(user, button(question, 'Stop it'));
  assert.equal((await app.prisma.recurring.findFirst()).active, false);
});

test('a tracked bill gets a new amount with "is now" and "change … to"', async () => {
  await say('bill gym 599 monthly');
  assert.match(await say('gym is now 650'), /Gym\* is now R 650\.00 monthly \(was R 599\.00\)/);
  assert.match(await say('change gym to 700'), /R 700\.00/);
  assert.equal((await app.prisma.recurring.findFirst()).amount, 700);
  assert.equal((await entries()).length, 0);
});

test('help is short, and its menu tells the rest by topic', async () => {
  const [help] = await app.say(user, 'help');
  assert.ok(help.text.split('\n').length < 14, 'fits on one screen');
  assert.ok(help.rows.length <= 10, 'WhatsApp shows at most ten');
  for (const row of help.rows.filter(r => r.id.startsWith('cmd:help '))) {
    const [topic] = await app.tap(user, row.id);
    assert.ok(topic.text.length > 200, row.title);
    assert.doesNotMatch(topic.text, /didn't get that/);
  }
  assert.match(await say('help with budgets'), /Budgets and goals/);
  assert.match(await say('help me with my credit card'), /Accounts and cards/);
});

test('every example in the help is something the bot understands', async () => {
  // A few expenses, a bill and accounts for the examples to be about.
  for (const text of ['balance 12000', 'balance savings 5000', 'balance credit card 3500', 'spar 100', 'bill adobe 350 monthly on the 8th', 'bill netflix 199 monthly on the 5th', 'goal holiday 10000 by december', 'coffee 45']) await say(text);
  const [help] = await app.say(user, 'help');
  const texts = [help.text];
  for (const row of help.rows.filter(r => r.id.startsWith('cmd:help '))) texts.push((await app.tap(user, row.id))[0].text);
  const examples = [...new Set(texts.flatMap(t => [...t.matchAll(/\*([^*\n]+)\*/g)].map(m => m[1])))]
    .filter(e => !/^\p{Lu}[\p{L}, ]+$/u.test(e) && !/\?$/.test(e)); // not the headings, nor what goes to the AI
  assert.ok(examples.length > 40, String(examples.length));
  const lost = [];
  for (const example of examples) {
    const answer = await say(example);
    if (/didn't get that|What was it for|How much was/.test(answer)) lost.push(`${example} → ${answer.split('\n')[0]}`);
  }
  assert.deepEqual(lost, []);
});

test('a question with buttons can be answered in words', async () => {
  const talk = (...lines) => app.talk(user, lines);
  await talk(['lunch 120']);
  for (const no of ['no', 'keep it', 'no wait', 'leave it', 'cancel']) await talk(['delete lunch', 'Delete this one?'], [no, 'OK, I left it as it is']);
  for (const yes of ['yes', 'yes please', 'delete it', 'remove', 'ja']) await talk(['delete lunch', 'Delete this one?'], [yes, 'Removed: 🍽️ *Lunch*'], ['undo', 'Back again']);

  await talk(['balance savings 500'], ['remove account savings', 'Remove the account *Savings*?'], ['no', 'I left it as it is'], ['remove account savings'], ['yes', 'Removed the account Savings']);
  await talk(['bill gym 450 on the 5th'], ['cancel gym 300', 'Stop tracking *Gym*'], ['keep it', 'I left it as it is'], ['cancel gym 300'], ['stop it', 'Stopped tracking Gym']);
  await talk(['create household Home'], ['leave household', 'Leave *Home*?'], ['no', 'Nothing changed'], ['leave household'], ['yes', 'You left *Home*']);

  // Another amount while it asks what the first one was for.
  await talk(['income 25000', 'Where did the *R 25,000.00* come from?'], ['income 30000', 'Where did the *R 30,000.00* come from?'], ['salary', '*Salary*: *R 30,000.00*']);
});

test('which bills were paid can be answered in words', async () => {
  const soon = days => new Date(Date.now() + 2 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
  await app.talk(user, [[`bill gym 450 monthly from ${soon(1)}`, '*Gym*'], ['paid', 'Do you mean this one?'], ['yes', '*Gym*: *R 450.00*', 'Counts as your Gym bill']]);
  await app.talk(user, [[`bill rent 5000 monthly from ${soon(2)}`, '*Rent*'], [`bill water 300 monthly from ${soon(3)}`, '*Water*'], ['paid all my bills', 'Did you pay all of these?'], ['yes', '2 saved: R 5,300.00']]);
});

test('"yes" does not say what an amount was for, and an emoji does', async () => {
  for (const text of ['yes', 'yes please', 'ok']) await app.talk(user, [['45', 'What was the *R 45.00* for?'], [text, 'What was the *R 45.00* for?']]);
  await app.talk(user, [['🍕', '✅ *Pizza*: *R 45.00*'], ['45'], ['☕ 60', '✅ *Coffee*: *R 60.00*'], ['sent 500 to 0821234567', 'What was the *R 500.00* for?'], ['mom', '✅ *Mom*: *R 500.00*', '📝 0821234567']]);
  assert.equal((await entries()).length, 3);
});

test('"cancel lunch" is about the expense when no bill is called that', async () => {
  await app.talk(user, [['lunch 120'], ['cancel lunch', 'Delete this one?', '*Lunch*: R 120.00'], ['yes', '🗑️ Removed'], ['cancel lunch', `I don't track a bill called "lunch"`]]);
  await app.talk(user, [['gym 450 monthly'], ['cancel gym', '🛑 Stopped tracking Gym']]);
});

test('a new expense is no answer to "who pays it back?"', async () => {
  await app.talk(user, [['petrol 600'], ['claim it', 'Who pays *Petrol* back?'], ['coffee 45', '✅ *Coffee*: *R 45.00*']]);
  await app.talk(user, [['doctor 900'], ['claim it', 'Who pays *Doctor* back?'], ['discovery 800', '*Discovery* pays back *R 800.00* of it']]);
});

test('nothing of a code is kept, and a token is a note', async () => {
  await app.talk(user, [
    ['lunch 85'], ['coffee 45 pin 1234', 'looks like a PIN or a code'], ['it was 50', 'Do you mean *the message with a code*? Nothing was saved'],
    ['call sam 0821234567', 'a phone or account number there, but no amount'], ['electricity 200'], ['token 1234 5678 9012 3456 7890', '📝 token 1234 5678 9012 3456 7890'],
  ]);
  const session = JSON.stringify(await app.prisma.session.findMany());
  assert.doesNotMatch(session, /1234\b(?! 5678)/);
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total, e.note]), [['Lunch', 85, null], ['Electricity', 200, 'token 1234 5678 9012 3456 7890']]);
});
