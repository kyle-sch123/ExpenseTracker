// What others pay back: an employer, a client, the medical aid, or friends a bill was split with.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { startApp } from './helpers/app.js';
import { pdfTexts } from './helpers/pdf.js';

const app = await startApp();

let user;
beforeEach(async () => { await app.reset(); user = await app.user(); });
after(() => app.stop());

const day = offset => new Date(Date.now() + 2 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const month = day(0).slice(0, 7);
const call = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status < 300, `${method} ${path} answered ${status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
};
const refused = async (method, path, body, who = user) => {
  const { status, data } = await app.api(who, method, path, body);
  assert.ok(status >= 400 && status < 500, `${method} ${path} answered ${status}: ${JSON.stringify(data).slice(0, 200)}`);
  return data.error;
};
const add = async (fields = {}, who = user) => (await call('POST', '/receipts', { merchant: 'Spar', amount: 1000, ...fields }, who)).entry;
const claim = async (entry, person, amount) => (await call('POST', `/receipts/${entry.id}/claim`, { person, amount })).entry;
const spent = async (view = 'all', who = user) => (await call('GET', `/overview?view=${view}`, undefined, who)).totals;
const partner = async () => {
  const other = await app.user({ name: 'Thandi Nkosi' });
  const { household } = await call('POST', '/household', { name: 'Home' });
  await call('POST', '/household/join', { code: household.inviteCode }, other);
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  return app.prisma.user.findUnique({ where: { id: other.id } });
};
const download = async body => {
  const { url } = await call('POST', '/exports', body);
  const res = await fetch(app.base + url);
  assert.equal(res.status, 200);
  return { name: res.headers.get('content-disposition'), buffer: Buffer.from(await res.arrayBuffer()) };
};

test('what someone else pays back is not spending, anywhere', async () => {
  await call('PUT', '/budgets', { category: 'travel', amount: 500 });
  const flight = await add({ merchant: 'FlySafair', category: 'travel', amount: 1200 });
  await add({ amount: 300 });
  const claimed = await claim(flight, 'acme');
  assert.deepEqual(claimed.debts.map(({ id, ...d }) => d), [{ person: 'Acme', amount: 1200, settled: false, isClaim: true }]);
  assert.deepEqual([claimed.homeTotal, claimed.getBack], [1200, 1200]);

  const { totals, byCategory, byMerchant, days, trend, budgets } = await call('GET', '/overview');
  assert.deepEqual([totals.spent, totals.getBack, totals.count], [300, 1200, 2]);
  assert.deepEqual(byCategory.map(c => [c.key, c.total]), [['groceries', 300], ['travel', 0]]);
  assert.deepEqual([byMerchant[0].total, days[day(0)], trend.at(-1).spent, budgets[0].spent], [300, 300, 300, 0]);
  assert.equal((await call('GET', '/calendar')).days[day(0)], 300);
  const list = await call('GET', '/receipts?sort=highest');
  assert.deepEqual([list.spent, list.getBack, list.entries[0].getBack, list.entries[0].debts[0].person], [300, 1200, 1200, 'Acme']);

  const { people } = await call('GET', '/debts');
  assert.deepEqual(people.map(p => [p.person, p.amount, p.claims, p.entries[0].isClaim, p.entries[0].receiptId]), [['Acme', 1200, 1, true, flight.id]]);
  // Once it is paid back it stays somebody else's expense.
  await call('POST', '/debts/settle', { person: 'Acme' });
  assert.deepEqual([(await spent()).spent, (await call('GET', '/debts')).people.length], [300, 0]);
});

test('a part can be claimed, changed and taken back', async () => {
  const doctor = await add({ merchant: 'Dr Naidoo', category: 'health' });
  await claim(doctor, 'Discovery', 800);
  assert.equal((await spent()).spent, 200);
  await claim(doctor, 'Discovery', 650); // they pay less than expected
  assert.deepEqual([(await spent()).spent, (await call('GET', '/debts')).people[0].amount], [350, 650]);

  assert.match(await refused('POST', `/receipts/${doctor.id}/claim`, { person: 'Discovery', amount: 1200 }), /more than the R 1,000\.00/);
  assert.match(await refused('POST', `/receipts/${doctor.id}/claim`, { person: 'Discovery', amount: -5 }), /how much/);
  assert.match(await refused('POST', `/receipts/${doctor.id}/claim`, { person: ' ' }), /Who pays it back/);
  assert.equal((await spent()).spent, 350, 'a refused claim changes nothing');

  const { entry } = await call('DELETE', `/receipts/${doctor.id}/claim`);
  assert.deepEqual([entry.getBack, entry.debts, (await spent()).spent], [0, [], 1000]);
  await refused('DELETE', `/receipts/${doctor.id}/claim`);

  const salary = await add({ type: 'income', merchant: 'Acme', amount: 5000 });
  assert.match(await refused('POST', `/receipts/${salary.id}/claim`, { person: 'Acme' }), /cost you money/);
  const other = await app.user({ name: 'Other' });
  await refused('POST', `/receipts/${doctor.id}/claim`, { person: 'Me' }, other);
});

test('an expense can be claimed as it is added, also in another currency', async () => {
  const hotel = await add({ merchant: 'Hotel', amount: 100, currency: 'USD', claimFrom: 'Acme', claimAmount: 1500 }); // R 1 800
  assert.deepEqual([hotel.homeTotal, hotel.getBack, (await spent()).spent], [1800, 1500, 300]);
  assert.match(await refused('POST', '/receipts', { merchant: 'Taxi', amount: 90, claimFrom: 'Acme', claimAmount: 100 }), /more than/);
  await add({ merchant: 'Taxi', amount: 90, claimFrom: 'Acme' });
  assert.deepEqual([(await spent()).spent, (await call('GET', '/debts')).people[0].amount], [300, 1590]);
});

test('a share of friends is theirs, a share of a housemate stays in the family', async () => {
  const thandi = await partner();
  await call('PUT', '/budgets', { category: 'dining', amount: 2000, shared: true });
  await call('PUT', '/budgets', { category: 'groceries', amount: 2000, shared: true });
  const dinner = await add({ merchant: "Nando's", category: 'dining', amount: 800 });
  await call('POST', `/receipts/${dinner.id}/split`, { people: ['Pete', 'Zanele', 'Lerato'] });
  const food = await add({ category: 'groceries', amount: 600 });
  await call('POST', `/receipts/${food.id}/split`, { people: ['thandi'] });

  assert.deepEqual([(await spent('me')).spent, (await spent('me')).getBack], [500, 900]);
  assert.deepEqual([(await spent('all')).spent, (await spent('all')).getBack], [800, 600]);
  assert.equal((await spent('all', thandi)).spent, 800, 'the same for everyone in the household');
  const { budgets } = await call('GET', '/budgets');
  assert.deepEqual(Object.fromEntries(budgets.map(b => [b.category, b.spent])), { dining: 200, groceries: 600 });
  const { byMember } = await call('GET', '/overview');
  assert.deepEqual(byMember.map(m => [m.label, m.total]), [['Sam', 800]]);
  assert.equal((await call('GET', `/receipts?member=${user.id}`)).spent, 500, 'what one person really spent');

  // They see that something comes back, but not from whom.
  const { entries } = await call('GET', '/receipts', undefined, thandi);
  assert.deepEqual(entries.map(e => [e.merchant, e.getBack, 'debts' in e]).sort(), [["Nando's", 600, false], ['Spar', 0, false]]);
  const csv = (await call('POST', '/exports', { format: 'csv', month }, thandi)).url;
  assert.doesNotMatch(await (await fetch(app.base + csv)).text(), /Pete|Lerato/);

  // Kept to yourself, it is no longer the household's.
  await call('PATCH', `/receipts/${food.id}`, { isPrivate: true });
  assert.deepEqual([(await spent('all')).spent, (await spent('me')).spent], [500, 500]);
  await call('PATCH', `/receipts/${food.id}`, { isPrivate: false });
  await call('POST', '/household/leave');
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  assert.equal((await spent()).spent, 500, 'after leaving, a former housemate owes like anyone else');
});

test('what a housemate noted is there for both of them, and paying it back is no new spending', async () => {
  const thandi = await partner();
  const { deliverNotices } = await import('../src/services/notifications.js');
  const at10 = new Date(new Date().setUTCHours(8, 0, 0, 0));
  const notices = async () => {
    await app.prisma.user.update({ where: { id: user.id }, data: { lastInboundAt: at10 } });
    const before = app.state.sent.length;
    await deliverNotices(await app.prisma.user.findUnique({ where: { id: user.id } }), { now: at10 });
    return app.state.sent.slice(before);
  };
  await call('POST', '/accounts', { name: 'FNB', balance: 1000 }, thandi);
  await app.talk(user, [['dinner 600'], ['split with thandi']]);
  await app.talk(user, [['private gift 100'], ['split with Thandi', 'Thandi owes you *R 50.00*']]);
  await app.talk(user, [['laptop 900'], ['claim from Thandi']]); // no longer spent by anyone, so it counts once Thandi pays

  // Only what they can see, and nobody else in the house sees it as theirs.
  await app.talk(thandi, [['owed', 'You owe *Sam* R 300.00 (Dinner)', '*paid Sam*']]);
  assert.deepEqual((await call('GET', '/debts', undefined, thandi)).atHome.map(p => [p.person, p.amount, p.entries.map(e => e.note)]), [['Sam', 300, ['Dinner']]]);
  assert.deepEqual((await call('GET', '/debts')).atHome, []);

  await app.talk(thandi, [
    ['paid Sam 200', '*R 200.00* paid back to Sam', 'no new spending, because Dinner counted already', 'ask Sam to tick it off', 'R 800.00'],
    ['paid sam 200', 'You told me that already'],
    ['undo', 'Open again with Sam'], ['balance', 'R 1,000.00'],
    ['paid Sam 350', '*R 300.00* paid back to Sam', '*R 50.00 more* than was open', 'R 650.00'],
  ]);
  assert.equal((await spent('all', thandi)).spent, 600);
  const [question, ...more] = await notices();
  assert.deepEqual([question.text, more], ['🤝 *Thandi Nkosi* says they paid you back *R 300.00*. Did you get it?', []], 'what was taken back is not asked');
  const yes = question.buttons.find(b => b.title.includes('Yes')).id;
  assert.match((await app.tap(user, yes))[0].text, /Noted R 300\.00\. Still open with Thandi: R 950\.00/);
  await app.talk(user, [['settle Thandi', 'All settled']]);
  assert.match((await app.tap(user, yes))[0].text, /not open any more/);
  await app.talk(thandi, [['owed', 'Nobody owes anybody'], ['paid Sam 70', '🔁 *R 70.00* to Sam. It stays in your household']]);

  // For what is open, or for something else.
  await app.talk(user, [['rent 9000 split with Thandi', 'R 4,500.00']]);
  await app.talk(thandi, [
    ['paid Sam 1000 for the rent', '*R 1,000.00* paid back to Sam'], ['undo'], ['paid Sam 4500 for the house', '*R 4,500.00* paid back to Sam'],
    ['paid Sam 80 for a haircut', '✅ *Sam*: *R 80.00*'],
  ]);
  await app.talk(user, [['Thandi paid 4500 for rent', 'All settled']]);
  await app.prisma.notice.deleteMany();

  // The same from the dashboard. Ticked off before it could be asked, there is nothing to ask.
  await app.talk(user, [['groceries 500'], ['split with Thandi']]);
  const { userId } = (await call('GET', '/debts', undefined, thandi)).atHome[0];
  assert.deepEqual([await call('POST', '/debts/repaid', { userId }, thandi), await call('POST', '/debts/repaid', { userId }, thandi)].map(r => [r.person, r.paid, r.state, r.transfer?.amount]),
    [['Sam', 250, 'asked', 250], ['Sam', 250, 'known', undefined]]);
  const answers = await app.say(user, 'Thandi paid');
  assert.match(answers[0].text, /All settled/);
  assert.deepEqual([answers.length, await notices()], [1, []]);
  assert.match(await refused('POST', '/debts/repaid', { userId }, thandi), /nothing open/);
});

test('two housemates with the same first name are told apart', async () => {
  await partner();
  const join = name => app.user({ name, householdId: user.householdId });
  const [jones, smith] = [await join('Kim Jones'), await join('Kim Smith')];
  const dinner = await add();
  await call('POST', `/receipts/${dinner.id}/split`, { people: ['Kim', 'Kim S', 'Kimberley'] });
  const owed = async who => (await call('GET', '/debts', undefined, who)).atHome.map(p => p.amount);
  assert.deepEqual([await owed(jones), await owed(smith)], [[], [250]]);
});

test('money that came in is not split', async () => {
  await app.talk(user, [['Pete paid me 200'], ['split it with Thandi', 'is money that came in', '*i owe Thandi R100*'], ['owed', 'Nobody owes anybody']]);
  const [entry] = await app.prisma.receipt.findMany();
  assert.match(await refused('POST', `/receipts/${entry.id}/split`, { people: ['Thandi'] }), /money that came in/);
  assert.equal(await app.prisma.debt.count(), 0);
});

test('a refund that is shared goes the other way', async () => {
  await app.talk(user, [
    ['refund 100 at spar'], ['split with Alex', 'you owe Alex *R 50.00*.'], ['it was 80', 'You owe Alex *R 40.00* now'],
    ['split with Alex and Kim', 'you owe Alex and Kim *R 26.67* each'], ['owed', 'You owe *Alex* R 26.67'],
  ]);
});

test('a claim follows what happens to the expense', async () => {
  const entry = await add({ claimFrom: 'Acme' });
  const { shares } = await call('PATCH', `/receipts/${entry.id}`, { total: 1500 });
  assert.deepEqual([shares, (await spent()).spent], [[{ person: 'Acme', amount: 1500 }], 0], 'all of it stays all of it');
  await call('POST', `/receipts/${entry.id}/claim`, { person: 'Acme', amount: 1000 });
  assert.equal((await call('PATCH', `/receipts/${entry.id}`, { total: 2000 })).shares, undefined, 'and a part of it stays that part');
  assert.equal((await spent()).spent, 1000);
  await call('PATCH', `/receipts/${entry.id}`, { type: 'income' });
  assert.deepEqual([(await spent()).spent, (await spent()).income], [0, 2000], 'money in is counted in full');
  await call('PATCH', `/receipts/${entry.id}`, { type: 'expense', category: 'travel' });
  assert.equal((await spent()).spent, 1000);

  // Split what is left of it, then divide the slip over two categories.
  await call('POST', `/receipts/${entry.id}/split`, { people: ['Pete'] });
  assert.deepEqual([(await spent()).spent, (await spent()).getBack], [500, 1500]);
  const { parts } = await call('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 500, category: 'gifts' }] });
  assert.deepEqual([parts[0].getBack, (await spent()).spent], [375, 500]);
  assert.deepEqual((await call('GET', '/overview')).byCategory.map(c => [c.key, c.total]), [['travel', 375], ['gifts', 125]]);
  const { entry: whole } = await call('DELETE', `/receipts/${entry.id}/parts`);
  const { debts } = await call('GET', `/receipts/${whole.id}`);
  assert.deepEqual(debts.map(d => [d.person, d.amount, d.isClaim]).sort(), [['Acme', 1000, true], ['Pete', 500, false]]);
  assert.equal((await spent()).spent, 500);

  // One of them taken off the list: that part is their own cost again.
  await call('DELETE', `/debts/${debts.find(d => d.person === 'Pete').id}`);
  assert.equal((await spent()).spent, 1000);
  await call('DELETE', `/receipts/${whole.id}`);
  assert.deepEqual([(await call('GET', '/debts')).people, (await spent()).spent], [[], 0]);
});

test('a corrected amount: a claim for a part of it stays, and a split follows what is left', async () => {
  const change = async (entry, patch) => (await call('PATCH', `/receipts/${entry.id}`, patch)).shares;
  const debts = async entry => Object.fromEntries((await call('GET', `/receipts/${entry.id}`)).debts.map(d => [d.person, d.amount]));
  const dinner = await add({ amount: 200, claimFrom: 'Acme', claimAmount: 50 });
  await call('POST', `/receipts/${dinner.id}/split`, { people: ['Pete'] });
  assert.deepEqual(await change(dinner, { total: 300 }), [{ person: 'Pete', amount: 125 }]);
  assert.deepEqual([await debts(dinner), (await spent()).spent], [{ Acme: 50, Pete: 125 }, 125]);
  assert.deepEqual(await change(dinner, { total: 40 }), [{ person: 'Acme', amount: 40 }], 'never more than it cost');
  assert.deepEqual([await debts(dinner), (await spent()).spent], [{ Acme: 40 }, 0]);

  // The split came first, so the claim takes what is left of it.
  const hotel = await add({ amount: 300 });
  await call('POST', `/receipts/${hotel.id}/split`, { people: ['Pete', 'Zanele'] });
  await claim(hotel, 'Acme', 60);
  assert.deepEqual(await change(hotel, { total: 120 }), [{ person: 'Pete', amount: 40 }, { person: 'Zanele', amount: 40 }, { person: 'Acme', amount: 40 }]);
  assert.deepEqual(await change(hotel, { total: 240 }), [{ person: 'Pete', amount: 80 }, { person: 'Zanele', amount: 80 }, { person: 'Acme', amount: 80 }], 'all of it stays all of it');

  // A third is a third, however small it was before.
  const pizza = await add({ amount: 10 });
  await call('POST', `/receipts/${pizza.id}/split`, { people: ['Pete', 'Zanele'] });
  assert.deepEqual(await change(pizza, { total: 1000 }), [{ person: 'Pete', amount: 333.33 }, { person: 'Zanele', amount: 333.33 }]);

  // "It was in dollars" goes for the part as well.
  const taxi = await add({ amount: 100, claimFrom: 'Acme', claimAmount: 25 });
  assert.deepEqual(await change(taxi, { currency: 'USD' }), [{ person: 'Acme', amount: 450 }]);
  assert.deepEqual(await change(taxi, { merchant: 'Taxi to the airport' }), undefined);
});

test('a household report has the totals of the dashboard, and a tax report only their own', async () => {
  const thandi = await partner();
  const dinner = await add({ merchant: 'Spur', category: 'dining', amount: 400, taxCategory: 'medical' });
  await call('POST', `/receipts/${dinner.id}/split`, { people: ['Thandi', 'Pete'], ways: 4 });
  await add({ merchant: 'Checkers', amount: 600 }, thandi);
  const read = async (body, who) => {
    const { url } = await call('POST', '/exports', body, who);
    return Buffer.from(await (await fetch(app.base + url)).arrayBuffer());
  };
  const facts = async (body, who = user) => {
    const texts = pdfTexts(await read({ format: 'pdf', month, ...body }, who));
    return Object.fromEntries(['Spent', 'Paid back by others'].map(label => [label, texts[texts.indexOf(label) + 1]]).filter(([label]) => texts.includes(label)));
  };
  assert.deepEqual([(await spent('all')).spent, (await spent('me')).spent], [900, 200]);
  assert.deepEqual(await facts(), { Spent: 'R 900.00', 'Paid back by others': 'R 100.00' });
  assert.deepEqual(await facts({}, thandi), { Spent: 'R 900.00', 'Paid back by others': 'R 100.00' });
  assert.deepEqual(await facts({ view: 'me' }), { Spent: 'R 200.00', 'Paid back by others': 'R 200.00' });
  const texts = pdfTexts(await read({ format: 'pdf', month }, user));
  assert.ok(texts.some(t => t.startsWith('Sam and Thandi Nkosi')) && texts.includes('Checkers (Thandi)'), 'whose expenses these are');

  // Who pays back what: Thandi's share is still spent by the household.
  assert.match((await read({ format: 'csv', month }, user)).toString(), /Spur.*,Pete,100(\.00)?\r?\n/);
  assert.match((await read({ format: 'csv', month, view: 'me' }, user)).toString(), /Spur.*"Thandi, Pete",200(\.00)?\r?\n/);
  assert.doesNotMatch((await read({ format: 'csv', month }, thandi)).toString(), /Pete/);
  assert.match((await read({ format: 'csv', month, tax: true }, user)).toString(), /Spur.*"Thandi, Pete",200(\.00)?\r?\n/);
  const sheets = unzipSync(new Uint8Array(await read({ format: 'xlsx', month }, user)));
  const xml = Object.entries(sheets).filter(([name]) => /sheet\d+\.xml$/.test(name)).map(([, data]) => Buffer.from(data).toString());
  assert.match(xml[1], />900</, 'their own cost, by category');
  assert.match(xml.at(-1), />200</, 'for tax, also what a housemate pays back is not their cost');
});

test('an amount in another currency is there in full, in every report', async () => {
  await add({ merchant: 'Hotel Adlon', category: 'travel', amount: 12345.67, currency: 'EUR', claimFrom: 'Acme' });
  await add({ merchant: 'Freelance', type: 'income', category: 'freelance', amount: 98765.43, currency: 'USD' });
  for (const body of [{ month }, { owedBy: 'Acme' }]) {
    const texts = pdfTexts((await download({ format: 'pdf', ...body })).buffer);
    assert.ok(texts.some(t => t.includes('(€12,345.67)')), JSON.stringify(texts));
    assert.ok(!texts.some(t => t.endsWith('…')), JSON.stringify(texts));
    if (body.month) assert.ok(texts.some(t => t.includes('($98,765.43)')));
  }
});

test('a settled claim survives dividing, joining and a corrected amount', async () => {
  const entry = await add({ claimFrom: 'Acme', claimAmount: 600 });
  await call('POST', '/debts/settle', { person: 'Acme' });
  await call('POST', `/receipts/${entry.id}/parts`, { parts: [{ amount: 250, category: 'gifts' }] });
  assert.deepEqual((await call('GET', '/overview')).byCategory.map(c => [c.key, c.total]), [['groceries', 300], ['gifts', 100]]);
  await call('DELETE', `/receipts/${entry.id}/parts`);
  await call('PATCH', `/receipts/${entry.id}`, { total: 500 }); // they paid back more than it turned out to cost
  const { debts, getBack } = await call('GET', `/receipts/${entry.id}`);
  assert.deepEqual([debts.map(d => [d.amount, d.settled]), getBack, (await spent()).spent], [[[600, true]], 500, 0]);
  assert.match(await refused('POST', `/receipts/${entry.id}/split`, { people: ['Pete'] }), /already pays back all/);
});

test('a claim that is paid in parts says what is left, everywhere', async () => {
  const entry = await add({ merchant: 'Dr Visit', category: 'health', amount: 800, claimFrom: 'Discovery' });
  const part = await call('POST', '/debts/settle', { person: 'discovery', amount: 600 });
  assert.deepEqual(part, { person: 'Discovery', settled: 600, left: 200, over: 0 });
  const [person] = (await call('GET', '/debts')).people;
  assert.deepEqual([person.amount, person.claims, person.entries.map(e => e.amount)], [200, 1, [200]]);
  assert.deepEqual([(await spent()).spent, (await call('GET', `/receipts/${entry.id}`)).getBack], [0, 800]);
  const csv = (await download({ format: 'csv', owedBy: 'Discovery', from: day(-30), to: day(0) })).buffer.toString();
  assert.match(csv, /Dr Visit.*,200(\.00)?\r?\n/);

  // A corrected amount: what they paid already stays paid.
  await call('PATCH', `/receipts/${entry.id}`, { total: 1000 });
  assert.equal((await call('GET', '/debts')).people[0].amount, 400);
  await call('PATCH', `/receipts/${entry.id}`, { total: 500 });
  assert.deepEqual((await call('GET', '/debts')).people, []);
  await call('DELETE', `/receipts/${entry.id}`);
  assert.deepEqual((await call('GET', '/debts')).people, [], 'and nobody owes them anything for it');
});

test('a part payment settles the oldest first', async () => {
  for (const amount of [100, 200, 300]) await add({ amount, claimFrom: 'Acme' });
  assert.equal((await call('POST', '/debts/settle', { person: 'Acme', amount: 150 })).left, 450);
  assert.deepEqual((await call('GET', '/debts')).people[0].entries.map(e => e.amount), [300, 150]);
  assert.equal((await call('POST', '/debts/settle', { person: 'Acme', amount: 500 })).over, 50);
  assert.deepEqual([(await call('GET', '/debts')).people, (await spent()).spent], [[], 0]);
});

test('after a correction and "undo", everybody owes to the cent what they owed before', async () => {
  const lines = async () => (await call('GET', '/debts')).people.flatMap(p => p.entries.map(e => `${p.person} ${e.amount}`)).sort();
  for (const [before, corrections] of [
    // The part they claim fits the new amount exactly, so nothing changes for it.
    [[['taxi 200'], ['claim 50 from Acme']], ['it was 50', 'it was 20', 'it was 500']],
    [[['dinner 300'], ['claim 20 from Acme'], ['split with Pete, Zan and Al']], ['change dinner to 20', 'change dinner to 10', 'change dinner to 1000', 'change dinner to 300 USD', 'change dinner to refund']],
    [[['lunch 100 split with Pete and Zan'], ['Pete paid 20']], ['change lunch to 40', 'change lunch to 10', 'change lunch to 700']],
    // Pete paid all of his share.
    [[['snacks 300 split with Pete and Zan'], ['Pete paid 100']], ['change snacks to 600', 'change snacks to 90', 'change snacks to 300.10']],
  ]) {
    await app.talk(user, before);
    const [was, cost] = [await lines(), (await spent()).spent];
    for (const text of corrections) {
      await app.talk(user, [[text], ['undo', /Changed back|back as it was/]]);
      assert.deepEqual([await lines(), (await spent()).spent], [was, cost], `after "${text}" and undo`);
    }
    await app.prisma.receipt.deleteMany();
  }
});

test('who paid their share pays the rest once it turns out to be more', async () => {
  await app.talk(user, [
    ['dinner 300 split with Pete and Zanele', 'each owe you *R 100.00*'], ['Pete paid 100', 'All settled'],
    ['change dinner to 300.10', /^((?!Pete).)*$/s], // nobody is asked for three cents
    ['change dinner to 600', 'Pete owes you *R 100.00* and Zanele *R 200.00* now'], ['total', 'R 200.00'],
    ['change dinner to 300', 'Zanele owes you *R 100.00* now'], ['owed', /^((?!Pete).)*$/s], ['total', 'R 100.00'],
    ['Zanele paid', 'All settled'], ['change dinner to 330', 'Pete and Zanele each owe you *R 10.00* now'], ['change dinner to 150'], ['owed', 'Nobody owes anybody'],
  ]);
  await app.talk(user, [['hotel 900'], ['claim from Acme'], ['Acme paid', 'All settled'], ['change hotel to 1000', 'Acme owes you *R 100.00* now']]);
});

test('nobody pays back what turned out to be a refund', async () => {
  const entry = await add({ merchant: 'FlySafair', category: 'travel', amount: 3000, claimFrom: 'Acme' });
  await call('PATCH', `/receipts/${entry.id}`, { total: -3000 });
  assert.deepEqual([(await call('GET', '/debts')).people, (await spent()).spent], [[], -3000]);
  assert.deepEqual((await call('GET', '/receipts?owedBy=any')).entries, []);
});

test('what a business spent is one figure, whoever pays it back', async () => {
  await add({ merchant: 'Lunch with a client', category: 'eating-out', amount: 1150, tax: 150, isBusiness: true, claimFrom: 'Acme' });
  await add({ merchant: 'Paper', category: 'shopping', amount: 230, tax: 30, isBusiness: true });
  const [{ totals }, { business }] = [await call('GET', '/overview'), await call('GET', '/tax')];
  assert.deepEqual([totals.business, totals.businessVat], [1380, 180]);
  assert.deepEqual([business.total, business.vat, business.paidBack], [1380, 180, 1150]);
  assert.equal(totals.spent, 230, 'it does not count as their own spending');
});

test('tax: only what the medical aid leaves counts, a business cost stays whole', async () => {
  await add({ merchant: 'Dr Naidoo', category: 'health', taxCategory: 'medical', claimFrom: 'Discovery', claimAmount: 800 });
  await add({ merchant: 'FlySafair', category: 'travel', amount: 1200, isBusiness: true, claimFrom: 'Acme' });
  const { business, others } = await call('GET', '/tax');
  assert.deepEqual([business.total, business.paidBack], [1200, 1200]);
  assert.deepEqual(others.map(o => [o.key, o.total, o.paidBack]), [['medical', 200, 800]]);
});

test('claims are converted along with the main currency', async () => {
  const entry = await add({ amount: 1800, claimFrom: 'Acme', claimAmount: 900 });
  await call('PATCH', '/me', { currency: 'USD' });
  user = await app.prisma.user.findUnique({ where: { id: user.id } });
  const { homeTotal, getBack, debts } = await call('GET', `/receipts/${entry.id}`);
  assert.deepEqual([homeTotal, getBack, debts[0].amount, (await spent()).spent], [100, 50, 50, 50]);
});

test('everything one person still has to pay back, to look at and to send', async () => {
  await add({ merchant: 'FlySafair', category: 'travel', amount: 1200, claimFrom: 'Acme_1', note: 'Cape Town office', date: day(0) });
  await add({ merchant: 'Uber', category: 'transport', amount: 250, claimFrom: 'Acme_1', claimAmount: 200, date: day(0) });
  await add({ merchant: 'Dinner', amount: 400, claimFrom: 'AcmeX1' }); // _ is not a wildcard
  const paid = await add({ merchant: 'Paid already', amount: 70, claimFrom: 'Pete' });
  await call('POST', '/debts/settle', { person: 'Pete' });
  await add({ merchant: 'Own', amount: 10 });

  const names = async query => (await call('GET', `/receipts?${query}`)).entries.map(e => e.merchant).sort();
  assert.deepEqual(await names('owedBy=acme_1'), ['FlySafair', 'Uber']);
  assert.deepEqual(await names('owedBy=any'), ['Dinner', 'FlySafair', 'Uber']);
  assert.deepEqual(await names('owedBy=Pete'), []);
  assert.ok(paid.id);

  // The file goes to Acme, so it says nothing about anyone else.
  await call('POST', `/receipts/${(await call('GET', '/receipts?search=uber')).entries[0].id}/split`, { people: ['Zanele'] });
  const { name, buffer } = await download({ format: 'csv', owedBy: 'Acme_1', from: day(-30), to: day(0) });
  assert.match(name, /expenses-to-claim-from-acme-1-/);
  const lines = buffer.toString().trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Paid to.*Note.*To pay back \(ZAR\)/);
  assert.match(buffer.toString(), /FlySafair,Travel,Cape Town office,1200(\.00)?,ZAR/);
  assert.match(lines.find(l => l.includes('Uber')), /,200(\.00)?$/);
  assert.doesNotMatch(buffer.toString(), /Zanele|Own/);
  const pdf = await download({ format: 'pdf', owedBy: 'Acme_1', from: day(-30), to: day(0) });
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
  const zip = unzipSync(new Uint8Array((await download({ format: 'xlsx', owedBy: 'Acme_1' })).buffer));
  assert.equal(Object.keys(zip).filter(n => /sheet\d+\.xml$/.test(n)).length, 1, 'one sheet, without tax or trips');

  // A claim can be older than this month, so without a period it is all of it.
  await add({ merchant: 'Hotel', amount: 900, claimFrom: 'Acme_1', date: day(-100) });
  assert.equal((await names('owedBy=Acme_1')).length, 3);
  const whole = await download({ format: 'csv', owedBy: 'Acme_1' });
  assert.match(whole.name, /expenses-to-claim-from-acme-1-all-time\.csv/);
  assert.equal(whole.buffer.toString().trim().split('\r\n').length, 4);
  const { people, names: known } = await call('GET', '/debts');
  assert.equal(people.find(p => p.person === 'Acme_1').entries.find(e => e.amount === 900).date, day(-100), 'the day it was spent');
  assert.deepEqual([...known].sort(), ['AcmeX1', 'Acme_1', 'Pete', 'Zanele'], 'also who paid already');

  // The full export has everything, with who pays back what.
  const all = (await download({ format: 'csv', month })).buffer.toString();
  assert.match(all.split('\r\n')[0], /Paid back by,Paid back \(ZAR\)$/);
  assert.match(all, /Paid already.*Pete \(paid\),70/);
  assert.match(all, /Uber.*"Acme_1, Zanele",225/);
});
