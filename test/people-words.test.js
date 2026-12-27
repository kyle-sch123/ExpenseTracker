// Money between people, in the words they use for it: who lent, who paid whom
// back, who paid for whom, and what is shared.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { chosenButton } = await import('../src/bot/answers.js');
const { extractDate, formatDay, todayIn } = await import('../src/utils/dates.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user({ name: 'Thabo Nkosi' });
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const get = async (path, who = user) => (await app.api(who, 'GET', path)).data;
const talk = (...lines) => app.talk(user, lines);
const open = async () => Object.fromEntries((await get('/debts')).people.map(p => [p.person, p.amount]));
const entries = async (who = user) => (await get('/receipts?limit=50', who)).entries.map(e => [e.merchant, e.total]);
const spent = async (who = user) => (await get('/overview', who)).totals.spent;

/** Send each of these to somebody new, after what comes before it. */
async function each(before, texts, check) {
  for (const text of texts) {
    await app.reset();
    user = await app.user({ name: 'Thabo Nkosi' });
    for (const line of before) await app.say(user, line);
    const [reply] = (await app.say(user, text)).slice(-1);
    await check(text, reply?.text || '');
  }
}

/** Thabo and Naledi share a home, and nothing is open between them. */
async function atHome() {
  const naledi = await app.user({ name: 'Naledi Dube' });
  const { household } = (await app.api(user, 'POST', '/household', { name: 'Home' })).data;
  await app.api(naledi, 'POST', '/household/join', { code: household.inviteCode });
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  return app.prisma.user.findUnique({ where: { id: naledi.id } });
}

// ── Lending and paying back ──────────────────────────────────────────────────

test('money that somebody pays back is no income, however it is said', async () => {
  const texts = [
    'sam paid me back', 'sam gave me R200', 'sam eft me 200', 'sam transferred me 200', 'sam sent 200', 'sam brought me 200', 'sam returned 200',
    'sam 200 back', 'sam finally paid me 200', 'sam paid everything', 'sam paid in full', 'sam has paid', 'got 200 from sam', 'got my 200 from sam', 'received 200 back from sam',
    'got my money back from sam', 'he paid me back', 'they paid 200', 'settled with sam', 'sam is square', 'sam and i are even', 'sam het my 200 betaal', 'got paid 200 by sam',
  ];
  await each(['lent sam 200'], texts, async (text, reply) => {
    assert.match(reply, /All settled with Sam \(R 200\.00\)/, text);
    assert.deepEqual([await open(), await entries()], [{}, []], text);
  });
});

test('money they pay back is no spending, however it is said', async () => {
  const texts = [
    'paid sam', 'paid sam back', 'paid sam 85', 'eft sam 85', 'sent sam 85', 'gave sam his money', 'gave sam back his 85', 'transferred 85 to sam', 'ewallet sam 85',
    'made a payment of 85 to sam', "returned sam's 85", 'paid sam the full amount', 'paid sam what i owed him', 'paid him back', 'ek het sam 85 betaal',
  ];
  await each(['i owe sam 85'], texts, async (text, reply) => {
    assert.match(reply, /All settled with Sam \(R 85\.00\)/, text);
    assert.deepEqual([await open(), await entries()], [{}, []], text);
  });
});

test('a part, the rest, half of it, and an amount that was not said', async () => {
  await talk(
    ['lent sam 200'], ['sam paid me half', 'Noted R 100.00', 'Still open with Sam: R 100.00'],
    ['sam paid some of it', 'How much did Sam pay? R 100.00 is open.'], ['60', 'Still open with Sam: R 40.00'],
    ['sam sent the rest', 'All settled with Sam (R 40.00)'],
    ['i owe sam 300 for tyres'], ['paid sam part of it', 'How much did you pay Sam?'], ['never mind', '👍 OK, I left it.'],
    ['paid sam 100 of the 300', 'Noted R 100.00', 'Still open with Sam: R 200.00'],
    ['paid sam 200 cash yesterday', 'All settled with Sam (R 200.00)', 'Did you log tyres already?'],
  );
  assert.deepEqual([await open(), await entries()], [{}, []]);
});

test('what somebody still owes is a total, and "another 100" comes on top', async () => {
  await talk(
    ['sam owes me 200'], ['sam still owes me 200', '👍 That is what I have too'], ['undo', 'Taken off the list'],
    ['sam owes me 200'], ['sam still owes me 300', 'Sam owes you *R 300.00*, R 100.00 more than before'],
    ['sam owes me another 100', 'Sam owes you *R 400.00*'],
    ['sam still owes me 150', 'I have *R 400.00* on the list. Did Sam pay R 250.00 of it back?'], ['yes', 'Still open with Sam: R 150.00'],
    ['sam owes me nothing', 'Was it paid?'], ['no', 'Sam does not have to pay you *R 150.00* any more'],
  );
  assert.deepEqual(await open(), {});
});

test('a debt can be let go, and undo brings it back', async () => {
  await each(['lent sam 200'], ['write off sam', "forget about sam's 200", 'forget about sams 200', "cancel sam's debt", 'forgive sam', 'forget what sam owes', 'write off the 200 sam owes me', 'write off the rest'], async (text, reply) => {
    assert.match(reply, /Sam does not have to pay you \*R 200\.00\* any more/, text);
    assert.deepEqual(await open(), {}, text);
  });
  await talk(['undo', 'Back on the list with Sam'], ['sam wont pay', 'Shall I take it off?'], ['no', 'I left it as it is']);
  assert.deepEqual(await open(), { Sam: 200 });
  await talk(['sam never paid me back', 'Shall I take it off?'], ['yes please', 'any more'], ['[Count as spent]', '*Sam*: *R 200.00*']);
  assert.deepEqual([await open(), await spent()], [{}, 200]);

  // The share of an expense counts as spent again.
  await app.reset();
  user = await app.user();
  await talk(['dinner 600 split with sam'], ['sam paid me 100'], ['write off the rest', 'R 200.00', 'It counts as your own spending again']);
  assert.equal(await spent(), 500);
  await talk(['undo', 'Back on the list']);
  assert.deepEqual([await open(), await spent()], [{ Sam: 200 }, 300]);
  await talk(['lent kim 300'], ['write off the rest', '*Kim* and *Sam*'], ['[Sam]', 'Sam does not have to pay you *R 200.00* any more']);
});

test('everybody at once', async () => {
  await talk(['lent sam 200'], ['i owe kim 50'], ['everyone paid', '✅ All settled', 'Sam owed you *R 200.00*']);
  assert.deepEqual(await open(), { Kim: -50 }, 'what they owe themselves stays');
  await talk(['undo', 'Open again with Sam'], ['settle all', 'Sam owed you *R 200.00*', 'You owed Kim *R 50.00*'], ['settle everyone', 'Nobody owes anybody']);
});

test('"borrowed sam 200" can be said both ways round', async () => {
  await talk(['borrowed sam 200', 'Did you lend *R 200.00* to Sam, or did you get it from Sam?'], ['[I lent it to them]', 'Sam owes you *R 200.00*']);
  await talk(['borrowed kim 200', 'Did you lend'], ['i got it from them', 'You owe Kim *R 200.00*']);
  await talk(['borrowed 300 from mom', 'You owe Mom *R 300.00*'], ['gave my brother a loan of 400', 'My brother owes you *R 400.00*']);
  assert.deepEqual(await open(), { Sam: 200, Kim: -200, Mom: -300, 'My brother': 400 });
});

test('Afrikaans works too', async () => {
  await talk(['sam skuld my 200', 'Sam owes you *R 200.00*'], ['ek skuld kim 100', 'You owe Kim *R 100.00*'], ['sam het my 50 betaal', 'Still open with Sam: R 150.00'], ['ek het vir kim betaal', 'All settled with Kim']);
  assert.deepEqual(await open(), { Sam: 150 });
});

test('a name and an amount, while something is open with them, is asked about', async () => {
  await talk(['lent bongani 200'], ['bongani 85', 'Bongani owes you *R 200.00*. Is this about that?'], ['they paid me', 'Still open with Bongani: R 115.00']);
  await talk(['bongani 50', 'Is this about that?'], ['[I lent them more]', 'Bongani owes you *R 165.00*'], ['bongani 30', 'Is this about that?'], ['something else', '*Bongani*: *R 30.00*']);
  assert.deepEqual([await open(), await entries()], [{ Bongani: 165 }, [['Bongani', 30]]]);
  // A present and a lunch are what they say.
  await talk(['gift for bongani 200', '✅ *Gift for Bongani*'], ['lunch with bongani 85', '✅ *Lunch']);
});

test('nothing to tick off is said, and a shop is no person', async () => {
  await talk(['sam already paid me', 'Nothing is open with Sam'], ['paid sam back', 'You owe Sam nothing on my list']);
  await talk(['gave sam back his 85', '✅ *Sam*: *R 85.00*', 'You owed Sam nothing on my list, so it counts as spent.']);
  assert.deepEqual(await entries(), [['Sam', 85]]);
  await talk(['paid engen 600', '✅ *Engen*: *R 600.00*'], ['paid the plumber 850', '✅ *Plumber*: *R 850.00*']);
});

// ── Who paid for whom ────────────────────────────────────────────────────────

test('what somebody else paid is asked about, and never saved as their own spending', async () => {
  const texts = [
    'sam bought me lunch 85', 'sam got me lunch 85', 'sam covered my lunch 85', 'sam paid for my lunch 85', 'sam paid 85 for lunch', 'sam paid for lunch 85', 'lunch 85 sam paid', 'lunch 85 paid by sam',
    'sam treated me to lunch 85', 'my brother paid 85 for lunch', 'lunch 85, my brother paid', 'someone paid 85 for my lunch',
  ];
  await each([], texts, async (text, reply) => {
    assert.match(reply, /paid for you/, text);
    assert.deepEqual([await entries(), await open()], [[], {}], text);
  });
  for (const [answer, owed, saved] of [['i owe it back', { Sam: -85 }, []], ['my own money', {}, [['Lunch', 85]]], ['it was his treat', {}, []], ['coffee 45', {}, [['Coffee', 45]]]]) {
    await app.reset();
    user = await app.user();
    await talk(['sam bought me lunch 85', 'I owe Sam 85 for lunch'], [answer]);
    assert.deepEqual([await open(), await entries()], [owed, saved], answer);
  }
});

test('a shop, a bank and a medical aid buy nobody lunch', async () => {
  await talk(['netflix 199 paid by fnb', '✅ *Netflix*'], ['lunch 85 paid by card', 'Card'], ['rent 8500 paid monthly', '🔁 *Rent*']);
  assert.deepEqual((await entries()).map(([name]) => name).sort(), ['Lunch', 'Netflix']);
});

test('two who paid together', async () => {
  await talk(['sam and i paid 500 for the gift', 'did you each pay half'], ['half each', '*Gift*: *R 250.00*']);
  await talk(['me and sam paid 500 for the gift', 'did you each pay half'], ['i paid', 'Sam owes you *R 250.00*'], ['sam and i paid 90 for the taxi'], ['sam paid', 'Sam owes you *R 205.00*']);
  await talk(['sam and i each paid 300 for flowers', '*Flowers*: *R 300.00*', 'That is what you paid yourself']);
  await talk(['we paid 80 each for the movie', '*R 80.00*', 'That is what you paid yourself']);
  assert.deepEqual(await open(), { Sam: 205 });
});

test('straight after an expense: who paid, how much of it, and for whom', async () => {
  await talk(['dinner 640'], ['sam paid', 'Did Sam pay for *Dinner* (R 640.00)?'], ['yes', 'You owe Sam *R 640.00*'], ['undo', 'Taken off the list']);
  assert.deepEqual([await open(), await spent()], [{}, 640]);
  await talk(['sam paid', 'Did Sam pay'], ['it was a treat', 'Removed: 🍽️ *Dinner*']);
  assert.equal(await spent(), 0);

  await talk(['supper 640'], ['sam paid half', 'Did Sam pay R 320.00 of that there, or to you?'], ['at the till', '*R 320.00*']);
  await talk(['braai 600'], ['sam paid half'], ['[I still get it]', 'Sam owes you *R 300.00*']);
  assert.deepEqual([await open(), await spent()], [{ Sam: 300 }, 620]);

  await talk(['lunch 100'], ['i paid for kim too', 'Does Kim pay you back?'], ['half', 'Kim owes you *R 50.00*'], ['undo', 'Nobody owes you for it']);
  await talk(["it was luigi's", "Is *Luigi's* the shop"], ['the restaurant', "*Luigi's*: *R 100.00*"]);
  assert.deepEqual(await open(), { Sam: 300 });
});

test('the account is not used for what somebody else paid', async () => {
  await talk(['balance 5000'], ['dinner 640', 'R 4,360.00'], ['sam paid', 'Did Sam pay'], ['yes', 'You owe Sam *R 640.00*', 'R 5,000.00'], ['undo']);
  assert.deepEqual([(await get('/accounts')).accounts[0].current, await open()], [4360, {}]);
});

// ── Sharing ──────────────────────────────────────────────────────────────────

test('an expense that is shared, however it is said', async () => {
  const texts = [
    'dinner 640 split with sam', 'dinner 640 with sam 50/50', 'dinner 640 halves with sam', 'sam and i split dinner 640', 'me and sam split dinner 640', 'split dinner 640 with sam', 'went halves with sam on dinner 640',
    'dinner 640, sam owes me half', 'dinner 640 sam owes me 320', "dinner 640, sam's share is 320", 'dinner 640 between me and sam', 'dinner 640 between sam and me', 'split with sam dinner 640',
  ];
  await each([], texts, async text => {
    assert.deepEqual([await open(), await entries(), await spent()], [{ Sam: 320 }, [['Dinner', 640]], 320], text);
  });
});

test('three people, "the others", and only their own share', async () => {
  await talk(['dinner 600 between me, sam and kim', 'Sam and Kim each owe you *R 200.00*'], ['settle all'], ['pizza 300 split 3 ways with sam and kim', 'each owe you *R 100.00*'], ['settle all']);
  await talk(['drinks 600, the others owe me 400', 'Who pays back the *R 400.00*?'], ['sam and kim', 'Sam and Kim each owe you *R 200.00*'], ['settle all']);
  await talk(['supper 600, my share is 200', 'How much did you pay: only your share, or all of the *R 600.00*?'], ['[Only my share]', '*Supper*: *R 200.00*']);
  await talk(['braai 600, my share 200'], ['i paid all of it', 'Who pays back the *R 400.00*?'], ['sam', 'Sam owes you *R 400.00*']);
  assert.deepEqual(await open(), { Sam: 400 });
  // Who was there does not say who pays.
  await talk(['cocktails 300 me and sam', '✅ *Cocktails*: *R 300.00*', 'Reply *split with Sam*'], ['split with sam', 'Sam owes you *R 150.00*']);
  await talk(['between jobs 45', '*R 45.00*']);
  assert.deepEqual(await open(), { Sam: 550 });
});

test('a share is set straight after an expense, and another one takes its place', async () => {
  await talk(['dinner 640'], ['sam owes me half', 'Sam owes you *R 320.00*'], ["sam's part is 200", 'Sam owes you *R 200.00*'], ['undo', 'shared the way it was before']);
  assert.deepEqual(await open(), { Sam: 320 });
  // In other words, and only "he" when it can be nobody else.
  await each(['dinner 640', 'split with sam'], [
    'sam only owes 200', 'sam owes me 200', 'sam pays 200', 'sam must pay 200', 'sam should pay 200 of it', "sam's paying 200", 'sam will pay 200', 'he only owes 200', 'she owes me 200', 'his part is 200', 'their share is 200',
  ], async (text, answer) => { assert.match(answer, /Sam owes you \*R 200\.00\*/, text); assert.deepEqual(await open(), { Sam: 200 }, text); });
  await each(['dinner 640', 'split with sam'], ['sam pays 40%', 'he pays 40 percent'], async text => assert.deepEqual(await open(), { Sam: 256 }, text));
  await each(['dinner 640', 'split with sam'], ['he pays a third', 'his share is a third'], async text => assert.deepEqual(await open(), { Sam: 213.33 }, text));
  await each(['dinner 640'], ['sam only owes 200', 'sam pays 200', 'sam must pay 200 of it', 'sam owes 200'], async text => assert.deepEqual(await open(), { Sam: 200 }, text));
  await each(['dinner 640', 'split with sam and lebo'], ['he only owes 200', 'his part is 200', 'she pays half'], async (text, answer) => {
    assert.match(answer, /Who do you mean\? Just the name is fine/, text);
    assert.deepEqual(await open(), { Lebo: 213.33, Sam: 213.33 }, text);
  });
  await each(['dinner 640', 'split with sam and lebo'], ['sam only pays 100'], async text => assert.deepEqual(await open(), { Lebo: 213.33, Sam: 100 }, text));
  await each([], ['dinner 640, sam pays 200', 'dinner 640, sam must pay 200 of it', 'dinner 640 sam only owes 200'], async text => assert.deepEqual([await open(), await entries()], [{ Sam: 200 }, [['Dinner', 640]]], text));
  await each([], ['dinner 640, sam pays half', 'dinner 640, sam pays 50%'], async text => assert.deepEqual([await open(), await entries()], [{ Sam: 320 }, [['Dinner', 640]]], text));
  // More than all of it is about something else.
  await each(['dinner 640', 'split with sam'], ['sam owes me 900'], async text => assert.deepEqual(await open(), { Sam: 1220 }, text));
  // Without an expense in front of it, it is asked what half is.
  user = await app.user();
  await app.reset();
  user = await app.user();
  await talk(['sam owes me half', 'Half of how much?'], ['120', 'Sam owes you *R 120.00*']);
});

test('"sam must pay 200" by itself: still to come, or there already?', async () => {
  await each([], ['sam pays 200', 'sam must pay 200', 'sam will pay me 200', 'tenant pays 200'], async (text, answer) => {
    assert.match(answer, /still have to pay you \*R 200\.00\*, or did you get it already\?/, text);
    assert.deepEqual([await open(), await entries()], [{}, []], text);
  });
  await talk(['sam must pay 200', 'or did you get it already?'], ['[⏳ Still to come]', 'Sam owes you *R 200.00*']);
  await talk(['lebo pays 300', 'or did you get it already?'], ['i got it already', '💰 *Lebo*: *R 300.00*']);
  assert.deepEqual([await open(), await entries()], [{ Sam: 200 }, [['Lebo', 300]]]);
  await each([], ['sam only owes 200', 'sam owes 200 for lunch'], async text => assert.deepEqual(await open(), { Sam: 200 }, text));
  await each([], ['he owes me 200', 'his part is 200'], async (text, answer) => assert.match(answer, /Who do you mean\?/, text));
});

test('an insurer or an employer pays back a part of it, and shares no dinner', async () => {
  await talk(['doctor 650'], ['medical aid pays 80%', '*Medical aid* pays back *R 520.00* of it. The other R 130.00 counts as spent'], ['claims', '*Medical aid*: R 520.00']);
  user = await app.user();
  await talk(['petrol 600'], ['claim from acme', '*Acme* pays back all of it'], ['acme only pays 200', '*Acme* pays back *R 200.00* of it. The other R 400.00 counts as spent']);
  assert.equal(await spent(), 400);
});

// ── At home ──────────────────────────────────────────────────────────────────

test('money between two who live together is neither income nor spending', async () => {
  const naledi = await atHome();
  await talk(['naledi gave me 500', 'It stays in your household, so it does not count as income'], ['gave naledi 300 for groceries', 'does not count as spent']);
  await talk(['naledi paid 500 for groceries', 'If Naledi paid for you', 'Is it for both of you? Then let Naledi send *groceries 500*'], ['nothing to log', 'I left it as it is']);
  assert.deepEqual([await entries(), await spent()], [[], 0]);
  await talk(['paid naledi 80 for a haircut', '*R 80.00*'], ['got 200 from naledi'], ['[I owe it back]', 'You owe Naledi']);
  assert.equal(await spent(), 80);
  assert.equal((await get('/debts', naledi)).people.length, 0, 'their own list is theirs');
});

test('the same purchase from two people at home is asked about, a small one is not', async () => {
  const naledi = await atHome();
  await talk(['rent 8500'], ['taxi 15']);
  await app.talk(naledi, [['taxi 15', '✅ *Taxi*'], ['rent 8500', '✅ *Rent*', 'Is this a duplicate?', 'Thabo Nkosi logged Rent for R 8,500.00 already']]);
  await app.talk(naledi, [['its the same one', 'Removed the duplicate']]);
  assert.equal(await spent(naledi), 8530);
  await app.talk(naledi, [['rent 8500', 'Is this a duplicate?'], ['keep both', 'Kept both']]);
  assert.equal(await spent(naledi), 17030);
  // One of theirs can only be one of these.
  await talk(['checkers 850']);
  await app.talk(naledi, [['checkers 850, checkers 850', '*2 saved', 'Thabo Nkosi logged Checkers for R 850.00 already. Is it the same one? Send *review*']]);
  assert.equal(await app.prisma.receipt.count({ where: { userId: naledi.id, needsReview: true } }), 1);
  // What is hidden is not given away.
  await talk(['necklace 900 private', '*Necklace*']);
  const [reply] = await app.say(naledi, 'necklace 900');
  assert.doesNotMatch(reply.text, /duplicate|Thabo/);
});

test('an expense of somebody else at home cannot be changed, and the bot says whose it is', async () => {
  const naledi = await atHome();
  await talk(['petrol 600'], ['spa 700 private']);
  await app.talk(naledi, [['delete petrol', 'Thabo Nkosi logged this one, so only they can change or remove it'], ['change petrol to 500', 'Thabo Nkosi logged this one'], ['delete spa', "I can't find an expense or a bill called *spa*"]]);
  assert.deepEqual((await entries()).sort(), [['Petrol', 600], ['Spa', 700]]);
});

// ── Claims ───────────────────────────────────────────────────────────────────

test('a claim that is paid in part, or not at all', async () => {
  await talk(['glasses 2000 claim from discovery', '*Discovery* pays back all of it'], ['discovery paid 1200', 'Still open with Discovery: R 800.00'], ['thats all of it', 'R 800.00', 'counts as your own spending again']);
  assert.equal(await spent(), 800);
  await talk(['undo', 'Back on the list']);
  assert.equal(await spent(), 0);
  await talk(['dont claim the rest', 'R 800.00'], ['dentist 900 claim from discovery'], ['the claim was declined', 'Shall I take it off?'], ['yes', 'R 900.00']);
  assert.equal(await spent(), 1700);
  await talk(['xrays 500 claim from medical aid'], ['medical aid rejected my claim', 'Shall I take it off?'], ['no', 'I left it as it is']);
  assert.equal(await spent(), 1700);
});

// ── Typed answers ────────────────────────────────────────────────────────────

test('an answer can be typed instead of tapped', () => {
  const buttons = [
    { id: 'half', title: '💸 Half each', also: 'each|both' }, { id: 'me', title: '🤝 I paid it all', also: 'i paid', isYes: true }, { id: 'no', title: '🎁 No, my treat', also: '(?:my |a )?treat', isNo: true },
  ];
  const cases = {
    'half each': 'half', 'Half each please': 'half', half: 'half', '💸 Half each': 'half', both: 'half', 'i paid it all': 'me', 'I paid.': 'me', yes: 'me', 'Yes please!': 'me', '👍': 'me', ok: 'me',
    no: 'no', 'no thanks': 'no', 'it was a treat': 'no', "it's my treat": 'no', nee: 'no',
    'coffee 45': undefined, 'half of the dinner was for sam': undefined, i: undefined, 'how much': undefined, '': undefined,
  };
  for (const [text, id] of Object.entries(cases)) assert.equal(chosenButton(buttons, text)?.id, id, text);
  assert.equal(chosenButton(buttons, 'ok', { isWaiting: false }), null, '"ok" can also mean that it was read');
});

test('a typed answer counts for the last question only', async () => {
  await talk(['sam bought me lunch 85', 'I owe Sam 85 for lunch'], ['coffee 45', '✅ *Coffee*']);
  const [reply] = await app.say(user, 'i owe it back');
  assert.doesNotMatch(reply?.text || '', /You owe Sam/);
  assert.deepEqual(await open(), {});
});

test('"Naledi paid the rent" asks what it cost, or knows it from the bill', async () => {
  await talk(['my mom bought groceries yesterday', 'How much did my mom pay for groceries?'], ['850', 'If my mom paid for you', '*I owe my mom 850 for groceries yesterday*'], ['[🤝 I owe it back]', 'You owe My mom *R 850.00*']);
  await talk(['rent 8500 monthly on the 1st'], ['sam paid the rent', '*I owe Sam 8500 for rent*', '*Rent* is on your list of bills. Send *skip rent*'], ['skip rent', 'Skipped Rent']);
  assert.deepEqual(await entries(), []);
  // Neither of these is somebody who paid for them.
  for (const text of ['the tenant paid the rent', 'acme paid the invoice', 'my boss paid for lunch']) assert.doesNotMatch((await app.say(user, text))[0].text, /How much did/, text);
});

test('"share it" shows a private expense to the household again, or splits it', async () => {
  const naledi = await atHome();
  const seen = async () => (await get('/receipts?view=all&limit=50', naledi)).entries.map(e => e.merchant).sort();
  await talk(['ring 9000 surprise for naledi', '🔒 Private'], ['gift 350 private', '🔒 Private'], ['flowers 200 private', '🔒 Private']);
  assert.deepEqual(await seen(), []);
  await talk(['share it', '*Flowers*: *R 200.00*'], ['share the gift with naledi', '*Gift*: *R 350.00*']);
  assert.deepEqual(await seen(), ['Flowers', 'Gift']);
  await talk(['lunch 120'], ['share it', 'Who are you splitting Lunch with?'], ['sam', 'Sam owes you *R 60.00*'], ['share it with kim', 'Kim owes you *R 60.00*']);
  assert.deepEqual(await open(), { Kim: 60 });
});

test('until when it was lent is a note, and no part of the name', async () => {
  const owed = async () => (await app.prisma.debt.findMany({ orderBy: { createdAt: 'asc' } })).map(d => [d.person, d.amount, d.note]);
  const today = todayIn('Africa/Johannesburg');
  const friday = formatDay(extractDate('friday', today, { future: true }).date, { today, weekday: true }); // "friday" says nothing a week later
  for (const [text, ...expected] of [
    ['lent 300 to thabo till friday', ['Thabo', 300, `till ${friday}`]],
    ['borrowed out 200 to sam', ['Sam', 200, null]],
    ['lent my neighbour Mrs Pillay 200', ['My neighbour Mrs Pillay', 200, null]],
    ['thabo borrowed 200 from me till payday', ['Thabo', 200, 'till payday']],
  ]) {
    await app.reset();
    user = await app.user({ name: 'Kim Botha' });
    const [answer] = await app.say(user, text);
    assert.match(answer.text, /owes you/, text);
    assert.deepEqual(await owed(), expected, text);
  }
});

test('"paid back 50" goes to whom they owe, and otherwise it asks who paid', async () => {
  await talk(['i owe sam 200'], ['paid back 50', 'Still open with Sam: R 150.00']);
  assert.deepEqual(await open(), { Sam: -150 });
  await app.reset();
  user = await app.user({ name: 'Thabo Nkosi' });
  await talk(['lent sam 200'], ['paid back 50', 'Did Sam pay you *R 50.00* back?'], ['yes', 'Still open with Sam: R 150.00']);
  assert.deepEqual(await open(), { Sam: 150 });
  await app.reset();
  user = await app.user({ name: 'Thabo Nkosi' });
  await talk(['ek skuld sam 200'], ['ek het 50 terugbetaal', 'Still open with Sam: R 150.00']);
  assert.deepEqual(await open(), { Sam: -150 });
  assert.deepEqual(await entries(), []);
});

test('two people who borrowed until a day: each, or together?', async () => {
  await talk(['lent 200 to sam and ben till friday', 'each'], ['together', '*R 100.00*']);
  assert.deepEqual(await open(), { Ben: 100, Sam: 100 });
});
