// Several things in one message: "lent Sam 200 and coffee 45". Each is done as if it
// was sent by itself, and one answer tells what came of all of them.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { wordsToDigits } = await import('../src/utils/numberWords.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const get = async (path, who = user) => (await app.api(who, 'GET', path)).data;
const open = async (who = user) => Object.fromEntries((await get('/debts', who)).people.map(p => [p.person, p.amount]));
const entries = async (who = user) => (await get('/receipts?limit=50', who)).entries.map(e => [e.merchant, e.total]).sort();
const accounts = async () => Object.fromEntries((await get('/accounts')).accounts.map(a => [a.name, a.current]));

/** For each: what is there before, what they send, and what is there after it. */
async function check(cases) {
  for (const [before, text, want] of cases) {
    await newUser();
    for (const line of before) await app.say(user, line);
    const answers = await app.say(user, text);
    assert.equal(answers.length, 1, `${text}: one answer`);
    const got = { owed: await open(), saved: await entries() };
    assert.deepEqual(got, { owed: {}, saved: [], ...want }, `${text}\n${answers[0].text}`);
  }
}

test('two people in one message, each with what they owe', async () => {
  await check([
    [[], 'sam owes me 200 and lerato owes me 300', { owed: { Lerato: 300, Sam: 200 } }],
    [[], 'sam owes me 200, lerato 300', { owed: { Lerato: 300, Sam: 200 } }],
    [[], 'lent sam 200 and lerato 300', { owed: { Lerato: 300, Sam: 200 } }],
    [[], 'lent 200 to sam and 300 to lerato', { owed: { Lerato: 300, Sam: 200 } }],
    [[], 'i owe mom 500 and dad 300', { owed: { Mom: -500, Dad: -300 } }],
    [[], 'borrowed 500 from mom and 200 from dad', { owed: { Mom: -500, Dad: -200 } }],
    [[], 'sam owes me 200 and i owe lerato 300', { owed: { Lerato: -300, Sam: 200 } }],
    [[], 'sam owes me 200\nlerato owes me 300\ni owe kim 50', { owed: { Lerato: 300, Sam: 200, Kim: -50 } }],
    [[], 'sam and lerato owe me 200 each', { owed: { Lerato: 200, Sam: 200 } }],
    [[], 'sam and lerato owe me 200 and 300', { owed: { Lerato: 300, Sam: 200 } }],
    [[], 'sam owes me 200 for lunch and 50 for taxi', { owed: { Sam: 250 } }],
    [[], 'sam owes me 2 x 100', { owed: { Sam: 200 } }],
    [['sam owes me 200', 'lerato owes me 300'], 'sam paid me 200 and lerato 300', {}],
    [['sam owes me 200', 'lerato owes me 300'], 'got 200 back from sam and 300 from lerato', {}],
    [['sam owes me 200', 'lerato owes me 300'], 'sam and lerato paid', {}],
    [['i owe sam 200', 'i owe lerato 300'], 'paid sam 200 and lerato 300', {}],
    [['sam owes me 500'], 'sam paid me 200, still owes 300', { owed: { Sam: 300 } }],
    [['sam owes me 500'], 'sam paid me 200 on monday and 100 today', { owed: { Sam: 200 } }],
    [[], 'sam owes me 200, he paid 50', { owed: { Sam: 150 } }],
  ]);
});

