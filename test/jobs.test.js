// Timed work and staying awake: reminders, summaries, clean-up, /health.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';

let app;
let user;
let runDueJobs;
let currentRun;
before(async () => { app = await startApp(); ({ runDueJobs, currentRun } = await import('../src/services/scheduler.js')); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

// Monday 4 January 2027. South Africa is two hours ahead of UTC.
const at = (time, date = '2027-01-04') => new Date(`${date}T${time}:00+02:00`);
const day = ymd => new Date(`${ymd}T00:00:00Z`);
/** Run the jobs at a moment, with the person having written an hour earlier. */
const runAt = async (now, { wrote = true } = {}) => {
  if (wrote) await app.prisma.user.updateMany({ where: { id: user.id }, data: { lastInboundAt: new Date(now - 3_600_000) } });
  const before = app.state.sent.length;
  await runDueJobs(now);
  return app.state.sent.slice(before);
};
const spend = (merchant, total, date, data = {}) => app.prisma.receipt.create({
  data: { userId: user.id, merchant, total, homeTotal: total, category: 'groceries', date: day(date), ...data },
});
const bill = data => app.prisma.recurring.create({ data: { userId: user.id, merchant: 'Netflix', amount: 199, category: 'subscriptions', nextDue: day('2027-01-05'), anchorDay: 5, ...data } });
const quiet = () => app.prisma.user.update({ where: { id: user.id }, data: { summaries: false } });

test('a bill reminder goes out once, the morning before, with a paid button', async () => {
  await quiet();
  await bill();
  assert.equal((await runAt(at('06:30'))).length, 0, 'not at night');
  const sent = await runAt(at('07:30'));
  assert.equal(sent.length, 1);
  // The day itself, not "tomorrow": the message may be read later.
  assert.match(sent[0].text, /Netflix is due on Tue 5 Jan[\s\S]*R 199\.00/);
  assert.equal((await runAt(at('07:35'))).length, 0);
  assert.equal((await runAt(at('07:30', '2027-01-05'))).length, 0, 'not again on the day itself');

  await app.tap(user, sent[0].buttons[0].id);
  const [entry] = await app.prisma.receipt.findMany();
  assert.deepEqual([entry.merchant, entry.total], ['Netflix', 199]);
});

test('what must be paid once is announced on the day itself', async () => {
  await quiet();
  await bill({ merchant: 'Plumber', amount: 850, remaining: 1 });
  assert.equal((await runAt(at('08:00'))).length, 0, 'not the day before');
  const [sent, ...rest] = await runAt(at('07:30', '2027-01-05'));
  assert.equal(rest.length, 0);
  assert.match(sent.text, /Plumber is due on Tue 5 Jan[\s\S]*R 850\.00/);
  assert.deepEqual(sent.buttons.map(b => b.title), ['✅ Paid', '📅 Another day', 'Not needed']);
  assert.match((await app.tap(user, sent.buttons[2].id))[0].text, /off your list/);
  assert.equal((await runAt(at('08:00', '2027-01-06'))).length, 0);
  assert.equal((await app.prisma.recurring.findFirst()).active, false);
});

test('several bills share one message, and "all paid" logs each once', async () => {
  await quiet();
  await bill();
  await bill({ merchant: 'Gym', amount: 500, nextDue: day('2027-01-04'), anchorDay: 4 });
  const [sent, ...rest] = await runAt(at('08:00'));
  assert.equal(rest.length, 0);
  assert.match(sent.text, /Bills due[\s\S]*Gym.*due Mon 4 Jan[\s\S]*Netflix.*due Tue 5 Jan/);
  await app.tap(user, sent.buttons[0].id);
  await app.tap(user, sent.buttons[0].id);
  assert.equal(await app.prisma.receipt.count(), 2);
});

test('outside the 24-hour window a reminder waits for the next message', async () => {
  await quiet();
  await bill();
  assert.equal((await runAt(at('08:00'), { wrote: false })).length, 0);
  const sent = await app.say(user, 'coffee 45');
  assert.equal(sent.length, 2, 'the reminder has its own buttons, so it follows the reply');
  assert.match(sent[1].text, /Netflix/);
  assert.equal((await app.say(user, 'coffee 45')).length, 1);
});

test('a reminder that waited says only what is still to be paid', async () => {
  await quiet();
  const netflix = await bill();
  await bill({ merchant: 'Gym', amount: 500 });
  await runAt(at('08:00'), { wrote: false });
  // Paying one of them opens the window. The reminder is about the other one now.
  await app.api(user, 'POST', `/bills/${netflix.id}/pay`, {});
  const [reply, reminder, ...rest] = await app.say(user, 'coffee 45');
  assert.match(reply.text, /Coffee/);
  assert.match(reminder.text, /\*Gym is due on Tue 5 Jan\*\nR 500\.00/);
  assert.deepEqual([rest.length, reminder.buttons[0].title], [0, '✅ Paid']);
});

test('a reminder that waited knows what was paid of the bill since', async () => {
  await quiet();
  await bill({ merchant: 'Gym', amount: 650 });
  await runAt(at('08:00'), { wrote: false });
  await app.api(user, 'POST', `/bills/${(await app.prisma.recurring.findFirst()).id}/pay`, { amount: 300, isPart: true });
  const [, reminder] = await app.say(user, 'coffee 45');
  assert.match(reminder.text, /\*Gym is due on Tue 5 Jan\*\nR 350\.00 still to pay/);
});

// Answers in a chat carry the real time, so these reminders are about tomorrow as it is now.
const today = (offset = 0) => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const tomorrow = () => ({ nextDue: day(today(1)), anchorDay: Number(today(1).slice(8)) });
const paidOut = async () => (await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } })).map(e => [e.merchant, e.total]);

