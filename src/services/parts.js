// One slip over several categories: the toy and the toothpaste between the groceries.
//
// Every part is an entry of its own, so totals, budgets and exports need not know
// about it. The parts share `slipId`. `slipTotal` remembers what the whole slip came
// to, to recognise it when it turns up again, for instance on a bank statement.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { todayIn } from '../utils/dates.js';
import { inTurn } from '../utils/turns.js';
import { isIncomeCategory } from '../config/categories.js';
import { isValidCategory } from './categories.js';
import { cleanTags, cleanText, deleteTogether, ownEntry } from './expenses.js';
import { checkRoom } from './room.js';
import { budgetAlerts } from './budgets.js';
import { countShares } from './debts.js';

const MAX_PARTS = 20;
// The share of a slip from which another category is worth a question.
const WORTH_DIVIDING = 0.1;

// What holds for the whole slip, and so for each of its parts.
const COMMON = [
  'type', 'source', 'merchant', 'merchantAddress', 'date', 'time', 'currency', 'fxRate', 'paymentMethod', 'accountId', 'loanId', 'tags', 'vatNumber',
  'invoiceNumber', 'imageUrl', 'fileType', 'fileHash', 'batchId', 'userId', 'householdId', 'recurringId',
];

const sum = (list, value) => round2(list.reduce((n, x) => n + (value(x) || 0), 0));

/** Check what was asked. Amounts come out positive, also for a refund. */
async function readParts(user, entry, input) {
  const list = Array.isArray(input) ? input : [];
  if (!list.length || list.length > MAX_PARTS) throw new UserError(`Choose one to ${MAX_PARTS} parts.`);
  const loose = new Map(entry.items.map(item => [item.id, item]));
  const take = id => { const item = loose.get(id); loose.delete(id); return item; };
  const parts = [];
  for (const part of list) {
    const items = (Array.isArray(part?.items) ? part.items : []).map(take).filter(Boolean);
    const amount = round2(Math.abs(Number(part?.amount) || sum(items, i => i.total)));
    if (!(amount > 0)) throw new UserError('Enter how much belongs in another category.');
    const category = part.category ? String(part.category) : entry.category;
    const isBusiness = part.isBusiness === undefined ? entry.isBusiness : Boolean(part.isBusiness);
    if (category === entry.category && isBusiness === entry.isBusiness) throw new UserError('Choose another category for this part.');
    if (isIncomeCategory(category) !== (entry.type === 'income') || !(await isValidCategory(user.id, category))) {
      throw new UserError('That category does not exist.');
    }
    parts.push({ amount, items, category, isBusiness, note: cleanText(part.note, 500) });
  }
  const whole = Math.abs(entry.total);
  const moved = sum(parts, p => p.amount);
  if (moved === whole) throw new UserError('That is the whole amount. Change its category instead.');
  if (moved > whole) throw new UserError(`That is more than the ${formatMoney(whole, entry.currency)} there is to divide.`);
  return parts;
}

/**
 * Move parts of an entry to other categories. What is left stays where it is.
 * @param {{ amount?: number, items?: string[], category?: string, isBusiness?: boolean, note?: string }[]} input
 *   With the ids of slip lines, those lines go along; the amount is theirs unless given.
 * @returns {Promise<{ entry: Object, parts: Object[], alerts: string[] }>} the rest, and the new parts
 */
export const divideEntry = inTurn(async (user, id, input, { today = todayIn(user.timezone) } = {}) => {
  const entry = await ownEntry(user, id);
  if (!entry.total) throw new UserError('Fill in the amount of this slip first.');
  const wanted = await readParts(user, entry, input);
  const [earlier, shares] = await Promise.all([
    entry.slipId ? prisma.receipt.count({ where: { userId: user.id, slipId: entry.slipId } }) : 0,
    prisma.debt.findMany({ where: { userId: user.id, receiptId: entry.id } }),
    checkRoom(user, 'receipt', wanted.length),
  ]);

  // VAT, a tip and what others owe are spread in proportion.
  const portion = (value, part) => (value === null ? null : round2(value * part.amount / Math.abs(entry.total)));
  const isValued = entry.currency === user.currency || entry.fxRate;
  const slip = { slipId: entry.slipId || entry.id, slipTotal: entry.slipTotal ?? entry.total };
  const parts = wanted.map((part, i) => {
    const total = part.amount * Math.sign(entry.total);
    return {
      ...Object.fromEntries(COMMON.map(key => [key, entry[key]])),
      ...slip,
      id: nanoid(),
      // Just before the rest of the slip, so "undo" and "it was 50" still mean the rest.
      createdAt: new Date(+entry.createdAt - earlier - i - 1),
      total,
      homeTotal: isValued ? round2(total * (entry.fxRate || 1)) : 0,
      subtotal: portion(entry.subtotal, part), tax: portion(entry.tax, part), tip: portion(entry.tip, part),
      category: part.category, note: part.note, isBusiness: part.isBusiness, taxCategory: part.isBusiness ? 'business' : null,
      reviewReasons: isValued ? [] : ['no-rate'], needsReview: !isValued,
    };
  });
  const rest = key => (entry[key] === null ? null : round2(entry[key] - sum(parts, p => p[key])));
  const owed = shares.map(share => wanted.map((part, i) => ({
    ...share, id: undefined, receiptId: parts[i].id, amount: portion(share.amount, part),
  })));

  await prisma.$transaction([
    prisma.receipt.createMany({ data: parts }),
    prisma.receipt.update({
      where: { id: entry.id },
      data: { ...slip, total: rest('total'), homeTotal: rest('homeTotal'), subtotal: rest('subtotal'), tax: rest('tax'), tip: rest('tip') },
    }),
    ...wanted.flatMap(({ items }, i) => (items.length
      ? [prisma.receiptItem.updateMany({ where: { id: { in: items.map(item => item.id) } }, data: { receiptId: parts[i].id } })] : [])),
    prisma.debt.createMany({ data: owed.flat() }),
    ...shares.map((share, i) => prisma.debt.update({ where: { id: share.id }, data: { amount: round2(share.amount - sum(owed[i], o => o.amount)) } })),
  ]);
  if (shares.length) await countShares([entry.id, ...parts.map(p => p.id)]);

  const saved = await slipParts(user, slip);
  const added = parts.map(p => saved.find(s => s.id === p.id));
  return { entry: saved.find(s => s.id === entry.id), parts: added, alerts: await budgetAlerts(user, added, today) };
});

