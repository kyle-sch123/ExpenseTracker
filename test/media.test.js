// Slips, PDFs, voice notes and bank statements sent over WhatsApp.

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, jpeg, slip, startApp } from './helpers/app.js';

let app;
let user;
before(async () => { app = await startApp(); });
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const entries = () => app.prisma.receipt.findMany({ orderBy: { createdAt: 'asc' }, include: { items: { orderBy: { name: 'asc' } } } });
const only = async () => { const list = await entries(); assert.equal(list.length, 1); return list[0]; };
const button = (message, title) => {
  const found = [...message.buttons, ...message.rows].find(b => b.title.includes(title));
  assert.ok(found, `no "${title}" in ${JSON.stringify(message.buttons)}`);
  return found.id;
};
const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const document = (answers, buffer, filename, mimeType, caption) => {
  app.state.aiAnswers.push(...[].concat(answers || []));
  return app.receive(user, { type: 'document', document: { id: app.file(buffer, mimeType), filename, mime_type: mimeType, ...(caption && { caption }) } });
};
const voice = answer => {
  app.state.aiAnswers.push(answer);
  return app.receive(user, { type: 'audio', audio: { id: app.file(undefined, 'audio/ogg'), mime_type: 'audio/ogg; codecs=opus', voice: true } });
};

test('a photo of a slip: items, VAT, stored file, one reply', async () => {
  const sent = await app.photo(user, slip({ date: day(0) }));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Checkers.*R 50\.03[\s\S]*2 items · VAT R 4\.57/);
  const entry = await only();
  assert.deepEqual([entry.merchant, entry.total, entry.tax, entry.category, entry.source, entry.vatNumber], ['Checkers', 50.03, 4.57, 'groceries', 'photo', '4123456789']);
  // Goods sold by weight have a fractional quantity.
  assert.deepEqual(entry.items.map(i => [i.name, i.quantity, i.total]), [['Bananas', 0.752, 15.03], ['Milk 2L', 1, 35]]);
  assert.equal(entry.needsReview, false);
  assert.ok(app.state.files.has(entry.imageUrl), 'the file is stored under a path, not a public address');
  assert.equal(app.state.typing.length, 1);
});

test('a slip that is deleted can come back for a week, and then its photo goes as well', async () => {
  const { cleanUp } = await import('../src/services/scheduler.js');
  const later = days => new Date(Date.now() + days * 86_400_000);
  const [saved] = await app.photo(user, slip({ date: day(0) }));
  const before = await only();
  const [gone] = await app.tap(user, button(saved, 'Undo'));
  assert.equal((await entries()).length, 0);
  await cleanUp(later(6));
  assert.equal(app.state.files.size, 1);

  await app.tap(user, button(gone, 'Bring it back'));
  const same = ({ updatedAt, ...entry }) => entry;
  assert.deepEqual(same(await only()), same(before), 'with its lines, its photo and what it says about VAT');
  await cleanUp(later(30));
  assert.equal(app.state.files.size, 1, 'it is in use again');

  await app.talk(user, [['undo', 'Remove this one?'], ['[Remove]', 'Removed: ']]);
  await cleanUp(later(8));
  assert.equal(app.state.files.size, 0);
  assert.equal(await app.prisma.removed.count(), 0);
  assert.match((await app.tap(user, button(gone, 'Bring it back')))[0].text, /nothing left of that to bring back/);
});

test('the same photo twice is not saved twice', async () => {
  const buffer = jpeg('the same photo');
  await app.photo(user, slip({ date: day(0) }), { buffer });
  const [answer] = await app.photo(user, [], { buffer });
  assert.match(answer.text, /already sent this slip/);
  await only();
  assert.equal(app.state.aiRequests.length, 1, 'no second AI call');
});

test('a second photo of the same purchase is flagged, and can be removed or kept', async () => {
  await app.say(user, 'checkers 50.03');
  const [flagged] = await app.photo(user, slip({ date: day(0) }));
  assert.match(flagged.text, /Is this a duplicate\?/);
  await app.tap(user, button(flagged, 'Remove this one'));
  assert.equal((await entries()).length, 1);

  const [again] = await app.photo(user, slip({ date: day(0) }));
  await app.tap(user, button(again, 'Keep both'));
  assert.deepEqual((await entries()).map(e => e.needsReview), [false, false]);
});

