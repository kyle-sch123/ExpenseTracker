// Who owes whom, from splitting a bill or lending money.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { moveThroughMain } from './accounts.js';

const tidyName = name => {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
};

/** Positive: they owe the user. Negative: the user owes them. */
export async function addDebt(user, { person, amount, note, receiptId }) {
  const name = tidyName(person);
  const value = round2(Number(amount));
  if (!name) throw new UserError('Who is this with?');
  if (!Number.isFinite(value) || value === 0) throw new UserError('Please enter an amount.');
  return prisma.debt.create({
    data: { userId: user.id, person: name, amount: value, note: note ? String(note).slice(0, 200) : null, receiptId: receiptId || null },
  });
}

/** Share an expense: each of the others owes an equal part of it. */
export async function splitEntry(user, entry, people, ways = people.length + 1) {
  const names = [...new Set(people.map(tidyName).filter(Boolean))];
  if (!names.length) throw new UserError('Who are you splitting with? For example: split with Sam');
  if (ways < names.length + 1 || ways > 50) throw new UserError('That number of people does not add up.');
  const share = round2(entry.homeTotal / ways);
  // Splitting again replaces the earlier split.
  await prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, settledAt: null } });
  await prisma.debt.createMany({
    data: names.map(person => ({ userId: user.id, receiptId: entry.id, person, amount: share, note: entry.merchant })),
  });
  return { share, names };
}

/** Keep shares in line when the amount of a split expense is corrected. */
export async function rescaleDebts(user, entry, oldHomeTotal) {
  if (!(oldHomeTotal > 0) || !(entry.homeTotal > 0) || entry.homeTotal === oldHomeTotal) return null;
  const shares = await prisma.debt.findMany({ where: { userId: user.id, receiptId: entry.id, settledAt: null } });
  if (!shares.length) return null;
  const changed = await prisma.$transaction(shares.map(s => prisma.debt.update({
    where: { id: s.id }, data: { amount: round2(s.amount * entry.homeTotal / oldHomeTotal) },
  })));
  return { share: changed[0].amount, names: changed.map(s => s.person) };
}

/** Open balance per person, largest first. */
export async function openDebts(user) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id, settledAt: null }, orderBy: { createdAt: 'desc' } });
  const people = new Map();
  for (const row of rows) {
    const key = row.person.toLowerCase();
    const person = people.get(key) || { person: row.person, amount: 0, entries: [] };
    person.amount = round2(person.amount + row.amount);
    person.entries.push(row);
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
  const { count } = await prisma.debt.deleteMany({ where: { id: String(id), userId: user.id } });
  if (!count) throw new UserError('That entry was not found.', { status: 404, code: 'NOT_FOUND' });
}
