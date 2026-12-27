// Where an expense or a part of it belongs: "gifts", "for the dogs", "for work".

import { categoryLabel, isIncomeCategory, matchCategory } from '../config/categories.js';
import { normalizeMerchant } from '../config/merchants.js';

const WORK = /^(?:for\s+)?(?:work|business|the business|the office)$/i;
/** "Work", "for the office" */
export const isForWork = name => WORK.test(name);

/** "was for the kids" → "kids": the name in it, without the words around it. */
export const nameOfPlace = text => text.trim().replace(/^(?:(?:was|is|were|are|goes|went|should\s+be|belongs?)\s+)?(?:(?:for|to|on|in|under|as|a|an|my|the)\s+)*/i, '');

/** Where part of a slip belongs: "was a gift", "for the dogs", "for work". Null when that is no category. */
export function readPlace(text, custom) {
  const name = nameOfPlace(text);
  if (isForWork(name)) return { isBusiness: true };
  const category = matchCategory(name, custom, { exact: true });
  return category ? { category } : null;
}

/** Whether it is what a category is called, and not just something in it: "groceries", but not "bread". */
export function isCategoryName(name, custom) {
  const category = matchCategory(name, custom, { exact: true });
  return Boolean(category) && !isIncomeCategory(category) && [category, categoryLabel(category), 'food', 'clothes'].some(label => normalizeMerchant(label.replace(/-/g, ' ')) === normalizeMerchant(name));
}
