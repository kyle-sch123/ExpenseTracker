// One more of the same: "another coffee 45", "same again", "the other half of the rent". That is no line sent twice, so nobody is
// asked whether it is a duplicate, and the word is no part of the name.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, todayIn } = await import('../src/utils/dates.js');
const { parseQuickAdd } = await import('../src/bot/quickAdd.js');

const today = todayIn('Africa/Johannesburg');
let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, today);
/** Their answers, and that none of them asks whether it is a duplicate. */
async function sayAll(...lines) {
  for (const [text, ...wanted] of lines) {
    const answers = (await app.say(user, text)).map(a => a.text).join('\n');
    for (const words of wanted) assert.ok(answers.includes(words), `"${text}" should say ${words}, but said:\n${answers}`);
    assert.ok(!/duplicate/.test(answers), `"${text}" is no duplicate:\n${answers}`);
  }
}

test('"another" and "again" say that it is one more', () => {
  const read = text => parseQuickAdd(text, { today }).map(e => [e.merchant, e.amount, Boolean(e.isAnother)]);
  for (const text of ['another coffee 45', 'coffee 45 again', 'one more coffee 45', 'coffee 45 too', 'also coffee 45', 'and another coffee 45', 'coffee 45 as well.']) {
    assert.deepEqual(read(text), [['Coffee', 45, true]], text);
  }
  assert.deepEqual(read('coffee 45'), [['Coffee', 45, false]]);
  assert.deepEqual(read('another 500 for petrol'), [['Petrol', 500, true]]);
  assert.deepEqual(read('extra mushrooms 20'), [['Extra Mushrooms', 20, false]]);
  assert.deepEqual(read('second coffee 45'), [['Second Coffee', 45, false]]);
});

test('one more of the same is no duplicate, and the same line sent twice may be', async () => {
  await sayAll(['coffee 45'], ['another coffee 45', '*Coffee*: *R 45.00*'], ['coffee 45 again', '*Coffee*: *R 45.00*']);
  assert.match((await app.say(user, 'coffee 45'))[0].text, /Is this a duplicate\?/);
});

test('"another one" is the last thing once more, for the same or for another price', async () => {
  await sayAll(
    ['coffee 45'], ['another one', '*Coffee*: *R 45.00*'], ['another one 46', '*Coffee*: *R 46.00*'], ['and another one for 50', '*Coffee*: *R 50.00*'],
    ['same again', '*Coffee*: *R 50.00*'], ['one more', '*Coffee*: *R 50.00*'], ['another one yesterday', '*Coffee*: *R 50.00*', 'Yesterday'], ['undo', 'Removed', '*Coffee*: R 50.00'],
    ['wine 12 usd', '*Wine*'], ['another one 14', '*$14.00'],
  );
  assert.deepEqual((await all()).map(line => line.replace(` ${addDays(today, -1)}`, '')), [45, 45, 46, 50, 50, 50].map(sum => `Coffee ${sum} dining`).concat('Wine 12 dining', 'Wine 14 dining'));
});

test('all that was said about it holds for another one', async () => {
  await app.say(user, 'create household Home');
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  await sayAll(
    ['balance cash 900'], ["lunch at nando's 120 cash for work #acme private", "*Nando's*: *R 120.00*", '*Cash*: R 780.00'],
    ['another one 95', "*Nando's*: *R 95.00*", '📝 lunch', '*Cash*: R 685.00'],
  );
  const entries = await app.prisma.receipt.findMany();
  assert.deepEqual(entries.map(e => [e.merchant, e.category, e.note, e.paymentMethod, e.isBusiness, e.tags, e.householdId]), Array(2).fill(["Nando's", 'dining', 'lunch', 'Cash', true, ['acme'], null]));
  await sayAll(['bill gym 400 monthly'], ['paid gym', 'Counts as your Gym bill'], ['another one', '']);
  assert.equal(await app.prisma.receipt.count(), 3, 'a bill is not paid once more');
});

test('without one thing before it, it asks', async () => {
  await sayAll(['another one 300', 'What was the *R 300.00* for?'], ['coffee 45', '*Coffee*'], ['lunch 120, petrol 600', '2 saved'], ['another one 46', 'What was the *R 46.00* for?']);
  await sayAll(['coffee 47', '*Coffee*'], ['another', "didn't get that"]);
});

test('the other half of a bill, and another part of it', async () => {
  await sayAll(
    ['bill gym 400 monthly'], ['paid half the gym', '*Gym*: *R 200.00*', '*R 200.00* to go'], ['paid the other half of the gym', '*Gym*: *R 200.00*', 'Counts as your Gym bill'],
    ['bill dstv 899 monthly'], ['paid 400 of the dstv', '*R 499.00* to go'], ['paid another 400 of the dstv', '*R 99.00* to go'], ['paid the rest of the dstv', '*R 99.00*', 'Counts as your DStv bill'],
    ['bill rent 8500 monthly'], ['paid half the rent from fnb', '📝 FNB', '*R 4,250.00* to go'], ['paid the other half with my absa card', '📝 Absa card', 'Counts as your Rent bill'],
  );
});
