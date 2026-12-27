// "Change coffee to 50", "the Spar one was yesterday": messages that say what they are about.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const get = async path => (await app.api(user, 'GET', path)).data;
const all = async () => (await get('/receipts?limit=50')).entries;
const entries = async () => (await all()).map(e => [e.merchant, e.total]);
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

test('an expense is changed by its name, and stays one expense', async () => {
  await talk(
    ['coffee 45'], ['spar 300'], ['lunch 120'],
    ['change coffee to 50', '✏️ *Updated*', '*Coffee*: *R 50.00*'],
    ['the spar one was 320', '*Spar*: *R 320.00*'],
    ['edit spar to 310', '*Spar*: *R 310.00*'],
    ['change lunch from 120 to 90', '*Lunch*: *R 90.00*'],
    ['change lunch to yesterday', '*Lunch*', 'Yesterday'],
    ['move spar to eating out', '*Spar*: *R 310.00*', '🍽️ Eating out'],
    ['rename coffee to cappuccino', '*Cappuccino*: *R 50.00*'],
    ['the 310 one was for work', '*Spar*', '💼 Business'],
    ['undo', '↩️ *Changed back*', '*Spar*'],
  );
  assert.deepEqual((await all()).map(e => [e.merchant, e.total, e.category, e.date, e.isBusiness]).sort(), [
    ['Cappuccino', 50, 'dining', day(0), false], ['Lunch', 90, 'dining', day(-1), false], ['Spar', 310, 'dining', day(0), false],
  ]);
});

test('"lunch was 90" can be a change or another lunch, so it asks', async () => {
  const asked = ['🤔 You have this one already', '*Lunch*: R 120.00', 'Should it be *R 90.00*, or is this another one?'];
  await talk(['lunch 120'], ['lunch was 90', ...asked], ['[Change it]', '✏️ *Updated*', '*Lunch*: *R 90.00*']);
  assert.deepEqual(await entries(), [['Lunch', 90]]);
  await talk(['lunch was 70', 'Should it be *R 70.00*'], ['[Another one]', '✅ *Lunch*: *R 70.00*']);
  assert.deepEqual((await entries()).sort(), [['Lunch', 70], ['Lunch', 90]]);
  // In words, or with something else altogether.
  await talk(['lunch was 60', 'Should it be'], ['change it', '*Lunch*: *R 60.00*'], ['lunch was 55', 'Should it be'], ['another one', '✅ *Lunch*: *R 55.00*'], ['lunch was 50', 'Should it be'], ['taxi 30', '✅ *Taxi*: *R 30.00*']);
  // Nothing to change: a new expense, without asking. The same once more can be a slip of the finger.
  await talk(['dinner was 200', '✅ *Dinner*: *R 200.00*'], ['dinner was 200', '👍 You have this one already', 'Was there another one?'], ['no', 'left it as it is'], ['dinner was 200', 'Was there another one?'], ['[➕ Another one]', '✅ *Dinner*: *R 200.00*']);
});

test('"the shoes were 249" is about the running shoes of just now', async () => {
  await talk(['running shoes 299'], ['the shoes were 249', 'You have this one already', '*Running Shoes*: R 299.00', 'Should it be *R 249.00*'], ['[Change it]', '*Running Shoes*: *R 249.00*']);
  user = await app.user();
  await talk(['running shoes 299'], ['shoes were 249', '✅ *Shoes*: *R 249.00*']);
});

test('one line of a typed list has a price of its own', async () => {
  await talk(
    ['checkers: bread 20, milk 35', '*Checkers*: *R 55.00*', '2 items'], ['milk was 38', '*Milk* was R 35.00 on this list. Should it be *R 38.00*'],
    ['[✏️ Change it]', '*Checkers*: *R 58.00*', 'Milk: *R 38.00*'], ['undo', '*Changed back*', '*Checkers*: *R 55.00*'],
    ['milk was 35', 'is on this list already, for R 35.00'], ['no', 'left it as it is'],
  );
  user = await app.user();
  await talk(['checkers: bread 20, milk 35'], ['milk was 38', 'or is that something new?'], ['[➕ Something new]', '✅ *Milk*: *R 38.00*']);
  assert.deepEqual((await entries()).sort(), [['Checkers', 55], ['Milk', 38]]);
  const { entries: saved } = await get('/receipts?limit=5');
  const { items } = await get(`/receipts/${saved.find(e => e.merchant === 'Checkers').id}`);
  assert.deepEqual(items.map(i => [i.name.toLowerCase(), i.total]).sort(), [['bread', 20], ['milk', 35]]);
  // As a reply there is no doubt.
  user = await app.user();
  await talk(['checkers: bread 20, milk 35']);
  assert.match((await app.replyTo(user, app.lastId, 'the milk cost 38'))[0].text, /\*Checkers\*: \*R 58\.00\*[^]*Milk: \*R 38\.00\*/);
});

