// A household is a small group that shares one ledger. Joining never gives
// access to the bot itself: every member must have been approved by the admin.

import { customAlphabet } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { cleanName } from '../utils/text.js';
import { inTurn } from '../utils/turns.js';
import { isValidCategory } from './categories.js';
import { countShares } from './debts.js';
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
 * Leaving takes your own expenses with you. The last one out closes it, and keeps its budgets. What they owe each other: see leaving.js.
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
  // For those who stay it is the same: what this one pays back no longer stays in the family.
  const shared = others.length ? await prisma.receipt.findMany({ where: { householdId: household.id, paidBackHome: { not: 0 } }, select: { id: true } }) : [];
  if (shared.length) await countShares(shared.map(e => e.id));
  return { ...household, others, budgets };
});

const notMember = () => new UserError('That person is not in your household.', { status: 404 });

/** The household, for whoever started it. */
export async function ownHousehold(user) {
  const household = await getHousehold(user);
  if (!household) throw new UserError('You are not in a household.', { status: 404 });
  if (household.ownerId !== user.id) throw new UserError('Only the person who started the household can do that.', { status: 403 });
  return household;
}

export const renewCode = inTurn(async (user) => {
  const { id } = await ownHousehold(user);
  return prisma.household.update({ where: { id }, data: { inviteCode: newCode() } });
});

export const renameHousehold = inTurn(async (user, name) => {
  const { id } = await ownHousehold(user);
  const data = { name: cleanName(name, 40) };
  if (!data.name) throw new UserError('Please enter a name.');
  return prisma.household.update({ where: { id }, data });
});
