// The webhook itself: is it really Meta, was it handled before, who is writing.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

let app;
before(async () => { app = await startApp(); });
beforeEach(() => app.reset());
after(() => app.stop());

const envelope = (messages, contacts = []) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'x', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts, messages } }] }],
});
const textMessage = (from, body, id) => ({ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } });
const admin = () => app.prisma.user.findUnique({ where: { phone: process.env.ADMIN_PHONE } });
const count = (where = {}) => app.prisma.receipt.count({ where });

test('Meta can verify the webhook, others cannot', async () => {
  const ask = token => fetch(`${app.base}/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=123`);
  const good = await ask('verify-me');
  assert.equal(good.status, 200);
  assert.equal(await good.text(), '123');
  assert.equal((await ask('wrong')).status, 403);
});

test('a message with a wrong or missing signature is refused', async () => {
  const user = await app.user();
  const body = envelope([textMessage(user.phone, 'coffee 45', 'wamid.1')]);
  assert.ok([401, 403].includes(await app.webhook(body, { secret: 'guess' })));
  const unsigned = await fetch(`${app.base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok([401, 403].includes(unsigned.status));
  assert.equal(await count(), 0);
});

test('a message delivered twice is saved once', async () => {
  const user = await app.user();
  const body = envelope([textMessage(user.phone, 'coffee 45', 'wamid.same')]);
  assert.equal(await app.webhook(body), 200);
  assert.equal(await app.webhook(body), 200);
  assert.equal(await count(), 1);
  assert.equal(app.state.sent.length, 1);
  await app.webhook(envelope([textMessage(user.phone, 'taxi 30', 'wamid.twice'), textMessage(user.phone, 'taxi 30', 'wamid.twice')]));
  assert.equal(await count(), 2, 'also when both come in one call');
});

test('one call can hold several messages from several people, in order', async () => {
  const [a, b] = [await app.user(), await app.user()];
  await app.webhook(envelope([
    textMessage(a.phone, 'coffee 45', 'wamid.a1'),
    textMessage(b.phone, 'petrol 700', 'wamid.b1'),
    textMessage(a.phone, 'it was 50', 'wamid.a2'),
  ]));
  const entries = await app.prisma.receipt.findMany({ orderBy: { total: 'asc' } });
  assert.deepEqual(entries.map(e => [e.userId, e.total]), [[a.id, 50], [b.id, 700]]);
});

test('delivery reports and empty calls are ignored', async () => {
  for (const value of [{ statuses: [{ id: 'x', status: 'delivered' }] }, { statuses: [{ id: 'x', status: 'failed', errors: [{ code: 131047, title: 'Re-engagement message' }] }] }, {}]) {
    assert.equal(await app.webhook({ entry: [{ changes: [{ field: 'messages', value }] }] }), 200);
  }
  assert.equal(await app.webhook({}), 200);
  assert.equal(app.state.sent.length, 0);
});

test('a stranger waits for the admin, who approves with one tap', async () => {
  // The admin wrote recently, so WhatsApp allows messaging them.
  await app.prisma.user.updateMany({ where: { role: 'admin' }, data: { lastInboundAt: new Date(), welcomed: true } });
  const sent = await app.receive('27835550001', { type: 'text', text: { body: 'coffee 45' } }, { name: 'Thandi' });
  assert.equal(await count(), 0);
  assert.match(sent.find(m => m.to === '27835550001').text, /not registered/);
  const request = sent.find(m => m.to === process.env.ADMIN_PHONE);
  assert.match(request.text, /Thandi.*\+27835550001/);
  assert.deepEqual(request.buttons.map(b => b.title), ['✅ Approve', '🚫 Block']);

  // Writing again the same day costs no more messages.
  assert.equal((await app.say('27835550001', 'hello?')).length, 0);

  const approved = await app.tap(await admin(), request.buttons[0].id);
  assert.match(approved.find(m => m.to === '27835550001').text, /Welcome Thandi/);
  assert.match(approved.find(m => m.to === process.env.ADMIN_PHONE).text, /can use the bot now/);
  await app.say('27835550001', 'coffee 45');
  assert.equal(await count(), 1);
});

test('a request waits when the admin has not written for a day', async () => {
  await app.prisma.user.updateMany({ where: { role: 'admin' }, data: { welcomed: true } });
  const sent = await app.say('27835550002', 'hi');
  assert.deepEqual(sent.map(m => m.to), ['27835550002']);
  const later = await app.say(await admin(), 'status');
  assert.ok(later.some(m => /wants to use the bot/.test(m.text)), 'the request arrives with the next message from the admin');
});

test('blocked people get no answer and cannot save anything', async () => {
  const user = await app.user({ status: 'blocked' });
  assert.equal((await app.say(user, 'coffee 45')).length, 0);
  assert.equal(await count(), 0);
});

test('typed admin commands: approve, block, users, remove', async () => {
  const boss = await app.prisma.user.update({ where: { phone: process.env.ADMIN_PHONE }, data: { welcomed: true } });
  await app.say(boss, 'approve 083 555 0003 Sipho');
  const sipho = await app.prisma.user.findUnique({ where: { phone: '27835550003' } });
  assert.deepEqual([sipho.status, sipho.name], ['active', 'Sipho']);
  const [list] = await app.say(boss, 'users');
  assert.match(list.text, /\+27835550003 Sipho/);
  await app.say(boss, 'block +27 83 555 0003');
  assert.equal((await app.prisma.user.findUnique({ where: { phone: '27835550003' } })).status, 'blocked');
  await app.say(boss, 'remove 27835550003');
  assert.equal(await app.prisma.user.findUnique({ where: { phone: '27835550003' } }), null);
  // The admin cannot lock themselves out.
  await app.say(boss, `block ${process.env.ADMIN_PHONE}`);
  assert.equal((await admin()).status, 'active');
});

test('other people cannot use admin commands or buttons', async () => {
  const [user, other] = [await app.user(), await app.user()];
  app.state.answerAi = () => heard({ intent: 'other' });
  await app.say(user, `block ${other.phone}`);
  await app.say(user, `remove ${other.phone}`);
  await app.tap(user, `adm:block:${other.phone}`);
  const [answer] = await app.say(user, 'users');
  assert.doesNotMatch(answer?.text || '', /\+27/);
  assert.equal((await app.prisma.user.findUnique({ where: { id: other.id } })).status, 'active');
});

test('without the app secret, a live server refuses every message and says why', async t => {
  const user = await app.user();
  const secret = process.env.META_APP_SECRET;
  t.after(() => { process.env.META_APP_SECRET = secret; delete process.env.RENDER; });
  const message = envelope([{ id: 'wamid.unsigned', from: user.phone, type: 'text', text: { body: 'coffee 45' } }]);
  delete process.env.META_APP_SECRET;
  process.env.RENDER = 'true';
  assert.equal(await app.webhook(message), 503);
  assert.equal(await count(), 0);
  assert.match((await (await fetch(`${app.base}/health`)).json()).problem, /META_APP_SECRET/);

  // Meta tries again later, and by then the secret is there.
  process.env.META_APP_SECRET = secret;
  assert.equal(await app.webhook(message), 200);
  assert.equal(await count(), 1);
  assert.equal((await (await fetch(`${app.base}/health`)).json()).problem, undefined);
});

test('strangers get one answer each, and only a few dozen a month', async () => {
  assert.equal((await app.say('27835551000', 'hi')).length, 1);
  await app.prisma.usageDaily.updateMany({ data: { date: '2026-01-01' }, where: { phone: { startsWith: 'wait:' }, NOT: { date: 'once' } } });
  assert.equal((await app.say('27835551000', 'hello?')).length, 0, 'not even on another day');
  await app.prisma.usageDaily.updateMany({ where: { phone: 'strangers' }, data: { count: 50 } });
  assert.equal((await app.say('27835551001', 'hi')).length, 0);
  assert.equal((await app.prisma.user.findUnique({ where: { phone: '27835551001' } })).status, 'pending', 'the admin still sees them under "users"');
});

test('at the monthly limit only the admin gets answers, and everything is still saved', async t => {
  process.env.MAX_WHATSAPP_MESSAGES_PER_MONTH = '5';
  t.after(() => { delete process.env.MAX_WHATSAPP_MESSAGES_PER_MONTH; });
  const boss = await app.prisma.user.update({ where: { phone: process.env.ADMIN_PHONE }, data: { welcomed: true } });
  const user = await app.user();
  await app.prisma.usageDaily.create({ data: { phone: 'wa:sent', date: new Date().toISOString().slice(0, 7), count: 5 } });
  assert.equal((await app.say(user, 'coffee 45')).length, 0);
  assert.equal(await count(), 1);
  assert.match((await app.say(boss, 'status'))[0].text, /5 of 5/);
});

test('only the number in ADMIN_PHONE is the admin after a restart', async () => {
  const { ensureAdmin } = await import('../src/services/userService.js');
  const former = await app.user({ role: 'admin' });
  await ensureAdmin();
  assert.equal((await app.prisma.user.findUnique({ where: { id: former.id } })).role, 'user');
  assert.equal((await admin()).role, 'admin');
});

test('people who hide their number are known by their WhatsApp id', async () => {
  const user = await app.user();
  const hidden = { id: 'wamid.h1', from_user_id: 'ZA.1349abc', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'coffee 45' } };
  // First contact with both, then only the id.
  await app.webhook(envelope([{ ...hidden, from: user.phone }], [{ wa_id: user.phone, user_id: 'ZA.1349abc', profile: { name: 'Sam' } }]));
  await app.webhook(envelope([{ ...hidden, id: 'wamid.h2', text: { body: 'petrol 700' } }], [{ user_id: 'ZA.1349abc', profile: { name: 'Sam' } }]));
  assert.equal(await count({ userId: user.id }), 2);

  // Someone who never showed a number is addressed by the id.
  await app.webhook(envelope([{ ...hidden, id: 'wamid.h3', from_user_id: 'ZA.777' }]));
  const waiting = await app.prisma.user.findUnique({ where: { phone: 'ZA.777' } });
  assert.equal(waiting.status, 'pending');
  assert.equal(app.state.sent.at(-1).to, 'ZA.777');
  assert.equal(app.state.sent.at(-1).raw.recipient, 'ZA.777');
});

test('someone who moves to a new number keeps their account', async () => {
  const user = await app.user();
  await app.say(user, 'coffee 45');
  await app.receive(user, { type: 'system', system: { type: 'user_changed_number', wa_id: '27835550099', body: 'x' } });
  await app.say('27835550099', 'petrol 700');
  assert.equal(await count({ userId: user.id }), 2);
});

test('new people get the welcome once, and a greeting alone needs no second reply', async () => {
  const user = await app.user({ welcomed: false });
  const first = await app.say(user, 'hi');
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Welcome.*\n[\s\S]*#token=/);
  assert.doesNotMatch((await app.say(user, 'hi'))[0].text, /Welcome/);
  const other = await app.user({ welcomed: false });
  assert.equal((await app.say(other, 'coffee 45')).length, 2);
  assert.equal(await count({ userId: other.id }), 1);
});

test('unknown kinds of messages never break anything', async () => {
  const user = await app.user();
  for (const message of [{ type: 'sticker', sticker: { id: '1' } }, { type: 'reaction', reaction: { emoji: '👍', message_id: 'x' } }]) {
    assert.equal((await app.receive(user, message)).length, 0);
  }
  for (const message of [{ type: 'location', location: { latitude: 1, longitude: 2 } }, { type: 'unsupported' }, { type: 'video', video: { id: '1' } }, { type: 'contacts', contacts: [] }]) {
    const [answer] = await app.receive(user, message);
    assert.match(answer.text, /I can read/);
  }
  assert.equal((await app.receive(user, { type: 'text', text: { body: '   ' } })).length, 0);
});

test('when a reply cannot be sent, the expense is still saved and the next message works', async () => {
  app.state.mayCrash = true;
  const user = await app.user();
  app.state.failSends = 1;
  await app.say(user, 'coffee 45');
  assert.equal(await count(), 1);
  const [answer] = await app.say(user, 'petrol 700');
  assert.match(answer.text, /R 700\.00/);
  const sent = await app.prisma.usageDaily.findFirst({ where: { phone: 'wa:sent' } });
  assert.equal(sent.count, app.state.sent.length, 'only what went out counts for the month');
});

test('late delivery counts for the day the message was sent', async () => {
  const user = await app.user();
  const sentAt = Math.floor(Date.now() / 1000) - 3 * 86_400;
  await app.receive(user, { type: 'text', text: { body: 'coffee 45' }, timestamp: String(sentAt) });
  const [entry] = await app.prisma.receipt.findMany();
  const expected = new Date(sentAt * 1000 + 2 * 3_600_000).toISOString().slice(0, 10); // South African day
  assert.equal(entry.date.toISOString().slice(0, 10), expected);
});
