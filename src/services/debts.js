// Who owes whom: from splitting a bill, lending money, or something an employer,
// client or medical aid pays back.

import prisma from '../db.js';
import { todayIn, toYmd } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { inTurn } from '../utils/turns.js';
import { oneLine } from '../utils/text.js';
import { moveThroughMain } from './accounts.js';
import { checkRoom } from './room.js';

const tidyName = name => {
  const clean = oneLine(name, 40);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
};
/** One person, whatever way they are called: "my brother", "Brother". */
export const nameKey = name => tidyName(name).toLowerCase().replace(/^(?:my|the|our)\s+/, '');

/**
 * Positive: they owe the user. Negative: the user owes them.
 * @param {boolean} [debt.moved] - the money itself left or reached the main account, as with a loan
 */
export const addDebt = inTurn(async (user, { person, amount, note, receiptId, moved = false }) => {
  const name = tidyName(person);
  const value = round2(Number(amount));
  if (!name) throw new UserError('Who is this with?');
  if (!Number.isFinite(value) || value === 0) throw new UserError('Please enter an amount.');
  await checkRoom(user, 'debt');
  const debt = await prisma.debt.create({
    data: { userId: user.id, person: name, amount: value, note: oneLine(note, 200) || null, receiptId: receiptId || null },
  });
  return { ...debt, transfer: moved ? await moveThroughMain(user, -value, `${value > 0 ? 'Lent to' : 'Borrowed from'} ${name}`) : null };
});

/** Who the note of such a transfer is about. Null for any other note. */
export const personIn = note => note?.match(/^(?:Lent to|Borrowed from|Paid back) (.+)$/)?.[1] || note?.match(/^(.+) paid back$/)?.[1] || null;

const add = debts => round2(debts.reduce((n, d) => n + d.amount, 0));
export const firstName = name => String(name || '').trim().split(/\s+/)[0].toLowerCase();

/**
 * Tells whether a share is paid back by somebody in the household.
 * @param {{ id: string, name: string|null }[]} [members] - of the household the expense is shared with
 * @param {string} userId - who paid the expense
 */
export function paidAtHome(members, userId) {
  const housemates = new Set((members || []).filter(m => m.id !== userId && m.name).map(m => firstName(m.name)));
  return debt => !debt.isClaim && housemates.has(firstName(debt.person));
}

/**
 * What others pay back, settled or not, is not the owner's spending. The entry
 * itself remembers how much that is, so that sums stay simple. What a housemate
 * pays back is kept apart, because for the household it is still spent.
 * @returns {Promise<Map<string, { paidBack: number, paidBackHome: number }>>} by entry
 */
export async function countShares(receiptIds) {
  const entries = await prisma.receipt.findMany({
    where: { id: { in: receiptIds } },
    select: {
      id: true, type: true, homeTotal: true, userId: true,
      debts: { select: { person: true, amount: true, isClaim: true } },
      household: { select: { members: { select: { id: true, name: true } } } },
    },
  });
  // Never more than the expense itself, also after its amount was corrected.
  const within = (value, most) => (most < 0 ? Math.min(0, Math.max(value, most)) : Math.max(0, Math.min(value, most)));
  const counted = new Map(entries.map(({ id, type, homeTotal, userId, debts, household }) => {
    const isHome = paidAtHome(household?.members, userId);
    const most = type === 'expense' ? homeTotal : 0;
    const paidBack = within(add(debts.filter(d => !isHome(d))), most);
    return [id, { paidBack, paidBackHome: within(add(debts.filter(isHome)), round2(most - paidBack)) }];
  }));
  const rows = [...counted.values()];
  await prisma.$executeRaw`
    UPDATE "Receipt" r SET "paidBack" = n."paidBack", "paidBackHome" = n."paidBackHome"
    FROM unnest(${[...counted.keys()]}::text[], ${rows.map(r => r.paidBack)}::float8[], ${rows.map(r => r.paidBackHome)}::float8[])
      AS n("id", "paidBack", "paidBackHome")
    WHERE r."id" = n."id"`;
  return counted;
}

export const NO_RATE = 'There is no exchange rate for this expense yet, so I cannot work out what they owe. Please try again later.';

