// What came in is answered, whatever happens to the server meanwhile, and a stranger cannot get in its way.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { jpeg, slip, startApp } from './helpers/app.js';

let app;
let user;
let inbox;
before(async () => { app = await startApp(); inbox = await import('../src/bot/inbox.js'); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const envelope = (messages, contacts = []) => ({ object: 'whatsapp_business_account', entry: [{ id: 'x', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts, messages } }] }] });
const from = (person, id, data) => ({ id, from: person.phone, timestamp: String(Math.floor(Date.now() / 1000)), ...data });
const text = (person, id, body) => from(person, id, { type: 'text', text: { body } });
/** As Meta sends it, without waiting for the answer. */
const post = (body, headers = {}) => fetch(`${app.base}/webhook`, {
  method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`, ...headers },
});
const saved = async () => (await app.prisma.receipt.findMany({ orderBy: { total: 'asc' } })).map(e => `${e.merchant} ${e.total}`);
const kept = () => app.prisma.processedMessage.findMany({ orderBy: { id: 'asc' } });
const said = () => app.state.sent.map(m => m.text);
/** A message that a server took on two minutes ago, before it went down. */
const leftBehind = (message, data = {}) => app.prisma.processedMessage.create({
  data: { id: message.id, content: { message, sender: { phone: message.from, waUserId: null, name: 'Sam' } }, ...data },
}).then(() => app.prisma.$executeRaw`UPDATE "ProcessedMessage" SET "seenAt" = now() - interval '2 minutes' WHERE "id" = ${message.id}`);
const pickUp = async () => { await inbox.sweep(); await inbox.drain(); };

test('what is not signed by Meta is refused before anything unpacks or reads it', async () => {
  const bomb = gzipSync(Buffer.from(`[${'0,'.repeat(1_400_000)}0]`)); // 3 KB that become 3 MB
  const json = { 'Content-Type': 'application/json' };
  const send = (body, headers) => fetch(`${app.base}/webhook`, { method: 'POST', body, headers: { ...json, ...headers } }).then(r => r.status);
  assert.equal(await send(bomb, { 'Content-Encoding': 'gzip' }), 403);
  assert.equal(await send(bomb, { 'Content-Encoding': 'gzip', 'X-Hub-Signature-256': 'sha256=x' }), 403);
  assert.equal(await send(bomb, { 'Content-Encoding': 'gzip', 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` }), 415, 'nothing is unpacked');
  assert.equal(await send('{', { 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` }), 403, 'the signature comes before the reading');
  assert.equal(await send('{"entry":[]}', { 'Content-Type': 'text/plain', 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` }), 403);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('{}')).status, 200);
});

test('nor does the dashboard take anything packed', async () => {
  const upload = (path, type, body) => fetch(`${app.base}/api${path}`, { method: 'POST', body: gzipSync(Buffer.from(body)), headers: { Authorization: `Bearer ${user.dashboardToken}`, 'Content-Type': type, 'Content-Encoding': 'gzip' } });
  assert.equal((await upload('/import/preview', 'text/csv', 'Date,Description,Amount\n2026-12-01,Spar,-45.00')).status, 415);
  assert.equal((await upload('/receipts', 'application/json', '{"merchant":"Spar","total":45}')).status, 415);
  assert.deepEqual(await saved(), []);
});

test('only a few big calls are read at the same time', async () => {
  const big = JSON.stringify({ entry: [], filler: 'x'.repeat(150_000) });
  assert.equal((await post(big)).status, 200);
  const answers = await Promise.all(Array.from({ length: 12 }, () => post(big).then(r => r.status)));
  assert.ok(answers.every(status => status === 200 || status === 503), answers.join(' '));
  assert.equal((await post(big)).status, 200, 'and after that there is room again');
});

test('a message is kept until it is answered, and not longer', async () => {
  await app.say(user, 'coffee 45');
  await app.say(user, 'recent');
  const [entry, look] = await kept();
  for (const row of [entry, look]) assert.deepEqual([row.content, row.seenAt, row.tries], [null, null, 0]);
  assert.ok(entry.changedAt, 'the first one saved something');
  assert.equal(look.changedAt, null, 'the second one only looked');
});

test('a message that was left by a crash is answered by the next server', async () => {
  await leftBehind(text(user, 'wamid.left.1', 'coffee 45'));
  await leftBehind(text(user, 'wamid.left.2', 'petrol 700'));
  await pickUp();
  assert.deepEqual(await saved(), ['Coffee 45', 'Petrol 700']);
  assert.equal(app.state.sent.length, 2);
  await pickUp();
  assert.equal(app.state.sent.length, 2, 'and only once');
  assert.ok((await kept()).every(row => row.content === null));
  // Meta sends it again: it was answered.
  await app.webhook(envelope([text(user, 'wamid.left.1', 'coffee 45')]));
  assert.deepEqual(await saved(), ['Coffee 45', 'Petrol 700']);
});