test('a reply with something else in it: a change, or a new expense?', async () => {
  // [first message, the reply, what it says, the entries afterwards]
  for (const [first, reply, says, want] of [
    ['bread 20, milk 35', 'milk 38', '*Milk*: *R 38.00*', [['Bread', 20], ['Milk', 38]]], ['bread 20, milk 35', 'petrol 600', '✅ *Petrol*: *R 600.00*', [['Bread', 20], ['Milk', 35], ['Petrol', 600]]],
    ['bread 20, mlik 35', 'milk 35', '*Milk*: *R 35.00*', [['Bread', 20], ['Milk', 35]]], ['spar 450', 'checkers 450', '*Checkers*: *R 450.00*', [['Checkers', 450]]], ['spar 450', '450 checkers', '*Checkers*: *R 450.00*', [['Checkers', 450]]],
    ['nandos 120', 'nandos 130', "*Nando's*: *R 130.00*", [["Nando's", 130]]], ['nandos 120', '130 yesterday cash', 'Yesterday · Cash', [["Nando's", 130]]], ['petrol 600', 'petrol 620 for work', '💼 Business', [['Petrol', 620]]],
    ['petrol 600', 'tip 20', 'incl. R 20.00 tip', [['Petrol', 620]]], ['salary 25000', 'petrol 600', '✅ *Petrol*', [['Petrol', 600], ['Salary', 25000]]],
    ['petrol 600', 'gym 500 monthly', '🔁 *Gym*: R 500.00 monthly', [['Petrol', 600]]],
    ['uber 85', 'petrol 600', 'Should this one be *Petrol* for *R 600.00*, or is that something new?', [['Uber', 85]]], ['spar 450', 'checkers 500', 'or is that something new?', [['Spar', 450]]],
    ['nandos 120', '130 at spar', 'Should this one be *Spar* for *R 130.00*', [["Nando's", 120]]], ['petrol 600', 'parking 20', 'or is that something new?', [['Petrol', 600]]],
  ]) {
    user = await app.user();
    await talk([first]);
    const [{ text }] = await app.replyTo(user, app.lastId, reply);
    assert.ok(text.includes(says), `${first} → ${reply}: ${text}`);
    assert.deepEqual((await entries()).sort((a, b) => a[0].localeCompare(b[0])), want, `${first} → ${reply}`);
  }
  const ask = async () => { user = await app.user(); await talk(['uber 85']); return app.replyTo(user, app.lastId, 'petrol 600'); };
  let [asked] = await ask();
  await app.tap(user, asked.buttons.find(b => b.title.includes('Change it')).id);
  assert.deepEqual(await entries(), [['Petrol', 600]]);
  await talk(['undo', '*Changed back*', '*Uber*: *R 85.00*']);
  [asked] = await ask();
  await talk(['new', '✅ *Petrol*: *R 600.00*']);
  assert.deepEqual((await entries()).sort(), [['Petrol', 600], ['Uber', 85]]);
});

test('undo while it asks which one takes back what was done before', async () => {
  await talk(['lunch 120'], ['coffee 45'], ['lunch was 90', 'Should it be *R 90.00*'], ['undo', 'Removed', '*Coffee*: R 45.00']);
  assert.deepEqual(await entries(), [['Lunch', 120]]);
});

test('two changes in one message are done at once, and are no new expenses', async () => {
  await talk(
    ['lunch 120'], ['coffee 30'],
    ['change lunch to 90 and coffee to 50', '*Lunch*: *R 90.00*', '*Coffee*: *R 50.00*'], ['undo', '↩️ 🍽️ *Lunch*: R 120.00', '↩️ 🍽️ *Coffee*: R 30.00'],
    ['change lunch to 95, coffee to 55', '*Lunch*: *R 95.00*', '*Coffee*: *R 55.00*'], ['[↩️ Undo all]', '*Lunch*: R 120.00', '*Coffee*: R 30.00'],
    ['change the thing to 40', 'I changed nothing'], ['update all to 60', 'I changed nothing'],
    ['change lunch to food and drinks', '✏️ *Updated*'], // one change, with an "and" in it
  );
  assert.deepEqual((await entries()).map(([, total]) => total), [30, 120]);
});