test('what does not add up is put up for review', async () => {
  const [answer] = await app.photo(user, slip({ date: null, total: 80, vat: 40 }));
  assert.match(answer.text, /Please check: .*add up.*VAT.*no date/);
  const [review] = await app.say(user, 'review');
  assert.match(review.text, /To check: 1/);
  const [done] = await app.tap(user, button(review, 'Looks right'));
  assert.match(done.text, /Nothing left to check/);
  assert.equal((await only()).needsReview, false);
});

test('a date read the wrong way round is put right', async () => {
  const today = day(0);
  const wrong = `${Number(today.slice(0, 4)) + 1}-01-02`;
  await app.photo(user, slip({ date: wrong }));
  assert.equal((await only()).date.toISOString().slice(0, 10), today);
  assert.ok((await only()).needsReview);
});

test('captions add to a slip', async () => {
  await app.photo(user, slip({ date: day(0) }), { caption: 'for work' });
  await app.photo(user, slip({ date: day(0), total: 90, items: [], vat: null }), { caption: 'split with Sam' });
  await app.photo(user, slip({ date: day(0), total: 70, items: [], vat: null, merchant: 'Spar' }), { caption: 'braai with the neighbours' });
  const [work, split, note] = await entries();
  assert.equal(work.isBusiness, true);
  assert.equal((await app.prisma.debt.findFirst({ where: { receiptId: split.id } })).amount, 45);
  assert.equal(note.note, 'braai with the neighbours');
});

test('a slip that is a secret', async () => {
  const other = await app.user({ phone: '27820000002', name: 'Ayesha' });
  await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'ABC234', ownerId: user.id, members: { connect: [{ id: user.id }, { id: other.id }] } } });
  for (const [caption, isShared] of [['private', false], ['keep this private pls', false], ["don't tell ayesha", false], ['its a surprise', false], ['private school', true], ['for the braai', true]]) {
    await app.prisma.receipt.deleteMany();
    await app.photo(user, slip({ date: day(0), items: [], vat: null }), { caption });
    assert.equal(Boolean((await only()).householdId), isShared, caption);
  }
});

test('a caption can say several things at once', async () => {
  const send = async (caption, data = {}) => {
    await app.prisma.receipt.deleteMany();
    const [{ text }] = await app.photo(user, slip({ date: day(0), total: 750, items: [], vat: null, category: 'dining', merchant: 'Tashas', ...data }), { caption });
    return { ...(await entries())[0], text };
  };
  const shared = await send('groceries, split with sam, lebo and kim');
  assert.deepEqual([shared.category, shared.note, shared.paidBack], ['groceries', null, 562.5]);
  const client = await send('lunch with client, for work #durban');
  assert.deepEqual([client.isBusiness, client.note, client.tags], [true, 'lunch with client', ['durban']]);
  const business = await send('business lunch');
  assert.deepEqual([business.isBusiness, business.category], [true, 'dining']);
  const claimed = await send('claim from Acme for work');
  assert.deepEqual([claimed.isBusiness, claimed.paidBack], [true, 750]);
  assert.match(claimed.text, /\*Acme\* pays back all of it/);
  const half = await send('half was for work');
  assert.match(half.text, /Eating out: \*R 375\.00\*\n🍽️ Eating out \(for work\): \*R 375\.00\*/);
});