test('one that somebody works on is left alone', async () => {
  const message = text(user, 'wamid.busy', 'coffee 45');
  await app.prisma.processedMessage.create({ data: { id: message.id, content: { message, sender: { phone: user.phone, waUserId: null, name: null } } } });
  await app.prisma.$executeRaw`UPDATE "ProcessedMessage" SET "seenAt" = now() - interval '30 seconds'`;
  await pickUp();
  assert.deepEqual(await saved(), []);
});

test('one that is answered while we look for others stays answered', async () => {
  await app.prisma.$executeRaw`ALTER TABLE "Session" RENAME TO "SessionGone"`; // keeps us busy with it
  await post(JSON.stringify(envelope([text(user, 'wamid.now', 'coffee 45')])));
  await app.prisma.$executeRaw`UPDATE "ProcessedMessage" SET "content" = NULL, "seenAt" = NULL`;
  await inbox.sweep();
  assert.equal((await kept())[0].seenAt, null);
  await app.prisma.$executeRaw`ALTER TABLE "SessionGone" RENAME TO "Session"`;
  await inbox.drain();
  // Nor does a row without a message keep the others waiting.
  await app.prisma.$executeRaw`UPDATE "ProcessedMessage" SET "seenAt" = now() - interval '2 minutes'`;
  await leftBehind(text(user, 'wamid.other', 'petrol 700'));
  await pickUp();
  assert.deepEqual(await saved(), ['Coffee 45', 'Petrol 700']);
});

test('cut off after something was saved: they hear about it, and it is not saved twice', async () => {
  await leftBehind(text(user, 'wamid.half', 'coffee 45, lunch 120'), { changedAt: new Date() });
  await leftBehind(from(user, 'wamid.photo', { type: 'image', image: { id: 'x' } }), { changedAt: new Date() });
  await pickUp();
  assert.deepEqual(await saved(), []);
  assert.match(said()[0], /cut off while I worked on \*coffee 45, lunch 120\*[\s\S]*send \*recent\*/);
  assert.match(said()[1], /worked on your photo/);
  assert.ok((await kept()).every(row => row.seenAt === null));
});

test('one that stops the server every time is given up after a while', async () => {
  await leftBehind(from(user, 'wamid.heavy', { type: 'image', image: { id: 'x' } }), { tries: 2 });
  await pickUp();
  assert.match(said()[0], /Something keeps going wrong with your photo/);
  assert.equal((await kept())[0].content, null);
});

test('when the database is away for a moment, everything is still answered in order', async () => {
  await app.say(user, 'hello');
  await app.prisma.$executeRaw`ALTER TABLE "Session" RENAME TO "SessionGone"`;
  const back = new Promise(resolve => setTimeout(resolve, 1500)).then(() => app.prisma.$executeRaw`ALTER TABLE "SessionGone" RENAME TO "Session"`);
  await post(JSON.stringify(envelope([text(user, 'wamid.away.1', 'coffee 45'), text(user, 'wamid.away.2', 'it was 50')])));
  await back;
  await inbox.drain();
  assert.deepEqual(await saved(), ['Coffee 50']);
});

test('when the server stops, it finishes what it began and leaves the rest to the next one', async () => {
  let read = 0;
  let isReading;
  const begun = new Promise(resolve => { isReading = resolve; });
  app.state.answerAi = async () => { isReading(); await new Promise(resolve => setTimeout(resolve, 300)); read++; return slip({ merchant: `Shop ${read}`, total: 100 * read, items: [], invoice_number: `INV-${read}` }); };
  const photo = n => from(user, `wamid.deploy.${n}`, { type: 'image', image: { id: app.file(Buffer.concat([jpeg(), Buffer.from(`slip ${n}`)])), mime_type: 'image/jpeg' } });
  const stop = inbox.startInbox();
  await post(JSON.stringify(envelope([photo(1), photo(2), photo(3)])));
  await begun;
  await stop();
  assert.deepEqual(await saved(), ['Shop 1 100']);
  assert.deepEqual((await kept()).map(row => Boolean(row.content)), [false, true, true]);
  // The next server finds them right away.
  const stopNext = inbox.startInbox();
  while ((await kept()).some(row => row.content)) await new Promise(resolve => setTimeout(resolve, 50));
  await stopNext();
  assert.deepEqual(await saved(), ['Shop 1 100', 'Shop 2 200', 'Shop 3 300']);
  assert.equal(app.state.sent.length, 3);
  inbox.startInbox(); // the tests after this one need it open
});

// ── Whose number it is ───────────────────────────────────────────────────────

