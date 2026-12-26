import prisma from '../db.js';
import {
  EXPENSE_CATEGORIES, INCOME_CATEGORIES, builtInCategory, categoryLabel,
} from '../config/categories.js';
import { matchCategory } from '../bot/quickAdd.js';

const PALETTE = ['#f59e0b', '#10b981', '#6366f1', '#ec4899', '#14b8a6', '#f43f5e', '#84cc16', '#8b5cf6'];

export function categoryKey(name) {
  return String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

export function customCategories(userId) {
  return prisma.category.findMany({ where: { userId }, orderBy: { name: 'asc' } });
}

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

/** Turn what someone typed into a category key they can use, or null. */
export async function findCategory(userId, text, options) {
  const custom = await customCategories(userId);
  return matchCategory(text, custom, { exact: true, ...options });
}

/** True for a key that is stored as-is: built in, or one of the user's own. */
export async function isValidCategory(userId, key) {
  if (builtInCategory(key)) return true;
  return Boolean(await prisma.category.findUnique({ where: { userId_name: { userId, name: String(key) } } }));
}

export async function addCategory(userId, name, { emoji, color } = {}) {
  const key = categoryKey(name);
  if (!key) throw Object.assign(new Error('Please give the category a name.'), { status: 400 });
  if (builtInCategory(key)) {
    throw Object.assign(new Error(`"${categoryLabel(key)}" already exists.`), { status: 409 });
  }
  const count = await prisma.category.count({ where: { userId } });
  if (count >= 40) throw Object.assign(new Error('You can have up to 40 of your own categories.'), { status: 400 });
  const data = {
    emoji: emoji || '🏷️',
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : PALETTE[count % PALETTE.length],
  };
  return prisma.category.upsert({
    where: { userId_name: { userId, name: key } },
    update: emoji || color ? data : {},
    create: { userId, name: key, ...data },
  });
}

/** Remove a custom category and move everything filed under it. */
export async function removeCategory(userId, name, moveTo = 'other') {
  const key = categoryKey(name);
  const existing = await prisma.category.findUnique({ where: { userId_name: { userId, name: key } } });
  if (!existing) return null;
  if (moveTo === key || !(await isValidCategory(userId, moveTo))) moveTo = 'other';
  const [moved] = await prisma.$transaction([
    prisma.receipt.updateMany({ where: { userId, category: key }, data: { category: moveTo } }),
    prisma.recurring.updateMany({ where: { userId, category: key }, data: { category: moveTo } }),
    prisma.merchantRule.deleteMany({ where: { userId, category: key } }),
    prisma.budget.deleteMany({ where: { userId, category: key } }),
    prisma.category.delete({ where: { id: existing.id } }),
  ]);
  return { key, moved: moved.count, movedTo: moveTo };
}