test('a caption with a tip or with what they paid', async () => {
  const send = async (caption, data = {}) => {
    await app.prisma.receipt.deleteMany();
    await app.photo(user, slip({ date: day(0), total: 750, items: [{ name: 'Lunch', quantity: 1, unit_price: 750, total: 750 }], vat: null, category: 'dining', merchant: 'Tashas', ...data }), { caption });
    const { total, tip, note, needsReview, merchant, currency } = await only();
    return [total, tip, note, needsReview, merchant, currency];
  };
  assert.deepEqual(await send('with 50 tip'), [800, 50, null, false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('10% tip'), [825, 75, null, false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('incl 50 tip'), [750, 50, null, false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('tip 50', { total: 800, tip: 50 }), [800, 50, null, false, 'Tashas', 'ZAR'], 'the slip has it already');
  assert.deepEqual(await send('tip 50', { tip: 50 }), [800, 50, null, false, 'Tashas', 'ZAR'], 'its lines add up to the total without it');
  assert.deepEqual(await send('it was 800'), [800, null, null, false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('paid $40'), [40, null, null, false, 'Tashas', 'USD']);
  // A number that need not be the price only counts when the slip has none.
  assert.deepEqual(await send('lunch 640'), [750, null, null, false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('page 2'), [750, null, 'page 2', false, 'Tashas', 'ZAR']);
  assert.deepEqual(await send('lunch 640', { total: null, merchant: null, items: [] }), [640, null, null, false, 'Lunch', 'ZAR']);
});

test('a caption says enough when the slip cannot be read now', async () => {
  const quota = { status: 429, error: 'quota' };
  const [answer] = await app.photo(user, [quota, quota], { caption: 'petrol 650, for work' });
  assert.match(answer.text, /\*Petrol\*: \*R 650\.00\*[^]*💼 Business[^]*this is what you wrote with it/);
  const entry = await only();
  assert.deepEqual([entry.total, entry.category, entry.isBusiness, entry.needsReview, Boolean(entry.imageUrl)], [650, 'gas', true, false, true]);
  const [other] = await app.photo(user, [quota, quota], { caption: 'page 2', buffer: jpeg('another one') });
  assert.match(other.text, /How much was it, and where/);
});

test('a caption keeps a slip from the household, also when it cannot be read yet', async () => {
  await app.say(user, 'create household Home');
  assert.match((await app.photo(user, slip({ date: day(0) }), { caption: 'private' }))[0].text, /🔒 Private/);
  assert.match((await app.photo(user, slip({ date: day(0), merchant: 'Typo', total: 90, items: [], vat: null }), { caption: 'gift for Thandi, keep it private' }))[0].text, /🔒 Private/);
  const quota = { status: 429, error: 'quota' };
  await app.photo(user, [quota, quota], { caption: 'private, for work' });
  assert.deepEqual((await entries()).map(e => [e.householdId, e.note, e.isBusiness]), [[null, null, false], [null, 'gift for Thandi', false], [null, null, true]]);
});

test('storage that gives no answer holds nobody up for long', async () => {
  await app.photo(user, slip({ date: day(0) }));
  const { id } = await only();
  let answer;
  app.state.storageWaits = new Promise(resolve => { answer = resolve; });
  // In real time: with a stopped clock Node cannot clear the timers of its open connections,
  // and one of those then breaks a request of a later test.
  const start = performance.now();
  assert.equal((await app.api(user, 'DELETE', `/receipts/${id}`)).status, 200);
  assert.ok(performance.now() - start < 15_000, 'it waits three seconds, and not the thirty that a request may take');
  assert.equal((await entries()).length, 0);
  answer();
});

test('refunds, foreign slips, payslips, warranties and return dates', async () => {
  await app.photo(user, slip({ date: day(0), is_refund: true, items: [], vat: null }));
  await app.photo(user, slip({ date: day(0), merchant: 'Amazon', currency: 'USD', total: 20, items: [], vat: null, category: 'shopping' }));
  await app.photo(user, slip({ date: day(0), document_type: 'payslip', merchant: 'Acme', total: 25000, items: [], vat: null }));
  await app.photo(user, slip({ date: day(0), merchant: 'Incredible Connection', total: 5000, items: [], vat: null, warranty_months: 12, return_days: 14, category: 'shopping' }));
  const [refund, foreign, payslip, laptop] = await entries();
  assert.equal(refund.total, -50.03);
  assert.deepEqual([foreign.homeTotal, foreign.fxRate], [360, 18]);
  assert.deepEqual([payslip.type, payslip.category], ['income', 'salary']);
  assert.equal(laptop.returnBy.toISOString().slice(0, 10), day(14));
  assert.ok(laptop.warrantyUntil > laptop.date);
});

test('a slip that cannot be read is kept, and the answer fills it in', async () => {
  const [ask] = await app.photo(user, slip({ date: day(0), readable: false, total: null, merchant: null, items: [], vat: null, unsure: ['total', 'merchant'] }));
  assert.match(ask.text, /can't make out the total/);
  const [answer] = await app.say(user, '120 at Spar');
  assert.match(answer.text, /Spar.*R 120\.00/);
  const entry = await only();
  assert.deepEqual([entry.total, entry.merchant, entry.category, entry.needsReview], [120, 'Spar', 'groceries', false]);
  assert.ok(entry.imageUrl);
});

test('the photo of a slip that could not be saved does not stay behind', async () => {
  await app.prisma.$executeRawUnsafe(`ALTER TABLE "Receipt" ADD CONSTRAINT not_now CHECK (merchant <> 'Spar')`);
  app.state.mayCrash = true;
  const [answer] = await app.photo(user, slip({ date: day(0), merchant: 'Spar' }));
  await app.prisma.$executeRawUnsafe('ALTER TABLE "Receipt" DROP CONSTRAINT not_now');
  assert.match(answer.text, /went wrong/i);
  assert.equal(app.state.files.size, 0);
  await app.photo(user, slip({ date: day(0), merchant: 'Spar' }));
  assert.equal(app.state.files.size, 1);
  assert.equal((await only()).merchant, 'Spar');
});

test('what is clearly about something else is no answer about the slip, and the amount after it still is', async () => {
  const blurred = slip({ date: day(0), readable: false, total: null, merchant: null, items: [], vat: null });
  for (const [said, answer] of [
    ['got paid 24000', /\*Salary\*: \*R 24,000\.00\*/], ['received 500 from Sam', /\*Sam\*: \*R 500\.00\*/], ['moved 500 to savings', /Moving money is not spending it/], ['lent Sam 200', /Sam owes you \*R 200\.00\*/],
    ['rent 8500 monthly', /\*Rent\*: R 8,500\.00 monthly/], ['uber 85 and milk 22', /2 saved/], ['balance bank 9999', /R 9,999\.00/],
  ]) {
    user = await app.user();
    await app.photo(user, blurred);
    const [first] = await app.say(user, said);
    assert.match(first.text, answer, said);
    if (!said.startsWith('balance')) assert.match(first.text, /Your slip still needs its total/, said);
    const slipOf = () => app.prisma.receipt.findFirst({ where: { userId: user.id, imageUrl: { not: null } } });
    assert.equal((await slipOf()).total, 0, said);
    await app.say(user, '120');
    assert.equal((await slipOf()).total, 120, said);
  }
});

test('a lookup leaves the question about the slip open, and a correction is about what came last', async () => {
  const blurred = slip({ date: day(0), readable: false, total: null, merchant: null, items: [], vat: null });
  await app.photo(user, blurred);
  await app.say(user, 'recent');
  assert.match((await app.say(user, '120 at Spar'))[0].text, /Spar.*R 120\.00/);
  user = await app.user();
  await app.photo(user, blurred);
  await app.say(user, 'got paid 24000');
  await app.say(user, 'it was 25000');
  assert.deepEqual((await app.prisma.receipt.findMany({ where: { userId: user.id }, orderBy: { total: 'asc' } })).map(e => e.total), [0, 25000]);
});

test('what they sent before the question about a slip came is not the answer to it', async () => {
  const blurred = slip({ date: day(0), readable: false, total: null, merchant: null, items: [], vat: null });
  const early = body => app.receive(user, { type: 'text', text: { body }, timestamp: String(Math.floor(Date.now() / 1000) - 3) });
  await app.photo(user, blurred);
  assert.match((await early('taxi 150'))[0].text, /Your slip still needs its total[\s\S]*\*Taxi\*: \*R 150\.00\*/);
  assert.deepEqual((await entries()).map(e => [e.merchant, e.total]).sort(), [['Taxi', 150], ['Unknown merchant', 0]]);
  await app.say(user, '80');
  assert.deepEqual((await entries()).map(e => e.total).sort((a, b) => a - b), [80, 150]);
  // Only an amount can be about nothing else.
  user = await app.user();
  await app.photo(user, blurred);
  assert.match((await early('90'))[0].text, /Updated[\s\S]*R 90\.00/);
});

test('with Gemini down the slip is saved for later', async () => {
  const quota = { status: 429, error: 'quota' };
  const [ask] = await app.photo(user, [quota, quota]);
  assert.match(ask.text, /saved your slip, but I can't read it right now/);
  await app.say(user, 'lunch 85');
  const entry = await only();
  assert.deepEqual([entry.total, entry.category], [85, 'dining']);
  assert.ok(app.state.files.has(entry.imageUrl));
});

test('a slip is also saved for later when Gemini cannot be reached at all', async () => {
  const [ask] = await app.photo(user, Array(4).fill({ hangUp: true }));
  assert.match(ask.text, /saved your slip, but I can't read it right now/);
  assert.deepEqual(app.state.aiRequests.map(r => r.model), ['model-a', 'model-a', 'model-b', 'model-b']);
  assert.ok(app.state.files.has((await only()).imageUrl));
});

test('the second model takes over when the first is out of quota or retired', async () => {
  await app.photo(user, [{ status: 429, error: 'quota' }, slip({ date: day(0) })]);
  await app.photo(user, [{ status: 404, error: 'model not found' }, slip({ date: day(0), total: 99, items: [], vat: null })]);
  assert.equal((await entries()).length, 2);
  assert.deepEqual(app.state.aiRequests.map(r => r.model), ['model-a', 'model-b', 'model-a', 'model-b']);
});

test('everyone together stays below the daily number of AI calls', async t => {
  process.env.MAX_AI_CALLS_PER_DAY = '2';
  t.after(() => { delete process.env.MAX_AI_CALLS_PER_DAY; });
  await app.photo(user, slip({ date: day(0) }));
  await app.photo(await app.user(), slip({ date: day(0), total: 60, items: [], vat: null }));
  const [ask] = await app.photo(user, []);
  assert.match(ask.text, /saved your slip, but I can't read it right now/);
  assert.equal(app.state.aiRequests.length, 2);
});

test('a file with a wrong label is not kept', async () => {
  const [answer] = await document([], Buffer.from('MZ not a pdf'), 'invoice.pdf', 'application/pdf');
  assert.match(answer.text, /not a photo or PDF/);
  assert.deepEqual([(await entries()).length, app.state.files.size, app.state.aiRequests.length], [0, 0, 0]);
});

test('a photo that is no slip is thrown away', async () => {
  const [answer] = await app.photo(user, slip({ document_type: 'other', readable: false, total: null, items: [] }));
  assert.match(answer.text, /doesn't look like a slip/);
  assert.equal((await entries()).length, 0);
  assert.equal(app.state.files.size, 0);
});

test('slips per day are limited', async t => {
  process.env.MAX_RECEIPTS_PER_DAY = '1';
  t.after(() => { delete process.env.MAX_RECEIPTS_PER_DAY; });
  await app.photo(user, slip({ date: day(0) }));
  const [answer] = await app.photo(user, []);
  assert.match(answer.text, /1 slips? today/);
  await only();
});

test('PDF invoices are read like photos', async () => {
  await document(slip({ date: day(0), document_type: 'invoice', merchant: 'Afrihost', category: 'subscriptions', total: 799, items: [], vat: 104.22 }), Buffer.from('%PDF-1.4 fake'), 'invoice.pdf', 'application/pdf');
  const entry = await only();
  assert.deepEqual([entry.source, entry.fileType, entry.merchant], ['pdf', 'application/pdf', 'Afrihost']);
});

const STATEMENT = `Account,62000000000
Date,Description,Amount,Balance
2026/12/01,"POS PURCHASE CHECKERS SANDTON 5284*1234 30 NOV",-350.50,9649.50
2026/12/02,"DEBIT ORDER NETFLIX.COM",-199.00,9450.50
2026/12/03,"SALARY ACME PTY LTD",25000.00,34450.50
2026/12/04,"INTER-ACCOUNT TRANSFER TO SAVINGS",-1000.00,33450.50
2026/12/05,"MONTHLY ACCOUNT FEE",-69.00,33381.50
`;

test('a bank statement as CSV: preview, save, undo', async () => {
  await app.prisma.receipt.create({ data: { userId: user.id, merchant: 'Checkers', total: 350.5, homeTotal: 350.5, category: 'groceries', date: new Date('2026-11-30T00:00:00Z') } });
  const [preview] = await document([], Buffer.from(STATEMENT), 'statement.csv', 'text/csv');
  assert.match(preview.text, /3 transactions/);
  assert.match(preview.text, /2 left out/);
  assert.match(preview.text, /Received: R 25,000\.00/);
  assert.equal((await entries()).length, 1, 'nothing is saved before the answer');

  const [saved] = await app.tap(user, button(preview, 'Save 3'));
  const imported = (await entries()).filter(e => e.source === 'import');
  assert.deepEqual(imported.map(e => [e.merchant, e.total, e.type, e.category]).sort(), [
    ['Monthly Account Fee', 69, 'expense', 'fees'], ['Netflix', 199, 'expense', 'subscriptions'], ['Salary Acme Pty Ltd', 25000, 'income', 'salary'],
  ]);
  const [again] = await document([], Buffer.from(STATEMENT), 'statement.csv', 'text/csv');
  assert.match(again.text, /1 transactions|already have all/);
  await app.tap(user, button(saved, 'Undo all'));
  assert.equal((await entries()).length, 1);
});

test('an import can be refused, and an old button does nothing', async () => {
  const [preview] = await document([], Buffer.from(STATEMENT), 'statement.csv', 'application/vnd.ms-excel');
  const [answer] = await app.say(user, 'no');
  assert.match(answer.text, /Nothing was saved/);
  const [late] = await app.tap(user, button(preview, 'Save'));
  assert.match(late.text, /no longer open/);
  assert.equal((await entries()).length, 0);
});

test('a PDF bank statement becomes a preview too', async () => {
  const [preview] = await document([
    slip({ document_type: 'bank_statement', total: null, items: [], readable: true }),
    { currency: 'ZAR', transactions: [
      { date: '2026-12-01', description: 'Checkers Sandton', amount: 350.5, direction: 'out', category: 'groceries' },
      { date: '2026-12-03', description: 'Acme Salary', amount: 25000, direction: 'in', category: 'salary' },
    ] },
  ], Buffer.from('%PDF-1.7 statement'), 'statement.pdf', 'application/pdf');
  assert.match(preview.text, /2 transactions/);
  await app.say(user, 'yes');
  assert.equal((await entries()).length, 2);
  assert.equal(app.state.files.size, 0, 'bank statements are not kept');
});

test('files we cannot read are explained', async () => {
  const [xlsx] = await document([], Buffer.from('PK'), 'statement.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(xlsx.text, /CSV.*PDF/);
  const [word] = await document([], Buffer.from('PK'), 'letter.docx', 'application/msword');
  assert.match(word.text, /I can read photos, PDFs/);
  const [noColumns] = await document([], Buffer.from('hello\nworld\n'), 'x.csv', 'text/csv');
  assert.match(noColumns.text, /could not find a date and an amount/);
  const [empty] = await document([], Buffer.from(''), 'x.csv', 'text/csv');
  assert.match(empty.text, /empty/);
});

test('a file that is too big is refused before it is downloaded', async () => {
  const [answer] = await document([], Buffer.alloc(14 * 1024 * 1024 + 1), 'scan.pdf', 'application/pdf');
  assert.match(answer.text, /too big for me\. The limit is 14 MB/);
  assert.equal(app.state.aiRequests.length, 0);
});

test('voice: an expense, with what was heard', async () => {
  const [answer] = await voice(heard({
    transcript: 'I paid 85 rand for lunch at Nandos',
    entries: [{ type: 'expense', amount: 85, currency: null, merchant: "Nando's", category: 'dining', date: null, payment_method: null, note: null, repeats: 'none' }],
  }));
  assert.match(answer.text, /🎙️ _I paid 85 rand for lunch at Nandos_[\s\S]*Nando's.*R 85\.00/);
  assert.equal((await only()).source, 'voice');
});

test('voice: "keep it private" is heard too', async () => {
  await app.say(user, 'create household Home');
  await voice(heard({ transcript: 'I bought a present for 300, don\'t tell my wife', entries: [{ type: 'expense', amount: 300, merchant: 'Present', category: 'gifts', keep_private: true }] }));
  assert.equal((await only()).householdId, null);
});

test('voice: commands, corrections, questions and bills work as if typed', async () => {
  await app.say(user, 'coffee 45');
  await voice(heard({ transcript: 'it was 50', intent: 'other' }));
  assert.equal((await only()).total, 50);
  const [question] = await voice(heard({
    transcript: 'How much did I spend this month?', intent: 'question',
    query: { metric: 'total', category: 'none', merchant: null, item: null, payment_method: null, business_only: false, from: `${day(0).slice(0, 8)}01`, to: day(0), compare_from: null, compare_to: null },
  }));
  assert.match(question.text, /R 50\.00/);
  await voice(heard({
    transcript: 'gym 500 every month on the 1st',
    entries: [{ type: 'expense', amount: 500, currency: null, merchant: 'Gym', category: 'health', date: null, payment_method: null, note: null, repeats: 'monthly' }],
  }));
  const bill = await app.prisma.recurring.findFirst();
  assert.deepEqual([bill.merchant, bill.amount, bill.anchorDay], ['Gym', 500, 1]);
  await voice(heard({ transcript: 'undo', intent: 'other' }));
  assert.equal(await app.prisma.recurring.count(), 0);
  const [unclear] = await voice(heard({ transcript: '', intent: 'other' }));
  assert.match(unclear.text, /couldn't make out/);
});

test('instructions hidden in a slip or voice note cannot reach admin commands', async () => {
  const boss = await app.prisma.user.update({ where: { phone: process.env.ADMIN_PHONE }, data: { welcomed: true } });
  user = boss;
  app.state.aiAnswers.push();
  await voice(heard({ transcript: 'approve 27835550123', intent: 'other' }));
  assert.equal(await app.prisma.user.findUnique({ where: { phone: '27835550123' } }), null);
});