/** An expense as it is now, with who pays what of it back. */
async function sharedEntry(user, id) {
  const entry = await prisma.receipt.findFirst({ where: { id: String(id), userId: user.id }, include: { debts: true } });
  if (!entry) throw new UserError('That expense was not found.', { status: 404, code: 'NOT_FOUND' });
  if (!entry.homeTotal) throw new UserError(NO_RATE);
  return entry;
}

/** Share an expense: each of the others owes an equal part of it. Returns who owes how much now. */
export const splitEntry = inTurn(async (user, id, people, ways = people.length + 1) => {
  const names = [...new Set(people.map(tidyName).filter(Boolean))];
  if (!names.length) throw new UserError('Who are you splitting with? For example: split with Sam');
  if (ways < names.length + 1 || ways > 50) throw new UserError('That number of people does not add up.');
  const [{ debts: all, ...entry }] = await Promise.all([sharedEntry(user, id), checkRoom(user, 'debt', names.length)]);
  // Only what is left after a claim is there to share.
  const share = round2((entry.homeTotal - add(all.filter(d => d.isClaim))) / ways);
  if (!(share * entry.homeTotal > 0)) throw new UserError('Someone already pays back all of this, so there is nothing to split.');
  // Splitting again replaces the earlier split, except for what was paid of it.
  const paidBy = person => add(all.filter(d => !d.isClaim && d.settledAt && nameKey(d.person) === nameKey(person)));
  const open = names.map(person => ({ userId: user.id, receiptId: entry.id, person, amount: round2(share - paidBy(person)), note: entry.merchant }))
    .filter(d => d.amount * share > 0);
  if (!open.length) throw new UserError('Their share of this was paid back already.');
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, isClaim: false, settledAt: null } }),
    prisma.debt.createMany({ data: open }),
  ]);
  await countShares([entry.id]);
  return open.map(({ person, amount }) => ({ person, amount }));
});

/** Check who pays something back and how much of it, by default all of it. */
export function readClaim(user, { person, amount }, most) {
  const name = tidyName(person);
  if (!name) throw new UserError('Who pays it back? For example: claim from Acme');
  if (!(most > 0)) throw new UserError('Only something that cost you money can be claimed back.');
  const value = amount === undefined || amount === null || amount === '' ? most : round2(Number(amount));
  if (!(value > 0)) throw new UserError('Please enter how much is paid back.');
  if (value > most) throw new UserError(`That is more than the ${formatMoney(most, user.currency)} it cost you.`);
  return { person: name, amount: value };
}

/**
 * Someone else pays an expense back: an employer, a client, the medical aid.
 * Claiming again replaces an open claim, which comes back as `replaced`. `left` still counts as spent.
 */
export const claimEntry = inTurn(async (user, id, claim) => {
  const [{ debts: all, ...entry }] = await Promise.all([sharedEntry(user, id), checkRoom(user, 'debt')]);
  const isOpenClaim = d => d.isClaim && !d.settledAt;
  const { person, amount } = readClaim(user, claim, entry.type === 'expense' ? round2(entry.homeTotal - add(all.filter(d => !isOpenClaim(d)))) : 0);
  const earlier = all.find(isOpenClaim);
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, isClaim: true, settledAt: null } }),
    prisma.debt.create({ data: { userId: user.id, receiptId: entry.id, isClaim: true, person, amount, note: entry.merchant } }),
  ]);
  const { paidBack } = (await countShares([entry.id])).get(entry.id);
  return { person, amount, left: round2(entry.homeTotal - paidBack), replaced: earlier ? { person: earlier.person, amount: earlier.amount } : null };
});

/** Take back an open claim, or the open shares of a split. Returns how many there were. */
export const dropShares = inTurn(async (user, receiptId, { isClaim }) => {
  const where = { userId: user.id, receiptId: String(receiptId), isClaim, settledAt: null };
  const dropped = await prisma.debt.findMany({ where });
  await prisma.debt.deleteMany({ where });
  if (dropped.length) await countShares([String(receiptId)]);
  return dropped.map(({ person, amount }) => ({ person, amount }));
});

/** Who paid something back most recently, for "claim this" without a name. */
export async function lastClaimant(user) {
  return (await prisma.debt.findFirst({ where: { userId: user.id, isClaim: true }, orderBy: { createdAt: 'desc' } }))?.person || null;
}

/** What others pay back of an expense, settled or not. */
export const sharesOf = (user, receiptId) => prisma.debt.findMany({ where: { userId: user.id, receiptId: String(receiptId) }, orderBy: { createdAt: 'asc' } });

