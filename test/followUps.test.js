// "20 off", "tip 60", "got 100 back", "half was for work", "not split": what people send right after an expense.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { parseFollowUp, parseNamedFollowUp } = await import('../src/bot/followUpWords.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => { assert.equal(app.state.aiRequests.length, 0); return app.stop(); });

const talk = (...lines) => app.talk(user, lines, { single: true });
const get = async path => (await app.api(user, 'GET', path)).data;
const all = async () => (await get('/receipts?limit=50')).entries;
/** Name and total of what is there, by name. */
const entries = async () => (await all()).map(e => [e.merchant, e.total]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
const owed = async () => (await app.prisma.debt.findMany({ where: { userId: user.id, settledAt: null }, orderBy: [{ person: 'asc' }, { amount: 'asc' }] })).map(d => [d.person, d.amount]);
const balances = async () => Object.fromEntries((await get('/accounts')).accounts.map(a => [a.name, a.current]));
/** The same first message for each of them, by somebody who is new. Returns what is there afterwards. */
async function each(first, said, check) {
  for (const words of said) {
    user = await app.user();
    await talk([first]);
    const [{ text }] = await app.say(user, words);
    await check(words, text);
  }
}

test('a discount comes off what they paid', async () => {
  await each('takkies 900', [
    '100 off', '100 discount', 'discount 100', 'got 100 off', 'with 100 off', 'they gave me 100 off', 'they took 100 off', 'they knocked off 100', 'minus 100',
    'used a 100 voucher', 'had a voucher of 100', '100 off with a voucher', 'it was 100 cheaper', 'sorry, 100 off', 'i forgot the 100 discount', 'R100 off', '100 rand off it',
  ], async words => assert.deepEqual(await entries(), [['Takkies', 800]], words));
  await each('takkies 900', ['10% off', '10 percent discount', 'student discount 10%', 'got a 10% discount', 'less 10%'], async words => assert.deepEqual(await entries(), [['Takkies', 810]], words));
  await each('takkies 900', ['plus 100', '100 extra', '100 more', 'add 100', '+100'], async words => assert.deepEqual(await entries(), [['Takkies', 1000]], words));
});

test('a discount that leaves nothing, or is about nothing, changes nothing', async () => {
  await talk(['takkies 900'], ['1000 off', 'leaves nothing of *Takkies*'], ['100% off', 'leaves nothing'], ['sorry, 100 off', '*Takkies*: *R 800.00*']);
  user = await app.user();
  await talk(['100 off', 'R 100.00 off what?'], ['10% off', '10% off what?'], ['100 off the takkies', "can't find *takkies*"]);
  assert.deepEqual(await entries(), []);
  // In another currency than the expense, it is not worked out on a guess.
  await talk(['app $20'], ['R50 off', 'was in USD'], ['$5 off', '*App*: *$15.00 (about R 270.00)*']);
});

test('undo puts back what it was before the discount', async () => {
  await talk(['takkies 900'], ['100 off', '*R 800.00*'], ['10% off', '*R 720.00*'], ['undo', '*Changed back*', '*R 800.00*']);
  assert.deepEqual(await entries(), [['Takkies', 800]]);
});

test('a tip comes on top, or was in it', async () => {
  await each('dinner 640', ['tip 60', 'and tip 60', 'plus 60 tip', 'left a 60 tip', 'gave the waiter a 60 tip', 'tipped him 60', '60 tip for the waitress'], async (words, answer) => {
    assert.deepEqual(await entries(), [['Dinner', 700]], words);
    assert.match(answer, /incl\. R 60\.00 tip/, words);
  });
  await each('dinner 640', ['the tip was 60', '60 was tip', '60 of it was the tip', 'incl 60 tip', 'that includes a 60 tip'], async (words, answer) => {
    assert.deepEqual(await entries(), [['Dinner', 640]], words);
    assert.match(answer, /incl\. R 60\.00 tip/, words);
  });
  await each('dinner 640', ['tip 10%', '10% tip', 'service charge 10%'], async words => assert.deepEqual(await entries(), [['Dinner', 704]], words));
  // A tip that was there takes the new amount.
  user = await app.user();
  await talk(['dinner 640'], ['tip 60', '*R 700.00*'], ['tip was 80', '*R 720.00*'], ['undo', '*R 700.00*']);
});

test('a tip goes with a meal or a ride, and is an expense of its own otherwise', async () => {
  await talk(['dinner 640'], ['spar 300'], ['tip 60', '✅ *Tip*: *R 60.00*']);
  user = await app.user();
  await talk(['tip 60', '✅ *Tip*: *R 60.00*']);
  user = await app.user();
  await talk(['nandos 640'], ['spar 300'], ['tip 60 on dinner', "*Nando's*: *R 700.00*"], ['dinner tip 80', "*Nando's*: *R 720.00*"]);
  user = await app.user();
  await talk(['coffee 45, lunch 120'], ['tip 20', 'Which one do you mean?'], ['[Lunch]', '*Lunch*: *R 140.00*'], ['undo', '*Lunch*: *R 120.00*']);
});

test('what the shop gave back is a refund, and says what it cost in the end', async () => {
  await talk(['takkies 900'], ['got 300 back', '*Takkies*: *-R 300.00*', 'You paid R 900.00, so it cost you *R 600.00* in the end.'], ['undo', 'Removed: 🛍️ *Takkies*: -R 300.00'], ['undo', 'Remove this one?', '*Takkies*: R 900.00'], ['yes', 'Removed']);
  assert.deepEqual(await entries(), [], 'one step at a time');
  await each('takkies 900', ['they gave me 300 back', '300 was refunded', 'refund of 300', 'got a refund of 300', 'they refunded me 300', 'partial refund 300', '300 back'], async words => {
    assert.deepEqual(await entries(), [['Takkies', -300], ['Takkies', 900]], words);
  });
  await each('takkies 900', ['got my money back', 'got it all back', 'they refunded me', 'it was refunded', 'got a full refund', 'refund for it'], async (words, answer) => {
    assert.deepEqual(await entries(), [['Takkies', -900], ['Takkies', 900]], words);
    assert.match(answer, /it cost you nothing in the end/, words);
  });
  user = await app.user();
  await talk(['takkies 900'], ['got 1000 back', 'What did you get the *R 1,000.00* back for?'], ['zara', '*Zara*: *-R 1,000.00*']);
  user = await app.user();
  await talk(['got 300 back', 'What did you get the *R 300.00* back for?'], ['takkies', '*Takkies*: *-R 300.00*'], ['got my money back', 'Which expense do you mean?']);
});

test('something that was returned: the money may still have to come', async () => {
  await talk(['takkies 900'], ['returned it', 'Did you get your money back for *Takkies*'], ['yes', '*Takkies*: *-R 900.00*']);
  user = await app.user();
  await talk(['takkies 900'], ['took it back', 'Did you get your money back'], ['[Not yet]'], ['got 450 back', '*-R 450.00*', '*R 450.00* in the end']);
  user = await app.user();
  await talk(['returned it', 'Which expense do you mean?']);
  // By its name, and not taken for a debt that was paid back.
  await talk(['jacket 900 at zara'], ['taxi 60'], ['returned the jacket to zara', 'Did you get your money back for *Zara*'], ['[Yes, all of it]', '*Zara*: *-R 900.00*']);
  await talk(['lent sam 200'], ['taxi 60'], ['returned sam 50', 'Sam owes you *R 200.00*. Is this about that?']);
});

test('money back while somebody shares it: from them, or from the shop?', async () => {
  await talk(['dinner 600 split with sam'], ['got 100 back', 'Who gave you the *R 100.00* back?'], ['[Sam]', 'R 200.00']);
  assert.deepEqual(await owed(), [['Sam', 200]]);
  user = await app.user();
  await talk(['dinner 600 split with sam'], ['got 100 back'], ['[Where I bought it]', '*Dinner*: *R 500.00*']);
  assert.deepEqual([await entries(), await owed()], [[['Dinner', 500]], [['Sam', 250]]]);
  user = await app.user();
  await talk(['dinner 600 split with sam'], ['got my money back', 'send *delete dinner*'], ['[Sam]', 'settled']);
  assert.deepEqual(await owed(), []);
});

test('cash from the till is not spent yet', async () => {
  await talk(['i have 5000 in fnb'], ['i have 200 cash'], ['spar 850'], ['200 was cash back', '*Spar*: *R 650.00*', 'in cash is not spent yet']);
  assert.deepEqual([await entries(), await balances()], [[['Spar', 650]], { Cash: 400, FNB: 4150 }]);
  await talk(['undo', '*R 850.00*']);
  assert.deepEqual(await balances(), { Cash: 200, FNB: 4150 });
  await talk(['spar 850, 200 cash back', 'a part of the *R 850.00*, or did they come on top?'], ['[On top]', '*Spar*: *R 850.00*', 'in cash is not spent yet']);
  assert.deepEqual(await balances(), { Cash: 400, FNB: 3100 });
  await talk(['undo', 'Removed']);
  assert.deepEqual(await balances(), { Cash: 200, FNB: 4150 });
});

test('cash back in one message, with and without an account', async () => {
  for (const [said, total] of [['spar 850 incl 200 cash back', 650], ['spar 850 and 200 cash back', 850], ['spar 850 plus 200 cashback', 850], ['checkers 650 of which 200 was cash back', 450]]) {
    user = await app.user();
    await talk([said, 'in cash is not spent yet']);
    assert.deepEqual((await entries()).map(([, sum]) => sum), [total], said);
  }
  user = await app.user();
  await talk(['spar 850'], ['got 200 cash back', 'or did they come on top?'], ['part of it', '*Spar*: *R 650.00*']);
  user = await app.user();
  await talk(['spar 850'], ['200 cash back'], ['on top', 'cash']);
  assert.deepEqual(await entries(), [['Spar', 850]]);
});

test('a part of it was for something else', async () => {
  await talk(['spar 850'], ['half was for work', '➗ *Spar*', '*R 425.00*'], ['undo', 'Together again']);
  await talk(['200 was for airtime', 'Airtime & data: *R 200.00*'], ['undo']);
  await talk(['30% was for work', '*R 255.00*'], ['undo']);
  assert.deepEqual(await entries(), [['Spar', 850]]);
  await talk(['petrol 650'], ['50 of that was a pie', 'Eating out: *R 50.00*']);
  // Parking is not sold where they had lunch.
  user = await app.user();
  await talk(['lunch 120'], ['60 was parking', 'Is that a part of *Lunch*'], ['[Another one]', '✅ *Parking*: *R 60.00*']);
  assert.deepEqual(await entries(), [['Lunch', 120], ['Parking', 60]]);
});

test('a part of it was for somebody', async () => {
  await talk(['spar 850'], ['half was for sam', 'R 425.00 of *Spar* was for Sam. Do you get that back?'], ['yes', 'Sam owes you *R 425.00*']);
  assert.deepEqual(await owed(), [['Sam', 425]]);
  user = await app.user();
  await talk(['spar 850'], ["200 was sam's", 'Do you get that back?'], ['my treat']);
  await talk(['200 was for my brother', 'was for my brother. Do you get that back?'], ['[Yes]', 'y brother owes you *R 200.00*']);
  assert.deepEqual(await owed(), [['My brother', 200]]);
});

test('it is no longer split, or with somebody else', async () => {
  for (const said of ['not split', 'undo split', 'cancel the split', 'no split', "don't split it", 'it was not split', 'unsplit']) {
    user = await app.user();
    await talk(['dinner 600 split with sam'], [said, 'No longer split'], ['undo', 'shared the way it was before']);
    assert.deepEqual(await owed(), [['Sam', 300]], said);
  }
  for (const said of ['lebo not sam', 'sorry lebo', 'i mean lebo', 'not sam, lebo', 'it was lebo', 'change sam to lebo']) {
    user = await app.user();
    await talk(['dinner 600 split with sam'], [said, 'Lebo owes you *R 300.00*']);
    assert.deepEqual(await owed(), [['Lebo', 300]], said);
    await talk(['undo', 'shared the way it was before']);
    assert.deepEqual(await owed(), [['Sam', 300]], said);
  }
  user = await app.user();
  await talk(['dinner 600 split with sam and kim'], ['i mean lebo', 'Lebo instead of whom?'], ['[Kim]']);
  assert.deepEqual(await owed(), [['Lebo', 200], ['Sam', 200]]);
  user = await app.user();
  await talk(['dinner 600'], ['not split', 'Nobody shares *Dinner*']);
});

test('somebody else shares it too', async () => {
  for (const said of ['and lebo', 'lebo too', 'add lebo', 'plus lebo', 'lebo as well', 'lebo was there too']) {
    user = await app.user();
    await talk(['dinner 600 split with sam'], [said, 'Sam and Lebo each owe you *R 200.00*']);
    assert.deepEqual(await owed(), [['Lebo', 200], ['Sam', 200]], said);
  }
  await talk(['undo', 'shared the way it was before']);
  assert.deepEqual(await owed(), [['Sam', 300]]);
  user = await app.user();
  await talk(['lent sam 200'], ['lebo too', 'Lebo owes you *R 200.00*']);
  assert.deepEqual(await owed(), [['Lebo', 200], ['Sam', 200]]);
});

test('money that was lent to somebody else than they said', async () => {
  for (const said of ['lebo not sam', 'it was lebo', 'sorry it was lebo', 'i meant lebo', 'not sam, lebo']) {
    user = await app.user();
    await talk(['lent sam 200'], [said, 'Lebo owes you *R 200.00*']);
    assert.deepEqual(await owed(), [['Lebo', 200]], said);
  }
  await talk(['undo', 'Back to how it was', 'Sam owes you *R 200.00*']);
  assert.deepEqual(await owed(), [['Sam', 200]]);
  await talk(['undo']);
  assert.deepEqual(await owed(), []);
});

test('by its name, also when other things came after it', async () => {
  const later = ['bag 400', 'taxi 60'];
  for (const [said, total] of [['100 off the takkies', 800], ['10% off takkies', 810], ['takkies were 100 cheaper', 800], ['takkies 100 off', 800], ['got 100 off for the takkies', 800]]) {
    user = await app.user();
    await talk(['takkies 900'], ...later.map(text => [text]), [said, '*Takkies*']);
    assert.deepEqual(await entries(), [['Bag', 400], ['Takkies', total], ['Taxi', 60]], said);
  }
  for (const [said, back] of [['got 100 back for the takkies', 100], ['refund 300 for the takkies', 300], ['takkies refund 300', 300], ['refund for the takkies', 900], ['takkies were refunded', 900], ['got a refund for the takkies', 900]]) {
    user = await app.user();
    await talk(['takkies 900'], ...later.map(text => [text]), [said, `*Takkies*: *-R ${back}.00*`]);
    assert.deepEqual((await entries()).filter(([name]) => name === 'Takkies'), [['Takkies', -back], ['Takkies', 900]], said);
  }
  user = await app.user();
  await talk(['jacket 900 at zara'], ['taxi 60'], ['zara refunded me 300', '*Zara*: *-R 300.00*', '*R 600.00* in the end']);
  // Nothing by that name: what comes back is a refund of its own, except from somebody who pays.
  user = await app.user();
  await talk(['got 100 back for the takkies', '*Takkies*: *-R 100.00*'], ['got 3400 back from sars', '💰 *SARS*: *R 3,400.00*'], ['sars paid me back 200', '💰 *SARS*: *R 200.00*']);
});

test('somebody who pays back is no shop', async () => {
  await talk(['lent sam 200'], ['taxi 60'], ['sam gave me 100 back', 'Sam']);
  assert.deepEqual([await owed(), await entries()], [[['Sam', 100]], [['Taxi', 60]]]);
});

test('a price with a discount in the same message: before it, or after it?', async () => {
  for (const said of ['takkies 900 with 100 off', 'takkies 900 100 off', 'takkies 900, 100 discount', 'takkies 900 used a 100 voucher', 'takkies 900 and got 100 off']) {
    user = await app.user();
    await talk([said, 'did you pay *R 800.00*, or was *R 900.00* the price'], ['[R 800.00]', '✅ *Takkies*: *R 800.00*']);
    user = await app.user();
    await talk([said], ['900', '✅ *Takkies*: *R 900.00*']);
  }
  user = await app.user();
  await talk(['takkies 900 10% off', '*R 810.00*'], ['[R 810.00]', '✅ *Takkies*: *R 810.00*']);
  await talk(['bag 800 after 100 discount', '✅ *Bag*: *R 800.00*'], ['shirt 300 incl 10% discount', '✅ *Shirt*: *R 300.00*'], ['belt 200 less 20 discount', '✅ *Belt*: *R 180.00*']);
  await talk(['bread 20, milk 35, discount 10', '3 saved: R 45.00'], ['takealot voucher 200', '✅ *Takealot*: *R 200.00*']);
});

test('delivery on top is an expense by that name', async () => {
  await talk(['takkies 900'], ['plus 60 delivery', '✅ *Delivery*: *R 60.00*'], ['and 40 for parking', '✅ *Parking*: *R 40.00*']);
  assert.deepEqual(await entries(), [['Delivery', 60], ['Parking', 40], ['Takkies', 900]]);
});

test('a reply says which expense it is about', async () => {
  await talk(['takkies 900']);
  const about = app.lastId;
  await talk(['dinner 640']);
  const reply = async (text, expected) => { const [answer] = await app.replyTo(user, about, text); assert.match(answer.text, expected); };
  await reply('100 off', /\*Takkies\*: \*R 800\.00\*/);
  await reply('tip 20', /\*Takkies\*: \*R 820\.00\*/);
  await reply('got 50 back', /\*Takkies\*: \*-R 50\.00\*/);
  await reply('half was for work', /➗ \*Takkies\*/);
  assert.deepEqual((await entries()).filter(([name]) => name === 'Dinner'), [['Dinner', 640]]);
});

test('what is no follow-up is left alone', () => {
  for (const said of ['coffee 45', 'lunch 120', 'refund 300 zara', 'uber 45 tip', 'sam owes me 100', 'got paid 5000', 'summary', 'last month', 'the braai was nice', '100', '200 airtime', 'half', 'it was 80', 'not cash', 'take 200 from savings', 'thanks', 'plus']) {
    assert.equal(parseFollowUp(said), null, said);
  }
  assert.deepEqual(parseNamedFollowUp('100 more for petrol'), [], 'another expense');
  assert.deepEqual(parseNamedFollowUp('coffee 45 at vida'), []);
});
