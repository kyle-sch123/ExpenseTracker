// Who owes whom: from splitting a bill, lending money, or something an employer,
// client or medical aid pays back.

import prisma from '../db.js';
import { todayIn, toYmd } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { moveThroughMain } from './accounts.js';

const tidyName = name => {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
};

/**
 * Positive: they owe the user. Negative: the user owes them.
 * @param {boolean} [debt.moved] - the money itself left or reached the main account, as with a loan
 */
export async function addDebt(user, { person, amount, note, receiptId, moved = false }) {
  const name = tidyName(person);
  const value = round2(Number(amount));
  if (!name) throw new UserError('Who is this with?');
  if (!Number.isFinite(value) || value === 0) throw new UserError('Please enter an amount.');
  const debt = await prisma.debt.create({
    data: { userId: user.id, person: name, amount: value, note: note ? String(note).slice(0, 200) : null, receiptId: receiptId || null },
  });
  return { ...debt, transfer: moved ? await moveThroughMain(user, -value, `${value > 0 ? 'Lent to' : 'Borrowed from'} ${name}`) : null };
}

const add = debts => round2(debts.reduce((n, d) => n + d.amount, 0));
const firstName = name => String(name || '').trim().split(/\s+/)[0].toLowerCase();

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
    const housemates = new Set((household?.members || []).filter(m => m.id !== userId && m.name).map(m => firstName(m.name)));
    const isHome = d => !d.isClaim && housemates.has(firstName(d.person));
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

const NO_RATE = 'There is no exchange rate for this expense yet, so I cannot work out what they owe. Please try again later.';

/** Share an expense: each of the others owes an equal part of it. */
export async function splitEntry(user, entry, people, ways = people.length + 1) {
  const names = [...new Set(people.map(tidyName).filter(Boolean))];
  if (!names.length) throw new UserError('Who are you splitting with? For example: split with Sam');
  if (ways < names.length + 1 || ways > 50) throw new UserError('That number of people does not add up.');
  if (!entry.homeTotal) throw new UserError(NO_RATE);
  // Only what is left after a claim is there to share.
  const claims = await prisma.debt.findMany({ where: { receiptId: entry.id, isClaim: true } });
  const left = entry.homeTotal - add(claims);
  const share = round2(left / ways);
  if (!(share * entry.homeTotal > 0)) throw new UserError('Someone already pays back all of this, so there is nothing to split.');
  // Splitting again replaces the earlier split.
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, isClaim: false, settledAt: null } }),
    prisma.debt.createMany({
      data: names.map(person => ({ userId: user.id, receiptId: entry.id, person, amount: share, note: entry.merchant })),
    }),
  ]);
  await countShares([entry.id]);
  return { share, names };
}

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
 * Claiming again replaces an open claim, which comes back as `replaced`.
 */
export async function claimEntry(user, entry, claim) {
  if (!entry.homeTotal) throw new UserError(NO_RATE);
  const all = await prisma.debt.findMany({ where: { receiptId: entry.id } });
  const isOpenClaim = d => d.isClaim && !d.settledAt;
  const { person, amount } = readClaim(user, claim, entry.type === 'expense' ? round2(entry.homeTotal - add(all.filter(d => !isOpenClaim(d)))) : 0);
  const earlier = all.find(isOpenClaim);
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, isClaim: true, settledAt: null } }),
    prisma.debt.create({ data: { userId: user.id, receiptId: entry.id, isClaim: true, person, amount, note: entry.merchant } }),
  ]);
  await countShares([entry.id]);
  return { person, amount, replaced: earlier ? { person: earlier.person, amount: earlier.amount } : null };
}

/** Take back an open claim, or the open shares of a split. Returns how many there were. */
export async function dropShares(user, receiptId, { isClaim }) {
  const where = { userId: user.id, receiptId: String(receiptId), isClaim, settledAt: null };
  const dropped = await prisma.debt.findMany({ where });
  await prisma.debt.deleteMany({ where });
  if (dropped.length) await countShares([String(receiptId)]);
  return dropped.map(({ person, amount }) => ({ person, amount }));
}

