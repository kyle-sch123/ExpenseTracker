// All messages are read by one process, so one that takes minutes keeps everybody waiting.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { todayIn } = await import('../src/utils/dates.js');
const { withoutRuns } = await import('../src/utils/text.js');

let user;
const newUser = async () => { await app.reset(); app.state.answerAi = () => heard({ intent: 'other' }); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(newUser);
after(() => app.stop());
const all = () => stored(app.prisma, todayIn('Africa/Johannesburg'));
const quickly = async (text, send = () => app.say(user, text)) => {
  const started = performance.now();
  const answers = await send();
  const ms = Math.round(performance.now() - started);
  assert.ok(ms < 1500, `${text.slice(0, 60)}: ${ms} ms`);
  return answers;
};
const row = (front, words, size) => `${(front + words.repeat(size)).slice(0, size)} x`;

test('the same words over and over are read in no time', async () => {
  const sums = ['did sam borrow 5', 'did sam ever cover 5', 'do i pay sam 5', 'did we pay sam 5', 'has sam paid me 5', 'who paid for 5'].flatMap(front => [row(front, ' 100 505', 180), row(front, ' 1a11 money', 180)]);
  const texts = [
    row('k ', 'sure ', 400), row('ok ', 'thanks ', 400), row('no ', 'no thanks ', 400), row('kode for p ', 'for p ', 400), row('', 'my ', 300), ...sums, row('does sam owe me 5', ' 550 rand', 180),
    row('visa limit 20000', ' , has', 180), row('we went to spar', ' ,which,', 600), row('we stopped at spar', ' that,', 600), row('paid him 500', ' off that', 150), row('takkies 900 off', ' ,the,', 3900),
  ];
  for (const text of texts) assert.equal((await quickly(text)).length, 1, text.slice(0, 60));
  await app.say(user, 'coffee 45');
  for (const text of texts.slice(0, 8)) await quickly(text);
});

test('of an endless row the end is left out, and nothing else', async () => {
  const rows = { '.': 3900, ', ': 1900, '. ': 1900, ':': 3900, '-': 3900, ha: 1900, 1: 3900, '1x': 1900, '😂': 1900, '((': 1900 };
  for (const [sign, times] of Object.entries(rows)) await quickly(sign, () => app.say(user, `coffee 45 ${sign.repeat(times)}`));
  assert.equal(withoutRuns('coffee 45 ... milk 20'), 'coffee 45 ... milk 20');
  assert.equal(withoutRuns(`coffee 45${'.'.repeat(500)}`), `coffee 45${'.'.repeat(16)}`);
  assert.equal(withoutRuns(`coffee 45${' '.repeat(30)}\n${' '.repeat(30)}-20`).replace(/\s+/g, s => (s.includes('\n') ? '\n' : ' ')), 'coffee 45\n-20');
  assert.equal(withoutRuns(`lunch ${'😂'.repeat(100)} 80`), `lunch ${'😂'.repeat(7)}${'😂'.repeat(7)} 80`);
  await newUser();
  await app.talk(user, [[`coffee 45${'.'.repeat(200)}\n${'-'.repeat(60)}\nmilk 20${'!'.repeat(300)}`, '*Coffee*: R 45.00', '*Milk*: R 20.00']]);
  assert.deepEqual(await all(), ['Coffee 45 dining', 'Milk 20 groceries']);
});

test('a very long voice note is what the AI heard in it', async () => {
  const say = async (transcript, more) => {
    app.state.answerAi = () => heard({ transcript, ...more });
    return quickly(transcript, () => app.receive(user, { type: 'audio', audio: { id: app.file(undefined, 'audio/ogg'), mime_type: 'audio/ogg; codecs=opus', voice: true } }));
  };
  const story = 'so then we drove on and the kids were asking again how far it was and ';
  const entries = [{ type: 'expense', amount: 650, merchant: 'Engen', category: 'gas' }, { type: 'expense', amount: 240, merchant: 'Wimpy', category: 'dining' }];
  const [answer] = await say(`we put in petrol for 650 at engen ${story.repeat(120)} we had breakfast at wimpy for 240`, { intent: 'log', entries });
  assert.match(answer.text, /Engen.*650[\s\S]*Wimpy.*240/);
  assert.deepEqual(await all(), ['Engen 650 gas', 'Wimpy 240 dining']);
  assert.match((await say(story.repeat(120), { intent: 'other' }))[0].text, /more than I can read in one go/);
});

test('a sum of nothing is no sum', async () => {
  for (const text of ['the lamp cost us 0', 'it cost me 0', 'got it for 0', 'it was a refund of 0', 'rest? 0 of plumber', 'holds? x1 of 1x1x', 'discount? free of it']) {
    await newUser();
    await app.talk(user, [['coffee 45', '✅ *Coffee*']]);
    await app.say(user, text); // the answer may not be "Something went wrong"
    assert.deepEqual(await all(), ['Coffee 45 dining'], text);
  }
});
