// Savings goals.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { fromYmd, isYmd, toYmd } from '../utils/dates.js';
import { normalizeMerchant } from '../config/merchants.js';

function clean({ name, target, deadline }) {
  const data = {};
  if (name !== undefined) {
    data.name = String(name || '').trim().slice(0, 60);
    if (!data.name) throw new UserError('Please give the goal a name.');
  }
  if (target !== undefined) {
    data.target = round2(Number(target));
    if (!(data.target > 0) || data.target >= 100_000_000) throw new UserError('Please enter how much you want to save.');
  }
  if (deadline !== undefined) {
    if (deadline && !isYmd(String(deadline).slice(0, 10))) throw new UserError('Please enter a valid date.');
    data.deadline = deadline ? fromYmd(String(deadline).slice(0, 10)) : null;
  }
  return data;
}

/** Whole months left until the deadline, at least one while it has not passed. */
function monthsLeft(deadline, today) {
  const [y1, m1] = today.split('-').map(Number);
  const [y2, m2] = toYmd(deadline).split('-').map(Number);
  return Math.max(1, (y2 - y1) * 12 + (m2 - m1));
}

export function describeGoal(goal, today) {
  const remaining = round2(Math.max(0, goal.target - goal.saved));
  const overdue = Boolean(goal.deadline && remaining && toYmd(goal.deadline) < today);
  return {
    ...goal,
    remaining,
    percent: Math.min(100, Math.floor(goal.saved / goal.target * 100)),
    overdue,
    perMonth: goal.deadline && remaining && !overdue ? round2(remaining / monthsLeft(goal.deadline, today)) : null,
  };
}

export async function listGoals(user, today) {
  const goals = await prisma.goal.findMany({ where: { userId: user.id }, orderBy: [{ completedAt: 'asc' }, { createdAt: 'asc' }] });
  return goals.map(g => describeGoal(g, today)).sort((a, b) => Boolean(a.completedAt) - Boolean(b.completedAt));
}

export async function createGoal(user, input) {
  const data = clean({ ...input, name: input.name ?? '', target: input.target ?? 0 });
  const existing = await findGoal(user, data.name, { exact: true });
  if (existing) return prisma.goal.update({ where: { id: existing.id }, data });
  return prisma.goal.create({ data: { ...data, userId: user.id } });
}

export async function ownGoal(user, id) {
  const goal = await prisma.goal.findFirst({ where: { id: String(id), userId: user.id } });
  if (!goal) throw new UserError('That goal was not found.', { status: 404, code: 'NOT_FOUND' });
  return goal;
}

export async function findGoal(user, name, { exact = false } = {}) {
  const goals = await prisma.goal.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
  const key = normalizeMerchant(name);
  if (!key) return null;
  return goals.find(g => normalizeMerchant(g.name) === key)
    || (exact ? null : goals.find(g => normalizeMerchant(g.name).includes(key) || key.includes(normalizeMerchant(g.name))))
    || null;
}

export async function updateGoal(user, id, input) {
  const goal = await ownGoal(user, id);
  const data = clean(input);
  const target = data.target ?? goal.target;
  data.completedAt = goal.saved >= target ? (goal.completedAt || new Date()) : null;
  return prisma.goal.update({ where: { id: goal.id }, data });
}

export async function deleteGoal(user, id) {
  const goal = await ownGoal(user, id);
  await prisma.goal.delete({ where: { id: goal.id } });
  return goal;
}

/** Add to a goal, or take out with a negative amount. */
export async function contribute(user, id, amount) {
  const goal = await ownGoal(user, id);
  const value = round2(Number(amount));
  if (!Number.isFinite(value) || value === 0) throw new UserError('Please enter an amount.');
  if (goal.saved + value < 0) throw new UserError('There is not that much saved in this goal.');
  const [updated] = await prisma.$transaction([
    prisma.goal.update({ where: { id: goal.id }, data: { saved: { increment: value } } }),
    prisma.goalEntry.create({ data: { goalId: goal.id, amount: value } }),
  ]);
  const saved = round2(updated.saved);
  const justCompleted = saved >= goal.target && !goal.completedAt;
  const completedAt = saved >= goal.target ? (goal.completedAt || new Date()) : null;
  const result = await prisma.goal.update({ where: { id: goal.id }, data: { saved, completedAt } });
  return { ...result, justCompleted };
}