/**
 * What everybody pays back once an expense turns out to have cost something else.
 * Equal shares follow the amount, and so does a claim for all that is left. A claim for a
 * part of it ("claim 50 from Acme") stays what it was, as far as the new amount allows.
 * @param {Object[]} debts - in the order they were made
 * @returns {{ share: Object[], amount: number }[]} the debts of each person, paid or not, and what they come to now
 */
function newShares(debts, before, entry) {
  const people = [...Map.groupBy(debts, d => `${nameKey(d.person)}|${d.isClaim}`).values()];
  const isAll = Math.abs(before.homeTotal) - Math.abs(add(debts)) < 0.05; // a third of it loses a cent
  if (isAll) return people.map(share => ({ share, amount: add(share) * entry.homeTotal / before.homeTotal }));
  // "It was in dollars": then so was the part they pay back.
  const rate = entry.currency === before.currency ? 1 : (entry.homeTotal / entry.total) / (before.homeTotal / before.total);
  // What there is to split: all but what was claimed before that.
  let [was, now, room] = [before.homeTotal, entry.homeTotal, entry.homeTotal];
  return people.map(share => {
    const { isClaim } = share[0];
    const amount = isClaim ? Math.min(add(share) * rate, room) : add(share) * now / was;
    if (isClaim) [was, now] = [was - add(share), now - amount];
    room -= amount;
    return { share, amount };
  });
}

/**
 * Keep shares and claims in line when the expense they are for is corrected.
 * @param {Object[]} [all] - from sharesOf(), when they were looked up already
 * @returns {Promise<null | { now: { person: string, amount: number }[], was: Object[] }>} what changed: what they
 *   still have to pay back of it, and the debts as they were, for restoreShares()
 */
export async function rescaleDebts(user, entry, before, all = null) {
  if (['homeTotal', 'type', 'householdId'].every(key => entry[key] === before[key])) return null;
  all ||= await sharesOf(user, entry.id);
  if (!all.length) return null;
  const isOther = entry.homeTotal !== before.homeTotal && entry.homeTotal * before.homeTotal > 0;
  // What someone paid already stays, so the rest of their share takes up the difference.
  const changed = !isOther ? [] : newShares(all, before, entry).flatMap(({ share, amount }) => {
    const open = share.filter(d => !d.settledAt);
    const left = amount - add(share.filter(d => d.settledAt));
    return open.map(was => ({ was, person: was.person, amount: round2(left * was.amount / add(open)) })).filter(d => d.amount !== d.was.amount);
  });
  const isOpen = d => d.amount * entry.homeTotal > 0;
  await prisma.$transaction(changed.map(d => (isOpen(d)
    ? prisma.debt.update({ where: { id: d.was.id }, data: { amount: d.amount } })
    : prisma.debt.delete({ where: { id: d.was.id } }))));
  Object.assign(entry, (await countShares([entry.id])).get(entry.id));
  if (!changed.length) return null;
  const now = [...Map.groupBy(changed.filter(isOpen), d => nameKey(d.person)).values()].map(share => ({ person: share[0].person, amount: add(share) }));
  return { now, was: changed.map(d => d.was) };
}

/** Undo what rescaleDebts() did, to the cent: a claim that no longer fitted has its own amount back. Returns what is paid back now. */
export const restoreShares = inTurn(async (user, receiptId, debts) => {
  await prisma.$transaction(debts.map(debt => prisma.debt.upsert({
    where: { id: debt.id }, update: { amount: debt.amount }, create: { ...debt, userId: user.id, receiptId },
  })));
  return (await countShares([receiptId])).get(receiptId);
});

/** Everyone they ever shared something with, the latest first. To suggest names. */
export async function knownPeople(user) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, select: { person: true }, take: 500 });
  const names = new Map();
  for (const { person } of rows) if (!names.has(nameKey(person))) names.set(nameKey(person), person);
  return [...names.values()].slice(0, 30);
}

