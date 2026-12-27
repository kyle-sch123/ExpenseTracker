// What somebody usually spends: "I spend about 3000 a month on groceries", "my expenses are 12000 a month".
// Nothing was bought, so nothing is saved. What differs from month to month is worth a limit, and what is always the same is a bill.

import { categoryLabel, isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { formatMoney } from '../utils/money.js';
import { typed } from './amounts.js';
import { newBill } from './bills.js';
import { lastOne, tryCorrection } from './entries.js';
import { clean } from './messages.js';
import { extractAmount } from './quickAdd.js';

const ALWAYS_THE_SAME = new Set(['home', 'utilities', 'airtime', 'subscriptions', 'insurance', 'education', 'health', 'fees', 'savings']);
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s+(?:usd|eur|gbp|euros?|dollars?|pounds?))?)';
const EVERYTHING = /^(?:(?:total|monthly|average|usual|normal|regular|living|household)\s+)*(?:expenses?|spending|costs|outgoings|bills)$/i;
const OFTEN = '(?:(?:usually|normally|generally|typically|mostly|probably|always|only|just|on\\s+average)\\s+)*';
const ABOUT = '(?:(?:about|around|roughly|approximately|approx\\.?|more\\s+or\\s+less|up\\s+to)\\s+)?';
const PER = '(?:(?:a|per|each|every)\\s+(day|week|month)|(daily|weekly|monthly))(?:\\s+on\\s+average)?';
const PERIOD = { daily: 'day', weekly: 'week', monthly: 'month' };

/** @param {{ what?: string, sum: string, per: string, isPrice?: boolean }} said isPrice: "my gym costs 450 a month" */
async function habit(ctx, { what = '', sum, per, isPrice }) {
  const amount = extractAmount(sum);
  if (!amount || amount.rest) return false;
  const name = clean(what);
  if (/^(?:how\s+(?:much|many)|what|who|which|where|when)\b/i.test(name)) return false;
  if (/^(?:it|that|this)$/i.test(name)) {
    const entry = await lastOne(ctx);
    return Math.abs(entry?.total) === amount.amount && per !== 'day' ? tryCorrection(ctx, `it's ${per}ly`) : false;
  }
  const isAll = !name || EVERYTHING.test(name);
  const category = isAll ? null : matchCategory(name, ctx.custom) || findMerchant(name, { isName: true })?.category;
  if (!isAll && (!category || ALWAYS_THE_SAME.has(category) || isIncomeCategory(category))) return isPrice && per !== 'day' ? newBill(ctx, `${name} ${typed(ctx, amount)} ${per}ly`) : false;

  const limit = `${typed(ctx, amount)} a ${per}`;
  const label = category && categoryLabel(category);
  return ctx.refuse(`👍 Good to know. Nothing was bought, so I saved nothing.\nShall I make *${formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 })} a ${per}* your limit${label ? ` for *${label}*` : ' for everything together'}? Then I warn you when you get close to it.`, [
    { id: `say:budget ${label ? `${label.toLowerCase()} ` : ''}${limit}`, title: '🎯 Yes, set it', isYes: true },
    ...(isAll || per === 'day' ? [] : [{ id: `say:bill ${name} ${typed(ctx, amount)} ${per}ly`, title: '🔁 It is a fixed bill', also: "(?:it'?s |it is )?(?:a )?(?:fixed |monthly |weekly )?bill" }]),
    { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

const per = (a, b) => (a || PERIOD[b.toLowerCase()]).toLowerCase();
export const HABIT_COMMANDS = [
  [new RegExp(`^(?:i|we)\\s+${OFTEN}spend\\s+${OFTEN}${ABOUT}${SUM}\\s+${PER}(?:\\s+(?:on|for)\\s+(.+))?$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], per: per(m[2], m[3]), what: m[4] })],
  [new RegExp(`^(?:i|we)\\s+${OFTEN}spend\\s+${OFTEN}${ABOUT}${SUM}\\s+(?:on|for)\\s+(.+?)\\s+${PER}$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], what: m[2], per: per(m[3], m[4]) })],
  [new RegExp(`^(?:(?:my|our|the)\\s+)?([^\\d]{2,40}?)\\s+(is|are|costs?|comes?\\s+to|adds?\\s+up\\s+to)\\s+(?:(?:me|us)\\s+)?${OFTEN}${ABOUT}${SUM}\\s+${PER}$`, 'i'),
    (ctx, m) => habit(ctx, { what: m[1], sum: m[3], per: per(m[4], m[5]), isPrice: true })],
];