/** All parts of someone's divided slip, the main one first. */
export const slipParts = (user, { slipId }) => prisma.receipt.findMany({
  where: { userId: user.id, slipId }, include: { items: true, debts: true }, orderBy: { createdAt: 'desc' },
});

/** Delete whole slips, with every part of those that were divided. */
export async function deleteSlips(user, ids) {
  const all = await prisma.receipt.findMany({ where: { userId: user.id, OR: [{ id: { in: ids } }, { slipId: { in: ids } }] }, select: { id: true } });
  return deleteTogether(user, { ids: all.map(e => e.id) });
}

/**
 * Make one entry of a divided slip again, in the category of its main part.
 * @param {string[]} [only] - put just these parts back into entry `id`, to undo one division
 */
export const joinParts = inTurn(async (user, id, only = null) => {
  const { slipId } = await ownEntry(user, id);
  const all = slipId ? await slipParts(user, { slipId }) : [];
  const main = only ? all.find(p => p.id === id) : all[0];
  const others = all.filter(p => p !== main && (!only || only.includes(p.id)));
  if (!others.length) throw new UserError('This slip is not divided.', { status: 409 });
  const parts = [main, ...others];
  if (others.some(p => p.type !== main.type)) throw new UserError('One part is money in and another money out, so they cannot become one.', { status: 409 });
  const ids = others.map(p => p.id);
  const add = key => (parts.every(p => p[key] === null) ? null : sum(parts, p => p[key]));

  // One share per person again.
  const debts = parts.flatMap(p => p.debts);
  const shares = Map.groupBy(debts, d => `${d.person.toLowerCase()}|${d.isClaim}|${Boolean(d.settledAt)}`);
  const [entry] = await prisma.$transaction([
    prisma.receipt.update({
      where: { id: main.id },
      data: {
        ...(parts.length === all.length && { slipId: null, slipTotal: null }),
        total: add('total'), homeTotal: add('homeTotal'), subtotal: add('subtotal'), tax: add('tax'), tip: add('tip'),
        note: cleanText([...new Set(parts.map(p => p.note).filter(Boolean))].join('; '), 500),
        tags: cleanTags(parts.flatMap(p => p.tags)),
      },
    }),
    ...[...shares.values()].flatMap(([first, ...more]) => (more.length ? [
      prisma.debt.update({ where: { id: first.id }, data: { amount: sum([first, ...more], d => d.amount) } }),
      prisma.debt.deleteMany({ where: { id: { in: more.map(d => d.id) } } }),
    ] : [])),
    prisma.debt.updateMany({ where: { receiptId: { in: ids } }, data: { receiptId: main.id } }),
    prisma.receiptItem.updateMany({ where: { receiptId: { in: ids } }, data: { receiptId: main.id } }),
    prisma.receipt.deleteMany({ where: { id: { in: ids } } }), // the photo stays: the main part has it too
  ]);
  if (debts.length) await countShares([entry.id]);
  return ownEntry(user, entry.id);
});

/** Lines the slip reader would file elsewhere, as parts to offer. Empty when it is not worth the trouble. */
export function suggestParts(entry) {
  if (entry.slipId || !(entry.total > 0) || entry.type !== 'expense') return [];
  const strays = (entry.items || []).filter(i => i.category && i.category !== entry.category);
  const parts = [...Map.groupBy(strays, i => i.category)]
    .map(([category, items]) => ({ category, amount: sum(items, i => i.total), items: items.map(i => i.id), names: items.map(i => i.name) }))
    .filter(p => p.amount >= entry.total * WORTH_DIVIDING)
    .sort((a, b) => b.amount - a.amount);
  return sum(parts, p => p.amount) < entry.total ? parts : [];
}