const boss = () => app.prisma.user.update({ where: { phone: process.env.ADMIN_PHONE }, data: { welcomed: true, lastInboundAt: new Date() } });
const writes = (phone, id, body, wamid) => app.webhook(envelope([{ id: wamid, ...(phone && { from: phone }), from_user_id: id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } }], [{ ...(phone && { wa_id: phone }), user_id: id, profile: { name: 'Zed' } }]));

test('whoever gets the old number of somebody else does not get their data', async () => {
  const admin = await boss();
  const anna = await app.user({ name: 'Anna', waUserId: 'ZA.111anna' });
  await app.say(anna, 'private: doctor 900');
  app.state.sent.length = 0;
  await writes(anna.phone, 'ZA.999zed', 'recent', 'wamid.zed.1');
  assert.match(said()[0], /not registered yet/);
  assert.equal(app.state.sent[0].to, 'ZA.999zed');
  const question = app.state.sent.find(m => m.to === admin.phone);
  assert.match(question.text, /\*Zed\* writes from the number of \*Anna\*.*another WhatsApp account/);
  assert.deepEqual(question.buttons.map(b => b.title), ['It is Anna', '👤 Somebody new', '🚫 Block']);
  assert.ok(!said().some(t => /Doctor/.test(t)));

  // The number is Zed's now, and Anna keeps what is hers.
  await app.tap(admin, question.buttons[1].id);
  await writes(anna.phone, 'ZA.999zed', 'coffee 45', 'wamid.zed.2');
  const zed = await app.prisma.user.findUnique({ where: { waUserId: 'ZA.999zed' } });
  assert.deepEqual([zed.phone, zed.status], [anna.phone, 'active']);
  assert.deepEqual((await app.prisma.receipt.findMany({ where: { userId: zed.id } })).map(e => e.merchant), ['Coffee']);
  assert.equal((await app.prisma.user.findUnique({ where: { id: anna.id } })).phone, 'ZA.111anna');
});

test('the admin can say that it is the same person, and is never locked out', async () => {
  const admin = await boss();
  const anna = await app.user({ name: 'Anna', waUserId: 'ZA.111anna' });
  await writes(anna.phone, 'ZA.222anna', 'coffee 45', 'wamid.anna.1');
  const question = app.state.sent.find(m => m.to === admin.phone);
  assert.match((await app.tap(admin, question.buttons[0].id))[0].text, /Anna can go on as before/);
  assert.match((await app.tap(admin, question.buttons[0].id))[0].text, /answered before/);
  await writes(anna.phone, 'ZA.222anna', 'petrol 700', 'wamid.anna.2');
  assert.deepEqual((await app.prisma.receipt.findMany({ where: { userId: anna.id } })).map(e => e.merchant), ['Petrol']);

  await app.prisma.user.update({ where: { id: admin.id }, data: { waUserId: 'ZA.old' } });
  await writes(admin.phone, 'ZA.new', 'lunch 120', 'wamid.admin');
  assert.equal((await app.prisma.receipt.findFirst({ where: { merchant: 'Lunch' } })).userId, admin.id);
});

test('with a new number comes a new id, also when the number is hidden', async () => {
  const anna = await app.user({ name: 'Anna', waUserId: 'ZA.1' });
  const moved = (message, system) => app.webhook(envelope([{ timestamp: '1', type: 'system', ...message, system: { body: 'x', ...system } }]));
  const now = () => app.prisma.user.findUnique({ where: { id: anna.id }, select: { phone: true, waUserId: true } });
  await moved({ id: 'wamid.s1', from: anna.phone }, { type: 'user_changed_number', wa_id: '27835550077', user_id: 'ZA.2', previous_user_id: 'ZA.1' });
  assert.deepEqual(await now(), { phone: '27835550077', waUserId: 'ZA.2' });
  // They wrote before the notice came: whoever waits for the admin under the new id is Anna.
  await writes(null, 'ZA.3', 'hello', 'wamid.early');
  await moved({ id: 'wamid.s2' }, { type: 'user_changed_user_id', user_id: 'ZA.3', previous_user_id: 'ZA.2' });
  assert.deepEqual(await now(), { phone: 'ZA.3', waUserId: 'ZA.3' });
  await writes(null, 'ZA.3', 'coffee 45', 'wamid.after');
  assert.equal(await app.prisma.receipt.count({ where: { userId: anna.id } }), 1);
  // A notice about somebody unknown, or to a number that somebody else has, changes nothing.
  const ben = await app.user({ waUserId: 'ZA.9' });
  await moved({ id: 'wamid.s3' }, { type: 'user_changed_user_id', user_id: 'ZA.9', previous_user_id: 'ZA.3' });
  await moved({ id: 'wamid.s4' }, { type: 'user_changed_number', wa_id: ben.phone, previous_user_id: 'ZA.nobody' });
  assert.deepEqual(await now(), { phone: 'ZA.3', waUserId: 'ZA.3' });
});