test('"paid", "done" and "not yet" after a reminder are about the bill in it', async () => {
  await quiet();
  await bill(tomorrow());
  assert.doesNotMatch((await app.say(user, 'done'))[0].text, /Netflix/, 'no reminder yet');
  const [reminder] = await runAt(at('10:00', today()));
  assert.match(reminder.text, /Netflix is due/);
  await app.talk(user, [
    ['not yet', 'Netflix stays on your list'], ['paid 60', /^(?![^]*Netflix)/], ['i paid it yesterday', /\*Netflix\*: \*R 199\.00\*[^]*Yesterday[^]*Counts as your Netflix bill/],
    ['yes paid', 'Netflix is logged as paid already'], ['undo', 'Removed'], ['done', 'Counts as your Netflix bill'], ['undo', 'Removed'], ['paid 209', 'went from R 199.00 to R 209.00'], ['undo', 'Removed'],
  ]);
  assert.match((await app.replyTo(user, 'wamid.the-reminder', 'paid already'))[0].text, /Counts as your Netflix bill/, 'also as a reply to it');
  assert.deepEqual(await paidOut(), [['Netflix', 199]]);
  assert.equal(app.state.aiRequests.length, 0);
});

test('"paid" after a reminder of several bills asks which, and after a week it is about none', async () => {
  await quiet();
  await bill(tomorrow());
  await bill({ ...tomorrow(), merchant: 'Gym', amount: 500 });
  await runAt(at('10:00', today()));
  const [question] = await app.say(user, 'paid');
  assert.match(question.text, /Which did you pay\?\n.*Netflix: R 199\.00.*\n.*Gym: R 500\.00.*\nTogether: R 699\.00/);
  assert.deepEqual(question.buttons.map(b => b.title), ['✅ Netflix', '✅ Gym', '✅ Both']);
  assert.equal(await app.prisma.receipt.count(), 0);
  await app.tap(user, question.buttons[1].id);
  await app.talk(user, [['paid it', 'Counts as your Netflix bill'], ['undo', 'Removed'], ['undo', 'Remove this one?'], ['[Remove]', 'Removed'], ['paid both', '2 saved: R 699.00']]);
  assert.deepEqual(await paidOut(), [['Netflix', 199], ['Gym', 500]]);

  await app.prisma.receipt.deleteMany();
  await app.prisma.recurring.updateMany({ data: { ...tomorrow(), lastPaidAt: null } });
  await app.prisma.notice.updateMany({ data: { sentAt: new Date(Date.now() - 7 * 86_400_000) } });
  assert.match((await app.say(user, 'paid'))[0].text, /Which did you pay\?\n.*Netflix.*\n.*Gym/, 'they are still due');
  assert.doesNotMatch((await app.say(user, 'done'))[0].text, /Netflix|Gym/);
  await app.prisma.recurring.deleteMany({ where: { merchant: 'Gym' } });
  const [one] = await app.say(user, 'paid it');
  assert.match(one.text, /Do you mean this one\?\n.*Netflix: R 199\.00/);
  assert.equal(await app.prisma.receipt.count(), 0, 'it only asks');
});

