// Brings back what someone deleted, as services/removed.js kept it.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { forget, inTurn } from '../utils/turns.js';
import { accountBack } from './accounts.js';
import { countShares } from './debts.js';
import { withPayments } from './recurring.js';
import { checkRoom } from './room.js';

// First what others point to.
const MODELS = ['category', 'account', 'budget', 'merchantRule', 'recurring', 'goal', 'goalEntry', 'receipt', 'receiptItem', 'messageRef', 'transfer', 'debt', 'trip'];
const LIMITED = ['recurring', 'goal', 'receipt', 'transfer', 'trip']; // see room.js

/** What it was linked to may be gone by now, and who left a household shares nothing with it any more. */
async function stillLinked(user, { receipt: entries = [], transfer: transfers = [], debt: debts = [], recurring = [], account: itself = [], ...rows }) {
  const mine = { where: { userId: user.id }, select: { id: true } };
  const [accounts, bills, stayed] = await Promise.all([
    prisma.account.findMany(mine), prisma.recurring.findMany(mine),
    prisma.debt.findMany({ where: { id: { in: debts.map(d => d.id) } }, select: { id: true } }), // a share that was paid already is still there
  ]);
  const there = new Set([...accounts, ...itself, ...bills, ...recurring, ...stayed].map(row => row.id));
  const link = (row, keys) => ({ ...row, ...Object.fromEntries(keys.map(key => [key, there.has(row[key]) ? row[key] : null])) });
  return {
    rows: {
      ...rows, recurring, account: itself,
      receipt: entries.map(e => link({ ...e, householdId: e.householdId === user.householdId ? e.householdId : null }, ['accountId', 'loanId', 'recurringId'])),
      transfer: transfers.map(t => link(t, ['fromId', 'toId', 'recurringId'])).filter(t => t.fromId || t.toId),
      debt: debts.filter(d => !there.has(d.id)),
    },
    paid: debts.filter(d => there.has(d.id)),
  };
}

const withoutNulls = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)); // a JSON column takes none

/**
 * Put back what was deleted.
 * @param {string|null} [id] - without one: whatever went last
 * @returns {Promise<{ entries: Object[], moved: number, batchId?: string, bills: Object[], changed: Object[], same: Object[], goal?: Object, category?: Object, trip?: Object, account?: Object }>}
 *   bills: those that are back; changed and same: see withPayments()
 */
export const bringBack = inTurn(async (user, id = null) => {
  const kept = await prisma.removed.findFirst({ where: { userId: user.id, ...(id && { id: String(id) }) }, orderBy: { createdAt: 'desc' } });
  if (!kept) throw new UserError('There is nothing left of that to bring back.', { status: 404, code: 'NOT_FOUND' });
  const { rows, paid } = await stillLinked(user, kept.data.rows);
  for (const model of LIMITED) if (rows[model]?.length) await checkRoom(user, model, rows[model].length);

  const [account] = rows.account;
  const { row, updates: others } = account ? await accountBack(user, account) : { updates: [] };
  if (row) rows.account = [row];

  const { updates, changed, same } = await withPayments(user, kept.data.bills, [...rows.receipt, ...rows.transfer]);
  await prisma.$transaction([
    ...others, ...updates,
    ...MODELS.filter(model => rows[model]?.length).map(model => prisma[model].createMany({ data: rows[model].map(withoutNulls), skipDuplicates: true })),
    ...paid.map(({ id: debt, receiptId }) => prisma.debt.update({ where: { id: debt }, data: { receiptId } })),
    ...kept.data.was.map(({ model, ids, data, now }) => prisma[model].updateMany({ where: { ...now, userId: user.id, id: { in: ids } }, data })),
    prisma.removed.delete({ where: { id: kept.id } }),
  ]);
  forget();
  const ids = rows.receipt.map(e => e.id);
  if (rows.debt.length || paid.length) await countShares(ids);
  return {
    entries: await prisma.receipt.findMany({ where: { id: { in: ids } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }),
    moved: rows.transfer.length, batchId: rows.transfer[0]?.batchId, bills: rows.recurring, changed, same, goal: rows.goal?.[0], category: rows.category?.[0], trip: rows.trip?.[0], account,
  };
});
