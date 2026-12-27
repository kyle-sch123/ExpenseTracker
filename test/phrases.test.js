// What the AI makes of a sentence nobody could foresee: it says it in the bot's own words, and our own rules do the rest.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();
const { PHRASES } = await import('../src/config/phrases.js');
const { inPlainWords } = await import('../src/bot/plainWords.js');
const { isPhrase, isWhatTheySaid, needsYes } = await import('../src/bot/theirWords.js');

let user;
beforeEach(async () => {
  await app.reset();
  user = await app.user();
});
after(() => app.stop());

const get = async path => (await app.api(user, 'GET', path)).data;
const entries = async () => (await get('/receipts?limit=50')).entries.map(e => [e.merchant, e.total, e.category]).sort();
const talk = (...lines) => app.talk(user, lines);
const say = async text => (await app.say(user, text)).map(m => m.text).join('\n');
/** What the AI answers next: this sentence. */
const aiSays = (...lines) => app.state.aiAnswers.push(heard({ intent: 'command', say: lines.join('\n') }));

test('our own rules understand every sentence that the AI may use', async () => {
  const before = ['coffee 45 yesterday', 'bill netflix 199 monthly on the 3rd', 'goal holiday 10000', 'save 1000 holiday', 'budget groceries 3000', 'dinner 640'];
  const about = { 'bring coffee back': ['coffee 45', 'delete coffee', 'yes'], 'the 45 was for groceries': ['coffee 45'] };
  const lost = [];
  for (const [, sentences] of PHRASES) {
    for (const sentence of sentences) {
      const someone = await app.user();
      for (const text of [...before, ...(about[sentence] || [])]) await app.say(someone, text);
      const answer = (await app.say(someone, sentence)).map(m => m.text).join('\n');
      if (!answer || /didn't get that|can't find|⚠️ (?!There is nothing to export)|❌/.test(answer)) lost.push(`${sentence} → ${answer.split('\n')[0]}`);
      assert.ok(isPhrase(sentence), sentence);
      assert.ok(isWhatTheySaid(sentence, sentence), sentence);
    }
  }
  assert.deepEqual(lost, []);
  assert.equal(app.state.aiRequests.length, 0);
});

test('the AI gets the list, and says it in those words', async () => {
  await say('dinner 640');
  aiSays('split with Sam');
  await talk(['sam must chip in for half of that hey', '💬 _split with Sam_', 'Sam owes you *R 320.00*']);
  const [request] = app.state.aiRequests;
  assert.match(JSON.stringify(request), /split dinner 640 with Sam \| /);
  // Several at once, and one that needs nothing but its answer.
  aiSays('pizza 240', 'split with Kim');
  await talk(['me and kim grabbed a 240 rand pizza and i put it on my card', '💬 _pizza 240_', '💬 _split with Kim_', '*Pizza*: *R 240.00*', 'Kim owes you *R 120.00*']);
  aiSays('bills');
  assert.doesNotMatch(await say('remind me what still goes off my account every month please man'), /💬/);
  assert.deepEqual((await entries()).map(e => e[0]), ['Dinner', 'Pizza']);
});

test('it asks first when the AI says an amount or a name that they did not', async () => {
  await say('pizza 300');
  aiSays('it was 250');
  await talk(['yoh the pizza place took fifty less', '🤔 Do you mean this?\n*it was 250*'], ['[✅ Yes]', '*Pizza*: *R 250.00*']);
  aiSays('lent Sam 200');
  await talk(['my cousin still has two hundred of mine', '*lent Sam 200*'], ['no', 'I left it as it is'], ['owed', 'Nobody owes anybody']);
  // In words, or a bit different, it is theirs all the same.
  aiSays('lent Thandi 200');
  await talk(['i helped thandi out with two hundred, she gives it back when she can', '💬 _lent Thandi 200_', 'Thandi owes you *R 200.00*']);
});

