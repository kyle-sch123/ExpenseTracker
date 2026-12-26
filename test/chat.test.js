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
  await open('Happens monthly');
  assert.equal(await app.prisma.recurring.count(), 1);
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
  assert.match(JSON.stringify(app.state.aiRequests[0].request), /two hundred and fifty/);
});

test('small talk costs no AI call, and AI being down gives a clear answer', async () => {
  assert.match(await say('banana'), /didn't get that/);
  assert.equal(app.state.aiRequests.length, 0);
  app.state.aiAnswers.push({ status: 429, error: 'quota' }, { status: 429, error: 'quota' });
  assert.match(await say('what a day it was with all of that 5'), /can't read that right now|didn't get that|short messages/i);
  assert.equal((await entries()).length, 0);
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