test('something with a person and an expense in one message', async () => {
  const coffee = [['Coffee', 45]];
  await check([
    [[], 'lent sam 200 and coffee 45', { owed: { Sam: 200 }, saved: coffee }],
    [[], 'coffee 45, lent sam 200', { owed: { Sam: 200 }, saved: coffee }],
    [[], 'lent sam 200\ncoffee 45', { owed: { Sam: 200 }, saved: coffee }],
    [['i owe sam 200'], 'paid sam 200 and coffee 45', { saved: coffee }],
    [['i owe sam 200'], 'coffee 45, paid sam 200', { saved: coffee }],
    [['sam owes me 200'], 'sam paid me 200 and coffee 45', { saved: coffee }],
    [['sam owes me 200'], 'coffee 45 and sam paid me 200', { saved: coffee }],
    [[], 'dinner 640 split with sam, taxi 80', { owed: { Sam: 320 }, saved: [['Dinner', 640], ['Taxi', 80]] }],
    [[], 'taxi 80, dinner 640 split with sam', { owed: { Sam: 320 }, saved: [['Dinner', 640], ['Taxi', 80]] }],
    [[], 'dinner 640 split with sam\ntaxi 80 split with lerato', { owed: { Sam: 320, Lerato: 40 }, saved: [['Dinner', 640], ['Taxi', 80]] }],
    [[], 'groceries 850 and lunch 120, both split with sam', { owed: { Sam: 485 }, saved: [['Groceries', 850], ['Lunch', 120]] }],
    [[], 'split dinner 640 and taxi 80 with sam', { owed: { Sam: 360 }, saved: [['Dinner', 640], ['Taxi', 80]] }],
    [[], 'dinner 640, sam owes me 200 and kim 150', { owed: { Sam: 200, Kim: 150 }, saved: [['Dinner', 640]] }],
    [[], 'dinner 640, sam owes me 200, kim owes me 200', { owed: { Sam: 200, Kim: 200 }, saved: [['Dinner', 640]] }],
    [[], 'petrol 600 and sam owes me 300', { owed: { Sam: 300 }, saved: [['Petrol', 600]] }],
    [['lunch 85'], 'undo, lunch 90', { saved: [['Lunch', 90]] }],
  ]);
});

test('a plain list is still read as before', async () => {
  await check([
    [[], 'coffee 45, lunch 120 and uber 80', { saved: [['Coffee', 45], ['Lunch', 120], ['Uber', 80]] }],
    [[], 'fish and chips 90', { saved: [['Fish and Chips', 90]] }],
    [[], 'got 200 from sam and lerato', { saved: [['Sam and Lerato', 200]] }],
    [[], 'gave mom and dad 500', { saved: [['Mom and Dad', 500]] }],
  ]);
  await talk(['coffee 45, lunch 120', '✅ *2 saved: R 165.00*']);
});

test('money that moves, bills, goals and trips together with an expense', async () => {
  await talk(
    ['balance 10000'], ['balance savings 500'],
    // What is in an account is told once, as it is after all of it.
    ['moved 1000 to savings, coffee 45', '*R 1,000.00* from Bank account to Savings', '*Coffee*: *R 45.00*', '🏦 *Bank account*: R 8,955.00'],
    ['moved 1000 to savings and 500 to cash', 'to Savings', 'to cash', '🏦 *Bank account*: R 7,455.00'],
    ['salary 25000, moved 5000 to savings', '*Salary*: *R 25,000.00*', '🏦 *Bank account*: R 27,455.00'],
    ['balance credit card 3000'], ['paid 500 on my credit card, coffee 45', '*Coffee*: *R 45.00*', '💳 *Credit card*: R 2,500.00 owed'],
  );
  assert.deepEqual(await accounts(), { 'Bank account': 26_910, Savings: 7500, 'Credit card': -2500 });
  await newUser();
  await talk(
    ['bill rent 8500 on the 1st'], ['bill gym 450 on the 5th'], ['goal holiday 10000'],
    ['paid the rent and coffee 45', '*Rent*: *R 8,500.00*', 'Counts as your Rent bill', '*Coffee*: *R 45.00*'],
    ['skip gym, lunch 80', 'Skipped Gym', '*Lunch*: *R 80.00*'],
    ['stop gym, tea 20', 'Stopped tracking Gym', '*Tea*: *R 20.00*'],
    ['save 500 holiday and coffee 40', 'Added R 500.00', '*Coffee*: *R 40.00*'],
    ['save 100 holiday and 200 car', 'Added R 100.00', 'no goal called "car"'],
    ['trip 45km to sandton for client, petrol 600', '*45 km* for business', '*Petrol*: *R 600.00*'],
    ['balance bank 12000, cash 500, savings 9000', '🏦 *Bank account*: R 12,000.00', '💵 *Cash*: R 500.00', '*Savings*: R 9,000.00'],
    ['coffee 30. balance?', '*Coffee*: *R 30.00*', '🏦 *Bank account*: R 11,970.00'],
  );
  assert.deepEqual(await entries(), [['Coffee', 30], ['Coffee', 40], ['Coffee', 45], ['Lunch', 80], ['Petrol', 600], ['Rent', 8500], ['Tea', 20]]);
});

