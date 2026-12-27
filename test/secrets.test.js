// PINs, codes, account numbers and balances: not kept, and not sent to Gemini.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, slip, startApp } from './helpers/app.js';
import { hasSecret, looksPrivate, withoutBalance } from '../src/bot/secrets.js';

let app;
let user;
before(async () => { app = await startApp(); });
beforeEach(async () => { await app.reset(); user = await app.user(); app.state.answerAi = () => heard({ intent: 'other' }); });
after(() => app.stop());

const REFUSED = /looks like a PIN or a code/;
const entries = () => app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } });
const toGemini = () => app.state.aiRequests.flatMap(r => r.request.contents[0].parts.map(p => p.text || '')).join('\n');

test('what holds a secret, and what only sounds like it', () => {
  for (const text of [
    'my pin is 1234', 'pin 4512', 'PINs: 1234 and 4321', 'my pin is 1 2 3 4', '1234 is my pin', 'my pincode is 1234 for the card', 'my atm pin number 45122', 'coffee 45 pin 1234', 'note pin 4512',
    'otp 482913', "OTP482913 don't share it", 'one-time pin 88 12 33', 'your verification code: 482913', 'Capitec: 48291 is the code to approve your payment', 'use 482913 to log in', 'enter 482913 to verify your number',
    'the code is 482913', 'code 4512', 'the code for the gate is 4512', 'the code for my gate at home is 4512', 'gate code 4512#', 'the alarm code at home: 9911', 'secret number 48213', 'geheime nommer 4821', 'inombolo yemfihlo 4512',
    'card 4111-1111-1111-1111 exp 04/29 cvv 123', 'my cvv is 123 and it expires 04/29', '4111 1111 1111 1111 04/29', 'passwords are hunter2 and letmein5', 'password hunter2', 'password: letmein', 'wagwoord is geheim',
  ]) assert.ok(hasSecret(text), text);
  for (const text of [
    'coffee 45', 'rolling pin 185', 'hair pins 140', 'pin board 220', 'pinterest 450', 'opinion 1200', 'password manager 450', '1password 60', 'code 10 licence 3500', 'branch code 632005', 'postal code 2196',
    'voucher code 482913 lunch 120', 'forgot my pin', 'I changed my password', 'one time payment 5000', 'paid by card 4500', '1200 is my rent', 'use 5000 to pay off the card', 'airtime 50 for 0821234567', 'gym pass 1200',
    'electricity 200 token 1234 5678 9012 3456 7890', 'Never share your PIN. Call us on 087 575 9405',
  ]) assert.ok(!hasSecret(text), text);
  for (const text of ['I forgot my pin', 'call me on 082 555 0100', 'my balance is 5000', 'Available: R1 234.56', 'my account is 1234567 at fnb']) assert.ok(looksPrivate(text), text);
  for (const text of ['lunch with the team 120', 'new balance shoes for the kids', 'how much on groceries?', 'savings account 15000']) assert.ok(!looksPrivate(text), text);
});

test('a message made to be slow is still read in no time', () => {
  for (const words of ['p for ', 'for p ', 'is for a b ', 'is ', 'are for ', '1 ', '12 ', 'pin ', 'a pin ', 'my balance ', 'and my new ', 'card 1 ', '1 is a b c d ', 'code ']) {
    for (const front of ['kode for ', 'the code is ', 'pin ', 'password ', '1234 is ', 'coffee 45 ', 'card 4111 1111 1111 1111 ', 'balance ']) {
      const text = `${front}${words.repeat(2000)}`.slice(0, 4000);
      const started = performance.now();
      looksPrivate(text);
      withoutBalance(text);
      assert.ok(performance.now() - started < 500, `${front}${words}: ${Math.round(performance.now() - started)} ms`);
    }
  }
});