test('what cannot be taken back is never done on the word of the AI', async () => {
  await say('coffee 45');
  aiSays('delete my data');
  await talk(['please erase the whole history from your servers', 'Do you mean this?\n*delete my data*'], ['no', 'I left it as it is']);
  assert.equal((await entries()).length, 1);
  for (const words of ['leave household', 'reset link', 'stop', 'delete everything', 'join ABC123', 'remove Sam from the household', 'pizza 90\nleave household']) assert.ok(needsYes(words), words);
  for (const words of ['stop netflix', 'stop reminders', 'household', 'delete it', 'delete coffee']) assert.ok(!needsYes(words), words);
  // Nor what the owner of the bot can do.
  process.env.ADMIN_PHONES = user.phone;
  try {
    aiSays('users');
    assert.match(await say('so who is on here these days'), /didn't get that/);
  } finally { delete process.env.ADMIN_PHONES; }
});

test('the answer to its question is about the message that they replied to', async () => {
  for (const answer of ['yes', '[✅ Yes]']) {
    await app.say(user, 'coffee 45');
    const id = app.lastId;
    await app.say(user, 'lunch 120');
    aiSays('it was 60');
    const [question] = await app.replyTo(user, id, 'they charged a bit more for this one');
    assert.match(question.text, /Do you mean this\?\n\*it was 60\*/);
    const [done] = answer === 'yes' ? await app.say(user, 'yes') : await app.tap(user, question.buttons[0].id);
    assert.match(done.text, /\*Coffee\*: \*R 60\.00\*/);
    assert.deepEqual((await entries()).map(e => e.slice(0, 2)), [['Coffee', 60], ['Lunch', 120]]);
    for (const { id: entry } of (await get('/receipts')).entries) await app.api(user, 'DELETE', `/receipts/${entry}`);
  }
  // Without a doubt it is done at once.
  await app.say(user, 'coffee 45');
  const id = app.lastId;
  await app.say(user, 'lunch 120');
  aiSays('category entertainment');
  const [done] = await app.replyTo(user, id, 'that one belongs with the movies and stuff');
  assert.match(done.text, /\*Coffee\*: \*R 45\.00\*\n🎬 Entertainment/);
});

test('what our rules cannot do with the words of the AI is not saved', async () => {
  aiSays('fly me to the moon');
  assert.match(await say('i feel like flying to the moon with you'), /didn't get that/);
  aiSays('i was thinking about pigs');
  assert.match(await say('i was thinking about the 3 little pigs'), /didn't get that/);
  assert.deepEqual(await entries(), []);
});

test('a voice note that wants something else than an expense', async () => {
  const note = () => app.receive(user, { type: 'audio', audio: { id: app.file(undefined, 'audio/ogg'), mime_type: 'audio/ogg; codecs=opus', voice: true } });
  app.state.aiAnswers.push(heard({ intent: 'command', transcript: 'eish man can we keep eating out under two thousand', say: 'budget dining 2000' }));
  const [set] = await note();
  assert.match(set.text, /^🎙️ _eish man can we keep eating out under two thousand_\n💬 _budget dining 2000_\n\n🎯 \*Budget set\*/);
  await say('coffee 45');
  app.state.aiAnswers.push(heard({ intent: 'command', transcript: 'ag no the coffee thing was sixty not forty five', say: 'change coffee to 60' }));
  const [changed] = await note();
  assert.match(changed.text, /💬 _change coffee to 60_\n\n✏️ \*Updated\*\n\*Coffee\*: \*R 60\.00\*/);
});

test('an amount in a sentence that nobody understands is asked about, and never lost or guessed', async () => {
  const nothing = () => app.state.aiAnswers.push(heard({ intent: 'other' }));
  nothing();
  await talk(['i think the plumber overcharged me by 200', "I'm not sure what you mean, so I saved nothing. Did you spend *R 200.00*?"], ['no', 'I left it as it is']);
  nothing();
  await talk(['the tooth fairy brought 20', 'Did you spend *R 20.00*?'], ['[✅ Yes, save it]', '*R 20.00*']);
  nothing();
  await talk(['acme paid 500', 'Did you get that money, or was it for something of yours?'], ['[🤝 I owe it back]', 'You owe Acme *R 500.00*']);
  assert.equal((await entries()).length, 1);
  // The same when Gemini is not there: a sentence is no name for an expense.
  app.state.answerAi = () => ({ status: 429, error: 'quota' });
  await talk(['the plumber overcharged me by 200', 'Did you spend *R 200.00*?']);
  await talk(['the guy who fixed the gate 450', '✅ *Guy Who Fixed the Gate*: *R 450.00*']);
  assert.match(await say('good vibes only'), /didn't get that/, 'no "try again later" for a few words without an amount');
  assert.match(await say('what is the cheapest place for milk these days'), /can't read that right now/);
});

test('small talk and polite requests need no AI', async () => {
  const same = {
    'good morning': 'hi', 'Hi there!': 'hi', 'hey bot, how are you?': 'hi', 'thank you so much!': 'thanks', 'great, thanks': 'thanks', 'haha': 'thanks',
    'could you please show me my budgets': 'budgets', 'hi, show my bills': 'bills', 'my bills please': 'bills', 'which bills do i have': 'bills', 'show my expenses': 'recent',
    'show the last 3 expenses': 'recent 3', 'show expenses for last week': 'summary last week', 'show me my summary': 'my summary', 'who owes me what?': 'who owes me',
    'can you delete the coffee': 'delete the coffee', 'can you make it 50': 'make it 50', 'tell me how much i spent this month': 'how much i spent this month',
    "i'd like to set a budget of 5000 for groceries": 'set a budget of 5000 for groceries', "don't let me spend more than 2000 on takeaways": 'budget takeaways 2000',
    'max 2000 on eating out a month': 'budget eating out 2000', 'i can only spend 2000 on eating out this month': 'budget eating out 2000',
    'put 500 aside for the holiday': 'save 500 for holiday', 'set aside 200 for holiday': 'save 200 for holiday',
    'we went to the movies and it cost 320 including popcorn': 'movies 320 (including popcorn)', 'the geyser burst and i had to pay 4500 for a plumber': 'plumber 4500 (the geyser burst)',
    'stopped at the garage and got snacks 60': 'snacks 60 at garage', 'took the kids to the zoo, 380 for everyone': 'zoo 380', 'they charged me 60 for delivery': 'delivery 60',
    'the client paid invoice 1043, 8500': 'received 8500 from client for invoice 1043', 'uber to work 85': 'uber 85', 'filled up the car 850': 'fuel 850',
  };
  for (const [typed, plain] of Object.entries(same)) assert.equal(inPlainWords(typed), plain, typed);
  // These say something else, or are fine as they are.
  for (const text of [
    'coffee 45', 'ok', 'great', 'morning coffee 45', 'Sam and I paid 300 for dinner', 'my wife and i paid 300 for dinner', 'can you lend me 200', 'i need to change my tyres 1200', 'my summary',
    'went to spar', 'spent 300 on eating out', 'uber eats 189', 'bolt food 120', 'thanks giving dinner 800', 'i want to save 10000 for a holiday by december', 'show me the money', 'bus tickets 90',
  ]) assert.equal(inPlainWords(text), text, text);
  app.state.answerAi = () => heard({ intent: 'other' });
  await talk(
    ['good evening', '👋 Hi'], ['good night', '🌙 Good night!'], ['bye', '👋 Bye!'], ['merry christmas', 'the same to you'], ['who are you', 'What you can send me'], ['how do i add an expense', 'What you can send me'],
    ['how do i split a bill?', '🤝 *With other people*'], ['how can i change my budget', '🎯 *Budgets and goals*'], ['how do i delete my account', '*delete my data*'], ['how do i stop the reminders', '*stop reminders*'],
  );
  assert.deepEqual(await app.say(user, 'thanks a lot'), []);
  assert.equal(app.state.aiRequests.length, 0);
});

test('an expense gets the name of what it was, not of how they got it', async () => {
  const names = {
    'quickly bought airtime for the kids 50': ['Airtime for the Kids', 50, 'airtime'], 'grabbed a quick bite 85': ['Quick Bite', 85, 'dining'], 'picked up some milk on the way home 35': ['Milk', 35, 'groceries'],
    'donated 500 to the church today': ['Church', 500, 'gifts'], 'treated myself to a massage 550': ['Massage', 550, 'personal'], 'forked out 2500 for the vet': ['Vet', 2500, 'pets'],
    'the dog food cost me an arm and a leg, 900': ['Dog Food', 900, 'pets'], 'renewed my licence disc 650': ['Licence Disc', 650, 'transport'], 'went for sushi 340': ['Sushi', 340, 'dining'],
    'ordered a new phone case online for 199': ['New Phone Case', 199, 'shopping'], 'topped up my phone with 100': ['Airtime', 100, 'airtime'], 'loaded electricity for 300': ['Electricity', 300, 'utilities'],
    'loaded fries 80': ['Loaded Fries', 80, 'dining'], 'took an uber home 120': ['Uber', 120, 'transport'], 'bus to school 15': ['Bus', 15, 'transport'], 'taxi to the doctor 40': ['Taxi to the Doctor', 40, 'transport'],
    'bought two tickets for the rugby at 350 each': ['2 Tickets for the Rugby', 700, 'entertainment'], 'my salary of 25000 came in today': ['Salary', 25000, 'salary'],
  };
  for (const [typed, expected] of Object.entries(names)) {
    await say(typed);
    assert.deepEqual((await entries()).at(0), expected, typed);
    await say('undo');
  }
  assert.equal(app.state.aiRequests.length, 0);
});

test('an expense is found by its amount, and money still to come is no reminder to pay', async () => {
  await say('groceries 500 yesterday');
  await talk(
    ['lunch 120'], ['move the 500 from yesterday to eating out', '*Groceries*: *R 500.00*', 'Eating out · Yesterday'], ['the 120 was yesterday', '*Lunch*: *R 120.00*', 'Yesterday'],
    ['move the 75 to groceries', "I can't find an expense of *R 75.00*"], ['balance 5000'], ['move the 300 to savings', '*R 300.00* from Bank account to Savings'],
    ['sam will pay me 300 on friday', 'Sam owes you *R 300.00*'], ['remind me that sam needs to pay me 300 for the tickets', 'Sam owes you *R 300.00*. Send *Sam paid me 300*', 'I send no reminder about money that comes in'],
    ['write off kim', 'Nothing is open with Kim'], ['bills', 'No bills yet'],
  );
  assert.deepEqual((await entries()).map(e => e.slice(0, 2)), [['Groceries', 500], ['Lunch', 120]]);
});