test('the day of all of it, and how both were paid', async () => {
  const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
  await talk(['yesterday: coffee 45, lent sam 200', 'Yesterday', 'Sam owes you'], ['lunch 90, tea 20, both yesterday and cash'], ['taxi 80 and petrol 600, both for work']);
  const saved = (await get('/receipts?limit=50')).entries;
  assert.deepEqual(saved.map(e => [e.merchant, e.date, e.isBusiness]).sort(), [
    ['Coffee', day(-1), false], ['Lunch', day(-1), false], ['Petrol', day(0), true], ['Taxi', day(0), true], ['Tea', day(-1), false],
  ]);
});

test('undo takes back all of it, also with the button and never something else', async () => {
  const buttons = async text => (await app.say(user, text)).at(-1).buttons;
  const [undo] = await buttons('lent sam 200, coffee 45');
  assert.equal(undo.title, '↩️ Undo all');
  await talk(['undo', 'Taken off the list', 'Removed: 🍽️ *Coffee*']);
  assert.deepEqual([await open(), await entries()], [{}, []]);
  await talk(['undo', 'nothing recent to undo']);

  const [later] = await buttons('lent sam 200, coffee 45');
  await talk(['lunch 80', '*Lunch*']);
  const [answer] = await app.tap(user, later.id);
  assert.match(answer.text, /can't|anymore|any more/i);
  assert.deepEqual([await open(), await entries()], [{ Sam: 200 }, [['Coffee', 45], ['Lunch', 80]]]);
});

test('undo of a balance with an expense tells what is in the account after both', async () => {
  await talk(
    ['balance 10000'], ['coffee 45, balance 12000', '*R 2,045.00 more*', '🏦 *Bank account*: R 12,000.00'],
    ['undo', 'Removed', '🏦 *Bank account*: R 10,000.00'],
    ['balance 12000, coffee 45', '*R 2,000.00 more*', '🏦 *Bank account*: R 11,955.00'],
  );
  assert.deepEqual(await accounts(), { 'Bank account': 11_955 });
});

test('a correction right after several things asks for all of it again', async () => {
  await talk(['lent sam 200, coffee 45'], ['it was 50', 'Do you mean *lent sam 200, coffee 45*?', 'Send *undo*']);
  assert.deepEqual([await open(), await entries()], [{ Sam: 200 }, [['Coffee', 45]]]);
  // With one change in it, that is the one.
  await talk(['undo'], ['tea 20. how much did i spend today?', '*Tea*: *R 20.00*'], ['it was 25', '*Tea*: *R 25.00*']);
});

// ── When it has to ask ───────────────────────────────────────────────────────

test('a sum of two people can be for each of them, or for both together', async () => {
  const asked = ['Is that *R 200* for each of them, or for Sam and Lerato together?'];
  await talk(['sam and lerato owe me 200', ...asked], ['[R 200 each]', 'Sam owes you *R 200.00*', 'Lerato owes you *R 200.00*'], ['undo'], ['sam and lerato owe me 200', ...asked], ['together', 'Sam owes you *R 100.00*']);
  assert.deepEqual(await open(), { Lerato: 100, Sam: 100 });
  await newUser();
  await talk(['sam and lerato owe me 200, coffee 45', ...asked, '*Coffee*: *R 45.00*'], ['each', 'Sam owes you *R 200.00*']);
  assert.deepEqual([await open(), await entries()], [{ Lerato: 200, Sam: 200 }, [['Coffee', 45]]]);
  await newUser();
  await talk(['dinner 640, sam and kim owe me 200', 'for each of them, or for Sam and Kim together?'], ['both together', 'Sam and Kim each owe you *R 100.00*']);
  assert.deepEqual([await open(), await entries()], [{ Kim: 100, Sam: 100 }, [['Dinner', 640]]]);
});

test('"split with Sam" behind two expenses is about both, or about the last one', async () => {
  const asked = ['*Split with sam*: is that about both, or only about *Dinner*?'];
  await talk(['coffee 45, dinner 640, split with sam', ...asked], ['[Only Dinner]', 'Sam owes you *R 320.00*']);
  assert.deepEqual([await open(), await entries()], [{ Sam: 320 }, [['Coffee', 45], ['Dinner', 640]]]);
  await newUser();
  await talk(['coffee 45, dinner 640, split with sam', ...asked], ['both', 'Sam owes you *R 22.50*', 'Sam owes you *R 320.00*']);
  await newUser();
  // On a line of its own it is about all that came before it.
  await talk(['coffee 45, dinner 640\nsplit with sam', 'Sam owes you *R 22.50*', 'Sam owes you *R 320.00*']);
});

test('a question of one part is still asked, and answered in the next message', async () => {
  await talk(['trip 45km to sandton, coffee 45', 'was that for business, or private?', '*Coffee*: *R 45.00*'], ['business', '*45 km* for business']);
  await talk(['taxi 180 for work, claim it, tea 20', 'Who pays *Taxi* back?', '*Tea*: *R 20.00*'], ['Acme', '*Acme* pays back all of it']);
  await talk(['petrol 600 for work, claim back', '*Acme* pays back all of it']); // it knows who, now
  await talk(['sam owes me 200'], ['sam paid me 300, lunch 90', 'That is *R 100.00 more*', '*Lunch*: *R 90.00*'], ['[🤝 I owe it back]', 'You owe Sam *R 100.00*']);
  await talk(['delete lunch, juice 30', 'Delete this one?', '*Lunch*: R 90.00', '*Juice*: *R 30.00*'], ['[🗑️ Delete]', 'Removed']);
  assert.deepEqual(await entries(), [['Coffee', 45], ['Juice', 30], ['Petrol', 600], ['Taxi', 180], ['Tea', 20]]);
});

test('what is not understood is said, and the rest is done', async () => {
  await talk(['save 500 holiday, coffee 45', 'no goal called "holiday"', '*Coffee*: *R 45.00*'], ['undo', 'Removed: 🍽️ *Coffee*']);
  const many = Array.from({ length: 21 }, (_, i) => `lent kim${'abcdefghijklmnopqrstu'[i]} 10`).join('\n');
  await talk([many, 'That is 21 things at once', 'I saved nothing yet']);
  assert.deepEqual([await open(), await entries()], [{}, []]);
});

test('an amount without a name among others is not saved, and the answer says so', async () => {
  await talk(['spent 2300, coffee 45', '*Coffee*: *R 45.00*', "I didn't get what the *R 2,300.00* was for"], ['paid 2300 weekly, 450 monthly', "I didn't get what the *R 2,300.00* and *R 450.00* were for", '*plumber 2300*']);
  assert.deepEqual((await app.prisma.receipt.findMany()).map(e => [e.merchant, e.total]), [['Coffee', 45]]);
  // What came in needs no name.
  await talk(['got 2300, coffee 45', '*Income*: R 2,300.00', '*Coffee*: R 45.00'], ['undo', 'Removed']);
  await talk(['i get paid 2300 weekly and pay rent 5500', 'Monthly income set to *R 9,967*', 'Did you pay this, or does it come back every month?'], ['i paid it', '*Rent*: *R 5,500.00*']);
});

test('a message of the bank is about one payment, whatever is left in the account', async () => {
  const [text] = ['Nedbank: R89.90 purchase at Netflix.com on card ending 1234, 12 Nov. Available balance R3,400.00'];
  await app.say(user, text);
  assert.deepEqual([await accounts(), (await entries()).filter(([, total]) => total === 3400)], [{}, []]);
});

test('a voice note can hold several things too', async () => {
  app.state.answerAi = () => heard({ intent: 'log', transcript: 'lent Sam 200 and coffee 45', entries: [{ type: 'expense', amount: 45, merchant: 'Coffee', category: 'dining' }] });
  const [{ text }] = await app.receive(user, { type: 'audio', audio: { id: app.file(undefined, 'audio/ogg'), mime_type: 'audio/ogg; codecs=opus', voice: true } });
  assert.match(text, /🎙️ _lent Sam 200 and coffee 45_[\s\S]*Sam owes you \*R 200\.00\*[\s\S]*\*Coffee\*: \*R 45\.00\*/);
  assert.deepEqual([await open(), await entries()], [{ Sam: 200 }, [['Coffee', 45]]]);
});

test('at home each part goes to the right list', async () => {
  const naledi = await app.user({ name: 'Naledi Dube' });
  const { household } = (await app.api(user, 'POST', '/household', { name: 'Home' })).data;
  await app.api(naledi, 'POST', '/household/join', { code: household.inviteCode });
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  await talk(['groceries 850 split with naledi, petrol 600', '*Groceries*: *R 850.00*', '*Petrol*: *R 600.00*']);
  const partner = await app.prisma.user.findUnique({ where: { id: naledi.id } });
  await app.talk(partner, [['paid thabo 425 and coffee 45', '*R 425.00* paid back to Thabo Nkosi', '*Coffee*: *R 45.00*']]);
});

// ── What each of them pays, and tips ─────────────────────────────────────────

test('what each of them pays of a bill can be said in every place', async () => {
  const each = { owed: { Sam: 200, Lerato: 150 }, saved: [['Dinner', 640]] };
  await check([
    [[], 'dinner 640 split with sam 200 and lerato 150', each],
    [[], 'dinner 640 split with sam: 200, lerato: 150', each],
    [['dinner 640'], 'split with sam 200 and lerato 150', each],
    [[], 'dinner 640 split with sam 200 and coffee 45', { owed: { Sam: 200 }, saved: [['Coffee', 45], ['Dinner', 640]] }],
    [[], 'dinner 640 split with sam 3 ways', { owed: { Sam: 213.33 }, saved: [['Dinner', 640]] }],
  ]);
  for (const [answer, owed] of [['sam 200', { Sam: 200 }], ['sam owes 200, lerato 100', { Lerato: 100, Sam: 200 }], ['sam and lerato', { Lerato: 213.33, Sam: 213.33 }]]) {
    await newUser();
    await talk(['dinner 640'], ['[✏️ Edit]'], ['[🤝 Split or claim back]', 'Who shares it'], [answer, '🤝 Split']);
    assert.deepEqual(await open(), owed, answer);
  }
  await newUser();
  await talk(
    ['split dinner 640', '*Dinner*: *R 640.00*', 'Who do you split it with?'], ['sam 100, lerato 200', 'Sam owes you *R 100.00* and Lerato *R 200.00*'],
    ['lunch 90'], ['split with sam 50', "Is that Sam's part of *Lunch* (R 90.00), or something new that you share?"], ['[🤝 Sam pays that]', 'Sam owes you *R 50.00*'],
    ['split with sam 60', "Is that Sam's part"], ['something new', '*Shared expense*: *R 60.00*', 'Sam owes you *R 30.00*'],
    ['supper 300'], ['split with 2 friends', 'Who are you splitting Supper with?'], ['kim and zola', 'Kim and Zola each owe you *R 100.00*'],
  );
});

test('words behind the name are about the expense, and nobody is called "Paid"', async () => {
  for (const [text, ...want] of [
    ['dinner 640 split with sam, paid cash', '· Cash', 'Sam owes you *R 320.00*'], ['dinner 640 split with sam, tip 60', '*Dinner*: *R 700.00*', 'Sam owes you *R 350.00*'],
    ['dinner 640 split with sam for work', '💼 Business', 'Sam owes you *R 320.00*'], ['dinner 640 split with sam and lerato on my card', '· Card', 'Sam and Lerato each owe you *R 213.33*'],
    ['dinner 640 split with sam and claim from work', '*Work* pays back all of it', 'nothing to split'],
  ]) { await newUser(); await talk([text, ...want]); }
});

test('a tip is the number that it is said with, or a part of the price', async () => {
  const tips = [['dinner 640 tip 60', 700, 60], ['dinner 640, tip 60', 700, 60], ['dinner 640 60 tip', 700, 60], ['dinner 640 tip 10%', 704, 64], ['dinner 640 plus 10% tip', 704, 64], ['dinner 640 incl 10% tip', 640, 58.18]];
  for (const [text, total, tip] of tips) {
    await newUser();
    await talk([text, `*Dinner*: *R ${total}.00*`]);
    const [entry] = (await get('/receipts?limit=1')).entries;
    assert.deepEqual([entry.total, entry.tip], [total, tip], text);
  }
});

test('a very long message is read in a moment, so that nobody else has to wait for it', async () => {
  for (const [piece, answer] of [
    ['a 5\nput\n', /I didn't get what 500 of the amounts were for/], ['coffee 45, all nice, ', /didn't get that/], ['a 5, put, ', /didn't get that/], ['dinner 640 split with sam\n', /\d+ things at once, and I take up to 20/],
    ['lent sam 200, coffee 45, ', /\d+ things at once/], ['coffee 45\n', /at once, and I take up to 100/],
  ]) {
    const start = performance.now();
    const [{ text }] = await app.say(user, piece.repeat(4000 / piece.length).trim());
    assert.match(text, answer, piece);
    assert.ok(performance.now() - start < 8000, `${piece}: ${Math.round(performance.now() - start)} ms`); // it took minutes
  }
  assert.deepEqual(await app.prisma.receipt.findMany(), []);
});

// ── Amounts in words ─────────────────────────────────────────────────────────

test('an amount in words is read as digits, and a name with a number in it stays', async () => {
  const cases = {
    'lent sam two hundred and coffee 45': 'lent sam 200 and coffee 45', 'lent sam two hundred and fifty': 'lent sam 250', 'coffee forty five': 'coffee 45', 'coffee forty-five rand': 'coffee 45 rand',
    'rent eight thousand five hundred': 'rent 8500', 'fifteen hundred for tyres': '1500 for tyres', 'lunch one fifty': 'lunch 150', 'sam owes me a hundred': 'sam owes me 100', 'car 2 grand': 'car 2000',
    'house 1.2 million': 'house 1200000', 'two hundred thousand': '200000', 'twee honderd rand vir petrol': '200 rand vir petrol', 'coffee vyf en veertig': 'coffee 45', 'ten rand': '10 rand',
    'one hundred and twenty three thousand four hundred and fifty six': '123456', 'petrol six hundred and lunch one twenty': 'petrol 600 and lunch 120',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(wordsToDigits(text), want);
  for (const same of [
    'dinner for two 300', 'dinner for two', 'three ships 200', 'seven eleven 45', 'fifty shades 200', 'the grand hotel 900', 'studio fifty four 300', 'thousand hills 300', 'a few hundred', 'half a million',
    'eight and a half thousand', 'someone paid', 'often', 'two three', 'gum five', 'mil 200',
  ]) assert.equal(wordsToDigits(same), same);
  await talk(['lent sam two hundred', 'Sam owes you *R 200.00*'], ['coffee forty five', '*Coffee*: *R 45.00*'], ['it was fifty', '*Coffee*: *R 50.00*']);
});
