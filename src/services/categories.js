import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { forget, inTurn, remember } from '../utils/turns.js';
import {
  EXPENSE_CATEGORIES, INCOME_CATEGORIES, builtInCategory, categoryLabel, isIncomeCategory, matchCategory,
} from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { keep } from './removed.js';

const PALETTE = ['#f59e0b', '#10b981', '#6366f1', '#ec4899', '#14b8a6', '#f43f5e', '#84cc16', '#8b5cf6'];

function categoryKey(name) {
  return String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

export const customCategories = userId => remember(`categories:${userId}`, () => prisma.category.findMany({ where: { userId }, orderBy: { name: 'asc' } }));

/** Built-in and custom categories in one list, ready for a dropdown. */
export async function listCategories(userId) {
  const custom = await customCategories(userId);
  const shape = (c, type) => ({ key: c.key, label: c.label, emoji: c.emoji, color: c.color, type, custom: false });
  return [
    ...EXPENSE_CATEGORIES.filter(c => c.key !== 'other').map(c => shape(c, 'expense')),
    ...custom.map(c => ({
      key: c.name, label: categoryLabel(c.name), emoji: c.emoji, color: c.color, type: 'expense', custom: true,
    })),
    shape(builtInCategory('other'), 'expense'),
    ...INCOME_CATEGORIES.map(c => shape(c, 'income')),
  ];
}

/** What a name says about the category: a shop we know, or everyday words. Null when nothing fits. */
export async function guessCategory(userId, name, { income = false } = {}) {
  const key = findMerchant(name, { isName: true })?.category || matchCategory(name, await customCategories(userId), { income });
  return key && isIncomeCategory(key) === income ? key : null;
}

/** True for a key that is stored as-is: built in, or one of the user's own. */
export async function isValidCategory(userId, key) {
  return Boolean(builtInCategory(key)) || (await customCategories(userId)).some(c => c.name === String(key));
}

export const addCategory = inTurn(async (userId, name, { emoji, color } = {}) => {
  const key = categoryKey(name);
  if (!key) throw new UserError('Please give the category a name.');
  const own = await customCategories(userId);
  const isKnown = own.some(c => c.name === key);
  if (builtInCategory(key) || (isKnown && !emoji && !color)) throw new UserError(`"${categoryLabel(key)}" already exists.`, { status: 409 });
  const count = own.length;
  if (count >= 40 && !isKnown) throw new UserError('You can have up to 40 of your own categories.');
  const data = {
    emoji: emoji || '🏷️',
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : PALETTE[count % PALETTE.length],
  };
  const category = await prisma.category.upsert({
    where: { userId_name: { userId, name: key } },
    update: data,
    create: { userId, name: key, ...data },
  });
  forget();
  return category;
});

/** Remove a custom category and move everything filed under it. */
export const removeCategory = inTurn(async (userId, name, moveTo = 'other') => {
  const key = categoryKey(name);
  const existing = (await customCategories(userId)).find(c => c.name === key);
  if (!existing) return null;
  if (moveTo === key || !(await isValidCategory(userId, moveTo))) moveTo = 'other';
  const where = { userId, category: key };
  const [entries, bills, merchantRule, budget] = await Promise.all([
    prisma.receipt.findMany({ where, select: { id: true } }), prisma.recurring.findMany({ where, select: { id: true } }),
    prisma.merchantRule.findMany({ where }), prisma.budget.findMany({ where }),
  ]);
  const were = (model, rows) => ({ model, ids: rows.map(r => r.id), data: { category: key }, now: { category: moveTo } });
  const kept = keep(userId, { category: [existing], merchantRule, budget }, { was: [were('receipt', entries), were('recurring', bills)] });
  const [moved] = await prisma.$transaction([
    prisma.receipt.updateMany({ where, data: { category: moveTo } }),
    prisma.recurring.updateMany({ where, data: { category: moveTo } }),
    prisma.merchantRule.deleteMany({ where }),
    prisma.budget.deleteMany({ where }),
    prisma.category.delete({ where: { id: existing.id } }),
    kept.save,
  ]);
  forget();
  return { key, moved: moved.count, movedTo: moveTo, kept: kept.id };
});