test('a reminder that waited is dropped once the bill is paid', async () => {
  await quiet();
  await bill();
  await runAt(at('08:00'), { wrote: false });
  const sent = await app.say(user, 'netflix 199');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Counts as your Netflix bill/);
  assert.equal((await app.say(user, 'coffee 45')).length, 1);
});

test('"all paid" works for a whole month end of bills', async () => {
  await quiet();
  for (let i = 1; i <= 14; i++) await bill({ merchant: `Debit order ${i}`, amount: 100 + i });
  const [sent] = await runAt(at('08:00'));
  assert.ok(sent.buttons[0].id.length <= 256);
  await app.tap(user, sent.buttons[0].id);
  assert.equal(await app.prisma.receipt.count(), 14);
});

// A card that closes on the 15th and is due on the 7th, with R 3,500 on the statement of 15 December.
const card = data => app.prisma.account.create({ data: {
  userId: user.id, name: 'Credit card', kind: 'card', payments: ['Credit card'], balance: -3500, balanceAt: new Date('2026-12-10T10:00:00Z'), balanceDay: day('2026-12-10'), statementDay: 15, dueDay: 7, ...data,
} });
const payOff = (toId, amount, date) => app.prisma.transfer.create({ data: { userId: user.id, toId, amount, date: day(date) } });

test('a credit card is announced three days ahead and the day before, with what is left', async () => {
  await quiet();
  const { id } = await card();
  assert.equal((await runAt(at('08:00', '2027-01-03'))).length, 0);
  const [first, ...rest] = await runAt(at('08:00'));
  assert.equal(rest.length, 0);
  assert.match(first.text, /\*Credit card must be paid by Thu 7 Jan\*\nR 3,500\.00 still to pay/);
  await payOff(id, 2000, '2027-01-04');
  assert.equal((await runAt(at('08:00', '2027-01-05'))).length, 0);
  const [last] = await runAt(at('08:00', '2027-01-06'));
  assert.match(last.text, /R 1,500\.00 of R 3,500\.00 still to pay/);
  assert.equal((await runAt(at('08:00', '2027-01-07'))).length, 0);
  assert.equal((await runAt(at('08:00', '2027-01-08'))).length, 0);
});

test('a credit card that is paid, is a bill too, or has reminders off is not announced', async () => {
  await quiet();
  const { id } = await card();
  await payOff(id, 3500, '2027-01-02');
  assert.equal((await runAt(at('08:00'))).length, 0);
  await app.prisma.transfer.deleteMany({});
  await bill({ merchant: 'Credit card', amount: 900, nextDue: day('2027-01-06'), anchorDay: 6 });
  const sent = await runAt(at('08:00', '2027-01-05'));
  assert.deepEqual(sent.map(m => /R 900\.00/.test(m.text)), [true]);
  await app.prisma.recurring.deleteMany({});
  await app.prisma.user.update({ where: { id: user.id }, data: { reminders: false } });
  assert.equal((await runAt(at('08:00', '2027-01-06'))).length, 0);
});

test('two reminders of a card that waited become one, and none once it is paid', async () => {
  await quiet();
  const { id } = await card();
  await runAt(at('08:00'), { wrote: false });
  await runAt(at('08:00', '2027-01-06'), { wrote: false });
  assert.equal(await app.prisma.notice.count({ where: { sentAt: null } }), 1);
  await payOff(id, 3500, '2026-12-26');
  assert.equal((await app.say(user, 'coffee 45')).length, 1);
});

