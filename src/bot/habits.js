// What somebody usually spends: "I spend about 3000 a month on groceries", "my expenses are 12000 a month".
// Nothing was bought, so nothing is saved. What differs from month to month is worth a limit, and what is always the same is a bill.

import { categoryLabel, isIncomeCategory } from '../config/categories.js';
import { formatMoney } from '../utils/money.js';
import { IS_THEIR_PAY } from './aboutMe.js';
import { typed } from './amounts.js';
import { EACH_MONTH, PAID_IT, onADay, paidOn } from './answers.js';
import { newBill, paidOrMonthly } from './bills.js';
import { lastOne, tryCorrection } from './entries.js';
import { clean } from './messages.js';
import { ALWAYS_THE_SAME, monthlyKind, usualCategory } from './monthly.js';
import { extractAmount } from './quickAdd.js';

const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s+(?:usd|eur|gbp|euros?|dollars?|pounds?))?)';
const EVERYTHING = /^(?:(?:total|monthly|average|usual|normal|regular|living|household)\s+)*(?:expenses?|spending|costs|outgoings)$/i;
// "My bills are 8000 a month": of each one by itself they can be reminded.
const SEVERAL = /^(?:(?:all|total|monthly|regular)\s+)*(?:bills|debit\s+orders|subscriptions|fixed\s+(?:costs|expenses))$/i;
const OFTEN = '(?:(?:usually|normally|generally|typically|mostly|probably|always|only|just|on\\s+average)\\s+)*';
const ABOUT = '(?:(?:about|around|roughly|approximately|approx\\.?|more\\s+or\\s+less|up\\s+to)\\s+)?';
const PER = '(?:(?:a|per|each|every)\\s+(day|week|month)|(daily|weekly|monthly))(?:\\s+on\\s+average)?';
const PERIOD = { daily: 'day', weekly: 'week', monthly: 'month' };
const MOSTLY = '(?:usually|normally|generally|typically|mostly|on\\s+average)';

