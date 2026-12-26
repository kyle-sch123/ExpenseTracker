// Remembers which category someone files a merchant under.

import prisma from '../db.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { inTurn } from '../utils/turns.js';

/** The rules for some shops at once. @returns {(merchant: string) => Object|null} */
export async function findRules(userId, merchants) {
  const keys = [...new Set(merchants.map(merchantKey).filter(Boolean))];
  const rules = keys.length ? await prisma.merchantRule.findMany({ where: { userId, match: { in: keys } } }) : [];
  return merchant => rules.find(r => r.match === merchantKey(merchant)) || null;
}

export const findRule = async (userId, merchant) => (await findRules(userId, [merchant]))(merchant);

/**
 * Save "merchant → category". Called when someone corrects a category, so the
 * next receipt from the same shop is filed the same way.
 */
export const learnRule = inTurn(async (userId, merchant, category, { isBusiness } = {}) => {
  const match = merchantKey(merchant);
  if (!match || !category || ['manual expense', 'unknown merchant'].includes(match)) return null;
  const data = { category, merchant: findMerchant(merchant, { isName: true })?.name || merchant };
  if (isBusiness !== undefined) data.isBusiness = isBusiness;
  return prisma.merchantRule.upsert({
    where: { userId_match: { userId, match } },
    update: data,
    create: { userId, match, ...data },
  });
});

export function listRules(userId) {
  return prisma.merchantRule.findMany({ where: { userId }, orderBy: { merchant: 'asc' } });
}

export const deleteRule = inTurn(async (userId, id) => {
  const { count } = await prisma.merchantRule.deleteMany({ where: { id, userId } });
  return count > 0;
});

/** Re-file past expenses from the rule's merchant. Returns how many changed. */
export const applyRuleToPast = inTurn(async (userId, rule) => {
  const receipts = await prisma.receipt.findMany({
    where: { userId, type: 'expense', NOT: { category: rule.category } },
    select: { id: true, merchant: true },
  });
  const ids = receipts.filter(r => merchantKey(r.merchant) === rule.match).map(r => r.id);
  if (!ids.length) return 0;
  const { count } = await prisma.receipt.updateMany({ where: { id: { in: ids } }, data: { category: rule.category } });
  return count;
});