test('a due date that was missed is still announced, once', async () => {
  await quiet();
  await bill({ nextDue: day('2026-12-31'), paidSoFar: 100 });
  const [sent, ...rest] = await runAt(at('08:00'));
  assert.equal(rest.length, 0);
  assert.match(sent.text, /Netflix was due on Thu 31 Dec 2026[\s\S]*R 99\.00 still to pay/);
  const [next, ...more] = await runAt(at('08:00', '2027-01-05'));
  assert.equal(more.length, 0);
  assert.match(next.text, /Netflix is due on Tue 5 Jan\*\nR 199\.00/, 'and so is the next one, on its own day');
  assert.equal((await runAt(at('08:00', '2027-01-06'))).length, 0);
});

test('people who switched reminders off get none', async () => {
  await app.prisma.user.update({ where: { id: user.id }, data: { summaries: false, reminders: false } });
  await bill();
  assert.equal((await runAt(at('08:00'))).length, 0);
});

test('bills that log themselves catch up after downtime', async () => {
  await quiet();
  await bill({ autoLog: true, frequency: 'weekly', nextDue: day('2026-12-21'), remaining: 5, isBusiness: true });
  const sent = await runAt(at('08:00'));
  const entries = await app.prisma.receipt.findMany({ orderBy: { date: 'asc' } });
  assert.deepEqual(entries.map(e => e.date.toISOString().slice(0, 10)), ['2026-12-21', '2026-12-28', '2027-01-04']);
  assert.ok(entries.every(e => e.isBusiness)); // as the bill is for work
  const row = await app.prisma.recurring.findFirst();
  assert.deepEqual([row.nextDue.toISOString().slice(0, 10), row.remaining], ['2027-01-11', 2]);
  assert.equal(sent.length, 1);
  await runAt(at('08:10'));
  assert.equal(await app.prisma.receipt.count(), 3);
});

test('the bill of a credit card that logs itself moves money, and is no spending', async () => {
  await quiet();
  for (const account of [{ name: 'Bank', balance: 9000 }, { name: 'Credit card', kind: 'card', balance: -5000 }]) await app.api(user, 'POST', '/accounts', account);
  await bill({ merchant: 'Credit card', amount: 2000, autoLog: true, nextDue: day('2027-01-04'), anchorDay: 4 });
  const [{ text }] = await runAt(at('08:00'));
  assert.match(text, /Logged Credit card: R 2,000\.00/);
  await runAt(at('08:10'));
  const moved = await app.prisma.transfer.findMany({ include: { from: true, to: true } });
  assert.deepEqual(moved.map(t => [t.from.name, t.to.name, t.amount, t.date.toISOString().slice(0, 10)]), [['Bank', 'Credit card', 2000, '2027-01-04']]);
  assert.equal(await app.prisma.receipt.count(), 0);
  assert.equal((await app.prisma.recurring.findFirst()).nextDue.toISOString().slice(0, 10), '2027-02-04');
});

test('warranties and return dates are announced', async () => {
  await quiet();
  await spend('Hirsch', 5000, '2026-02-03', { warrantyUntil: day('2027-02-03') });
  await spend('Woolworths', 800, '2026-12-28', { returnBy: day('2027-01-07') });
  const [sent] = await runAt(at('08:00'));
  assert.match(sent.text, /warranty on \*Hirsch\*.*ends on 3 Feb 2027/);
  assert.match(sent.text, /Last day to return \*Woolworths\*/);
});

test('the weekly summary: Monday morning, once, compared with the week before', async () => {
  await spend('Checkers', 300, '2026-12-30');
  await spend('Checkers', 200, '2026-12-23');
  assert.equal((await runAt(at('07:30'))).length, 0, 'from 8 o\'clock');
  const sent = await runAt(at('08:05'));
  const weekly = sent.find(m => /Your week/.test(m.text));
  assert.match(weekly.text, /28 Dec.*3 Jan/);
  assert.match(weekly.text, /Spent: \*R 300\* \(▲ 50%\)/);
  assert.ok(!(await runAt(at('09:00'))).some(m => /Your week/.test(m.text)));
});

