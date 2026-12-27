// What someone deletes is kept for a week: "undo", "bring it back", the button and the
// dashboard put it back the way it was, with everything that hung on it.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { slip, startApp } from './helpers/app.js';

let app;
let user;
let eraseRemoved;
before(async () => { app = await startApp(); ({ eraseRemoved } = await import('../src/services/removed.js')); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const call = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path}: ${status} ${JSON.stringify(data)}`);
  return data;
};
const TABLES = ['receipt', 'receiptItem', 'transfer', 'debt', 'recurring', 'goal', 'goalEntry', 'customCategory', 'budget', 'merchantRule', 'trip'];
/** Everything this app stores about somebody's money, to compare before and after. */
const everything = async () => Object.fromEntries(await Promise.all(TABLES.map(async table => {
  const model = table === 'customCategory' ? 'category' : table;
  const rows = await app.prisma[model].findMany();
  return [table, rows.map(({ updatedAt, ...row }) => row).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))];
})));
/** Say this, and see that everything is as it was before the first of it. */
const comesBack = async (...lines) => {
  const before = await everything();
  await talk(...lines);
  assert.deepEqual(await everything(), before);
};
const count = table => app.prisma[table].count();
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

// ── In the chat ──────────────────────────────────────────────────────────────

test('undo after a delete brings it back, and undo after that takes it away again', async () => {
  await talk(['lunch 120', '*R 120.00*']);
  await comesBack(['delete that', 'Removed: 🍽️ *Lunch*: R 120.00'], ['undo', 'Back again', '*Lunch*: *R 120.00*']);
  await talk(['undo', 'Removed: '], ['recent', 'Nothing logged yet']);
  await talk(['undo undo', 'Back again'], ['delete lunch', 'Delete this one?'], ['[Delete]', 'Removed: ']);
  assert.equal(await count('receipt'), 0);
  await talk(['undo', 'Back again']);
  assert.equal(await count('receipt'), 1);
});

test('a reply to the first message about it still works after it came back', async () => {
  await talk(['lunch 120']);
  const { messageId } = await app.prisma.messageRef.findFirst({ where: { messageId: { contains: 'out' } } });
  await talk(['delete that'], ['undo', 'Back again'], ['coffee 45']);
  assert.match((await app.replyTo(user, messageId, 'it was 130'))[0].text, /Updated[^]*Lunch[^]*R 130\.00/);
});

test('undo undo, redo, and everything else that means "I did not mean that"', async () => {
  await talk(['lunch 120']);
  for (const words of ['undo undo', 'redo', 'bring it back', 'put that back please', 'undo the delete', "oops I didn't mean to delete that", 'restore', 'bring dit terug', '[Bring it back]']) {
    await comesBack(['undo', 'Removed: 🍽️ *Lunch*'], [words, 'Back again']);
  }
  // What was changed, and not removed, can be done again as well.
  await talk(['it was 130', 'Updated'], ['undo', 'Changed back', 'R 120.00'], ['redo', 'Updated', 'R 130.00']);
  await talk(['lent sam 200', 'Sam owes you *R 200.00*'], ['undo', 'Taken off the list'], ['undo undo', 'Sam owes you *R 200.00*']);
});

test('a second undo is about what came before, a second delete too', async () => {
  await talk(['petrol 600'], ['coffee 45'], ['undo', 'Removed: 🍽️ *Coffee*'], ['undo', 'Remove this one?', '*Petrol*'], ['[Remove]', 'Removed: ⛽ *Petrol*']);
  await talk(['undo', 'Back again', '*Petrol*'], ['bring back coffee', 'Back again', '*Coffee*']);
  await talk(['delete that', '*Coffee*'], ['delete that', 'Remove this one?', '*Petrol*']);
  await talk(['bring back tea', "didn't get that"]);
});

test('cancel takes back what was just done, not the expense', async () => {
  await talk(['lunch 120'], ['it was 130', 'Updated'], ['cancel', 'Changed back', 'R 120.00'], ['cancel', 'Remove this one?']);
  await talk(['no', 'I left it as it is'], ['coffee 45'], ['cancel', 'Removed: 🍽️ *Coffee*']);
  assert.equal(await count('receipt'), 1);
});

test('what was deleted is listed, and found by its name or its amount', async () => {
  await talk(['bin', 'You removed nothing in the last 7 days']);
  await talk(['lunch 120'], ['delete that'], ['coffee 45, tea 30, juice 25, cake 60'], ['undo', 'Removed 4 entries'], ['goal holiday 5000'], ['delete goal holiday']);
  await talk(['what did I delete', 'The goal Holiday', '4 together, R 160.00: Coffee, Tea and 2 more', '*Lunch*: R 120.00', 'bring back holiday']);
  await talk(['bring back 120', '*Lunch*: *R 120.00*'], ['put coffee back', 'Back again*: 4 entries, R 160.00'], ['bring back the holiday goal', 'The goal *Holiday* is back']);
  await talk(['deleted', 'You removed nothing']);
  assert.equal(await count('receipt'), 5);
});

test('after a while "bring it back" shows what there is', async () => {
  await talk(['lunch 120'], ['delete that'], ['coffee 45']);
  await app.prisma.removed.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 3_600_000) } });
  await talk(['bring it back', 'Removed in the last 7 days', '*Lunch*', 'bring back lunch'], ['bring back lunch', 'Back again']);
  await talk(['bring it back', 'nothing left of that to bring back']);
});

// ── With everything that hung on it ──────────────────────────────────────────

test('a slip with its lines, its photo, and who owes a share', async () => {
  await app.photo(user, slip({ date: day(0) }), { caption: 'split with Kim' });
  await talk(['owed', '*Kim* owes you R 25.02']);
  await comesBack(['delete that', 'Removed: '], ['owed', 'Nobody owes anybody'], ['undo', 'Back again', 'R 25.02 is paid back by others']);
  // Kim paid a part of it. That is still so when the expense goes and comes back.
  await talk(['Kim paid me 10', 'Still open with Kim: R 15.02']);
  await comesBack(['delete checkers', 'Delete this one?'], ['[Delete]', 'Removed: '], ['bring it back', 'Back again']);
  await talk(['owed', '*Kim* owes you R 15.02']);
});

test('a bill, and what an expense paid of it', async () => {
  await comesBack(['bill gym 450 on the 5th', '*Gym*: R 450.00 monthly'], ['undo', 'Gym is no longer tracked']);
  await talk(['undo undo', 'Gym is on your list of bills again'], ['paid gym 480', 'Counts as your Gym bill', 'from R 450.00 to R 480.00']);
  await comesBack(['delete that', 'Removed: 🩺 *Gym*', 'Gym is due on'], ['undo', 'Back again', 'Counts as your Gym bill again']);
  // The bill goes and the payment stays; when the bill comes back, it is its payment again.
  await comesBack(['stop gym', 'Stopped tracking Gym'], ['undo', 'Gym is back as it was']);
  const before = await everything();
  await call('DELETE', `/bills/${before.recurring[0].id}`);
  assert.equal((await app.prisma.receipt.findFirst()).recurringId, null);
  await talk(['bring back gym', 'Gym is on your list of bills again']);
  assert.deepEqual(await everything(), before);

  await comesBack(['paid netflix 199 every month', 'Netflix* is now a bill'], ['[Undo]', 'Removed: ', 'Netflix is no longer tracked']);
  await talk(['undo undo', 'Back again', 'Netflix is on your list of bills again']);
});

test('money that moved, and an account that is gone by now', async () => {
  await talk(['balance bank 5000'], ['balance savings 100'], ['lunch 120', 'R 4,880.00'], ['delete that'], ['balance', 'R 5,000.00'], ['undo', 'Back again'], ['balance', 'R 4,880.00']);
  await talk(['delete lunch'], ['[Delete]', 'Removed']);
  for (const account of await app.prisma.account.findMany()) await call('DELETE', `/accounts/${account.id}`);
  await talk(['bring back lunch', 'Back again']);
  assert.equal((await app.prisma.receipt.findFirst()).accountId, null);
});

test('a goal, a category with what was filed under it, and a trip', async () => {
  await talk(['goal holiday 5000', 'Holiday'], ['save 500 to holiday', 'R 500.00']);
  await comesBack(['delete goal holiday', 'Holiday'], ['undo', 'The goal *Holiday* is back, with R 500 of R 5,000 saved']);

  await talk(['add category Hobbies', 'Hobbies'], ['paint 200'], ['category hobbies', 'Hobbies'], ['budget hobbies 500', 'R 500'], ['bill art class 300 on the 3rd']);
  await app.prisma.recurring.updateMany({ data: { category: (await app.prisma.category.findFirst()).key } });
  await comesBack(['delete category hobbies', 'Hobbies'], ['undo', '*Hobbies* is back, and so is what was in it']);
  // What was filed elsewhere in the meantime stays there.
  await talk(['delete category hobbies'], ['recent'], ['paint is a gift', 'Gifts']);
  await talk(['bring back hobbies', '*Hobbies* is back']);
  assert.equal((await app.prisma.receipt.findFirst()).category, 'gifts');

  await comesBack(['trip 45km to Sandton for client', '45 km'], ['undo', 'Trip removed']);
  await talk(['undo undo', 'The trip to Sandton is back: 45 km']);
});

test('settings go back to what they were', async () => {
  await talk(['my income is 25000', 'R 25,000'], ['my income is 30000', 'R 30,000'], ['undo', 'Your monthly income is back at R 25,000']);
  assert.equal((await app.prisma.user.findUnique({ where: { id: user.id } })).monthlyIncome, 25000);
  await talk(['budget groceries 4000'], ['budget groceries 5000'], ['undo']);
  assert.equal((await app.prisma.budget.findFirst()).amount, 4000);
});

test('who left the household shares nothing of what comes back', async () => {
  const naledi = await app.user({ name: 'Naledi' });
  const { household } = await call('POST', '/household', { name: 'Home' });
  await call('POST', '/household/join', { code: household.inviteCode }, naledi);
  await talk(['rent 8000'], ['delete that']);
  await talk(['leave household', 'Leave *Home*?'], ['yes', 'You left']);
  await talk(['bring back rent', 'Back again']);
  assert.equal((await app.prisma.receipt.findFirst()).householdId, null);
  assert.equal((await call('GET', '/receipts', undefined, naledi)).total, 0);
});

// ── On the dashboard ─────────────────────────────────────────────────────────

test('the dashboard lists what was deleted, brings it back, and erases it for good', async () => {
  await talk(['lunch 120'], ['coffee 45'], ['tea 30'], ['bill gym 450 on the 5th'], ['trip 45km to Sandton for client']);
  const before = await everything();
  const { entries } = await call('GET', '/receipts');
  const gone = [
    await call('POST', '/receipts/bulk', { ids: entries.slice(0, 2).map(e => e.id), action: 'delete' }),
    await call('DELETE', `/receipts/${entries[2].id}`),
    await call('DELETE', `/bills/${before.recurring[0].id}`),
    await call('DELETE', `/trips/${before.trip[0].id}`),
  ];
  assert.equal(gone[0].changed, 2);
  const list = await call('GET', '/removed');
  assert.equal(list.days, 7);
  assert.deepEqual(list.removed.map(r => r.id), gone.map(g => g.kept).reverse());
  assert.deepEqual(list.removed.map(r => [r.count, r.total, r.bills.join(), r.trip?.km ?? null]), [[0, 0, '', 45], [0, 0, 'Gym', null], [1, 120, '', null], [2, 75, '', null]]);
  assert.deepEqual(list.removed[2].entries, [{ merchant: 'Lunch', total: 120, currency: 'ZAR', category: 'dining', date: entries[2].date }]);

  const other = await app.user({ name: 'Kim' });
  assert.deepEqual((await call('GET', '/removed', undefined, other)).removed, []);
  assert.equal((await app.api(other, 'POST', `/removed/${gone[0].kept}/restore`)).status, 404);
  assert.deepEqual(await call('DELETE', `/removed/${gone[0].kept}`, undefined, other), { erased: 0 });

  for (const { kept } of gone) await call('POST', `/removed/${kept}/restore`);
  assert.deepEqual(await everything(), before);
  assert.equal((await app.api(user, 'POST', `/removed/${gone[0].kept}/restore`)).status, 404, 'it is back already');

  await call('DELETE', `/receipts/${entries[0].id}`);
  await call('DELETE', `/receipts/${entries[1].id}`);
  assert.deepEqual(await call('DELETE', '/removed'), { erased: 2 });
  assert.deepEqual((await call('GET', '/removed')).removed, []);
  await talk(['bring it back', 'nothing left of that to bring back']);
});

test('an import of a bank statement comes back as one', async () => {
  await talk(['balance cheque 10000'], ['balance savings 0']);
  const csv = `Date,Amount,Description\n${day(-1)},-129.50,CHECKERS\n${day(-1)},-400.00,TRANSFER TO SAVINGS\n${day(0)},900.00,PAYMENT FROM ACME`;
  const { rows, accountId } = await call('POST', '/import/preview', Buffer.from(csv));
  const { batchId } = await call('POST', '/import/commit', { rows, accountId });
  const before = await everything();
  const { removed, moved, kept } = await call('DELETE', `/batches/${batchId}`);
  assert.deepEqual([removed, moved], [2, 1]);
  assert.deepEqual([await count('receipt'), await count('transfer')], [0, 0]);
  await call('POST', `/removed/${kept}/restore`);
  assert.deepEqual(await everything(), before);
});

// ── And then it is gone ──────────────────────────────────────────────────────

test('nothing of it stays: after the week, with the account, or when the currency changes', async () => {
  const { deleteUser } = await import('../src/services/userService.js');
  const throwAway = async () => { await app.photo(user, slip({ date: day(0) }), { buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(String(Math.random()))]) }); await talk(['delete that', 'Removed']); };
  await throwAway();
  assert.deepEqual([app.state.files.size, await count('removed')], [1, 1]);
  assert.equal((await call('GET', '/me/data')).removed.length, 1, 'it is in the copy of your data as long as it is there');
  await eraseRemoved({ createdAt: { lt: new Date(Date.now() - 1000 * 60) } });
  assert.equal(app.state.files.size, 1);

  // Its amounts would come back in the wrong currency.
  await call('PATCH', '/me', { currency: 'USD' });
  assert.deepEqual([app.state.files.size, await count('removed')], [0, 0]);

  await throwAway();
  await deleteUser(await app.prisma.user.findUnique({ where: { id: user.id } }));
  assert.deepEqual([app.state.files.size, await count('removed')], [0, 0]);
});

test('more than it can keep is deleted for good, and says so', async () => {
  const rows = Array.from({ length: 1001 }, (_, i) => ({ userId: user.id, merchant: `Shop ${i}`, total: 1, homeTotal: 1, category: 'other', date: new Date(), batchId: 'big' }));
  await app.prisma.receipt.createMany({ data: rows });
  assert.deepEqual(await call('DELETE', '/batches/big'), { removed: 1001, moved: 0 });
  await talk(['bring it back', 'nothing left of that to bring back']);
});