/** @param {{ what?: string, sum: string, per: string, isPrice?: boolean, isVague?: boolean }} said isPrice: "my gym costs 450 a month", isVague: "I usually spend 300 on airtime" */
async function habit(ctx, { what = '', sum, per, isPrice, isVague }) {
  const amount = extractAmount(sum);
  if (!amount || amount.rest) return false;
  const name = clean(what);
  if (/^(?:how\s+(?:much|many)|what|who|which|where|when)\b|\b(?:limit|max(?:imum)?|cap|budget|goal|target)$/i.test(name) || IS_THEIR_PAY.test(name)) return false;
  if (/^(?:it|that|this)$/i.test(name)) {
    const entry = await lastOne(ctx);
    return Math.abs(entry?.total) === amount.amount && per !== 'day' ? tryCorrection(ctx, `it's ${per}ly`) : false;
  }
  if (SEVERAL.test(name)) {
    const rhythm = `${per === 'day' ? 'dai' : per}ly`;
    return ctx.refuse(`👍 Good to know. Nothing was paid now, so I saved nothing.\nWhich ones are they? Send for example *rent 5000, gym 450*, and I remind you of each.`, [
      { id: `say:bill ${name} ${typed(ctx, amount)} ${rhythm}`, title: '🔁 Keep it as one', isYes: true, also: '(?:keep |save )?(?:it |them )?(?:as )?one(?: bill)?' }, { id: 'never-mind', title: 'No', isNo: true },
    ], { typed: [{ id: `list:${rhythm}` }] });
  }
  const isAll = !name || EVERYTHING.test(name);
  const category = isAll ? null : usualCategory(name, ctx.custom);
  const isFixed = !category || ALWAYS_THE_SAME.has(category) || isIncomeCategory(category) || /\b(?:loan|bond|mortgage|instal?ments?|repayments?|lease|contract|fees?)$/i.test(name);
  if (!isAll && isFixed && isVague) return paidOrMonthly(ctx, `${name} ${typed(ctx, amount)}`);
  if (!isAll && isFixed) return isPrice && per !== 'day' ? newBill(ctx, `${name} ${typed(ctx, amount)} ${per}ly`) : false;

  const limit = `${typed(ctx, amount)} a ${per}`;
  const label = category && categoryLabel(category);
  return ctx.refuse(`👍 Good to know. Nothing was bought, so I saved nothing.\nShall I make *${formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 })} a ${per}* your limit${label ? ` for *${label}*` : ' for everything together'}? Then I warn you when you get close to it.`, [
    { id: `say:budget ${label ? `${label.toLowerCase()} ` : ''}${limit}`, title: '🎯 Yes, set it', isYes: true },
    ...(isAll || per === 'day' ? [] : [{ id: `say:bill ${name} ${typed(ctx, amount)} ${per}ly`, title: '🔁 It is a fixed bill', also: "(?:it'?s |it is )?(?:a )?(?:fixed |monthly |weekly )?bill" }]),
    { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

/** "Rent 8500; taxi 1200; uber 800": what comes back as a bill, and what can have a limit, by category. Null when a part can't be read. */
function sortedOut(ctx, said) {
  const list = said.split(/\s*;\s+/).map(one => {
    const amount = extractAmount(one);
    return { amount, name: clean(amount?.rest) };
  });
  if (list.some(one => !one.name)) return null;
  const [bills, limits] = [[], new Map()];
  for (const one of list) {
    const category = monthlyKind(one.name) === 'limit' ? usualCategory(one.name, ctx.custom) : null;
    if (!category || isIncomeCategory(category)) { bills.push(one); continue; }
    const label = categoryLabel(category);
    limits.set(label, { ...one.amount, amount: one.amount.amount + (limits.get(label)?.amount || 0) });
  }
  const inFull = ({ amount, currency }) => formatMoney(amount, currency || ctx.user.currency, { decimals: 0 });
  return {
    list, bills, limits,
    lines: [...bills.map(({ name, amount }) => `🔁 ${name.replace(/^./, c => c.toUpperCase())}: *${inFull(amount)}*`), ...[...limits].map(([label, amount]) => `🎯 ${label}: *${inFull(amount)}*`)].join('\n'),
    budget: `budget ${[...limits].map(([label, amount]) => `${label.toLowerCase()} ${typed(ctx, amount)}`).join(', ')}`,
  };
}

/** "Limits? groceries 4000; petrol 1500", from "I spend 4000 a month on groceries and 1500 on petrol" (aboutMe.js) */
async function askLimits(ctx, said) {
  const { limits, bills, lines, budget } = sortedOut(ctx, said) || {};
  if (!limits || bills.length) return false;
  const isOne = limits.size === 1;
  return ctx.refuse(`👍 Good to know. Nothing was bought, so I saved nothing.\nShall I make ${isOne ? 'this your limit' : 'these your limits'} for a month? Then I warn you when you get close.\n${lines}`, [
    { id: `say:${budget}`, title: `🎯 Yes, set ${isOne ? 'it' : 'them'}`, isYes: true }, { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

/** "Per month? rent 8500; groceries 4000", from somebody who tells what they earn. Is that for a month, or was it paid just now? */
async function askPerMonth(ctx, said) {
  const { list, limits, bills, lines, budget } = sortedOut(ctx, said) || {};
  if (!list) return false;
  const [these, them] = list.length > 1 ? ['these', 'them'] : ['this', 'it'];
  const question = `🤔 Do you pay ${these} every month, or did you pay ${them} just now?\n${lines}`;
  const monthly = [...bills.map(({ name, amount }) => `bill ${name} ${typed(ctx, amount)} monthly`), ...(limits.size ? [budget] : [])].join('\n');
  const paid = list.map(({ name, amount }) => `${name} ${typed(ctx, amount)}`);
  const then = bills.length ? 'I remind you of what has a 🔁 (or type *every month on the 25th*). What has a 🎯 becomes a limit' : `I make ${limits.size > 1 ? 'these your limits' : 'this your limit'}`;
  return ctx.refuse(`${question}\n\n_Every month: ${then}, and I warn you when you get close to it._`, [
    { id: `say:${monthly}`, title: '🔁 Every month', also: EACH_MONTH },
    { id: `log:${paid.join('\n')}`, title: `✅ I paid ${them}`, also: PAID_IT },
  ], { typed: [...(bills.length ? [onADay(monthly)] : []), paidOn(paid)] });
}

const per = (a, b) => (a || PERIOD[b.toLowerCase()]).toLowerCase();
// These lists can be longer than other commands.
export const HABIT_LISTS = [
  [/^limits\? (.+)$/i, (ctx, m) => askLimits(ctx, m[1])],
  [/^per month\? (.+)$/i, (ctx, m) => askPerMonth(ctx, m[1])],
];
export const HABIT_COMMANDS = [
  ...HABIT_LISTS,
  [new RegExp(`^(?:i|we)\\s+${OFTEN}spend\\s+${OFTEN}${ABOUT}${SUM}\\s+${PER}(?:\\s+(?:on|for)\\s+(.+))?$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], per: per(m[2], m[3]), what: m[4] })],
  [new RegExp(`^(?:i|we)\\s+${OFTEN}spend\\s+${OFTEN}${ABOUT}${SUM}\\s+(?:on|for)\\s+(.+?)\\s+${PER}$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], what: m[2], per: per(m[3], m[4]) })],
  // "I usually spend 300 on airtime"
  [new RegExp(`^(?:i|we)\\s+(?:${MOSTLY}\\s+(?:spend|pay)|(?:spend|pay)\\s+${MOSTLY})\\s+${ABOUT}${SUM}\\s+(?:on|for)\\s+(.+)$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], what: m[2], per: 'month', isVague: true })],
  [new RegExp(`^(?:(?:my|our|the)\\s+)?([^\\d]{2,40}?)\\s+(is|are|costs?|comes?\\s+to|adds?\\s+up\\s+to)\\s+(?:(?:me|us)\\s+)?${OFTEN}${ABOUT}${SUM}\\s+${PER}$`, 'i'),
    (ctx, m) => habit(ctx, { what: m[1], sum: m[3], per: per(m[4], m[5]), isPrice: true })],
];