test('in a household a summary is about yourself, with one line for everyone', async () => {
  const home = await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'ABCDEFGH', ownerId: user.id } });
  const partner = await app.user({ name: 'Thandi', householdId: home.id });
  user = await app.prisma.user.update({ where: { id: user.id }, data: { householdId: home.id } });
  await spend('Checkers', 300, '2026-12-30', { householdId: home.id });
  await spend('Gift', 50, '2026-12-30'); // private
  await spend('Spar', 700, '2026-12-30', { householdId: home.id, userId: partner.id });
  const weekly = (await runAt(at('08:05'))).find(m => /Your week/.test(m.text));
  assert.match(weekly.text, /Spent: \*R 350\*\n👪 Household together: R 1,000/);
});

test('no summary when there is nothing to say or it is switched off', async () => {
  assert.equal((await runAt(at('08:05'))).length, 0);
  await quiet();
  await spend('Checkers', 300, '2026-12-30');
  assert.equal((await runAt(at('08:05', '2027-01-05'))).length, 0);
});

test('the monthly summary in the first days of a month', async () => {
  await spend('Checkers', 300, '2026-12-30');
  await spend('Hirsch', 5000, '2026-12-10', { category: 'home' });
  await spend('Checkers', 100, '2026-11-20');
  const sent = await runAt(at('08:05', '2027-01-01'));
  const monthly = sent.find(m => /in short/.test(m.text));
  assert.match(monthly.text, /Dec 2026 in short/);
  assert.match(monthly.text, /Spent: \*R 5,300\*/);
  assert.match(monthly.text, /Biggest: Hirsch, R 5,000/);
});

test('the biggest purchase of a month is a whole slip, and never the rent', async () => {
  const rent = await app.prisma.recurring.create({ data: { userId: user.id, merchant: 'Rent', amount: 9000, category: 'home', nextDue: new Date('2027-01-01') } });
  await spend('Rent', 9000, '2026-12-01', { recurringId: rent.id });
  await spend('Makro', 700, '2026-12-10', { slipId: 'one', slipTotal: 1300 });
  await spend('Makro', 600, '2026-12-10', { slipId: 'one', slipTotal: 1300 });
  await spend('Checkers', 1000, '2026-12-12');
  const sent = await runAt(at('08:05', '2027-01-01'));
  assert.match(sent.find(m => /in short/.test(m.text)).text, /Biggest: Makro, R 1,300/);
});

test('a repeating expense is offered as a bill, and accepting tracks it', async () => {
  for (const date of ['2026-10-05', '2026-11-05', '2026-12-05']) await spend('Showmax', 99, date, { category: 'subscriptions' });
  const sent = await runAt(at('08:05'));
  const offer = sent.find(m => /looks like a bill that comes monthly/.test(m.text));
  await app.tap(user, offer.buttons[0].id);
  // Answered "today", which in this test is the real date: the bill may or may not exist yet,
  // but a second tap must never create another one.
  await app.tap(user, offer.buttons[0].id);
  assert.ok(await app.prisma.recurring.count() <= 1);
});

test('two pings at once send one message', async () => {
  await quiet();
  await bill();
  await app.prisma.user.updateMany({ where: { id: user.id }, data: { lastInboundAt: at('07:00') } });
  await Promise.all([runDueJobs(at('08:00')), runDueJobs(at('08:00')), runDueJobs(at('08:00'))]);
  assert.equal(app.state.sent.length, 1);
});

test('a reminder that could not be sent is tried again', async () => {
  await quiet();
  await bill();
  app.state.failSends = 1;
  assert.equal((await runAt(at('08:00'))).length, 0);
  assert.equal((await runAt(at('08:05'))).length, 1);
});

test('the last free messages of the month are kept for answers', async t => {
  process.env.MAX_WHATSAPP_MESSAGES_PER_MONTH = '10';
  t.after(() => { delete process.env.MAX_WHATSAPP_MESSAGES_PER_MONTH; });
  await quiet();
  await bill();
  await app.prisma.usageDaily.create({ data: { phone: 'wa:sent', date: new Date().toISOString().slice(0, 7), count: 9 } });
  assert.equal((await runAt(at('08:00'))).length, 0);
  assert.equal(await app.prisma.notice.count({ where: { kind: 'quota', userId: user.id } }), 1, 'and people hear about it with their next answer');
  assert.equal((await app.say(user, 'coffee 45')).length >= 1, true);
});