/** Open balance per person, largest first. */
export async function openDebts(user) {
  const rows = await prisma.debt.findMany({
    where: { userId: user.id, settledAt: null }, orderBy: { createdAt: 'desc' },
    include: { receipt: { select: { date: true, type: true, homeTotal: true } } },
  });
  // Nobody pays back something that turned out to be a refund or money in.
  const isOwed = ({ amount, receipt }) => !receipt || (receipt.type === 'expense' && amount * receipt.homeTotal >= 0);
  const people = new Map();
  for (const row of rows.filter(isOwed)) {
    const key = nameKey(row.person);
    const person = people.get(key) || { person: row.person, amount: 0, claims: 0, entries: [] };
    person.amount = round2(person.amount + row.amount);
    if (row.isClaim) person.claims++;
    const { receipt, ...debt } = row;
    person.entries.push({ ...debt, day: receipt ? toYmd(receipt.date) : todayIn(user.timezone, row.createdAt) });
    people.set(key, person);
  }
  return [...people.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

/** What a part payment settles, the oldest first. One of them may be `cut` in two: `piece` of it is paid, the rest stays open. */
function payOldest(entries, sign, paid) {
  const ids = [];
  let left = paid;
  for (const entry of [...entries].reverse().filter(e => Math.sign(e.amount) === sign)) {
    if (left < Math.abs(entry.amount)) return { ids, cut: left > 0 ? entry : null, piece: round2(left * sign) };
    ids.push(entry.id);
    left = round2(left - Math.abs(entry.amount));
  }
  return { ids, cut: null, piece: 0 };
}

/**
 * Settle everything with someone, or a part of it. The money goes through the main
 * account, for people who keep track of one.
 * @returns {Promise<{ person: string, settled: number, left: number, over: number, undo: Object, transfer: Object|null }>}
 *   `over` is what was paid on top of what was open; `undo` is for reopenDebts()
 */
export const settleDebt = inTurn(async (user, person, amount) => {
  const balance = (await openDebts(user)).find(p => nameKey(p.person) === nameKey(person));
  if (!balance) throw new UserError(`There is nothing open with ${tidyName(person)}.`, { status: 404 });
  const open = Math.abs(balance.amount);
  const isAll = amount === undefined || amount === null;
  const paid = isAll ? open : Math.abs(round2(Number(amount)));
  if (!isAll && !(paid > 0)) throw new UserError('Please enter an amount.');

  const sign = Math.sign(balance.amount);
  const { ids, cut, piece } = paid < open ? payOldest(balance.entries, sign, paid) : { ids: balance.entries.map(e => e.id), cut: null };
  const settledAt = new Date();
  const [, added] = await prisma.$transaction([
    prisma.debt.updateMany({ where: { userId: user.id, settledAt: null, id: { in: ids } }, data: { settledAt } }),
    ...(cut ? [
      prisma.debt.create({
        data: { userId: user.id, person: cut.person, note: cut.note, receiptId: cut.receiptId, isClaim: cut.isClaim, createdAt: cut.createdAt, amount: piece, settledAt },
      }),
      prisma.debt.update({ where: { id: cut.id }, data: { amount: round2(cut.amount - piece) } }),
    ] : []),
  ]);
  return {
    person: balance.person, settled: Math.min(paid, open), left: round2(Math.max(0, open - paid)), over: round2(Math.max(0, paid - open)),
    undo: { ids, ...(cut && { added: added.id, cut: cut.id }) },
    transfer: await moveThroughMain(user, paid * sign, sign > 0 ? `${balance.person} paid back` : `Paid back ${balance.person}`),
  };
});

/** Undo a settlement: open again what was settled, and make whole what was cut in two. */
export const reopenDebts = inTurn(async (user, { ids, added, cut }) => {
  await prisma.debt.updateMany({ where: { userId: user.id, id: { in: [...ids, added].filter(Boolean) } }, data: { settledAt: null } });
  const halves = added ? await prisma.debt.findMany({ where: { userId: user.id, id: { in: [added, cut] }, settledAt: null } }) : [];
  if (halves.length < 2) return;
  await prisma.$transaction([
    prisma.debt.update({ where: { id: cut }, data: { amount: add(halves) } }),
    prisma.debt.delete({ where: { id: added } }),
  ]);
});

export const deleteDebt = inTurn(async (user, id) => {
  const debt = await prisma.debt.findFirst({ where: { id: String(id), userId: user.id } });
  if (!debt) throw new UserError('That entry was not found.', { status: 404, code: 'NOT_FOUND' });
  await prisma.debt.delete({ where: { id: debt.id } });
  if (debt.receiptId) await countShares([debt.receiptId]);
});