test('the next expense is no answer to a question about the last one', async () => {
  await talk(
    ['lunch 120'], ['not cash', 'How did you pay?'], ['petrol 500', '✅ *Petrol*: *R 500.00*'],
    ['it was not eating out', 'Which category for'], ['coffee 45', '✅ *Coffee*: *R 45.00*'],
    ['change the payment', 'How did you pay?'], ['fnb card', '*Coffee*', 'Today · Card', '📝 FNB card'],
    ['change the shop', 'What is the shop'], ['taxi 80', 'the new name, or a new expense?'], ['[➕ A new expense]', '✅ *Taxi*: *R 80.00*'],
    ['change the shop', 'What is the shop'], ['Studio 54', 'the new name'], ['[✏️ The new name]', '*Studio 54*: *R 80.00*'],
  );
  assert.deepEqual(await entries(), [['Studio 54', 80], ['Coffee', 45], ['Petrol', 500], ['Lunch', 120]]);
});

test('something is wrong with it: what it should be is asked', async () => {
  await talk(
    ['coffee 45'], ['lunch 120'], ['petrol 800 at shell'],
    ["lunch wasn't 100", '*Lunch*: R 120.00', 'What was the amount?'], ['130', '*Lunch*: *R 130.00*'],
    ['the coffee was not cash', '*Coffee*: R 45.00', 'How did you pay?'], ['card', '*Coffee*: *R 45.00*', 'Card'],
    ['fix the lunch category', 'Which category for *Lunch*?'], ['gifts', '*Lunch*', 'Gifts'],
    ['edit coffee', 'What should change?', '*Coffee*: R 45.00'], ['no', 'I left it as it is'],
  );
  assert.deepEqual((await entries()).sort(), [['Coffee', 45], ['Lunch', 130], ['Shell', 800]]);
  assert.equal((await all()).find(e => e.merchant === 'Coffee').category, 'dining', '"edit petrol" files nothing under Fuel');
});

test('what they share, claim or keep for later can be named too', async () => {
  await talk(
    ['dinner 600'], ['uber 240'], ['kettle 400'],
    ['split dinner with Sam', '*Dinner*: R 600.00', 'Sam owes you *R 300.00*'],
    ['claim the uber from Acme', '*Acme* pays back all of it'],
    ['the kettle has a 3 year warranty', '*Kettle*', '🛠️ Warranty until'],
    ['return the kettle by 15 jan', '↩️ Return by 15 Jan'],
    ['owed', '*Sam* owes you R 300.00', '*Acme* owes you R 240.00'],
  );
  assert.equal((await all()).length, 3);
  assert.equal((await get('/overview')).totals.spent, 700, 'their half of dinner, and the kettle');
});

test('a name that is not there changes nothing, and can still be added', async () => {
  await talk(['coffee 45'], ['delete sushi', "I can't find an expense or a bill called *sushi*"], ['change sushi to 200', "I can't find an expense called *sushi*", 'I changed nothing']);
  assert.deepEqual(await entries(), [['Coffee', 45]], 'sushi is eating out too, but it is not the coffee');
  await talk(['change sushi to 200'], ['[Add it]', '✅ *Sushi*: *R 200.00*']);
  assert.deepEqual((await entries()).sort(), [['Coffee', 45], ['Sushi', 200]]);
});

test('what it was says enough when the expense has the name of a shop', async () => {
  await talk(
    ['nandos 180'], ['engen 500'], ['spar 300'],
    ['change lunch to 190', "*Nando's*: *R 190.00*"],
    ['petrol should be 520', '*Engen*: *R 520.00*'],
    ['the groceries one was 310', '*Spar*: *R 310.00*'],
  );
  assert.equal((await all()).length, 3);
});

