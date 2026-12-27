// A household is a small group that shares one ledger. Joining never gives
// access to the bot itself: every member must have been approved by the admin.

import { customAlphabet } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { addDays, fromYmd, toYmd, todayIn } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cleanName } from '../utils/text.js';
import { inTurn } from '../utils/turns.js';
import { moveThroughMain } from './accounts.js';
import { isValidCategory } from './categories.js';
import { firstName, nameKey } from './debts.js';
import { queueNotice } from './notifications.js';

const MAX_MEMBERS = 10;
const newCode = customAlphabet('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 8); // no look-alikes

/** Someone as they are now: they may have joined or left a moment ago. */
const asNow = ({ id }) => prisma.user.findUniqueOrThrow({ where: { id } });

export async function getHousehold(user) {
  if (!user.householdId) return null;
  return prisma.household.findUnique({
    where: { id: user.householdId },
    include: { members: { select: { id: true, name: true, phone: true }, orderBy: { createdAt: 'asc' } } },
  });
}

/**
 * What someone owes the others in their household, by what those noted themselves: a share of an
 * expense that everybody there can see. Each keeps their own list, so only they can tick it off.
 * @returns {Promise<{ userId: string, person: string, calls: string, amount: number, entries: { amount, note, day, receiptId }[] }[]>}
 *   largest first; `calls` is what the housemate calls them
 */
export async function owedAtHome(user) {
  const household = user.name ? await getHousehold(user) : null;
  if (!household) return [];
  const shares = await prisma.debt.findMany({
    where: {
      userId: { not: user.id }, person: { startsWith: firstName(user.name), mode: 'insensitive' }, isClaim: false, settledAt: null, amount: { gt: 0 },
      receipt: { householdId: household.id, type: 'expense', homeTotal: { gt: 0 } }, user: { householdId: household.id },
    },
    include: { receipt: { select: { merchant: true, date: true } }, user: { select: { name: true, phone: true } } },
    orderBy: { createdAt: 'desc' },
  });
  // Of two housemates called Sam, "Sam S" is one, and "Sam" could be either.
  const isMe = ({ person, userId }) => {
    const called = household.members.filter(m => m.id !== userId && firstName(m.name) === firstName(person));
    const fitting = called.length > 1 ? called.filter(m => nameKey(m.name).startsWith(nameKey(person))) : called;
    return fitting.length === 1 && fitting[0].id === user.id;
  };
  return [...Map.groupBy(shares.filter(isMe), share => share.userId)].map(([userId, list]) => ({
    userId, person: memberName(list[0].user), calls: list[0].person, amount: round2(list.reduce((n, share) => n + share.amount, 0)),
    entries: list.map(({ amount, receipt, receiptId }) => ({ amount, note: receipt.merchant, day: toYmd(receipt.date), receiptId })),
  })).sort((a, b) => b.amount - a.amount);
}

/**
 * Someone paid a housemate back what that one noted. That is no spending, but it leaves their main account.
 * The housemate is asked, and ticks it off with one tap.
 * @param {string} who - the name of the housemate, or their id
 * @returns {Promise<null | { person: string, about: string[], paid: number, over: number, isNew: boolean, notice: string, transfer: Object|null }>}
 *   null when nothing is open; `over` is what was paid on top of it; `isNew` is false when they said the same earlier today;
 *   `notice` is for dropQuestion()
 */
export const repayAtHome = inTurn(async (user, who, amount) => {
  const open = (await owedAtHome(user)).find(p => p.userId === who || firstName(p.person) === firstName(who));
  if (!open) return null;
  const given = amount === undefined || amount === null ? open.amount : round2(Number(amount));
  if (!(given > 0)) throw new UserError('Please enter an amount.');
  const paid = Math.min(given, open.amount);
  const today = todayIn(user.timezone);
  const notice = `repaid:${user.id}:${paid}:${today}`;
  const isNew = await queueNotice({ id: open.userId }, {
    kind: 'household', dedupeKey: notice, expiresAt: fromYmd(addDays(today, 14)),
    body: `🤝 *${memberName(user)}* says they paid you back *${formatMoney(paid, user.currency)}*. Did you get it?`,
    buttons: [{ id: `repaid:${paid}:${open.calls}`, title: '✅ Yes, tick it off' }, { id: 'cmd:owed', title: '🤝 Who owes what' }],
  });
  return {
    person: open.person, about: [...new Set(open.entries.map(e => e.note))], paid, over: round2(given - paid), isNew, notice,
    transfer: isNew ? await moveThroughMain(user, -given, `Paid back ${open.person}`) : null,
  };
});

/** Take that question back. */
export const dropQuestion = dedupeKey => prisma.notice.deleteMany({ where: { dedupeKey } });

export function memberName(member) {
  return cleanName(member?.name) || `+${String(member?.phone || '').slice(-4).padStart(8, '•')}`;
}

export const createHousehold = inTurn(async (user, name) => {
  if ((await asNow(user)).householdId) throw new UserError('You are already in a household. Leave it first to start a new one.', { status: 409 });
  const household = await prisma.household.create({
    data: { name: cleanName(name, 40) || 'Our household', inviteCode: newCode(), ownerId: user.id },
  });
  await prisma.user.update({ where: { id: user.id }, data: { householdId: household.id } });
  return household;
});

export function findByCode(code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean ? prisma.household.findUnique({ where: { inviteCode: clean }, include: { members: true } }) : null;
}

export const joinHousehold = inTurn(async (user, code) => {
  const [{ householdId }, household] = await Promise.all([asNow(user), findByCode(code)]);
  if (householdId) throw new UserError('You are already in a household. Leave it first to join another.', { status: 409 });
  if (!household) throw new UserError('That invite code does not work. Ask for a new one.', { status: 404 });
  if (household.members.length >= MAX_MEMBERS) throw new UserError('That household is full.', { status: 409 });
  if (household.members.some(m => m.currency !== user.currency)) {
    throw new UserError(`Everyone in a household needs the same currency. This one uses ${household.members[0].currency}.`, { status: 409 });
  }
  await prisma.user.update({ where: { id: user.id }, data: { householdId: household.id } });
  await queueNotice({ id: household.ownerId }, {
    kind: 'household', dedupeKey: `joined:${user.id}:${Date.now()}`,
    body: `👋 *${memberName(user)}* joined ${household.name} and sees everything you share. Not expected? Remove them under Settings on your dashboard.`,
  });
  return household;
});

/** The shared budgets that the last one out can keep: not those for something they have a budget of their own for. */
async function budgetsToKeep(user, household) {
  const budgets = await prisma.budget.findMany({ where: { OR: [{ householdId: household.id }, { userId: user.id }] } });
  const own = new Set(budgets.filter(b => b.userId).map(b => b.category));
  const kept = [];
  for (const { id, category, householdId } of budgets) {
    if (householdId && !own.has(category) && (category === 'total' || await isValidCategory(user.id, category))) kept.push(id);
  }
  return kept;
}

/**
 * Leaving takes your own expenses with you. The last one out closes it, and keeps its budgets.
 * @param {string} [from] - only this household: when someone else removes them
 * @returns {Promise<Object>} the household as it was; `others` are the members who stay, `budgets` how many shared budgets it had
 */
export const leaveHousehold = inTurn(async (user, from) => {
  const household = await getHousehold(await asNow(user));
  if (from && household?.id !== from) throw notMember();
  if (!household) throw new UserError('You are not in a household.', { status: 404 });
  const others = household.members.filter(m => m.id !== user.id);
  const budgets = await prisma.budget.count({ where: { householdId: household.id } });
  const kept = others.length || !budgets ? [] : await budgetsToKeep(user, household);
  await prisma.$transaction([
    // What a former housemate still owes comes from outside from now on.
    prisma.$executeRaw`
      UPDATE "Receipt" SET "householdId" = NULL, "paidBack" = "paidBack" + "paidBackHome", "paidBackHome" = 0
      WHERE "userId" = ${user.id} AND "householdId" = ${household.id}`,
    prisma.user.update({ where: { id: user.id }, data: { householdId: null } }),
    prisma.budget.updateMany({ where: { id: { in: kept } }, data: { householdId: null, userId: user.id } }),
    others.length
      // The old invite would let them straight back in.
      ? prisma.household.update({
        where: { id: household.id }, data: { inviteCode: newCode(), ...(household.ownerId === user.id && { ownerId: others[0].id }) },
      })
      : prisma.household.delete({ where: { id: household.id } }),
  ]);
  return { ...household, others, budgets };
});

const notMember = () => new UserError('That person is not in your household.', { status: 404 });

function requireOwner(user, household) {
  if (!household) throw new UserError('You are not in a household.', { status: 404 });
  if (household.ownerId !== user.id) throw new UserError('Only the person who started the household can do that.', { status: 403 });
}

export async function removeMember(user, memberId) {
  const household = await getHousehold(user);
  requireOwner(user, household);
  const member = household.members.find(m => m.id === memberId);
  if (!member || member.id === user.id) throw notMember();
  await leaveHousehold(member, household.id);
  return member;
}

export const renewCode = inTurn(async (user) => {
  const household = await getHousehold(user);
  requireOwner(user, household);
  return prisma.household.update({ where: { id: household.id }, data: { inviteCode: newCode() } });
});

export const renameHousehold = inTurn(async (user, name) => {
  const household = await getHousehold(user);
  requireOwner(user, household);
  const data = { name: cleanName(name, 40) };
  if (!data.name) throw new UserError('Please enter a name.');
  return prisma.household.update({ where: { id: household.id }, data });
});