test('blocked and waiting people are never messaged', async () => {
  await bill();
  await app.prisma.user.update({ where: { id: user.id }, data: { status: 'blocked' } });
  assert.equal((await runAt(at('08:00'))).length, 0);
});

test('a reminder that could not be stored comes with the next ping', async () => {
  await quiet();
  await bill();
  await app.prisma.$executeRaw`ALTER TABLE "Notice" ADD CONSTRAINT "broken" CHECK (false) NOT VALID`;
  try {
    assert.equal((await runAt(at('07:30'))).length, 0);
  } finally {
    await app.prisma.$executeRaw`ALTER TABLE "Notice" DROP CONSTRAINT "broken"`;
  }
  assert.match((await runAt(at('07:35')))[0].text, /Netflix is due on Tue 5 Jan/);
  assert.equal((await runAt(at('07:40'))).length, 0);
});

test('a job that was cut off by a restart is done again, one that is done is not', async () => {
  await quiet();
  await bill();
  const id = `day:${user.id}:2027-01-04`;
  await app.prisma.jobRun.create({ data: { id } });
  assert.equal((await runAt(at('07:30'))).length, 0, 'another server may still be at it');
  await app.prisma.$executeRaw`UPDATE "JobRun" SET "createdAt" = now() - interval '11 minutes'`;
  assert.equal((await runAt(at('07:35'))).length, 1);
  await app.prisma.$executeRaw`UPDATE "JobRun" SET "createdAt" = now() - interval '11 minutes'`;
  await app.prisma.notice.deleteMany();
  assert.equal((await runAt(at('07:40'))).length, 0);
});

test('one person with broken data does not stop the others', async () => {
  await quiet();
  await bill();
  await app.user({ timezone: 'Not/AZone', lastInboundAt: at('07:00') });
  assert.equal((await runAt(at('08:00'))).length, 1);
});

test('old bookkeeping is cleaned up, recent rows stay', async () => {
  const { cleanUp } = await import('../src/services/scheduler.js');
  const old = new Date(Date.now() - 100 * 86_400_000);
  await app.prisma.processedMessage.createMany({ data: [{ id: 'old', createdAt: old }, { id: 'new' }] });
  await app.prisma.usageDaily.createMany({ data: [{ phone: 'x', date: '2020-01-01', count: 1 }, { phone: 'x', date: new Date().toISOString().slice(0, 10), count: 1 }] });
  await cleanUp();
  assert.deepEqual((await app.prisma.processedMessage.findMany()).map(m => m.id), ['new']);
  assert.equal(await app.prisma.usageDaily.count(), 1);
});

// ── Staying awake ────────────────────────────────────────────────────────────

const health = async (path = '/health') => { const res = await fetch(app.base + path); return { code: res.status, ...await res.json() }; };

test('/health writes to the database, at most every 20 seconds', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  const first = await health();
  assert.deepEqual([first.code, first.db], [200, 'ok']);
  const row = await app.prisma.heartbeat.findUnique({ where: { id: 'health' } });
  assert.equal(row.count, first.pings);
  await health();
  assert.equal((await app.prisma.heartbeat.findUnique({ where: { id: 'health' } })).count, first.pings, 'a flood of pings does not flood the database');
  t.mock.timers.tick(30_000);
  assert.equal((await health()).pings, first.pings + 1);
});

test('many pings at the same moment share one write', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 300_000 });
  const before = (await app.prisma.heartbeat.findUnique({ where: { id: 'health' } }))?.count || 0;
  const answers = await Promise.all(Array.from({ length: 40 }, () => health()));
  assert.ok(answers.every(a => a.code === 200 && a.pings === before + 1));
  assert.equal((await app.prisma.heartbeat.findUnique({ where: { id: 'health' } })).count, before + 1);
});

test('/health answers 503 when the database cannot be written to, /livez stays up', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 600_000 });
  await currentRun();
  await app.prisma.$executeRaw`ALTER TABLE "Heartbeat" RENAME TO "HeartbeatGone"`;
  try {
    const broken = await health();
    assert.deepEqual([broken.code, broken.db], [503, 'error']);
    assert.equal((await health('/livez')).code, 200);
  } finally {
    await app.prisma.$executeRaw`ALTER TABLE "HeartbeatGone" RENAME TO "Heartbeat"`;
  }
  assert.equal((await health()).code, 200, 'and recovers by itself');
});