test('goals, budgets, bills and income are changed by name as well', async () => {
  await talk(
    ['goal holiday 10000'], ['budget groceries 3000'], ['bill netflix 199 monthly'], ['my income is 20000'],
    ['change holiday goal to 20000', '*Holiday*', 'R 20,000'],
    ['change groceries budget to 4000', 'Groceries', 'R 4,000'],
    ['change netflix to 229', '🔁 *Netflix* is now R 229.00 monthly (was R 199.00)'],
    ['netflix should be 239', '🔁 *Netflix* is now R 239.00'],
    ['change my income to 30000', 'R 30,000'],
    ['change holiday to 25000', 'R 25,000'],
  );
  assert.deepEqual(await entries(), []);
  assert.equal((await get('/bills')).bills[0].amount, 239);
  assert.equal((await get('/goals')).goals[0].target, 25000);
});

test('what was just logged comes before a bill with the same name', async () => {
  await talk(['bill rent 9000 monthly on the 1st'], ['rent should be 8500', '🔁 *Rent* is now R 8,500.00'], ['rent 8500', '✅ *Rent*: *R 8,500.00*'], ['rent should be 8600', '✏️ *Updated*', '*Rent*: *R 8,600.00*']);
  assert.deepEqual(await entries(), [['Rent', 8600]]);
  // A bill for the gym is not one for gym shoes.
  await talk(['bill gym 500 monthly'], ['gym shoes 1200'], ['change gym shoes to 1100', '✏️ *Updated*', '*Gym Shoes*: *R 1,100.00*']);
  assert.equal((await get('/bills')).bills.find(b => b.merchant === 'Gym').amount, 500);
  // Also when that was a while ago. For the rent it is then about what is still to come.
  await app.prisma.receipt.updateMany({ data: { createdAt: new Date(Date.now() - 10 * 86_400_000) } });
  await talk(['change gym shoes to 1000', '✏️ *Updated*', '*Gym Shoes*: *R 1,000.00*'], ['rent should be 9000', '🔁 *Rent* is now R 9,000.00']);
});

test('an expense is removed by its name', async () => {
  await talk(['coffee 45'], ['tv 8000'], ['lunch 120'], ['delete the coffee one', '*Coffee*: R 45.00', '?']);
  const gone = await talk(['delete tv 8000', '*Tv*', '?']);
  assert.ok(gone[0].buttons.length >= 1);
  assert.equal((await all()).length, 3, 'it asks first');
  await talk(['undo lunch', '*Lunch*', '?'], ['[Delete]', 'Removed', '*Lunch*']);
  assert.deepEqual((await entries()).sort(), [['Coffee', 45], ['Tv', 8000]]);
});

test('hidden, for work, tagged or monthly: by its name', async () => {
  await talk(['petrol 600'], ['netflix 199'], ['coffee 45']);
  await talk(
    ['make petrol business', '*Petrol*: *R 600.00*', '💼 Business'], ['undo', '*Petrol*'], ['mark the petrol for work', '*Petrol*', '💼 Business'], ['mark petrol as personal', '*Petrol*'],
    ['tag petrol durban', '*Petrol*', '#durban'], ['tag the coffee as family', '*Coffee*', '#family'],
    ['make netflix a monthly bill', '*Netflix* is now a bill: R 199.00 monthly'], ['undo', 'no longer tracked'], ['make netflix yearly', 'R 199.00 yearly'],
    ['keep the petrol for tax', 'What do you keep *Petrol* for'], ['[Medical]', '*Petrol*', '🗂️ For tax: medical'],
    ['hide the ring', "can't find an expense called *ring*"],
  );
  assert.deepEqual((await all()).map(e => [e.merchant, e.isBusiness, e.tags, e.taxCategory]), [['Coffee', false, ['family'], null], ['Netflix', false, [], null], ['Petrol', false, ['durban'], 'medical']]);
  await talk(['create household Home'], ['hide the petrol', '*Petrol*', '🔒 Private'], ['make petrol shared', '*Petrol*'], ['keep the petrol private', '🔒 Private'], ['hide coffee from naledi', '*Coffee*', '🔒 Private']);
});

test('for tax: as what is asked, and can be typed', async () => {
  await talk(['laptop 12000'], ['for tax', 'What do you keep *Laptop* for'], ['[For work]', '💼 Business'], ['undo', '*Changed back*']);
  await talk(['claim from sars', 'What do you keep *Laptop* for'], ['home office', '🗂️ For tax: home office'], ['for tax'], ['coffee 45', '✅ *Coffee*']);
});
