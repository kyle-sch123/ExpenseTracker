// Leaving a household, or being taken out of it. Until then a housemate sees what others wrote down about them.
// After that, whoever still has to pay somebody has it on a list of their own.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { listOf } from '../utils/text.js';
import { addDebt, openDebts } from './debts.js';
import { leaveHousehold, memberName, ownHousehold } from './household.js';
import { queueNotice } from './notifications.js';
import { owedAtHome } from './repayments.js';

const sum = (user, amount) => formatMoney(amount, user.currency);

/** What someone has to pay each of the others and did not note themselves, from owedAtHome(). */
async function unnoted(user) {
  const [owed, own] = await Promise.all([owedAtHome(user), openDebts(user)]);
  return owed.map(({ userId, person, amount, waiting, entries }) => ({ userId, person, amount: round2(amount - waiting), isPartPaid: waiting > 0, about: listOf([...new Set(entries.map(e => e.note))]) }))
    .filter(p => p.amount > 0 && !own.some(o => o.housemate === p.userId && o.entries.some(e => round2(-e.amount) === p.amount)));
}

/** Put it on their own list. Leaving works also when that is full. */
const noteDown = async (user, { person, amount, about }) => addDebt(user, { person, amount: -amount, note: about }).then(() => true, err => { if (err instanceof UserError) return false; throw err; });

/**
 * Leave the household, as leaveHousehold() does. Those who stay hear about it, and nobody loses sight of what they owe.
 * @param {{ from?: string, by?: Object }} [options] - from: only this household. by: who took them out of it
 * @returns {Promise<Object>} the household as it was; `owes` is what they still have to pay to whom
 */
export async function leaveHome(user, { from, by } = {}) {
  const { householdId } = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const members = householdId ? await prisma.user.findMany({ where: { householdId } }) : [];
  const debts = new Map(await Promise.all(members.map(async m => [m.id, await unnoted(m)])));
  const household = await leaveHousehold(user, from);

  const owes = [];
  for (const debt of debts.get(user.id) || []) if (await noteDown(user, debt)) owes.push(debt);
  const line = d => `You still owe ${d.person} *${sum(user, d.amount)}* (${d.about}). That is on your own list now, see *owed*.`;
  const at = Date.now();
  const name = memberName(user);
  await Promise.all(members.filter(m => m.id !== user.id).map(async other => {
    const theirs = debts.get(other.id)?.find(p => p.userId === user.id);
    const isNoted = theirs && await noteDown(other, theirs);
    const mine = owes.find(d => d.userId === other.id);
    await queueNotice(other, {
      kind: 'household', dedupeKey: `left:${user.id}:${at}:${other.id}`,
      body: [
        `👋 *${name}* is no longer in *${household.name}*, and what they logged went with them.`,
        isNoted && line(theirs), mine && `What they owe you${mine.isPartPaid ? '' : `, *${sum(other, mine.amount)}*,`} stays on your list.`,
      ].filter(Boolean).join('\n'),
    });
  }));
  if (by) {
    await queueNotice(user, {
      kind: 'household', dedupeKey: `removed:${user.id}:${at}`,
      body: [`👋 *${memberName(by)}* took you out of *${household.name}*. Your own expenses came with you and are no longer shared.`, ...owes.map(line)].join('\n'),
    });
  }
  return { ...household, owes: owes.map(line) };
}

/** Whoever started the household can take somebody out of it. */
export async function removeMember(user, memberId) {
  const household = await ownHousehold(user);
  const member = household.members.find(m => m.id === memberId);
  if (!member || member.id === user.id) throw new UserError('That person is not in your household.', { status: 404 });
  await leaveHome(await prisma.user.findUniqueOrThrow({ where: { id: member.id } }), { from: household.id, by: user });
}
