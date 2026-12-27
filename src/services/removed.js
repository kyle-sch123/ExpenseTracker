// What someone deleted, kept for a few days so that "undo" can bring it back
// (restore.js): whole rows, with everything that hung on them. Their slips stay in
// storage for as long.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { inTurn } from '../utils/turns.js';
import { deleteFiles } from './storage.js';

export const KEPT_DAYS = 7;
const MOST = 1000; // a larger import is quicker to do again
const [MOST_LINKS, LINKS_AT_ONCE] = [20_000, 5000]; // what belongs to an account, by id only

/**
 * Note what is about to go. `save` belongs in the transaction that deletes it.
 * @param {Object<string, Object[]>} rows - whole rows, by model
 * @param {{ files?: string[], was?: { model: string, ids: string[], data: Object, now: Object }[], bills?: Object[] }} [more]
 *   files: slips that stay for now; was: what rows that stay have before this, and what tells that nobody
 *   changed them since; bills: how this changed them, see withoutPayments()
 */
export function keep(userId, rows, { files = [], was = [], bills = [] } = {}) {
  const id = nanoid();
  // As plain JSON: days become text, and Prisma takes them back like that.
  return { id, save: prisma.removed.create({ data: { id, userId, files, data: JSON.parse(JSON.stringify({ rows, was, bills })) } }) };
}

const slipsOf = entries => [...new Set(entries.map(e => e.imageUrl).filter(Boolean))];

/** Which entries and transfers belong to bills that go, so that they find each other again. */
async function linksTo(bills) {
  if (!bills.length) return [];
  const query = { where: { recurringId: { in: bills.map(b => b.id) } }, select: { id: true, recurringId: true } };
  const [entries, transfers] = await Promise.all([prisma.receipt.findMany(query), prisma.transfer.findMany(query)]);
  return [['receipt', entries], ['transfer', transfers]].flatMap(([model, rows]) => [...Map.groupBy(rows, r => r.recurringId)]
    .map(([recurringId, group]) => ({ model, ids: group.map(r => r.id), data: { recurringId }, now: { recurringId: null } })));
}

/** The same for a bill. */
export const keepBill = async (user, bill) => keep(user.id, { recurring: [bill] }, { was: await linksTo([bill]) });

/**
 * The same for entries and transfers. Null when it is too much to keep.
 * @param {{ gone?: Object[], changed?: Object[] }} [bills] - that go with them, and how others change, see withoutPayments()
 */
export async function keepEntries(user, entries, transfers = [], { gone = [], changed = [] } = {}) {
  if (entries.length + transfers.length > MOST) return null;
  const where = { receiptId: { in: entries.map(e => e.id) } };
  const [links, receipt, receiptItem, messageRef, debt] = await Promise.all([linksTo(gone), ...(entries.length ? [
    prisma.receipt.findMany({ where: { id: where.receiptId }, omit: { rawJson: false } }),
    prisma.receiptItem.findMany({ where }), prisma.messageRef.findMany({ where }), prisma.debt.findMany({ where }),
  ] : [])]);
  return keep(user.id, { recurring: gone, receipt, receiptItem, messageRef, debt, transfer: transfers }, {
    files: slipsOf(entries), was: links, bills: changed,
  });
}

/** The same for an account: what was paid from it, and what moved between it and another one, still belongs to it when it is back. */
export async function keepAccount(user, account) {
  const at = key => ({ where: { userId: user.id, [key]: account.id }, select: { id: true } });
  const [row, paid, paidOff, out, into, moves] = await Promise.all([
    prisma.account.findUnique({ where: { id: account.id } }), // without what we work out for it
    prisma.receipt.findMany(at('accountId')), prisma.receipt.findMany(at('loanId')), prisma.transfer.findMany(at('fromId')), prisma.transfer.findMany(at('toId')),
    prisma.transfer.findMany({ where: { userId: user.id, OR: [{ fromId: account.id, toId: null }, { fromId: null, toId: account.id }] } }), // these go with it
  ]);
  if (moves.length > MOST || paid.length + paidOff.length + out.length + into.length > MOST_LINKS) return null;
  const was = [['receipt', 'accountId', paid], ['receipt', 'loanId', paidOff], ['transfer', 'fromId', out], ['transfer', 'toId', into]].flatMap(([model, key, rows]) => (
    Array.from({ length: Math.ceil(rows.length / LINKS_AT_ONCE) }, (_, i) => (
      { model, ids: rows.slice(i * LINKS_AT_ONCE, (i + 1) * LINKS_AT_ONCE).map(r => r.id), data: { [key]: account.id }, now: { [key]: null } }))));
  return keep(user.id, { account: [row], transfer: moves }, { was });
}

/** Delete slips from storage, unless an entry has them, or something that can still come back. */
export async function dropSlips(entries, { except = [] } = {}) {
  const files = slipsOf(entries);
  if (!files.length) return;
  const [inUse, kept] = await Promise.all([
    prisma.receipt.findMany({ where: { imageUrl: { in: files } }, select: { imageUrl: true } }),
    prisma.removed.findMany({ where: { files: { hasSome: files }, id: { notIn: except } }, select: { files: true } }),
  ]);
  const needed = new Set([...inUse.map(e => e.imageUrl), ...kept.flatMap(k => k.files)]);
  await deleteFiles(files.filter(file => !needed.has(file)));
}

/** What can still come back, the last first. */
export async function listRemoved(user, { take = 50 } = {}) {
  const kept = await prisma.removed.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: take + 5 });
  // Taking back a change to a bill leaves a note too, and nothing went.
  return kept.filter(({ data: { rows } }) => Object.values(rows).some(list => list?.length)).slice(0, take).map(({ id, createdAt, data: { rows } }) => ({
    id, removedAt: createdAt, entries: (rows.receipt || []).map(e => ({ ...e, date: new Date(e.date) })), moved: rows.transfer?.length || 0, bills: rows.recurring || [],
    goal: rows.goal?.[0], category: rows.category?.[0], trip: rows.trip?.[0], account: rows.account?.[0],
  }));
}

/**
 * Erase for good what was deleted.
 * @param {{ createdAt?: Object, userId?: string, id?: string }} where
 * @returns {Promise<number>} how many removals that were
 */
export async function eraseRemoved(where) {
  const gone = await prisma.removed.findMany({ where, select: { id: true, files: true } });
  if (!gone.length) return 0;
  const ids = gone.map(r => r.id);
  await dropSlips(gone.flatMap(r => r.files.map(imageUrl => ({ imageUrl }))), { except: ids });
  return (await prisma.removed.deleteMany({ where: { id: { in: ids } } })).count;
}

/** Someone wants it gone now: one of them, or everything they deleted. */
export const eraseNow = inTurn((user, id) => eraseRemoved({ userId: user.id, ...(id && { id: String(id) }) }));