test('when the database drops its connections, one message is late and none is lost', async () => {
  const user = await app.user();
  await Promise.all(Array.from({ length: 5 }, () => app.prisma.user.count())); // several are open
  await app.prisma.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
  const texts = Array.from({ length: 8 }, (_, i) => `coffee ${i + 1}`);
  let late = 0;
  for (const body of texts) {
    // Meta sends it again when we do not answer with 200.
    const message = { type: 'text', text: { body }, id: `wamid.drop.${body}` };
    await app.receive(user, message).catch(() => { late++; return app.receive(user, message); });
  }
  assert.ok(late <= 1, `${late} messages had to be sent again`);
  const entries = await app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' } });
  assert.deepEqual(entries.map(e => e.total), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(app.state.sent.length, 8);
});

test('a change of several rows happens as a whole, or not at all', async () => {
  const { prisma } = app;
  const add = id => prisma.processedMessage.create({ data: { id } });
  await assert.rejects(prisma.$transaction([add('one'), add('two'), add('one')]), { code: 'P2002' });
  assert.equal(await prisma.processedMessage.count(), 0);
  await prisma.$transaction([add('one'), add('two')]);
  assert.equal(await prisma.processedMessage.count(), 2);
});

test('a message that could not be handled at first gets one more try', async () => {
  const user = await app.user();
  await app.prisma.$executeRaw`ALTER TABLE "User" RENAME TO "UserGone"`;
  const back = new Promise(resolve => setTimeout(resolve, 300)).then(() => app.prisma.$executeRaw`ALTER TABLE "UserGone" RENAME TO "User"`);
  const [answer] = await app.say(user, 'coffee 45');
  await back;
  assert.match(answer.text, /R 45\.00/);
  assert.equal(await app.prisma.receipt.count(), 1);
});

test('the open question is still there for that one more try', async () => {
  const user = await app.user();
  await app.say(user, 'taxi');
  await app.prisma.$executeRaw`ALTER TABLE "Notice" RENAME TO "NoticeGone"`;
  const back = new Promise(resolve => setTimeout(resolve, 300)).then(() => app.prisma.$executeRaw`ALTER TABLE "NoticeGone" RENAME TO "Notice"`);
  const [answer] = await app.say(user, '80');
  await back;
  assert.match(answer.text, /\*Taxi\*: \*R 80\.00\*/);
});

test('what goes wrong after the answer does not make it handle the message again', async () => {
  const user = await app.user();
  await app.prisma.notice.create({ data: { userId: user.id, kind: 'bill', dedupeKey: 'x', body: 'Rent is due', buttons: [{ id: 'cmd:bills', title: 'Bills' }] } });
  app.state.refuses = body => body.includes('Rent is due');
  await app.prisma.$executeRaw`ALTER TABLE "Notice" ADD CONSTRAINT "stays_sent" CHECK ("sentAt" IS NOT NULL) NOT VALID`;
  try {
    const sent = await app.say(user, 'coffee 45');
    assert.deepEqual([sent.length, await app.prisma.receipt.count()], [1, 1]);
  } finally {
    await app.prisma.$executeRaw`ALTER TABLE "Notice" DROP CONSTRAINT "stays_sent"`;
  }
});

test('on Render the service pings its own public address', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() + 900_000 });
  const { startKeepAlive } = await import('../src/services/heartbeat.js');
  const { APP_URL } = process.env;
  process.env.APP_URL = app.base;
  t.after(() => { process.env.APP_URL = APP_URL; delete process.env.RENDER; });
  assert.equal(startKeepAlive()(), undefined); // does nothing outside Render
  process.env.RENDER = 'true';
  const stop = startKeepAlive();
  const count = async () => (await app.prisma.heartbeat.findUnique({ where: { id: 'health' } }))?.count || 0;
  const before = await count();
  t.mock.timers.tick(5 * 60_000);
  for (let i = 0; i < 50 && await count() === before; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await count(), before + 1);
  stop();
});
