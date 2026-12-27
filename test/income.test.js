// Money that comes in: on payday, for work, as a gift, and what is still to come. What is not there yet is no income, and
// what comes in is never saved as an expense.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, formatDay, todayIn, toYmd } = await import('../src/utils/dates.js');
const { payOnDay, paydayAfter } = await import('../src/bot/payday.js');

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
const due = async merchant => toYmd((await app.prisma.recurring.findFirst({ where: { merchant } })).nextDue);

/** Sends each message to somebody new, and compares what is stored afterwards. */
async function each(list) {
  for (const [message, ...expected] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await all(), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

// ── Payday ───────────────────────────────────────────────────────────────────

test('what comes in on a day of the month is expected every month', () => {
  for (const [said, plain] of [
    ['my salary is 24500 on the 25th', 'salary 24500 monthly on the 25th'],
    ['my salary of 24500 comes in on the 25th', 'salary 24500 monthly on the 25th'],
    ['i earn 22000 and get paid on the 25th', 'salary 22000 monthly on the 25th'],
    ['my salary is 15000 paid on the last day of the month', 'salary 15000 monthly on the 31st'],
    ['expecting salary 24500 on the 25th', 'salary 24500 monthly on the 25th'],
    ['i get my salary on the 1st', 'payday is the 1st'],
    ['my pension is 2100 and comes in on the 3rd', 'bill pension 2100 monthly on the 3rd'],
    ['my pension comes in on the 3rd', 'bill pension monthly on the 3rd'],
    ['i get 5000 from my dad on the 1st', 'i get 5000 from my dad every month on the 1st'],
    // It is there already, or it is somebody else's.
    ['got my salary 24500 on the 25th', null], ['my salary came in on the 25th', null], ['my wife gets paid on the 15th', null],
    ['salary 24500 on the 25th', null], ['rent is 8500 on the 1st', null], ['i get my nails done for 450 on the 5th', null],
  ]) assert.equal(payOnDay(said), plain, said);
  for (const [said, day] of [['the 25th', 25], ['25', 25], ['i get it on the 25th', 25], ['paid at month end', 31], ['coffee 25', null], ['rent on the 1st', null], ['tomorrow', null]]) {
    assert.equal(paydayAfter(said), day, said);
  }
});

test('payday, in the words people use', async () => {
  await each([
    ['my salary is 24500 on the 25th', 'expects Salary 24500 monthly'],
    ['my salary is 24500, i get it on the 25th', 'expects Salary 24500 monthly'],
    ['salaris 31000 kom die 25ste in', 'expects Salary 31000 monthly'],
    ['my pensioen is 2100 en kom die 3de in', 'expects Pension 2100 monthly'],
    ['stokvel 5000 comes in on the 15th', 'expects Stokvel 5000 monthly'],
    ['my husband gets paid 18000 on the 15th'], // no money of theirs
  ]);
  await newUser();
  await talk(['my salary is 24500', 'set to *R 24,500*', 'Which day do you get it?'], ['the 25th', '*Salary*: R 24,500.00 monthly']);
  assert.deepEqual(await all(), ['expects Salary 24500 monthly', 'earns 24500']);
  assert.equal((await due('Salary')).slice(8), '25');
  // Something else after it is something else, and with a salary on the list there is nothing to ask.
  await newUser();
  await talk(['my salary is 24500', 'Which day do you get it?'], ['coffee 25', '✅ *Coffee*: *R 25.00*']);
  assert.deepEqual(await all(), ['Coffee 25 dining', 'earns 24500']);
  await newUser();
  await talk(['salary 24500 monthly on the 25th', '*Salary*']);
  const [{ text }] = await app.say(user, 'my salary is 26000');
  assert.doesNotMatch(text, /Which day/);
  assert.deepEqual(await all(), ['expects Salary 26000 monthly', 'earns 26000']);
});

test('a payday that is long ago: every month, or the last one?', async () => {
  const last = addDays(today(), -15);
  const nth = Number(last.slice(8));
  const words = `salary 24500 on the ${nth}${['th', 'st', 'nd', 'rd'][nth % 10 < 4 && (nth < 11 || nth > 13) ? nth % 10 : 0]}`;
  await talk([words, 'come in every month', `did you get it on ${formatDay(last, { today: today() })}?`], ['every month', '*Salary*: R 24,500.00 monthly']);
  assert.deepEqual(await all(), ['expects Salary 24500 monthly']);
  await newUser();
  await talk([words, 'come in every month'], ['i got it', '💰 *Salary*: *R 24,500.00*']);
  assert.deepEqual(await all(), [`income Salary 24500 salary ${last}`]);
});

test('a monthly amount without a name is asked about, and stays monthly', async () => {
  await talk(['450 every month on the 1st', 'What is the *R 450.00* monthly for?'], ['gym', '*Gym*: R 450.00 monthly']);
  assert.deepEqual(await all(), ['bill Gym 450 monthly']);
  await newUser();
  await talk(['i get 2100 every month on the 3rd', 'Where does the *R 2,100.00* monthly come from?'], ['sassa grant', '*Sassa Grant*: R 2,100.00 monthly']);
  assert.deepEqual(await all(), ['expects Sassa Grant 2100 monthly']);
});

test('pay per day needs the days of a week', async () => {
  await talk(['i get R350 a day from madam', 'How many days a week do you work for *R 350.00 a day*?'], ['3', 'set to *R 4,550*', 'R 350 a day, 3 days a week']);
  assert.deepEqual(await all(), ['earns 4550']);
  await talk(['i earn 350 a day', 'How many days'], ['[5 days a week]', 'set to *R 7,583*'], ['i earn 350 a day', 'How many days'], ['six days', 'set to *R 9,100*'], ['undo', 'back at R 7,583']);
  await each([['i work 3 days a week for 350 a day', 'earns 4550']]);
});

// ── What came in ─────────────────────────────────────────────────────────────

test('money that came in is no expense', async () => {
  await each([
    ['got my stipend 3500', 'income Stipend 3500 other-income'],
    ['takings 520', 'income Takings 520 other-income'],
    ['sales today 900', 'income Sales 900 other-income'],
    ['cash sales 900', 'income Sales 900 other-income Cash'],
    ['birthday money 500 from gran', 'income Gran 500 other-income "birthday money"'],
    ['got petrol money 300 from sam', 'income Sam 300 other-income "petrol money"'],
    ['got advance 1000 from work', 'income Work 1000 salary "advance"'],
    ['sold 10 scones at R12', 'income Sold 10 Scones 120 other-income "10 x 12"'],
    ['sold 30 vetkoek at R5', 'income Sold 30 Vetkoek 150 other-income "30 x 5"'],
    ['madam paid me 350 plus 50 extra', 'income Madam 400 other-income "350 + 50 extra"'],
    ['insurance paid out 4500', 'income Insurance 4500 other-income'],
    ['took a loan 5000 capitec', 'Capitec -5000 open'],
    // And this was bought.
    ['got petrol 300', 'Petrol 300 gas'], ['got lunch 120', 'Lunch 120 dining'], ['sales at pep 300', 'Pep 300 shopping "sales"'], ['apple turnover 35', 'Apple Turnover 35 other'],
    ['24 beers at R15', '24 Beers 360 dining "24 x 15"'],
  ]);
});

test('"I got 200": where it came from, or what they bought', async () => {
  for (const [answer, expected] of [
    ['mom', 'income Mom 200 other-income'], ['it was a gift', 'income Gift 200 other-income'], ['my boss', 'income Boss 200 salary'], ['lunch', 'Lunch 200 dining'], ['petrol', 'Petrol 200 gas'],
  ]) {
    await newUser();
    await talk(['i got 200', 'Where did the *R 200.00* come from?'], [answer]);
    assert.deepEqual(await all(), [expected], answer);
  }
});

test('"got it for 40" was paid, also when we do not know what', async () => {
  for (const text of ['got it for 40', 'i got them for 40', 'we just got this for r40', 'bought these for 40', 'paid 40 for them']) {
    await newUser();
    await talk([text, 'What was the *R 40.00* for?'], ['lamp', '*Lamp*: *R 40.00*']);
  }
});

test('who paid for the geyser: did they get that money?', async () => {
  await talk(['insurance claim paid 4500 for the geyser', 'Did you get the *R 4,500.00* from Insurance'], ['[✅ I got it]', '💰 *Insurance*: *R 4,500.00*']);
  assert.deepEqual(await all(), ['income Insurance 4500 other-income "geyser"']);
  await newUser();
  await talk(['medical aid paid 450 for the doctor', 'or did they pay it to somebody else?'], ['they paid the doctor', '👍 OK']);
  assert.deepEqual(await all(), []);
});

// ── What is still to come ────────────────────────────────────────────────────

test('an invoice is expected, and is income once it is paid', async () => {
  const [in19, in30] = [19, 30].map(days => addDays(today(), days));
  await talk(
    [`invoiced Karoo Coffee 18 400 incl vat, due ${formatDay(in19)}`, '*Karoo Coffee*: R 18,400.00 once', 'no income yet', '*karoo coffee paid me 18400*'],
    ['invoices', 'Still to come in', '*Karoo Coffee*: R 18,400.00, expected'],
    ['karoo coffee paid 10000', '💰 *Karoo Coffee*: *R 10,000.00*', 'Freelance', '*R 8,400.00* to go'],
    ['invoices', '*Karoo Coffee*: R 8,400.00'],
  );
  assert.equal(await due('Karoo Coffee'), in19);
  await talk(['karoo coffee paid the invoice', '*R 8,400.00*', 'off your list'], ['invoices', 'I expect no money']);
  assert.deepEqual(await all(), ['income Karoo Coffee 10000 freelance', 'income Karoo Coffee 8400 freelance']);
  await talk(['undo', 'is due on', 'with R 8,400.00 to go']);
  // Without a day it is 30 days, and another one can still be said.
  await newUser();
  await talk(['invoiced acme 15000', '*Acme*: R 15,000.00 once', 'I took 30 days']);
  assert.equal(await due('Acme'), in30);
  await talk([formatDay(in19), '📅 *Acme*']);
  assert.equal(await due('Acme'), in19);
});

test('two invoices for one client', async () => {
  await talk(['invoiced acme 5000', '*Acme*: R 5,000.00 once'], [`invoiced acme 7000 due ${formatDay(addDays(today(), 19))}`, 'R 7,000.00 once'], ['acme paid', 'Which one did Acme pay?'], ['[R 7,000.00]', '*R 7,000.00*', 'off your list']);
  await talk(['acme paid me 5000', '*Acme*: *R 5,000.00*', 'Acme is off your list'], ['invoices', 'I expect no money']);
  // The nearest amount is the one that was paid.
  await newUser();
  await talk(['invoiced acme 5000'], [`invoiced acme 7000 due ${formatDay(addDays(today(), 19))}`], ['received 7000 from acme for the website', '*Acme*: *R 7,000.00*', 'off your list'], ['invoices', '*Acme*: R 5,000.00']);
});

test('what else is expected', async () => {
  await each([
    ['expecting 5000 from karoo coffee on friday', 'expects Karoo coffee 5000 once'],
    ['karoo coffee will pay me 5000 on friday', 'expects Karoo coffee 5000 once'],
    ['my client will pay me 4500 on friday', 'expects Client 4500 once'],
    // What a friend still has to pay is what they owe.
    ['sam will pay me 300 on friday', 'Sam 300 open'], ['waiting for 300 from sam', 'Sam 300 open'],
    // Not there yet, and no income once it is.
    ['expecting a refund of 500 from takealot'], ['expecting 500'], ['invoiced acme'], ['invoiced 15000'],
  ]);
  await newUser();
  await talk(['invoice acme 8500', 'Did you send that invoice'], ['i sent it', '*Acme*: R 8,500.00 once']);
  assert.deepEqual(await all(), ['expects Acme 8500 once']);
  await newUser();
  await talk(['invoice acme 8500', 'Did you send that invoice'], ['[💸 I paid theirs]', '✅ *Acme*: *R 8,500.00*']);
  assert.deepEqual(await all(), ['Acme 8500 other']);
});

test('a day with its year is no amount', async () => {
  const day = addDays(today(), -20);
  const words = formatDay(day).replace(/ \d{4}$/, '');
  await each([
    [`coffee 45 on ${words} ${day.slice(0, 4)}`, `Coffee 45 dining ${day}`],
    [`coffee 45 lunch 120 on ${words} ${day.slice(0, 4)}`, `Coffee 45 dining ${day}`, `Lunch 120 dining ${day}`],
  ]);
});