/** Who paid something back most recently, for "claim this" without a name. */
export async function lastClaimant(user) {
  return (await prisma.debt.findFirst({ where: { userId: user.id, isClaim: true }, orderBy: { createdAt: 'desc' } }))?.person || null;
}

/** Keep shares and claims in line when the expense they are for is corrected. */
export async function rescaleDebts(user, entry, before) {
  if (['homeTotal', 'type', 'householdId'].every(key => entry[key] === before[key])) return null;
  const all = await prisma.debt.findMany({ where: { userId: user.id, receiptId: entry.id } });
  if (!all.length) return null;
  const isScaled = before.homeTotal > 0 && entry.homeTotal > 0 && entry.homeTotal !== before.homeTotal;
  const changed = await prisma.$transaction(all.filter(d => isScaled && !d.settledAt).map(d => prisma.debt.update({
    where: { id: d.id }, data: { amount: round2(d.amount * entry.homeTotal / before.homeTotal) },
  })));
  Object.assign(entry, (await countShares([entry.id])).get(entry.id));
  return changed.length ? { share: changed[0].amount, names: changed.map(d => d.person) } : null;
}

/** Open balance per person, largest first. */
/** Everyone they ever shared something with, the latest first. To suggest names. */
export async function knownPeople(user) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, select: { person: true }, take: 500 });
  const names = new Map();
  for (const { person } of rows) if (!names.has(person.toLowerCase())) names.set(person.toLowerCase(), person);
  return [...names.values()].slice(0, 30);
}

export async function openDebts(user) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id, settledAt: null }, orderBy: { createdAt: 'desc' }, include: { receipt: { select: { date: true } } } });
  const people = new Map();
  for (const row of rows) {
    const key = row.person.toLowerCase();
    const person = people.get(key) || { person: row.person, amount: 0, claims: 0, entries: [] };
    person.amount = round2(person.amount + row.amount);
    if (row.isClaim) person.claims++;
    const { receipt, ...debt } = row;
    person.entries.push({ ...debt, day: receipt ? toYmd(receipt.date) : todayIn(user.timezone, row.createdAt) });
    people.set(key, person);
  }
  return [...people.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

/**
 * Settle everything with someone, or record a part payment. The money goes
 * through the main account, for people who keep track of one.
 */
export async function settleDebt(user, person, amount) {
  const name = tidyName(person).toLowerCase();
  const balance = (await openDebts(user)).find(p => p.person.toLowerCase() === name);
  if (!balance) throw new UserError(`There is nothing open with ${tidyName(person)}.`, { status: 404 });
  const paid = amount === undefined || amount === null ? null : Math.abs(round2(Number(amount)));
  if (paid !== null && !(paid > 0)) throw new UserError('Please enter an amount.');
  const isIncoming = balance.amount > 0;
  const move = value => moveThroughMain(user, isIncoming ? value : -value, isIncoming ? `${balance.person} paid back` : `Paid back ${balance.person}`);
  if (paid === null || paid >= Math.abs(balance.amount)) {
    const ids = balance.entries.map(e => e.id);
    await prisma.debt.updateMany({ where: { userId: user.id, settledAt: null, id: { in: ids } }, data: { settledAt: new Date() } });
    const settled = Math.abs(balance.amount);
    return { person: balance.person, settled, left: 0, ids, transfer: await move(settled) };
  }
  const added = await addDebt(user, { person: balance.person, amount: isIncoming ? -paid : paid, note: 'Part payment' });
  return { person: balance.person, settled: paid, left: round2(Math.abs(balance.amount) - paid), ids: [], added: added.id, transfer: await move(paid) };
}

/** Undo a settlement. */
export function reopenDebts(user, ids) {
  return prisma.debt.updateMany({ where: { userId: user.id, id: { in: ids } }, data: { settledAt: null } });
}

export async function deleteDebt(user, id) {
  const debt = await prisma.debt.findFirst({ where: { id: String(id), userId: user.id } });
  if (!debt) throw new UserError('That entry was not found.', { status: 404, code: 'NOT_FOUND' });
  await prisma.debt.delete({ where: { id: debt.id } });
  if (debt.receiptId) await countShares([debt.receiptId]);
}