test('a secret is not kept, whatever the bot was waiting for', async () => {
  const secrets = ['my pin is 4512', 'otp 482913', 'password hunter2', 'card 4111 1111 1111 1111 cvv 123'];
  const flows = {
    nothing: async () => {},
    'an expense': () => app.say(user, 'coffee 45'),
    'the name': () => app.say(user, '45'),
    'the amount': () => app.say(user, 'lunch at nandos'),
    'a slip without a total': () => app.photo(user, slip({ total: null, items: [], merchant: null }), { buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(String(Math.random()))]) }),
    'a new note': async () => { await app.say(user, 'coffee 45'); await app.tap(user, `ed:${(await entries()).at(-1).id}:note`); },
  };
  for (const [name, start] of Object.entries(flows)) for (const secret of secrets) {
    await start();
    app.state.aiRequests.length = 0;
    const [answer] = await app.say(user, secret);
    assert.match(answer.text, REFUSED, `${name}: ${secret}`);
    const stored = JSON.stringify([await entries(), await app.prisma.session.findMany(), await app.prisma.debt.findMany(), await app.prisma.processedMessage.findMany({ where: { content: { not: null } } }).catch(() => [])]);
    assert.doesNotMatch(stored, /4512|482913|hunter2|4111|\b123\b/, `${name}: ${secret}`);
    assert.equal(app.state.aiRequests.length, 0);
  }
});

test('the open question is still open after a secret', async () => {
  await app.talk(user, [['lunch at nandos', 'How much was it?'], ['my pin is 4512', 'looks like a PIN'], ['120', "*Nando's*: *R 120.00*"]]);
  await app.talk(user, [['coffee 45'], ['pin 4512', 'looks like a PIN'], ['it was 50', 'the message with a code']]);
});

test('with a photo: the slip is read, and the secret is left out', async () => {
  const send = async caption => {
    app.state.aiRequests.length = 0;
    const [answer] = await app.photo(user, slip({ total: 100 * (await entries()).length + 50, items: [], vat: null }), { caption });
    return [answer.text, (await entries()).at(-1), toGemini()];
  };
  for (const caption of ['my pin is 4512', 'otp 482913 for this one']) {
    const [text, entry, sent] = await send(caption);
    assert.match(text, /🔒 There was a PIN or a code in what you wrote with it/);
    assert.equal(entry.note, null);
    assert.doesNotMatch(sent, /pin|otp|\d{4,}/i);
  }
  await app.api(user, 'POST', '/household', { name: 'Home' });
  const [, shared] = await send('');
  const [, hidden] = await send('private, my pin is 4512');
  assert.ok(shared.householdId);
  assert.equal(hidden.householdId, null, 'what they asked to keep to themselves stays so');
  const [text, entry, sent] = await send('paid from account 62837465811, balance R 15 234.50');
  assert.match(text, /🔒 I left your balance out of the note/);
  assert.equal(entry.note, 'paid from account 62837465811');
  assert.doesNotMatch(sent, /628|15 ?234/);
  const [, card, asked] = await send('petrol, paid with card 4111 1111 1111 1111');
  assert.match(card.note, /card ••••1111/);
  assert.doesNotMatch(asked, /4111/);
  const [, plain, all] = await send('deposit for the couch, balance 500 due on friday');
  assert.match(plain.note, /balance 500 due on friday/, 'that is about the price');
  assert.doesNotMatch(all, /balance/, 'but Gemini does not need it');
});

test('account numbers and balances stay here when we do not understand a message', async () => {
  for (const [text, answer] of [
    ['my account number is 62 837 465 811', /phone or account number/], ['acc no 62-8374-65811 fnb', /phone or account number/], ['card 4111.1111.1111.1111 bought a phone', /phone or account number/],
    ['my account is 1234567 at fnb please remember it', /phone or account number/], ['paid from account 62837465811, balance R 15 234.50', /To tell me what is on your account/], ['outstanding balance R24 000', /To tell me what is on your account/],
  ]) assert.match((await app.say(user, text))[0].text, answer, text);
  assert.equal(app.state.aiRequests.length, 0);
  assert.deepEqual(await entries(), []);
  await app.talk(user, [['paid the balance 4500', '*Balance*: *R 4,500.00*'], ['new balance 1200', '*New Balance*: *R 1,200.00*'], ['petrol 650 from account 62 837 465 811', '📝 account 62 837 465 811']]);
});
